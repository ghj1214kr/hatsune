use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::Path;

use anyhow::{Context, Result};
use lofty::config::{ParseOptions, ParsingMode};
use lofty::file::{AudioFile, TaggedFile, TaggedFileExt};
use lofty::probe::Probe;
use lofty::tag::{Accessor, Tag};

const AUDIO_EXTENSIONS: &[&str] = &[
    "wav", "bwf", "raw", "aiff", "flac", "m4a", "pac", "tta", "wv", "ast", "aac", "mp2", "mp3",
    "mp4", "amr", "s3m", "3gp", "act", "au", "dct", "dss", "gsm", "m4p", "mmf", "mpc", "ogg",
    "oga", "opus", "ra", "sln", "vox",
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
    let probe = Probe::open(path)
        .with_context(|| format!("Failed to open {}", path.display()))?
        .options(
            ParseOptions::new()
                .parsing_mode(ParsingMode::Relaxed)
                .read_cover_art(read_cover_art),
        );

    // 손상된 파일 하나 때문에 해석 중 패닉이 나도 나머지 파일은 계속 읽을 수 있어야 한다.
    match catch_unwind(AssertUnwindSafe(|| probe.read())) {
        Ok(Ok(file)) => Ok(Some(file)),
        Ok(Err(e)) => {
            eprintln!("ERROR: Failed to parse {}: {}", path.display(), e);
            Ok(None)
        }
        Err(_) => {
            eprintln!("ERROR: Panicked while parsing {}", path.display());
            Ok(None)
        }
    }
}
