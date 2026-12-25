use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use anyhow::{Context, Result};
use sqlx::{SqlitePool, query, query_as};
use tokio::task::spawn_blocking;
use walkdir::WalkDir;

use super::metadata::{Metadata, has_audio_extension, read_metadata};
use super::progress::Progress;

/// 한 번에 읽고 저장하는 파일 수. 처음 스캔하는 도중에 종료해도 저장된 만큼은 이어서 진행된다.
const CHUNK_SIZE: usize = 200;

/// 파일 경로와 수정 시각(초).
type ModifiedTimes = HashMap<String, i64>;

struct Scan {
    files: ModifiedTimes,
    /// 읽지 못한 폴더. 연결이 끊긴 드라이브일 수 있으므로 그 안의 항목은 삭제하지 않는다.
    unreadable: Vec<PathBuf>,
}

struct Entry {
    path: String,
    modified_time: i64,
    metadata: Metadata,
}

/// 디스크와 DB를 비교해 달라진 항목만 반영하고, 바뀐 내용이 있는지 반환한다.
/// `reread`에 있는 파일은 수정 시각이 같아도 다시 읽는다. 태그 편집기가 수정 시각을 유지할 수 있다.
///
/// 동시에 실행하면 서로의 변경을 되돌릴 수 있으므로 호출하는 쪽에서 막아야 한다.
pub(super) async fn sync_library(
    pool: &SqlitePool,
    library_paths: Vec<String>,
    reread: &HashSet<PathBuf>,
    progress: &Progress,
) -> Result<bool> {
    let stored = load_modified_times(pool).await?;
    let scan_progress = progress.clone();
    let scan = spawn_blocking(move || scan_folders(&library_paths, &scan_progress)).await?;

    let stale = stored
        .keys()
        .filter(|path| !scan.files.contains_key(*path))
        .filter(|path| {
            !scan
                .unreadable
                .iter()
                .any(|folder| Path::new(path).starts_with(folder))
        })
        .collect::<Vec<_>>();
    delete_entries(pool, &stale).await?;

    let mut changed = scan
        .files
        .into_iter()
        .filter(|(path, modified_time)| {
            stored.get(path) != Some(modified_time) || reread.contains(Path::new(path))
        })
        .collect::<Vec<_>>();
    changed.sort_unstable();
    let updated = update_entries(pool, changed, progress).await?;

    Ok(!stale.is_empty() || updated)
}

pub(super) async fn load_modified_times(pool: &SqlitePool) -> Result<ModifiedTimes> {
    let rows: Vec<(String, i64)> = query_as("SELECT path, COALESCE(mtime, 0) FROM library")
        .fetch_all(pool)
        .await?;
    Ok(rows.into_iter().collect())
}

fn scan_folders(folder_paths: &[String], progress: &Progress) -> Scan {
    let mut scan = Scan {
        files: HashMap::new(),
        unreadable: Vec::new(),
    };
    progress.report(
        "scanning",
        0,
        None,
        "라이브러리 파일을 찾는 중...".to_string(),
        None,
    );

    for folder_path in folder_paths {
        for entry in WalkDir::new(folder_path) {
            let result = entry.and_then(|entry| {
                if !entry.file_type().is_file() || !has_audio_extension(entry.path()) {
                    return Ok(None);
                }
                let metadata = entry.metadata()?;
                Ok(Some((entry, metadata)))
            });
            let (entry, metadata) = match result {
                Ok(Some(file)) => file,
                Ok(None) => continue,
                Err(e) => {
                    eprintln!("ERROR: Failed to scan {}: {}", folder_path, e);
                    let path = e.path().unwrap_or(Path::new(folder_path));
                    scan.unreadable.push(path.to_path_buf());
                    continue;
                }
            };
            let (Some(path), Ok(modified_time)) = (entry.path().to_str(), metadata.modified())
            else {
                eprintln!("ERROR: Unsupported file {}", entry.path().display());
                continue;
            };

            scan.files
                .insert(path.to_string(), unix_seconds(modified_time));

            let count = scan.files.len();
            if count.is_multiple_of(100) {
                progress.report("scanning", count, None, found_message(count), Some(path));
            }
        }
    }

    let count = scan.files.len();
    progress.report("scanning", count, Some(count), found_message(count), None);
    scan
}

