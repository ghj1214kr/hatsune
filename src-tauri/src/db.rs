// SPDX-License-Identifier: LGPL-3.0-or-later

//! 음악 폴더를 감시하며 곡 정보를 SQLite와 동기화한다.
//!
//! 이 모듈(`db.rs`와 `db/`)은 Zorian Medwid(misterhat)의 sync-music-db를 TypeScript로 옮긴
//! 포크 sync-music-db-bs3을 다시 Rust로 포팅한 것이다. 원본과 같이 LGPL-3.0-or-later를 따르며,
//! 라이선스 전문은 저장소의 `licenses/sync-music-db/`에 있다.
//!
//! - 원본: <https://github.com/misterhat/sync-music-db>
//! - 포크: <https://github.com/ghj1214kr/sync-music-db-bs3>

mod cover_art;
mod metadata;
mod playlists;
mod progress;
mod sync;
mod tree;
mod watcher;

use std::collections::HashSet;
use std::path::{MAIN_SEPARATOR, Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, Result};
use serde::Serialize;
use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode, SqliteSynchronous};
use sqlx::{SqlitePool, query, query_as, query_scalar};
use tokio::sync::Mutex;
use tokio::sync::mpsc::{UnboundedReceiver, unbounded_channel};

use cover_art::CoverArtCache;
pub use metadata::TrackProperties;
pub use playlists::Playlist;
pub use progress::Progress;
use sync::sync_library;
pub use tree::LibraryTree;
use watcher::LibraryWatcher;

const LIBRARY_UID: &str = "library";

/// `Track`에 담을 열. 라이브러리에서 빠진 곡은 library 쪽 값이 NULL이다.
macro_rules! track_columns {
    () => {
        "COALESCE(library.mtime, 0) AS mtime,
        COALESCE(library.title, '') AS title,
        COALESCE(library.artist, '') AS artist,
        COALESCE(library.album, '') AS album,
        COALESCE(library.year, 0) AS year,
        COALESCE(library.track, 0) AS track_number,
        COALESCE(library.disk, 0) AS disk,
        COALESCE(library.duration, 0) AS duration,
        COALESCE(library.bitrate, 0) AS bitrate"
    };
}
use track_columns;

#[derive(Serialize, sqlx::FromRow)]
pub struct Track {
    playlist_uid: String,
    path: String,
    mtime: i64,
    title: String,
    artist: String,
    album: String,
    year: u16,
    track_number: u32,
    disk: u32,
    duration: u32,
    bitrate: u32,
}

impl Track {
    /// 제목 태그가 없으면 파일 이름을 대신 보여준다.
    fn with_display_title(mut self) -> Self {
        if self.title.is_empty()
            && let Some(file_name) = Path::new(&self.path).file_name()
        {
            self.title = file_name.to_string_lossy().into_owned();
        }
        self
    }
}

pub struct Db {
    pool: SqlitePool,
    watcher: LibraryWatcher,
    /// 스캔과 파일 감시가 동시에 라이브러리를 고치지 않게 한다. 조회는 막지 않는다.
    sync_lock: Arc<Mutex<()>>,
    cover_art: Arc<CoverArtCache>,
}

impl Db {
    /// `on_library_changed`는 파일 감시로 라이브러리가 바뀔 때마다 호출된다.
    pub async fn new(
        database_path: &Path,
        on_library_changed: impl Fn() + Send + Sync + 'static,
    ) -> Result<Self> {
        if let Some(parent) = database_path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let pool = SqlitePool::connect_with(
            SqliteConnectOptions::new()
                .filename(database_path)
                .create_if_missing(true)
                .foreign_keys(true)
                .journal_mode(SqliteJournalMode::Wal)
                .synchronous(SqliteSynchronous::Normal)
                .busy_timeout(Duration::from_secs(5)),
        )
        .await?;
        sqlx::migrate!()
            .run(&pool)
            .await
            .context("Failed to migrate database")?;

        let (sender, receiver) = unbounded_channel();
        let watcher = LibraryWatcher::new(sender)?;
        watcher.watch(&load_library_paths(&pool).await?);

        let sync_lock = Arc::new(Mutex::new(()));
        tokio::spawn(sync_on_changes(
            pool.clone(),
            sync_lock.clone(),
            receiver,
            on_library_changed,
        ));

        Ok(Self {
            pool,
            watcher,
            sync_lock,
            cover_art: Arc::new(CoverArtCache::new()),
        })
    }

    pub async fn close(&self) {
        self.pool.close().await;
    }

