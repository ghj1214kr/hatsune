use std::fs::File;
use std::io::BufReader;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::Path;

use anyhow::{Context, Result};
use lofty::config::{ParseOptions, ParsingMode};
use lofty::file::{AudioFile, TaggedFile, TaggedFileExt};
use lofty::probe::Probe;
use lofty::tag::{Accessor, Tag};

/// WebView2가 재생할 수 있는 형식. 형식별 파일을 실제로 재생해 확인했다. 재생하지 못하는 파일이
/// 목록에 나오지 않도록, 확장자를 추가할 때는 먼저 재생되는지 확인한다.
const AUDIO_EXTENSIONS: &[&str] = &[
    "mp3", "m4a", "m4p", "mp4", "3gp", "aac", "flac", "ogg", "oga", "opus", "wav", "bwf",
];

#[derive(Debug, Default, PartialEq, Eq)]
pub(super) struct Metadata {
    pub title: String,
    pub artist: String,
    pub album: String,
    pub year: u16,
    pub track_number: u32,
    pub disk: u32,
    pub duration: u32,
    pub bitrate: u32,
}

pub(super) fn has_audio_extension(path: &Path) -> bool {
    path.extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| {
            AUDIO_EXTENSIONS
                .iter()
                .any(|audio_extension| extension.eq_ignore_ascii_case(audio_extension))
        })
}

/// 파일을 열 수 없을 때만 오류를 반환한다. 열리지만 해석할 수 없는 파일은 빈 정보로 취급해
/// 목록에서 사라지거나 매번 다시 읽히지 않게 한다.
pub(super) fn read_metadata(path: &Path) -> Result<Metadata> {
    let Some(file) = read_tagged_file(path, false)? else {
        return Ok(Metadata::default());
    };
    let properties = file.properties();
    let mut metadata = Metadata {
        duration: properties.duration().as_secs_f64().ceil() as u32,
        bitrate: properties.audio_bitrate().unwrap_or(0),
        ..Metadata::default()
    };

    if let Some(tag) = main_tag(&file) {
        metadata.title = tag.title().unwrap_or_default().into_owned();
        metadata.artist = tag.artist().unwrap_or_default().into_owned();
        metadata.album = tag.album().unwrap_or_default().into_owned();
        metadata.year = tag.date().map(|date| date.year).unwrap_or_default();
        metadata.track_number = tag.track().unwrap_or(0);
        metadata.disk = tag.disk().unwrap_or(0);
    }

    Ok(metadata)
}

pub(super) fn main_tag(file: &TaggedFile) -> Option<&Tag> {
    file.primary_tag().or_else(|| file.first_tag())
}

/// 파일을 열 수 없으면 오류를, 열리지만 해석할 수 없으면 `None`을 반환한다.
pub(super) fn read_tagged_file(path: &Path, read_cover_art: bool) -> Result<Option<TaggedFile>> {
    let open = || {
        let options = ParseOptions::new()
            .parsing_mode(ParsingMode::Relaxed)
            .read_cover_art(read_cover_art);
        anyhow::Ok(
            Probe::open(path)
                .with_context(|| format!("Failed to open {}", path.display()))?
                .options(options),
        )
    };

    let probe = open()?;
    let expected_type = probe.file_type();
    let error = match parse(probe) {
        Ok(file) => return Ok(Some(file)),
        Err(e) => e,
    };
    // 확장자가 .ogg인 Opus처럼 내용이 확장자와 다를 수 있다. 내용으로 짐작한 형식은 틀릴 때가 있어
    // 확장자로 읽지 못한 파일에만 쓴다.
    let probe = open()?
        .guess_file_type()
        .with_context(|| format!("Failed to read {}", path.display()))?;
    if probe.file_type() != expected_type
        && let Ok(file) = parse(probe)
    {
        return Ok(Some(file));
    }
    eprintln!("ERROR: Failed to parse {}: {error}", path.display());
    Ok(None)
}

/// 손상된 파일 하나 때문에 해석 중 패닉이 나도 나머지 파일은 계속 읽을 수 있어야 한다.
fn parse(probe: Probe<BufReader<File>>) -> Result<TaggedFile, String> {
    match catch_unwind(AssertUnwindSafe(|| probe.read())) {
        Ok(result) => result.map_err(|e| e.to_string()),
        Err(_) => Err("panicked".to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 태그가 있는 한 프레임짜리 Ogg Opus.
    fn opus() -> Vec<u8> {
        let mut head = b"OpusHead\x01\x01".to_vec();
        head.extend_from_slice(&0u16.to_le_bytes());
        head.extend_from_slice(&48_000u32.to_le_bytes());
        head.extend_from_slice(&[0, 0, 0]);

        let mut tags = b"OpusTags".to_vec();
        let comments = ["TITLE=Song", "ARTIST=A", "ARTIST=B", "GENRE=Pop"];
        tags.extend_from_slice(&0u32.to_le_bytes());
        tags.extend_from_slice(&(comments.len() as u32).to_le_bytes());
        for comment in comments {
            tags.extend_from_slice(&(comment.len() as u32).to_le_bytes());
            tags.extend_from_slice(comment.as_bytes());
        }

        let pages = [(2, 0u64, head), (0, 0, tags), (4, 96_000, vec![0xfc, 0, 0])];
        let mut ogg = Vec::new();
        for (sequence, (flags, position, data)) in pages.into_iter().enumerate() {
            let mut page = b"OggS\0".to_vec();
            page.push(flags);
            page.extend_from_slice(&position.to_le_bytes());
            page.extend_from_slice(&1u32.to_le_bytes());
            page.extend_from_slice(&(sequence as u32).to_le_bytes());
            page.extend_from_slice(&[0; 4]); // 체크섬
            page.push(1);
            page.push(data.len() as u8);
            page.extend_from_slice(&data);
            let checksum = page.iter().fold(0u32, |crc, byte| {
                (0..8).fold(crc ^ (u32::from(*byte) << 24), |crc, _| {
                    (crc << 1) ^ if crc >> 31 == 1 { 0x04c1_1db7 } else { 0 }
                })
            });
            page[22..26].copy_from_slice(&checksum.to_le_bytes());
            ogg.extend_from_slice(&page);
        }
        ogg
    }

    #[test]
    fn content_that_does_not_match_the_extension_is_read() {
        let dir = tempfile::tempdir().unwrap();
        for name in ["a.opus", "a.ogg", "a.oga"] {
            let path = dir.path().join(name);
            std::fs::write(&path, opus()).unwrap();
            let metadata = read_metadata(&path).unwrap();
            assert_eq!((metadata.title.as_str(), metadata.duration), ("Song", 2));
        }
    }
}