fn found_message(count: usize) -> String {
    format!("오디오 파일 {}개를 찾았습니다.", count)
}

fn unix_seconds(time: SystemTime) -> i64 {
    match time.duration_since(UNIX_EPOCH) {
        Ok(duration) => duration.as_secs() as i64,
        Err(e) => -(e.duration().as_secs() as i64),
    }
}

async fn delete_entries(pool: &SqlitePool, paths: &[&String]) -> Result<()> {
    let mut transaction = pool.begin().await?;
    for path in paths {
        query("DELETE FROM library WHERE path = ?1")
            .bind(path)
            .execute(&mut *transaction)
            .await
            .with_context(|| format!("Failed to delete {}", path))?;
    }
    transaction.commit().await?;
    Ok(())
}

/// 파일을 읽어 저장하고, 저장한 항목이 있는지 반환한다.
async fn update_entries(
    pool: &SqlitePool,
    files: Vec<(String, i64)>,
    progress: &Progress,
) -> Result<bool> {
    let total = files.len();
    let mut updated = false;

    for (index, chunk) in files.chunks(CHUNK_SIZE).enumerate() {
        let chunk = chunk.to_vec();
        let progress = progress.clone();
        let entries =
            spawn_blocking(move || read_entries(chunk, index * CHUNK_SIZE, total, &progress))
                .await?;
        updated |= !entries.is_empty();
        save_entries(pool, &entries).await?;
    }

    Ok(updated)
}

fn read_entries(
    files: Vec<(String, i64)>,
    offset: usize,
    total: usize,
    progress: &Progress,
) -> Vec<Entry> {
    let mut entries = Vec::with_capacity(files.len());

    for (index, (path, modified_time)) in files.into_iter().enumerate() {
        let current = offset + index + 1;
        if current == total || current.is_multiple_of(25) {
            let message = format!("메타데이터 읽는 중... {}/{}", current, total);
            progress.report("metadata", current, Some(total), message, Some(&path));
        }

        match read_metadata(Path::new(&path)) {
            Ok(metadata) => entries.push(Entry {
                path,
                modified_time,
                metadata,
            }),
            // 복사 중이라 잠겨 있을 수 있다. 저장하지 않으면 다음에 다시 시도한다.
            Err(e) => eprintln!("ERROR: {e:#}"),
        }
    }

    entries
}

async fn save_entries(pool: &SqlitePool, entries: &[Entry]) -> Result<()> {
    let mut transaction = pool.begin().await?;
    for entry in entries {
        query(
            "INSERT INTO library
                (path, mtime, title, artist, album, year, track, disk, duration, bitrate)
            VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
            ON CONFLICT(path) DO UPDATE SET
                mtime = excluded.mtime,
                title = excluded.title,
                artist = excluded.artist,
                album = excluded.album,
                year = excluded.year,
                track = excluded.track,
                disk = excluded.disk,
                duration = excluded.duration,
                bitrate = excluded.bitrate",
        )
        .bind(&entry.path)
        .bind(entry.modified_time)
        .bind(&entry.metadata.title)
        .bind(&entry.metadata.artist)
        .bind(&entry.metadata.album)
        .bind(entry.metadata.year)
        .bind(entry.metadata.track_number)
        .bind(entry.metadata.disk)
        .bind(entry.metadata.duration)
        .bind(entry.metadata.bitrate)
        .execute(&mut *transaction)
        .await
        .with_context(|| format!("Failed to save {}", entry.path))?;
    }
    transaction.commit().await?;
    Ok(())
}