    pub async fn get_library_paths(&self) -> Result<Vec<String>> {
        load_library_paths(&self.pool).await
    }

    /// 라이브러리 폴더 목록을 바꾸고 그에 맞게 곡을 추가하거나 삭제한다.
    pub async fn set_library(&self, folder_paths: Vec<String>, progress: Progress) -> Result<()> {
        let _guard = self.sync_lock.lock().await;
        progress.started("라이브러리 변경을 적용합니다.");

        let current: HashSet<String> = self.get_library_paths().await?.into_iter().collect();
        let new: HashSet<String> = folder_paths.into_iter().collect();
        let added: Vec<String> = new.difference(&current).cloned().collect();
        let removed: Vec<String> = current.difference(&new).cloned().collect();
        if added.is_empty() && removed.is_empty() {
            progress.completed("변경된 내용이 없습니다.");
            return Ok(());
        }

        self.save_library_paths(&added, &removed).await?;
        self.watcher.unwatch(&removed);
        self.watcher.watch(&added);
        let library_paths = self.get_library_paths().await?;
        sync_library(&self.pool, library_paths, &HashSet::new(), &progress).await?;

        progress.completed("라이브러리 갱신 완료");
        Ok(())
    }

    async fn save_library_paths(&self, added: &[String], removed: &[String]) -> Result<()> {
        let mut transaction = self.pool.begin().await?;
        for path in removed {
            query("DELETE FROM library_paths WHERE path = ?1")
                .bind(path)
                .execute(&mut *transaction)
                .await
                .with_context(|| format!("Failed to delete library path {}", path))?;
        }
        for path in added {
            query("INSERT INTO library_paths (path) VALUES (?1)")
                .bind(path)
                .execute(&mut *transaction)
                .await
                .with_context(|| format!("Failed to insert library path {}", path))?;
        }
        transaction.commit().await?;
        Ok(())
    }

    /// 디스크와 비교해 달라진 항목을 반영하고, 바뀐 내용이 있는지 반환한다.
    pub async fn refresh_library(&self, progress: Progress) -> Result<bool> {
        let _guard = self.sync_lock.lock().await;
        progress.started("라이브러리 갱신을 시작합니다.");
        let library_paths = self.get_library_paths().await?;
        let updated = sync_library(&self.pool, library_paths, &HashSet::new(), &progress).await?;
        progress.completed("라이브러리 갱신 완료");
        Ok(updated)
    }

    pub async fn get_library_tree(&self) -> Result<Vec<LibraryTree>> {
        let library_paths = self.get_library_paths().await?;
        let tracks = query_as(
            "SELECT path, COALESCE(title, '') AS title, COALESCE(artist, '') AS artist,
                COALESCE(album, '') AS album
            FROM library",
        )
        .fetch_all(&self.pool)
        .await?;
        Ok(tree::build_library_tree(&library_paths, tracks))
    }

    /// 파일 하나 또는 폴더 안의 모든 곡을 트리에 보이는 순서대로 반환한다.
    pub async fn get_library_tracks(&self, path: &str) -> Result<Vec<Track>> {
        let (start, end) = descendant_range(path);
        let mut tracks: Vec<Track> = query_as(concat!(
            "SELECT ?1 AS playlist_uid, library.path, ",
            track_columns!(),
            " FROM library WHERE path = ?2 OR (path >= ?3 AND path < ?4)",
        ))
        .bind(LIBRARY_UID)
        .bind(path)
        .bind(start)
        .bind(end)
        .fetch_all(&self.pool)
        .await?;
        tracks.sort_by(|a, b| tree::compare_paths(&a.path, &b.path));
        Ok(tracks.into_iter().map(Track::with_display_title).collect())
    }

    /// 곡의 커버아트를 data URL로 반환한다. 커버아트가 없으면 빈 문자열이다.
    pub async fn get_cover_art(&self, path: PathBuf) -> Result<String> {
        let cover_art = self.cover_art.clone();
        tokio::task::spawn_blocking(move || cover_art.get(&path)).await?
    }

    pub async fn get_track_properties(&self, path: PathBuf) -> Result<TrackProperties> {
        tokio::task::spawn_blocking(move || metadata::read_track_properties(&path)).await?
    }
}

