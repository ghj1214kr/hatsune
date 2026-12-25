// SPDX-License-Identifier: LGPL-3.0-or-later

//! 음악 폴더를 감시하며 곡 정보를 SQLite와 동기화한다.
//!
//! 이 모듈은 Zorian Medwid(misterhat)의 sync-music-db를 TypeScript로 옮긴
//! 포크 sync-music-db-bs3을 다시 Rust로 포팅한 것이다. 원본과 같이 LGPL-3.0-or-later를 따르며,
//! 라이선스 전문은 저장소의 `licenses/sync-music-db/`에 있다.
//!
//! - 원본: <https://github.com/misterhat/sync-music-db>
//! - 포크: <https://github.com/ghj1214kr/sync-music-db-bs3>

use std::cmp::Ordering;
use std::collections::{BTreeSet, HashMap, HashSet};
use std::fs::Metadata as FsMetadata;
use std::path::{MAIN_SEPARATOR, MAIN_SEPARATOR_STR, Path, PathBuf};
use std::sync::{Arc, RwLock};
use std::time::{Duration, SystemTime};

use anyhow::{Context, Result};
use base64::{Engine as _, engine::general_purpose};
use lofty::config::{ParseOptions, ParsingMode};
use lofty::file::{AudioFile, TaggedFileExt};
use lofty::probe::Probe;
use lofty::tag::{Accessor, Tag, TagType};
use notify::event::{EventKind, ModifyKind, RenameMode};
use notify::{ReadDirectoryChangesWatcher, RecursiveMode};
use notify_debouncer_full::{
    DebounceEventResult, DebouncedEvent, Debouncer, FileIdMap, new_debouncer,
};
use serde::Serialize;
use sqlx::{
    Pool, Row, Sqlite, SqlitePool, query,
    sqlite::{SqliteConnectOptions, SqliteJournalMode, SqliteSynchronous},
};
use walkdir::WalkDir;

const AUDIO_EXTENSIONS: &[&str] = &[
    "wav", "bwf", "raw", "aiff", "flac", "m4a", "pac", "tta", "wv", "ast", "aac", "mp2", "mp3",
    "mp4", "amr", "s3m", "3gp", "act", "au", "dct", "dss", "gsm", "m4p", "mmf", "mpc", "ogg",
    "oga", "opus", "ra", "sln", "vox",
];

const UPSERT_LIBRARY_SQL: &str = "INSERT INTO library
    (path, mtime, title, artist, album, year, track, disk, duration, bitrate)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
    ON CONFLICT(path) DO UPDATE SET
        mtime = ?2,
        title = ?3,
        artist = ?4,
        album = ?5,
        year = ?6,
        track = ?7,
        disk = ?8,
        duration = ?9,
        bitrate = ?10";

type WatchDebouncer = Debouncer<ReadDirectoryChangesWatcher, FileIdMap>;
type DebouncedEventReceiver = tokio::sync::mpsc::UnboundedReceiver<DebounceEventResult>;
pub type ProgressCallback = Arc<dyn Fn(LibraryScanProgress) + Send + Sync + 'static>;
pub type LibraryChangedCallback = Arc<dyn Fn() + Send + Sync + 'static>;

#[derive(Serialize, Clone)]
pub struct LibraryScanProgress {
    phase: String,
    current: u64,
    total: Option<u64>,
    message: String,
    path: Option<String>,
}

impl LibraryScanProgress {
    fn new(
        phase: impl Into<String>,
        current: u64,
        total: Option<u64>,
        message: impl Into<String>,
        path: Option<String>,
    ) -> Self {
        Self {
            phase: phase.into(),
            current,
            total,
            message: message.into(),
            path,
        }
    }
}

#[derive(Serialize, Clone)]
pub struct LibraryTree {
    text: String,
    path: String,
    meta: String,
    children: Vec<LibraryTree>,
}

#[derive(Clone)]
struct Metadata {
    title: String,
    artist: String,
    album: String,
    year: u16,
    track_number: u32,
    disk: u32,
    duration: u32,
    bitrate: u32,
}

struct LibraryEntry {
    path: String,
    modified_time: i64,
    metadata: Metadata,
}

#[derive(Clone)]
struct LibraryRow {
    path: String,
    title: String,
    artist: String,
    album: String,
}

struct LibraryTreeNode {
    text: String,
    path: String,
    meta: String,
    children: Vec<LibraryTreeNode>,
    child_index_by_text: HashMap<String, usize>,
}

impl LibraryTreeNode {
    fn root() -> Self {
        Self {
            text: String::new(),
            path: String::new(),
            meta: String::new(),
            children: Vec::new(),
            child_index_by_text: HashMap::new(),
        }
    }

    fn new(text: String, path: String, meta: String) -> Self {
        Self {
            text,
            path,
            meta,
            children: Vec::new(),
            child_index_by_text: HashMap::new(),
        }
    }

    fn into_library_tree(self) -> LibraryTree {
        LibraryTree {
            text: self.text,
            path: self.path,
            meta: self.meta,
            children: self
                .children
                .into_iter()
                .map(LibraryTreeNode::into_library_tree)
                .collect(),
        }
    }
}

#[derive(Serialize, Clone)]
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

