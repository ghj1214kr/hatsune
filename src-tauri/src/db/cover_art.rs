use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};
use std::time::SystemTime;

use anyhow::Result;
use base64::{Engine as _, engine::general_purpose};
use lofty::picture::MimeType;

use super::metadata::{main_tag, read_tagged_file};

const MAX_CACHED_BYTES: usize = 64 * 1024 * 1024;

/// 커버아트를 data URL로 읽어 온다. 최근에 쓴 것부터 일정 용량까지 메모리에 보관한다.
pub(super) struct CoverArtCache {
    entries: Mutex<Entries>,
}

#[derive(Default)]
struct Entries {
    by_path: HashMap<PathBuf, Entry>,
    bytes: usize,
    max_bytes: usize,
    clock: u64,
}

struct Entry {
    stamp: Stamp,
    data_url: String,
    last_used: u64,
}

/// 곡이나 폴더의 커버 파일이 바뀌면 달라지는 값.
#[derive(Clone, PartialEq, Eq)]
struct Stamp {
    track_modified_time: SystemTime,
    folder_cover: Option<(PathBuf, SystemTime)>,
}

impl CoverArtCache {
    pub fn new() -> Self {
        Self {
            entries: Mutex::new(Entries::new(MAX_CACHED_BYTES)),
        }
    }

    /// 커버아트가 없으면 빈 문자열을 반환한다.
    pub fn get(&self, path: &Path) -> Result<String> {
        let stamp = Stamp::read(path)?;
        if let Some(data_url) = self.with_entries(|entries| entries.get(path, &stamp)) {
            return Ok(data_url);
        }

        let data_url = match (embedded_cover(path)?, &stamp.folder_cover) {
            (Some(data_url), _) => data_url,
            (None, Some((cover_path, _))) => folder_cover(cover_path)?,
            (None, None) => String::new(),
        };
        self.with_entries(|entries| entries.insert(path, stamp, data_url.clone()));

        Ok(data_url)
    }

    fn with_entries<T>(&self, f: impl FnOnce(&mut Entries) -> T) -> T {
        f(&mut self.entries.lock().unwrap_or_else(PoisonError::into_inner))
    }
}

impl Entries {
    fn new(max_bytes: usize) -> Self {
        Self {
            max_bytes,
            ..Self::default()
        }
    }

    fn get(&mut self, path: &Path, stamp: &Stamp) -> Option<String> {
        self.clock += 1;
        let entry = self.by_path.get_mut(path)?;
        if entry.stamp != *stamp {
            return None;
        }
        entry.last_used = self.clock;
        Some(entry.data_url.clone())
    }

    fn insert(&mut self, path: &Path, stamp: Stamp, data_url: String) {
        self.remove(path);
        self.clock += 1;
        self.bytes += data_url.len();
        self.by_path.insert(
            path.to_path_buf(),
            Entry {
                stamp,
                data_url,
                last_used: self.clock,
            },
        );

        while self.bytes > self.max_bytes {
            let Some(oldest) = self
                .by_path
                .iter()
                .min_by_key(|(_, entry)| entry.last_used)
                .map(|(path, _)| path.clone())
            else {
                break;
            };
            self.remove(&oldest);
        }
    }

    fn remove(&mut self, path: &Path) {
        if let Some(entry) = self.by_path.remove(path) {
            self.bytes -= entry.data_url.len();
        }
    }
}

impl Stamp {
    fn read(path: &Path) -> Result<Self> {
        let folder_cover = match find_folder_cover(path)? {
            Some(cover_path) => {
                let modified_time = cover_path.metadata()?.modified()?;
                Some((cover_path, modified_time))
            }
            None => None,
        };

        Ok(Self {
            track_modified_time: path.metadata()?.modified()?,
            folder_cover,
        })
    }
}

fn embedded_cover(path: &Path) -> Result<Option<String>> {
    let file = read_tagged_file(path, true)?;
    let picture = file
        .as_ref()
        .and_then(main_tag)
        .and_then(|tag| tag.pictures().first());

    Ok(picture.map(|picture| {
        let mime_type = picture.mime_type().unwrap_or(&MimeType::Jpeg);
        data_url(mime_type.as_str(), picture.data())
    }))
}

fn folder_cover(cover_path: &Path) -> Result<String> {
    let mime_type = mime_guess::from_path(cover_path).first_or_octet_stream();
    Ok(data_url(
        mime_type.essence_str(),
        &std::fs::read(cover_path)?,
    ))
}

/// 곡과 같은 폴더에서 이름이 `cover`인 파일을 찾는다.
fn find_folder_cover(path: &Path) -> Result<Option<PathBuf>> {
    let Some(folder_path) = path.parent() else {
        return Ok(None);
    };

    Ok(std::fs::read_dir(folder_path)?
        .filter_map(|entry| entry.ok())
        .filter(|entry| entry.file_type().is_ok_and(|file_type| file_type.is_file()))
        .map(|entry| entry.path())
        .filter(|path| {
            path.extension().is_some()
                && path
                    .file_stem()
                    .is_some_and(|name| name.eq_ignore_ascii_case("cover"))
        })
        .min_by(|a, b| natord::compare_ignore_case(&a.to_string_lossy(), &b.to_string_lossy())))
}

fn data_url(mime_type: &str, data: &[u8]) -> String {
    format!(
        "data:{};base64,{}",
        mime_type,
        general_purpose::STANDARD.encode(data)
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn least_recently_used_covers_are_dropped_first() {
        let stamp = Stamp {
            track_modified_time: SystemTime::UNIX_EPOCH,
            folder_cover: None,
        };
        let [a, b, c] = ["a", "b", "c"].map(Path::new);
        let mut entries = Entries::new(10);

        entries.insert(a, stamp.clone(), "aaaa".to_string());
        entries.insert(b, stamp.clone(), "bbbb".to_string());
        assert!(entries.get(a, &stamp).is_some());
        entries.insert(c, stamp.clone(), "cccc".to_string());

        assert!(entries.get(a, &stamp).is_some());
        assert!(entries.get(b, &stamp).is_none());
        assert!(entries.get(c, &stamp).is_some());
        assert_eq!(entries.bytes, 8);

        entries.insert(a, stamp.clone(), "a".repeat(11));
        assert_eq!((entries.by_path.len(), entries.bytes), (0, 0));
    }

    #[test]
    fn unparseable_track_still_uses_the_folder_cover() {
        let dir = tempfile::tempdir().unwrap();
        let track = dir.path().join("broken.mp3");
        std::fs::write(&track, b"not audio").unwrap();
        let cache = CoverArtCache::new();
        assert_eq!(cache.get(&track).unwrap(), "");

        std::fs::write(dir.path().join("Cover.PNG"), b"png").unwrap();
        assert_eq!(
            cache.get(&track).unwrap(),
            data_url("image/png", b"png"),
            "a cover added later replaces the cached result"
        );
    }
}