/// 파일 감시가 보내는 변경을 라이브러리에 반영한다. 스캔하는 동안 쌓인 변경은 한 번에 처리한다.
async fn sync_on_changes(
    pool: SqlitePool,
    sync_lock: Arc<Mutex<()>>,
    mut receiver: UnboundedReceiver<HashSet<PathBuf>>,
    on_library_changed: impl Fn(),
) {
    while let Some(mut paths) = receiver.recv().await {
        let _guard = sync_lock.lock().await;
        while let Ok(more) = receiver.try_recv() {
            paths.extend(more);
        }

        let result = async {
            let library_paths = load_library_paths(&pool).await?;
            sync_library(&pool, library_paths, &paths, &Progress::none()).await
        };
        match result.await {
            Ok(false) => {}
            Ok(true) => on_library_changed(),
            Err(e) => {
                eprintln!("ERROR: Failed to apply file system changes: {e:#}");
                // 일부만 반영되었을 수 있으므로 화면은 다시 읽게 한다.
                on_library_changed();
            }
        }
    }
}

async fn load_library_paths(pool: &SqlitePool) -> Result<Vec<String>> {
    Ok(
        query_scalar("SELECT path FROM library_paths ORDER BY path ASC")
            .fetch_all(pool)
            .await?,
    )
}