#[derive(Serialize)]
pub struct Playlist {
    name: String,
    uid: String,
    #[serde(rename = "trackList")]
    tracks: Vec<Track>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct CoverArtCacheStamp {
    track_modified_time: SystemTime,
    folder_cover: Option<(PathBuf, SystemTime)>,
}

#[derive(Debug, Clone)]
struct CoverArtCacheEntry {
    stamp: CoverArtCacheStamp,
    data_url: String,
}

/// 파일 시스템 이벤트 묶음에서 추려낸 라이브러리 변경 사항.
/// Windows의 notify는 파일/폴더를 구분하지 않으므로 경로만 모아두고 반영 시점에 판별한다.
#[derive(Debug, Default, PartialEq, Eq)]
struct LibraryChanges {
    removed: BTreeSet<PathBuf>,
    changed: BTreeSet<PathBuf>,
}

impl LibraryChanges {
    fn from_events(events: &[DebouncedEvent]) -> Self {
        let mut changes = Self::default();

        for event in events {
            match &event.kind {
                EventKind::Modify(ModifyKind::Name(RenameMode::Both)) => {
                    if let [from, to] = event.paths.as_slice() {
                        changes.removed.insert(from.clone());
                        changes.changed.insert(to.clone());
                    }
                }
                EventKind::Remove(_) | EventKind::Modify(ModifyKind::Name(RenameMode::From)) => {
                    changes.removed.extend(event.paths.iter().cloned());
                }
                EventKind::Create(_) | EventKind::Modify(ModifyKind::Name(_)) => {
                    changes.changed.extend(event.paths.iter().cloned());
                }
                // 하위 항목이 바뀔 때마다 상위 폴더에도 Modify가 발생하므로 오디오 파일만 다룬다.
                EventKind::Modify(_) => {
                    changes.changed.extend(
                        event
                            .paths
                            .iter()
                            .filter(|path| Db::has_audio_extension(path))
                            .cloned(),
                    );
                }
                _ => {}
            }
        }

        changes
    }

    fn is_empty(&self) -> bool {
        self.removed.is_empty() && self.changed.is_empty()
    }
}

#[derive(Debug)]
pub struct Db {
    db_pool: Pool<Sqlite>,
    debouncer: Arc<RwLock<WatchDebouncer>>,
    library_paths: HashSet<String>,
    cover_art_cache: RwLock<HashMap<String, CoverArtCacheEntry>>,
}

impl Db {
    pub async fn new(
        database_path: PathBuf,
        on_library_changed: LibraryChangedCallback,
    ) -> Result<Self> {
        Self::prepare_database_path(&database_path)?;

        let db_pool = SqlitePool::connect_with(
            SqliteConnectOptions::new()
                .filename(&database_path)
                .create_if_missing(true)
                .foreign_keys(true)
                .journal_mode(SqliteJournalMode::Wal)
                .synchronous(SqliteSynchronous::Normal)
                .busy_timeout(Duration::from_secs(5)),
        )
        .await?;

        sqlx::migrate!()
            .run(&db_pool)
            .await
            .context("Failed to migrate database")?;

        let library_paths = Self::load_library_paths(&db_pool).await?;
        let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
        let debouncer = Arc::new(RwLock::new(new_debouncer(
            Duration::from_secs(3),
            None,
            move |events| {
                if tx.send(events).is_err() {
                    eprintln!("ERROR: File system event receiver has stopped");
                }
            },
        )?));

        Self::watch_library_paths(&debouncer, &library_paths);

        let db_pool_clone = db_pool.clone();
        tokio::spawn(async move {
            Self::read_event(db_pool_clone, rx, on_library_changed).await;
        });

        Ok(Self {
            db_pool,
            debouncer,
            library_paths: library_paths.into_iter().collect(),
            cover_art_cache: RwLock::new(HashMap::new()),
        })
    }

    fn prepare_database_path(database_path: &Path) -> Result<()> {
        if let Some(parent) = database_path.parent() {
            std::fs::create_dir_all(parent)?;
        }

        Ok(())
    }

    async fn load_library_paths(db_pool: &Pool<Sqlite>) -> Result<Vec<String>> {
        Ok(query("SELECT path FROM library_paths ORDER BY path ASC")
            .fetch_all(db_pool)
            .await?
            .into_iter()
            .map(|row| row.get(0))
            .collect())
    }

    fn watch_library_paths(debouncer: &Arc<RwLock<WatchDebouncer>>, library_paths: &[String]) {
        let mut debouncer = debouncer
            .write()
            .expect("ERROR: Failed to get debouncer lock");

        for folder_path in library_paths {
            if let Err(e) = debouncer.watch(Path::new(folder_path), RecursiveMode::Recursive) {
                eprintln!("ERROR: Failed to watch path {}: {}", folder_path, e);
            }
        }
    }

    async fn read_event(
        db_pool: Pool<Sqlite>,
        mut rx: DebouncedEventReceiver,
        on_library_changed: LibraryChangedCallback,
    ) {
        while let Some(result) = rx.recv().await {
            let events = match result {
                Ok(events) => events,
                Err(errors) => {
                    for error in errors {
                        eprintln!("ERROR: File system event error: {}", error);
                    }
                    continue;
                }
            };

            let changes = LibraryChanges::from_events(&events);
            if changes.is_empty() {
                continue;
            }

            let updated = match Self::apply_library_changes(&db_pool, changes).await {
                Ok(updated) => updated,
                Err(e) => {
                    eprintln!("ERROR: Failed to apply file system changes: {}", e);
                    // 일부만 반영되었을 수 있으므로 화면은 다시 읽게 한다.
                    true
                }
            };

            if updated {
                on_library_changed();
            }
        }
    }

    /// 삭제를 먼저 반영한 뒤 추가/변경된 경로를 다시 읽는다. DB가 바뀌었으면 true를 반환한다.
    async fn apply_library_changes(
        db_pool: &Pool<Sqlite>,
        changes: LibraryChanges,
    ) -> Result<bool> {
        let mut updated = Self::delete_library_paths(db_pool, &changes.removed).await?;

        let library_paths = Self::load_library_paths(db_pool).await?;
        let changed_paths = changes
            .changed
            .iter()
            .filter(|path| library_paths.iter().any(|root| path.starts_with(root)))
            .filter(|path| path.exists())
            .filter_map(|path| path.to_str().map(str::to_string))
            .collect::<Vec<_>>();

        // 폴더가 통째로 옮겨지면 하위 파일의 이벤트는 오지 않으므로 폴더는 직접 탐색한다.
        let modified_time_map = Self::collect_modified_time_map(changed_paths, None).await?;
        if !modified_time_map.is_empty() {
            Self::upsert_library_entries(db_pool, &modified_time_map, None).await?;
            updated = true;
        }

        Ok(updated)
    }