/// 폴더 안에 있는 모든 경로가 `start <= path < end`를 만족하는 범위.
fn descendant_range(folder_path: &str) -> (String, String) {
    let folder_path = folder_path
        .strip_suffix(MAIN_SEPARATOR)
        .unwrap_or(folder_path);
    let after_separator = char::from(MAIN_SEPARATOR as u8 + 1);
    (
        format!("{folder_path}{MAIN_SEPARATOR}"),
        format!("{folder_path}{after_separator}"),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeSet;
    use std::time::Instant;

    fn write_wav(path: &Path) {
        let data = [128u8; 800];
        let mut wav = Vec::new();
        wav.extend_from_slice(b"RIFF");
        wav.extend_from_slice(&(36 + data.len() as u32).to_le_bytes());
        wav.extend_from_slice(b"WAVEfmt ");
        wav.extend_from_slice(&16u32.to_le_bytes());
        wav.extend_from_slice(&1u16.to_le_bytes()); // PCM
        wav.extend_from_slice(&1u16.to_le_bytes()); // mono
        wav.extend_from_slice(&8000u32.to_le_bytes());
        wav.extend_from_slice(&8000u32.to_le_bytes());
        wav.extend_from_slice(&1u16.to_le_bytes());
        wav.extend_from_slice(&8u16.to_le_bytes());
        wav.extend_from_slice(b"data");
        wav.extend_from_slice(&(data.len() as u32).to_le_bytes());
        wav.extend_from_slice(&data);
        std::fs::write(path, wav).unwrap();
    }

    fn string(path: &Path) -> String {
        path.to_str().unwrap().to_string()
    }

    async fn open(dir: &Path) -> Db {
        Db::new(&dir.join("database.db"), || {}).await.unwrap()
    }

    async fn stored(db: &Db) -> BTreeSet<PathBuf> {
        sync::load_modified_times(&db.pool)
            .await
            .unwrap()
            .into_keys()
            .map(PathBuf::from)
            .collect()
    }

    /// 실제 파일 감시를 거쳐 추가/삭제/이름 변경/폴더 이동이 DB에 반영되는지 확인한다.
    #[tokio::test]
    async fn watcher_syncs_file_system_changes() {
        let dir = tempfile::tempdir().unwrap();
        let music = dir.path().join("music");
        let outside = dir.path().join("outside");
        std::fs::create_dir_all(music.join("before")).unwrap();
        std::fs::create_dir_all(outside.join("album")).unwrap();
        write_wav(&music.join("deleted.wav"));
        write_wav(&music.join("kept.wav"));
        write_wav(&music.join("before").join("a.wav"));
        write_wav(&outside.join("album").join("b.wav"));

        let (sender, mut receiver) = unbounded_channel();
        let db = Db::new(&dir.path().join("database.db"), move || {
            let _ = sender.send(());
        })
        .await
        .unwrap();
        db.set_library(vec![string(&music)], Progress::none())
            .await
            .unwrap();

        std::fs::remove_file(music.join("deleted.wav")).unwrap();
        std::fs::rename(music.join("before"), music.join("after")).unwrap();
        std::fs::rename(outside.join("album"), music.join("album")).unwrap();
        write_wav(&music.join("created.wav"));

        let expected = BTreeSet::from([
            music.join("after").join("a.wav"),
            music.join("album").join("b.wav"),
            music.join("created.wav"),
            music.join("kept.wav"),
        ]);
        let deadline = Instant::now() + Duration::from_secs(20);
        while stored(&db).await != expected && Instant::now() < deadline {
            let _ = tokio::time::timeout(Duration::from_secs(1), receiver.recv()).await;
        }
        assert_eq!(stored(&db).await, expected);
        db.close().await;
    }

    /// 앱이 꺼져 있는 동안의 변경은 반영하되, 접근할 수 없는 폴더의 항목은 유지한다.
    #[tokio::test]
    async fn refresh_applies_offline_changes_and_keeps_unavailable_roots() {
        let dir = tempfile::tempdir().unwrap();
        let music = dir.path().join("music");
        let external = dir.path().join("external");
        std::fs::create_dir_all(&music).unwrap();
        std::fs::create_dir_all(&external).unwrap();
        write_wav(&music.join("deleted.wav"));
        write_wav(&external.join("kept.wav"));

        let db = open(dir.path()).await;
        db.set_library(vec![string(&music), string(&external)], Progress::none())
            .await
            .unwrap();
        db.close().await;
        drop(db);

        std::fs::remove_file(music.join("deleted.wav")).unwrap();
        write_wav(&music.join("created.wav"));
        std::fs::remove_dir_all(&external).unwrap();

        let db = open(dir.path()).await;
        assert!(db.refresh_library(Progress::none()).await.unwrap());
        assert!(!db.refresh_library(Progress::none()).await.unwrap());
        assert_eq!(
            stored(&db).await,
            BTreeSet::from([music.join("created.wav"), external.join("kept.wav")])
        );

        // 라이브러리에서 직접 뺀 폴더는 접근할 수 없더라도 정리한다.
        db.set_library(vec![string(&music)], Progress::none())
            .await
            .unwrap();
        assert_eq!(
            stored(&db).await,
            BTreeSet::from([music.join("created.wav")])
        );
        db.close().await;
    }

    #[tokio::test]
    async fn unparseable_files_are_listed_by_file_name_and_read_once() {
        let dir = tempfile::tempdir().unwrap();
        let music = dir.path().join("music");
        std::fs::create_dir_all(&music).unwrap();
        std::fs::write(music.join("broken.m4a"), b"not audio").unwrap();

        let db = open(dir.path()).await;
        db.set_library(vec![string(&music)], Progress::none())
            .await
            .unwrap();

        let tracks = db.get_library_tracks(&string(&music)).await.unwrap();
        assert_eq!(tracks.len(), 1);
        assert_eq!(tracks[0].title, "broken.m4a");
        assert!(!db.refresh_library(Progress::none()).await.unwrap());
        db.close().await;
    }

    /// 예전 버전이 저장한 재생할 수 없는 곡은 라이브러리에서 빼되, 플레이리스트에서는 지우지 않는다.
    #[tokio::test]
    async fn unplayable_formats_are_left_out() {
        let dir = tempfile::tempdir().unwrap();
        let music = dir.path().join("music");
        std::fs::create_dir_all(&music).unwrap();
        write_wav(&music.join("a.WAV"));
        std::fs::write(music.join("b.mpc"), b"MPCK").unwrap();

        let db = open(dir.path()).await;
        db.set_library(vec![string(&music)], Progress::none())
            .await
            .unwrap();
        assert_eq!(stored(&db).await, BTreeSet::from([music.join("a.WAV")]));

        query("INSERT INTO library (path, title, mtime) VALUES (?1, 'B', 1)")
            .bind(string(&music.join("b.mpc")))
            .execute(&db.pool)
            .await
            .unwrap();
        db.create_playlist("a", "A").await.unwrap();
        db.add_to_playlist("a", &string(&music)).await.unwrap();

        assert!(db.refresh_library(Progress::none()).await.unwrap());
        assert_eq!(stored(&db).await, BTreeSet::from([music.join("a.WAV")]));
        assert_eq!(outline(&db).await, "A[a.WAV b.mpc]");
        db.close().await;
    }

    #[tokio::test]
    async fn reported_files_are_reread_even_if_modified_time_is_unchanged() {
        let dir = tempfile::tempdir().unwrap();
        let music = dir.path().join("music");
        std::fs::create_dir_all(&music).unwrap();
        let path = music.join("a.wav");
        write_wav(&path);

        let db = open(dir.path()).await;
        db.set_library(vec![string(&music)], Progress::none())
            .await
            .unwrap();
        query("UPDATE library SET title = 'old'")
            .execute(&db.pool)
            .await
            .unwrap();

        let roots = vec![string(&music)];
        let none = Progress::none();
        let unrelated = HashSet::from([music.join("b.wav")]);
        assert!(
            !sync_library(&db.pool, roots.clone(), &unrelated, &none)
                .await
                .unwrap()
        );
        assert!(
            sync_library(&db.pool, roots, &HashSet::from([path]), &none)
                .await
                .unwrap()
        );
        let tracks = db.get_library_tracks(&string(&music)).await.unwrap();
        assert_eq!(tracks[0].title, "a.wav");
        db.close().await;
    }

    #[tokio::test]
    async fn library_tracks_are_limited_to_the_selected_folder() {
        let dir = tempfile::tempdir().unwrap();
        let music = dir.path().join("music");
        for folder in ["100%_!", "100%_! live", "100x_!"] {
            std::fs::create_dir_all(music.join(folder)).unwrap();
            for name in ["10.wav", "2.wav"] {
                write_wav(&music.join(folder).join(name));
            }
        }

        let db = open(dir.path()).await;
        db.set_library(vec![string(&music)], Progress::none())
            .await
            .unwrap();

        let folder = music.join("100%_!");
        let tracks = db.get_library_tracks(&string(&folder)).await.unwrap();
        let paths = tracks.into_iter().map(|track| PathBuf::from(track.path));
        assert_eq!(
            paths.collect::<Vec<_>>(),
            [folder.join("2.wav"), folder.join("10.wav")]
        );
        let track = db
            .get_library_tracks(&string(&folder.join("2.wav")))
            .await
            .unwrap();
        assert_eq!(track.len(), 1);
        db.close().await;
    }

    #[test]
    fn descendant_range_does_not_duplicate_separator() {
        let separator = MAIN_SEPARATOR;
        assert_eq!(
            descendant_range(&format!("root{separator}")),
            descendant_range("root")
        );
        assert_eq!(descendant_range("root").0, format!("root{separator}"));
    }

    /// 플레이리스트마다 `이름[파일 이름 ...]`으로 나타낸다.
    async fn outline(db: &Db) -> String {
        let playlists = serde_json::to_value(db.get_playlists().await.unwrap()).unwrap();
        let playlists = playlists.as_array().unwrap().iter().map(|playlist| {
            let tracks = playlist["trackList"].as_array().unwrap().iter();
            let titles: Vec<_> = tracks
                .map(|track| track["title"].as_str().unwrap())
                .collect();
            format!(
                "{}[{}]",
                playlist["name"].as_str().unwrap(),
                titles.join(" ")
            )
        });
        playlists.collect::<Vec<_>>().join(" ")
    }

    #[tokio::test]
    async fn playlists_are_edited_and_kept() {
        let dir = tempfile::tempdir().unwrap();
        let music = dir.path().join("music");
        std::fs::create_dir_all(music.join("album")).unwrap();
        for name in ["10.wav", "2.wav"] {
            write_wav(&music.join("album").join(name));
        }
        write_wav(&music.join("1.wav"));

        let db = open(dir.path()).await;
        db.set_library(vec![string(&music)], Progress::none())
            .await
            .unwrap();
        db.create_playlist("z", "Z").await.unwrap();
        db.create_playlist("a", "A").await.unwrap();
        assert!(db.create_playlist("b", "A").await.is_err());
        assert!(db.rename_playlist("a", "Z").await.is_err());
        assert_eq!(outline(&db).await, "Z[] A[]");

        // 이미 들어 있는 곡은 자리를 지키고, 폴더의 나머지 곡만 트리 순서대로 들어간다.
        let album = music.join("album");
        let ten = string(&album.join("10.wav"));
        db.add_to_playlist("z", &ten).await.unwrap();
        db.add_to_playlist("a", &ten).await.unwrap();
        let tracks = db.add_to_playlist("z", &string(&music)).await.unwrap();
        assert_eq!(tracks.len(), 3);
        assert_eq!(outline(&db).await, "Z[10.wav 2.wav 1.wav] A[10.wav]");
        assert!(db.add_to_playlist("unknown", &ten).await.is_err());

        let two = string(&album.join("2.wav"));
        assert_eq!(db.remove_from_playlist("z", &two).await.unwrap().len(), 2);
        db.add_to_playlist("z", &two).await.unwrap();
        db.rename_playlist("a", "B").await.unwrap();
        db.close().await;

        let db = open(dir.path()).await;
        assert_eq!(outline(&db).await, "Z[10.wav 1.wav 2.wav] B[10.wav]");
        db.delete_playlist("z").await.unwrap();
        assert_eq!(outline(&db).await, "B[10.wav]");
        let left: i64 = query_scalar("SELECT COUNT(*) FROM playlist_tracks")
            .fetch_one(&db.pool)
            .await
            .unwrap();
        assert_eq!(left, 1);
        db.close().await;
    }

    #[tokio::test]
    async fn playlists_and_their_tracks_are_reordered() {
        let dir = tempfile::tempdir().unwrap();
        let music = dir.path().join("music");
        std::fs::create_dir_all(&music).unwrap();
        for name in ["1.wav", "2.wav", "3.wav"] {
            write_wav(&music.join(name));
        }
        let path = |name: &str| string(&music.join(name));

        let db = open(dir.path()).await;
        db.set_library(vec![string(&music)], Progress::none())
            .await
            .unwrap();
        for name in ["A", "B", "C"] {
            db.create_playlist(name, name).await.unwrap();
        }
        for uid in ["A", "B"] {
            db.add_to_playlist(uid, &string(&music)).await.unwrap();
        }

        for (moved, before, expected) in [
            ("3.wav", Some("1.wav"), "A[3.wav 1.wav 2.wav]"),
            ("3.wav", Some("2.wav"), "A[1.wav 3.wav 2.wav]"),
            ("1.wav", None, "A[3.wav 2.wav 1.wav]"),
            ("2.wav", Some("2.wav"), "A[3.wav 2.wav 1.wav]"),
        ] {
            let before = before.map(path);
            db.move_in_playlist("A", &path(moved), before.as_deref())
                .await
                .unwrap();
            assert_eq!(
                outline(&db).await,
                format!("{expected} B[1.wav 2.wav 3.wav] C[]")
            );
        }
        let one = path("1.wav");
        let unknown = db.move_in_playlist("A", &one, Some("unknown"));
        assert!(unknown.await.is_err());

        db.delete_playlist("B").await.unwrap();
        db.move_playlist("C", Some("A")).await.unwrap();
        db.create_playlist("D", "D").await.unwrap();
        db.move_playlist("A", None).await.unwrap();
        assert_eq!(outline(&db).await, "C[] D[] A[3.wav 2.wav 1.wav]");
        db.close().await;
    }

    /// 마이그레이션 도입 전에 만들어진 DB를 열어도 데이터가 유지되는지 확인한다.
    #[tokio::test]
    async fn database_from_before_migrations_is_upgraded() {
        let dir = tempfile::tempdir().unwrap();
        let options = SqliteConnectOptions::new()
            .filename(dir.path().join("database.db"))
            .create_if_missing(true);
        let old = SqlitePool::connect_with(options).await.unwrap();
        sqlx::raw_sql(include_str!("../migrations/0001_initial.sql"))
            .execute(&old)
            .await
            .unwrap();
        sqlx::raw_sql(
            "INSERT INTO library_paths(path) VALUES ('music');
            INSERT INTO library(path, title, mtime, year) VALUES ('a.mp3', 'A', 5, 0), ('c.mp3', 'C', 5, 2000);
            INSERT INTO playlists(id, name, uid) VALUES ('1', 'Favorites', 'fav'), ('2', 'Empty', 'empty');
            INSERT INTO tracks(playlist_uid, path, title) VALUES ('fav', 'b.mp3', 'B'), ('fav', 'a.mp3', 'A'), ('fav', 'a.mp3', 'A');",
        )
        .execute(&old)
        .await
        .unwrap();
        old.close().await;

        for _ in 0..2 {
            let db = open(dir.path()).await;
            assert_eq!(db.get_library_paths().await.unwrap(), ["music"]);
            // 연도가 없는 곡만 다시 읽도록 수정 시각을 비운다.
            let modified_times = sync::load_modified_times(&db.pool).await.unwrap();
            assert_eq!((modified_times["a.mp3"], modified_times["c.mp3"]), (0, 5));
            let playlists = db.get_playlists().await.unwrap();
            db.close().await;

            let playlists = serde_json::to_value(playlists).unwrap();
            assert_eq!(playlists[0]["uid"], "fav");
            assert_eq!(playlists[1]["name"], "Empty");
            let titles = playlists[0]["trackList"].as_array().unwrap();
            let titles = titles.iter().map(|track| &track["title"]);
            // b.mp3는 라이브러리에 없으므로 파일 이름으로 보인다.
            assert_eq!(titles.collect::<Vec<_>>(), ["A", "b.mp3"]);
        }
    }
}