    fn has_audio_extension(file_path: &Path) -> bool {
        file_path
            .extension()
            .and_then(|extension| extension.to_str())
            .map(|extension| {
                AUDIO_EXTENSIONS
                    .iter()
                    .any(|audio_extension| extension.eq_ignore_ascii_case(audio_extension))
            })
            .unwrap_or(false)
    }

    fn get_metadata(file_path: &Path) -> Result<Metadata> {
        let tagged_file = Probe::open(file_path)?
            .options(Self::metadata_parse_options())
            .read()?;
        let empty_tag = Tag::new(TagType::Id3v2);
        let tag = tagged_file
            .primary_tag()
            .or_else(|| tagged_file.first_tag())
            .unwrap_or(&empty_tag);
        let properties = tagged_file.properties();

        Ok(Metadata {
            title: tag.title().as_deref().unwrap_or("").to_string(),
            artist: tag.artist().as_deref().unwrap_or("").to_string(),
            album: tag.album().as_deref().unwrap_or("").to_string(),
            year: tag.date().map(|date| date.year).unwrap_or_default(),
            track_number: tag.track().unwrap_or(0),
            disk: tag.disk().unwrap_or(0),
            duration: properties
                .duration()
                .as_secs()
                .saturating_add(u64::from(properties.duration().subsec_nanos() > 0))
                as u32,
            bitrate: properties.audio_bitrate().unwrap_or(0),
        })
    }

    fn metadata_parse_options() -> ParseOptions {
        ParseOptions::new()
            .parsing_mode(ParsingMode::Relaxed)
            .read_cover_art(false)
    }

    fn cover_art_parse_options() -> ParseOptions {
        ParseOptions::new().parsing_mode(ParsingMode::Relaxed)
    }

    fn sort_tree(node: &mut [LibraryTree]) {
        node.sort_by(
            |a, b| match (a.children.is_empty(), b.children.is_empty()) {
                (true, false) => Ordering::Greater,
                (false, true) => Ordering::Less,
                _ => natord::compare_ignore_case(&a.text, &b.text),
            },
        );

        for child in node {
            if !child.children.is_empty() {
                Self::sort_tree(&mut child.children);
            }
        }
    }

    pub async fn build_library_tree(&self) -> Result<Vec<LibraryTree>> {
        let library = query(
            "SELECT path, COALESCE(title, ''), COALESCE(artist, ''), COALESCE(album, '')
            FROM library
            ORDER BY path ASC",
        )
        .fetch_all(&self.db_pool)
        .await?
        .into_iter()
        .map(|row| LibraryRow {
            path: row.get(0),
            title: row.get(1),
            artist: row.get(2),
            album: row.get(3),
        })
        .collect::<Vec<_>>();

        if library.is_empty() {
            return Ok(Vec::new());
        }

        let library_paths = Self::load_library_paths(&self.db_pool).await?;
        let mut result = Vec::new();

        for library_path in Self::top_level_paths(&library_paths) {
            let tracks = library
                .iter()
                .filter(|track| Path::new(&track.path).starts_with(library_path));

            if let Some(mut tree) = Self::build_tree_for_tracks(tracks) {
                Self::collapse_single_child_root(&mut tree);
                Self::sort_tree(&mut tree.children);
                result.extend(tree.children);
            }
        }

        Ok(result)
    }

    /// 다른 라이브러리 폴더 안에 있는 폴더를 제외한다. 겹치는 폴더를 각각 트리로 만들면
    /// 같은 경로의 항목이 중복되어 화면을 그릴 수 없다.
    fn top_level_paths(library_paths: &[String]) -> Vec<&String> {
        library_paths
            .iter()
            .filter(|path| {
                !library_paths
                    .iter()
                    .any(|other| other != *path && Path::new(path).starts_with(other))
            })
            .collect()
    }

    fn build_tree_for_tracks<'a, I>(tracks: I) -> Option<LibraryTree>
    where
        I: IntoIterator<Item = &'a LibraryRow>,
    {
        let mut root = LibraryTreeNode::root();
        let mut has_tracks = false;

        for track in tracks {
            has_tracks = true;
            Self::insert_track_into_tree(&mut root, track);
        }

        has_tracks.then(|| root.into_library_tree())
    }

    fn insert_track_into_tree(root: &mut LibraryTreeNode, track: &LibraryRow) {
        let mut current = root;

        let mut path_parts = Path::new(&track.path).iter().peekable();
        while let Some(path_part) = path_parts.next() {
            if path_part == MAIN_SEPARATOR_STR {
                continue;
            }

            let path_part = path_part.to_str().unwrap_or_default().to_string();
            let child_path = if current.path.is_empty() {
                path_part.clone()
            } else {
                format!("{}{}{}", current.path, MAIN_SEPARATOR, path_part)
            };
            let child_index = if let Some(child_index) = current.child_index_by_text.get(&path_part)
            {
                *child_index
            } else {
                let child_index = current.children.len();
                // 폴더에 곡 정보를 넣으면 그 곡을 검색할 때 폴더 전체가 결과에 포함된다.
                let meta = if path_parts.peek().is_some() {
                    path_part.clone()
                } else {
                    format!(
                        "{},{},{},{}",
                        track.title, track.artist, track.album, path_part
                    )
                };
                current
                    .child_index_by_text
                    .insert(path_part.clone(), child_index);
                current
                    .children
                    .push(LibraryTreeNode::new(path_part.clone(), child_path, meta));
                child_index
            };

            current = &mut current.children[child_index];
        }
    }

    fn collapse_single_child_root(tree: &mut LibraryTree) {
        while tree.children.len() == 1 && tree.children[0].children.len() == 1 {
            *tree = tree.children[0].clone();
        }
    }

    fn emit_progress(progress: Option<&ProgressCallback>, payload: LibraryScanProgress) {
        if let Some(progress) = progress {
            progress(payload);
        }
    }

    fn modified_time_from_metadata(metadata: &FsMetadata) -> Result<i64> {
        let seconds = metadata
            .modified()?
            .duration_since(std::time::UNIX_EPOCH)?
            .as_secs();

        i64::try_from(seconds).context("File modification time is too large")
    }

    async fn collect_modified_time_map(
        folder_paths: Vec<String>,
        progress: Option<ProgressCallback>,
    ) -> Result<HashMap<String, i64>> {
        tokio::task::spawn_blocking(move || {
            Self::collect_modified_time_map_sync(&folder_paths, progress.as_ref())
        })
        .await?
    }

    fn collect_modified_time_map_sync(
        folder_paths: &[String],
        progress: Option<&ProgressCallback>,
    ) -> Result<HashMap<String, i64>> {
        let mut modified_time_map = HashMap::new();
        Self::emit_progress(
            progress,
            LibraryScanProgress::new("scanning", 0, None, "라이브러리 파일을 찾는 중...", None),
        );

        for folder_path in folder_paths {
            for entry in WalkDir::new(folder_path) {
                let entry = match entry {
                    Ok(entry) => entry,
                    Err(error) => {
                        eprintln!("ERROR: Failed to scan {}: {}", folder_path, error);
                        continue;
                    }
                };
                let file_path = entry.path();

                if !entry.file_type().is_file() || !Self::has_audio_extension(file_path) {
                    continue;
                }

                let Some(file_path) = file_path.to_str() else {
                    continue;
                };

                let modified_time = match entry
                    .metadata()
                    .context("Failed to read file metadata")
                    .and_then(|metadata| Self::modified_time_from_metadata(&metadata))
                {
                    Ok(modified_time) => modified_time,
                    Err(error) => {
                        eprintln!("ERROR: Failed to inspect {}: {}", file_path, error);
                        continue;
                    }
                };

                modified_time_map.insert(file_path.to_string(), modified_time);

                let current = modified_time_map.len() as u64;
                if current == 1 || current.is_multiple_of(100) {
                    Self::emit_progress(
                        progress,
                        LibraryScanProgress::new(
                            "scanning",
                            current,
                            None,
                            format!("오디오 파일 {}개를 찾았습니다.", current),
                            Some(file_path.to_string()),
                        ),
                    );
                }
            }
        }

        Self::emit_progress(
            progress,
            LibraryScanProgress::new(
                "scanning",
                modified_time_map.len() as u64,
                Some(modified_time_map.len() as u64),
                format!("오디오 파일 {}개를 찾았습니다.", modified_time_map.len()),
                None,
            ),
        );

        Ok(modified_time_map)
    }

    async fn upsert_library_entries(
        db_pool: &Pool<Sqlite>,
        modified_time_map: &HashMap<String, i64>,
        progress: Option<ProgressCallback>,
    ) -> Result<()> {
        if modified_time_map.is_empty() {
            Self::emit_progress(
                progress.as_ref(),
                LibraryScanProgress::new("metadata", 0, Some(0), "변경된 파일이 없습니다.", None),
            );
            return Ok(());
        }

        let entries = Self::load_library_entries(modified_time_map, progress.clone()).await?;
        let mut transaction = db_pool.begin().await?;
        let total = entries.len() as u64;

        for (index, entry) in entries.into_iter().enumerate() {
            query(UPSERT_LIBRARY_SQL)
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
                .with_context(|| format!("Failed to upsert library entry {}", entry.path))?;

            let current = index as u64 + 1;
            if current == total || current == 1 || current.is_multiple_of(50) {
                Self::emit_progress(
                    progress.as_ref(),
                    LibraryScanProgress::new(
                        "database",
                        current,
                        Some(total),
                        format!("라이브러리 DB 반영 중... {}/{}", current, total),
                        Some(entry.path),
                    ),
                );
            }
        }

        transaction.commit().await?;
        Ok(())
    }

    async fn load_library_entries(
        modified_time_map: &HashMap<String, i64>,
        progress: Option<ProgressCallback>,
    ) -> Result<Vec<LibraryEntry>> {
        let mut files = modified_time_map
            .iter()
            .map(|(path, modified_time)| (path.clone(), *modified_time))
            .collect::<Vec<_>>();
        files.sort_unstable_by(|a, b| a.0.cmp(&b.0));

        tokio::task::spawn_blocking(move || {
            let mut entries = Vec::with_capacity(files.len());
            let total = files.len() as u64;

            Self::emit_progress(
                progress.as_ref(),
                LibraryScanProgress::new(
                    "metadata",
                    0,
                    Some(total),
                    format!("변경된 파일 {}개의 메타데이터를 읽는 중...", total),
                    None,
                ),
            );

            for (index, (path, modified_time)) in files.into_iter().enumerate() {
                let current = index as u64 + 1;
                let metadata = match Self::get_metadata(Path::new(&path)) {
                    Ok(metadata) => metadata,
                    Err(e) => {
                        eprintln!("ERROR: Failed to get metadata for {}: {}", path, e);
                        if current == total || current == 1 || current.is_multiple_of(25) {
                            Self::emit_progress(
                                progress.as_ref(),
                                LibraryScanProgress::new(
                                    "metadata",
                                    current,
                                    Some(total),
                                    format!("메타데이터 읽는 중... {}/{}", current, total),
                                    Some(path),
                                ),
                            );
                        }
                        continue;
                    }
                };

                entries.push(LibraryEntry {
                    path,
                    modified_time,
                    metadata,
                });

                if current == total || current == 1 || current.is_multiple_of(25) {
                    Self::emit_progress(
                        progress.as_ref(),
                        LibraryScanProgress::new(
                            "metadata",
                            current,
                            Some(total),
                            format!("메타데이터 읽는 중... {}/{}", current, total),
                            entries.last().map(|entry| entry.path.clone()),
                        ),
                    );
                }
            }

            Ok(entries)
        })
        .await?
    }

    /// 각 경로와 그 하위 항목을 모두 삭제하고, 실제로 삭제된 항목이 있는지 반환한다.
    async fn delete_library_paths(
        db_pool: &Pool<Sqlite>,
        paths: &BTreeSet<PathBuf>,
    ) -> Result<bool> {
        if paths.is_empty() {
            return Ok(false);
        }

        let mut transaction = db_pool.begin().await?;
        let mut deleted = 0;

        for path in paths.iter().filter_map(|path| path.to_str()) {
            deleted += query("DELETE FROM library WHERE path = ?1 OR path LIKE ?2 ESCAPE '!'")
                .bind(path)
                .bind(Self::descendant_like_pattern(path))
                .execute(&mut *transaction)
                .await
                .with_context(|| format!("Failed to delete library path {}", path))?
                .rows_affected();
        }

        transaction.commit().await?;
        Ok(deleted > 0)
    }

    fn descendant_like_pattern(path: &str) -> String {
        let mut path = path.to_string();
        if !path.ends_with(MAIN_SEPARATOR) {
            path.push(MAIN_SEPARATOR);
        }

        let escaped = path
            .replace('!', "!!")
            .replace('%', "!%")
            .replace('_', "!_");
        format!("{}%", escaped)
    }

    /// 디스크와 DB를 비교해 달라진 항목만 반영하고, 바뀐 내용이 있는지 반환한다.
    pub async fn refresh_library(&self, progress: Option<ProgressCallback>) -> Result<bool> {
        Self::emit_progress(
            progress.as_ref(),
            LibraryScanProgress::new("started", 0, None, "라이브러리 갱신을 시작합니다.", None),
        );
        let updated = self.sync_library_entries(progress.clone()).await?;
        Self::emit_progress(
            progress.as_ref(),
            LibraryScanProgress::new("completed", 1, Some(1), "라이브러리 갱신 완료", None),
        );
        Ok(updated)
    }

    async fn sync_library_entries(&self, progress: Option<ProgressCallback>) -> Result<bool> {
        // 스캔 도중 파일 감시가 추가한 항목을 삭제 대상으로 오인하지 않도록 DB를 먼저 읽는다.
        let stored_modified_time_map = Self::load_library_modified_time_map(&self.db_pool).await?;

        let library_paths = self.get_library_paths();
        let (available_paths, unavailable_paths) = tokio::task::spawn_blocking(move || {
            library_paths
                .into_iter()
                .partition::<Vec<_>, _>(|path| Path::new(path).is_dir())
        })
        .await?;
        let modified_time_map =
            Self::collect_modified_time_map(available_paths, progress.clone()).await?;

        // 연결이 끊긴 드라이브 등 접근할 수 없는 폴더의 항목은 삭제하지 않고 남겨둔다.
        let mut stale_paths = stored_modified_time_map
            .keys()
            .filter(|path| !modified_time_map.contains_key(*path))
            .filter(|path| {
                !unavailable_paths
                    .iter()
                    .any(|root| Path::new(path).starts_with(root))
            })
            .cloned()
            .collect::<Vec<_>>();
        stale_paths.sort_unstable();
        let changed_modified_time_map = modified_time_map
            .iter()
            .filter(|(path, modified_time)| {
                stored_modified_time_map.get(*path) != Some(*modified_time)
            })
            .map(|(path, modified_time)| (path.clone(), *modified_time))
            .collect::<HashMap<_, _>>();

        Self::delete_library_files(&self.db_pool, &stale_paths, progress.clone()).await?;
        Self::upsert_library_entries(&self.db_pool, &changed_modified_time_map, progress.clone())
            .await?;
        Ok(!stale_paths.is_empty() || !changed_modified_time_map.is_empty())
    }

    async fn load_library_modified_time_map(
        db_pool: &Pool<Sqlite>,
    ) -> Result<HashMap<String, i64>> {
        Ok(query("SELECT path, COALESCE(mtime, 0) FROM library")
            .fetch_all(db_pool)
            .await?
            .into_iter()
            .map(|row| (row.get(0), row.get(1)))
            .collect())
    }

    async fn delete_library_files(
        db_pool: &Pool<Sqlite>,
        paths: &[String],
        progress: Option<ProgressCallback>,
    ) -> Result<()> {
        if paths.is_empty() {
            return Ok(());
        }

        let mut transaction = db_pool.begin().await?;
        let total = paths.len() as u64;

        for (index, path) in paths.iter().enumerate() {
            query("DELETE FROM library WHERE path = ?1")
                .bind(path)
                .execute(&mut *transaction)
                .await
                .with_context(|| format!("Failed to delete library entry {}", path))?;

            let current = index as u64 + 1;
            if current == total || current == 1 || current.is_multiple_of(50) {
                Self::emit_progress(
                    progress.as_ref(),
                    LibraryScanProgress::new(
                        "database",
                        current,
                        Some(total),
                        format!("삭제된 파일 정리 중... {}/{}", current, total),
                        Some(path.clone()),
                    ),
                );
            }
        }

        transaction.commit().await?;
        Ok(())
    }

    pub async fn close(&self) -> Result<()> {
        self.db_pool.close().await;
        Ok(())
    }

    pub async fn set_library(
        &mut self,
        folder_paths: Vec<String>,
        progress: Option<ProgressCallback>,
    ) -> Result<()> {
        Self::emit_progress(
            progress.as_ref(),
            LibraryScanProgress::new("started", 0, None, "라이브러리 변경을 적용합니다.", None),
        );
        let new_library_paths = folder_paths.into_iter().collect::<HashSet<_>>();
        let mut added_library_paths = new_library_paths
            .difference(&self.library_paths)
            .cloned()
            .collect::<Vec<_>>();
        let mut removed_library_paths = self
            .library_paths
            .difference(&new_library_paths)
            .cloned()
            .collect::<Vec<_>>();
        added_library_paths.sort();
        removed_library_paths.sort();

        if added_library_paths.is_empty() && removed_library_paths.is_empty() {
            Self::emit_progress(
                progress.as_ref(),
                LibraryScanProgress::new("completed", 1, Some(1), "변경된 내용이 없습니다.", None),
            );
            return Ok(());
        }

        self.persist_library_paths(&added_library_paths, &removed_library_paths)
            .await?;
        self.update_watched_paths(&added_library_paths, &removed_library_paths);
        self.library_paths = new_library_paths;
        self.sync_library_entries(progress.clone()).await?;
        Self::emit_progress(
            progress.as_ref(),
            LibraryScanProgress::new("completed", 1, Some(1), "라이브러리 갱신 완료", None),
        );
        Ok(())
    }

    fn update_watched_paths(&self, added_paths: &[String], removed_paths: &[String]) {
        let mut debouncer = self
            .debouncer
            .write()
            .expect("ERROR: Failed to get debouncer lock");

        for folder_path in removed_paths {
            if let Err(e) = debouncer.unwatch(Path::new(folder_path)) {
                eprintln!("ERROR: Failed to unwatch path {}: {}", folder_path, e);
            }
        }

        for folder_path in added_paths {
            if let Err(e) = debouncer.watch(Path::new(folder_path), RecursiveMode::Recursive) {
                eprintln!("ERROR: Failed to watch path {}: {}", folder_path, e);
            }
        }
    }

    async fn persist_library_paths(
        &self,
        added_paths: &[String],
        removed_paths: &[String],
    ) -> Result<()> {
        let mut transaction = self.db_pool.begin().await?;

        for folder_path in removed_paths {
            query("DELETE FROM library_paths WHERE path = ?1")
                .bind(folder_path)
                .execute(&mut *transaction)
                .await
                .with_context(|| format!("Failed to delete library path {}", folder_path))?;
        }

        for folder_path in added_paths {
            query("INSERT INTO library_paths (path) VALUES (?1)")
                .bind(folder_path)
                .execute(&mut *transaction)
                .await
                .with_context(|| format!("Failed to insert library path {}", folder_path))?;
        }

        transaction.commit().await?;
        Ok(())
    }

    pub async fn get_selected_library(&self, path: String) -> Result<Vec<Track>> {
        Ok(query(
            "SELECT path, COALESCE(mtime, 0), COALESCE(title, ''), COALESCE(artist, ''),
                COALESCE(album, ''), COALESCE(year, 0), COALESCE(track, 0), COALESCE(disk, 0),
                COALESCE(duration, 0), COALESCE(bitrate, 0)
            FROM library
            WHERE path = ?1 OR path LIKE ?2 ESCAPE '!'
            ORDER BY path ASC",
        )
        .bind(&path)
        .bind(Self::descendant_like_pattern(&path))
        .fetch_all(&self.db_pool)
        .await?
        .into_iter()
        .map(|row| Self::track_from_row(row, "library"))
        .collect())
    }

    pub fn get_library_paths(&self) -> Vec<String> {
        let mut library_paths = self.library_paths.iter().cloned().collect::<Vec<_>>();
        library_paths.sort();
        library_paths
    }

    pub fn get_cover_art(&self, path_string: String) -> Result<String> {
        let path = Path::new(&path_string);
        let stamp = Self::cover_art_cache_stamp(path)?;

        if let Some(data_url) = self
            .cover_art_cache
            .read()
            .expect("ERROR: Failed to get cover art cache lock")
            .get(&path_string)
            .filter(|cached| cached.stamp == stamp)
            .map(|cached| cached.data_url.clone())
        {
            return Ok(data_url);
        }

        let tagged_file = Probe::open(path)?
            .options(Self::cover_art_parse_options())
            .read()?;
        let empty_tag = Tag::new(TagType::Id3v2);
        let tag = tagged_file
            .primary_tag()
            .or_else(|| tagged_file.first_tag())
            .unwrap_or(&empty_tag);

        let data_url = if let Some(picture) = tag.pictures().first() {
            let cover_art_type = picture
                .mime_type()
                .unwrap_or(&lofty::picture::MimeType::Jpeg);
            Self::data_url(cover_art_type.to_string(), picture.data())
        } else {
            Self::get_folder_cover_art(path)?
        };

        self.cover_art_cache
            .write()
            .expect("ERROR: Failed to get cover art cache lock")
            .insert(
                path_string,
                CoverArtCacheEntry {
                    stamp,
                    data_url: data_url.clone(),
                },
            );

        Ok(data_url)
    }

    fn cover_art_cache_stamp(path: &Path) -> Result<CoverArtCacheStamp> {
        let track_modified_time = path.metadata()?.modified()?;
        let folder_cover = Self::find_folder_cover_path(path)?
            .map(|path| {
                let modified_time = path.metadata()?.modified()?;
                Ok::<_, std::io::Error>((path, modified_time))
            })
            .transpose()?;

        Ok(CoverArtCacheStamp {
            track_modified_time,
            folder_cover,
        })
    }

    fn get_folder_cover_art(path: &Path) -> Result<String> {
        let Some(cover_art_path) = Self::find_folder_cover_path(path)? else {
            return Ok(String::new());
        };

        let cover_art_data = std::fs::read(&cover_art_path)?;
        let cover_art_type = mime_guess::from_path(cover_art_path)
            .first_or_octet_stream()
            .to_string();

        Ok(Self::data_url(cover_art_type, &cover_art_data))
    }

    fn find_folder_cover_path(path: &Path) -> Result<Option<PathBuf>> {
        let Some(folder_path) = path.parent() else {
            return Ok(None);
        };

        let mut cover_art_files = std::fs::read_dir(folder_path)?
            .filter_map(|entry| entry.ok())
            .filter_map(|entry| {
                let file_type = entry.file_type().ok()?;
                let path = entry.path();
                let is_cover = file_type.is_file()
                    && path.extension().is_some()
                    && path
                        .file_stem()
                        .and_then(|name| name.to_str())
                        .is_some_and(|name| name.eq_ignore_ascii_case("cover"));
                is_cover.then_some(path)
            })
            .collect::<Vec<_>>();
        cover_art_files.sort_by(|a, b| {
            natord::compare_ignore_case(&a.to_string_lossy(), &b.to_string_lossy())
        });

        Ok(cover_art_files.into_iter().next())
    }

    fn data_url(mime_type: String, data: &[u8]) -> String {
        format!(
            "data:{};base64,{}",
            mime_type,
            general_purpose::STANDARD.encode(data)
        )
    }

    pub async fn get_playlists(&self) -> Result<Vec<Playlist>> {
        let mut playlists =
            query("SELECT name, uid FROM playlists ORDER BY name COLLATE NOCASE, uid")
                .fetch_all(&self.db_pool)
                .await?
                .into_iter()
                .map(|row| Playlist {
                    name: row.get(0),
                    uid: row.get(1),
                    tracks: Vec::new(),
                })
                .collect::<Vec<_>>();
        let playlist_index_by_uid = playlists
            .iter()
            .enumerate()
            .map(|(index, playlist)| (playlist.uid.clone(), index))
            .collect::<HashMap<_, _>>();

        for track in query(
            "SELECT p.playlist_uid, p.path, COALESCE(l.mtime, 0), COALESCE(l.title, ''),
                COALESCE(l.artist, ''), COALESCE(l.album, ''), COALESCE(l.year, 0),
                COALESCE(l.track, 0), COALESCE(l.disk, 0), COALESCE(l.duration, 0),
                COALESCE(l.bitrate, 0)
            FROM playlist_tracks p LEFT JOIN library l ON l.path = p.path
            ORDER BY p.playlist_uid, p.position, p.id",
        )
        .fetch_all(&self.db_pool)
        .await?
        .into_iter()
        .map(|row| Self::track_from_row(row, ""))
        {
            if let Some(index) = playlist_index_by_uid.get(&track.playlist_uid) {
                playlists[*index].tracks.push(track);
            }
        }

        Ok(playlists)
    }

    fn track_from_row(row: sqlx::sqlite::SqliteRow, fallback_playlist_uid: &str) -> Track {
        let mut offset = 0;
        let playlist_uid = if fallback_playlist_uid.is_empty() {
            offset = 1;
            row.get(0)
        } else {
            fallback_playlist_uid.to_string()
        };

        Track {
            playlist_uid,
            path: row.get(offset),
            mtime: row.get(offset + 1),
            title: row.get(offset + 2),
            artist: row.get(offset + 3),
            album: row.get(offset + 4),
            year: row.get(offset + 5),
            track_number: row.get(offset + 6),
            disk: row.get(offset + 7),
            duration: row.get(offset + 8),
            bitrate: row.get(offset + 9),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use notify::Event;
    use notify::event::{CreateKind, RemoveKind};
    use std::time::Instant;

    fn event(kind: EventKind, paths: &[&str]) -> DebouncedEvent {
        let event = paths
            .iter()
            .fold(Event::new(kind), |event, path| event.add_path(path.into()));
        DebouncedEvent::new(event, Instant::now())
    }

    fn path_set(paths: &[&str]) -> BTreeSet<PathBuf> {
        paths.iter().map(PathBuf::from).collect()
    }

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

    #[test]
    fn windows_event_kinds_are_collected() {
        let changes = LibraryChanges::from_events(&[
            event(EventKind::Create(CreateKind::Any), &["new.mp3"]),
            event(EventKind::Modify(ModifyKind::Any), &["edited.mp3"]),
            event(EventKind::Modify(ModifyKind::Any), &["parent-folder"]),
            event(EventKind::Remove(RemoveKind::Any), &["deleted.mp3"]),
            event(
                EventKind::Modify(ModifyKind::Name(RenameMode::Both)),
                &["old", "renamed"],
            ),
            event(
                EventKind::Modify(ModifyKind::Name(RenameMode::From)),
                &["moved-out"],
            ),
            event(
                EventKind::Modify(ModifyKind::Name(RenameMode::To)),
                &["moved-in"],
            ),
        ]);

        assert_eq!(
            changes.changed,
            path_set(&["new.mp3", "edited.mp3", "renamed", "moved-in"])
        );
        assert_eq!(
            changes.removed,
            path_set(&["deleted.mp3", "old", "moved-out"])
        );
    }

    /// 실제 파일 감시를 거쳐 추가/삭제/이름 변경/폴더 이동이 DB에 반영되는지 확인한다.
    #[test]
    fn watcher_syncs_file_system_changes() {
        let base = std::env::temp_dir().join(format!("hatsune-watcher-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let music = base.join("music");
        let outside = base.join("outside");
        for folder in [&music.join("before"), &outside.join("album")] {
            std::fs::create_dir_all(folder).unwrap();
        }
        write_wav(&music.join("deleted.wav"));
        write_wav(&music.join("kept.wav"));
        write_wav(&music.join("before").join("a.wav"));
        write_wav(&outside.join("album").join("b.wav"));

        tauri::async_runtime::block_on(async {
            let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
            let mut db = Db::new(
                base.join("database.db"),
                Arc::new(move || {
                    let _ = tx.send(());
                }),
            )
            .await
            .unwrap();
            db.set_library(vec![music.to_str().unwrap().to_string()], None)
                .await
                .unwrap();

            std::fs::remove_file(music.join("deleted.wav")).unwrap();
            std::fs::rename(music.join("before"), music.join("after")).unwrap();
            std::fs::rename(outside.join("album"), music.join("album")).unwrap();
            write_wav(&music.join("created.wav"));

            let expected = [
                music.join("after").join("a.wav"),
                music.join("album").join("b.wav"),
                music.join("created.wav"),
                music.join("kept.wav"),
            ]
            .map(|path| path.to_str().unwrap().to_string())
            .into_iter()
            .collect::<BTreeSet<_>>();

            let deadline = Instant::now() + Duration::from_secs(20);
            let mut stored = BTreeSet::new();
            while stored != expected && Instant::now() < deadline {
                let _ = tokio::time::timeout(Duration::from_secs(1), rx.recv()).await;
                stored = Db::load_library_modified_time_map(&db.db_pool)
                    .await
                    .unwrap()
                    .into_keys()
                    .collect();
            }

            db.close().await.unwrap();
            assert_eq!(stored, expected);
        });

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn audio_extensions_are_case_insensitive() {
        assert!(Db::has_audio_extension(Path::new("track.MP3")));
        assert!(!Db::has_audio_extension(Path::new("cover.jpg")));
        assert!(!Db::has_audio_extension(Path::new("track")));
    }

    #[test]
    fn descendant_pattern_escapes_sql_wildcards() {
        let path = format!("root{}100%_!mix", MAIN_SEPARATOR);

        assert_eq!(
            Db::descendant_like_pattern(&path),
            format!("root{}100!%!_!!mix{}%", MAIN_SEPARATOR, MAIN_SEPARATOR)
        );
    }

    #[test]
    fn descendant_pattern_does_not_duplicate_separator() {
        let path = format!("root{}", MAIN_SEPARATOR);

        assert_eq!(
            Db::descendant_like_pattern(&path),
            format!("root{}%", MAIN_SEPARATOR)
        );
    }

    #[test]
    fn path_membership_uses_components_instead_of_string_prefixes() {
        let root = PathBuf::from("music");
        let child = root.join("album").join("track.mp3");
        let sibling = PathBuf::from("music-other").join("track.mp3");

        assert!(child.starts_with(&root));
        assert!(!sibling.starts_with(&root));
    }

    #[test]
    fn playlist_uses_frontend_track_list_field_name() {
        let playlist = Playlist {
            name: "Favorites".to_string(),
            uid: "favorites".to_string(),
            tracks: Vec::new(),
        };
        let serialized = serde_json::to_value(playlist).unwrap();

        assert!(serialized.get("trackList").is_some());
        assert!(serialized.get("tracks").is_none());
    }

    #[test]
    fn nested_library_paths_are_excluded_from_tree_roots() {
        let root = PathBuf::from("music");
        let paths = [
            root.clone(),
            root.join("album"),
            root.join("album").join("disc"),
            PathBuf::from("music-other"),
        ]
        .map(|path| path.to_str().unwrap().to_string());

        assert_eq!(Db::top_level_paths(&paths), [&paths[0], &paths[3]]);
    }

    #[test]
    fn only_tracks_carry_track_metadata_in_the_tree() {
        let path = PathBuf::from("music").join("album").join("track.mp3");
        let row = LibraryRow {
            path: path.to_str().unwrap().to_string(),
            title: "Title".to_string(),
            artist: "Artist".to_string(),
            album: "Album".to_string(),
        };

        let root = Db::build_tree_for_tracks([&row]).unwrap();
        let music = &root.children[0];
        let album = &music.children[0];
        assert_eq!(music.meta, "music");
        assert_eq!(album.meta, "album");
        assert_eq!(album.children[0].meta, "Title,Artist,Album,track.mp3");
    }

    /// 앱이 꺼져 있는 동안의 변경은 반영하되, 접근할 수 없는 폴더의 항목은 유지한다.
    #[test]
    fn refresh_applies_offline_changes_and_keeps_unavailable_roots() {
        let base = std::env::temp_dir().join(format!("hatsune-refresh-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let music = base.join("music");
        let external = base.join("external");
        std::fs::create_dir_all(&music).unwrap();
        std::fs::create_dir_all(&external).unwrap();
        write_wav(&music.join("deleted.wav"));
        write_wav(&external.join("kept.wav"));

        tauri::async_runtime::block_on(async {
            let open = || Db::new(base.join("database.db"), Arc::new(|| {}));

            let mut db = open().await.unwrap();
            db.set_library(
                [&music, &external]
                    .map(|path| path.to_str().unwrap().to_string())
                    .to_vec(),
                None,
            )
            .await
            .unwrap();
            db.close().await.unwrap();
            drop(db);

            std::fs::remove_file(music.join("deleted.wav")).unwrap();
            write_wav(&music.join("created.wav"));
            std::fs::remove_dir_all(&external).unwrap();

            let db = open().await.unwrap();
            assert!(db.refresh_library(None).await.unwrap());
            assert!(!db.refresh_library(None).await.unwrap());

            let stored = Db::load_library_modified_time_map(&db.db_pool)
                .await
                .unwrap()
                .into_keys()
                .map(PathBuf::from)
                .collect::<BTreeSet<_>>();
            db.close().await.unwrap();
            assert_eq!(
                stored,
                BTreeSet::from([music.join("created.wav"), external.join("kept.wav")])
            );
        });

        let _ = std::fs::remove_dir_all(&base);
    }

    /// 마이그레이션 도입 전에 만들어진 DB를 열어도 데이터가 유지되는지 확인한다.
    #[test]
    fn database_from_before_migrations_is_upgraded() {
        let base = std::env::temp_dir().join(format!("hatsune-migrate-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(&base).unwrap();

        tauri::async_runtime::block_on(async {
            let options = SqliteConnectOptions::new()
                .filename(base.join("database.db"))
                .create_if_missing(true);
            let old = SqlitePool::connect_with(options).await.unwrap();
            sqlx::raw_sql(include_str!("../migrations/0001_initial.sql"))
                .execute(&old)
                .await
                .unwrap();
            sqlx::raw_sql(
                "INSERT INTO library(path, title) VALUES ('a.mp3', 'A');
                INSERT INTO playlists(id, name, uid) VALUES ('1', 'Favorites', 'fav');
                INSERT INTO tracks(playlist_uid, path, title) VALUES ('fav', 'b.mp3', 'B'), ('fav', 'a.mp3', 'A');",
            )
            .execute(&old)
            .await
            .unwrap();
            old.close().await;

            for _ in 0..2 {
                let db = Db::new(base.join("database.db"), Arc::new(|| {}))
                    .await
                    .unwrap();
                let playlists = db.get_playlists().await.unwrap();
                db.close().await.unwrap();

                assert_eq!(playlists[0].uid, "fav");
                let tracks = playlists[0].tracks.iter();
                assert_eq!(
                    tracks
                        .map(|track| (track.path.as_str(), track.title.as_str()))
                        .collect::<Vec<_>>(),
                    [("a.mp3", "A"), ("b.mp3", "")]
                );
            }
        });

        let _ = std::fs::remove_dir_all(&base);
    }
}
