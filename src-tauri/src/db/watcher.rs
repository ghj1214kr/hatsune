use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use anyhow::Result;
use notify::event::{EventKind, ModifyKind};
use notify::{RecommendedWatcher, RecursiveMode};
use notify_debouncer_full::{
    DebounceEventResult, DebouncedEvent, Debouncer, NoCache, new_debouncer_opt,
};
use tokio::sync::mpsc::UnboundedSender;

use super::metadata::has_audio_extension;

const DEBOUNCE_TIMEOUT: Duration = Duration::from_secs(3);

/// 라이브러리 폴더에 변경이 생기면 관련된 경로들을 보낸다.
///
/// 한꺼번에 많이 바뀌면 운영체제가 이벤트를 버릴 수 있으므로, 받는 쪽은 이 경로만 처리하지 말고
/// 라이브러리 전체를 디스크와 비교해야 한다.
pub(super) struct LibraryWatcher {
    // 전체를 비교하므로 이름 변경을 추적할 필요가 없다. 추적용 캐시는 시작할 때 모든 파일을 열어 보느라 느리다.
    debouncer: Mutex<Debouncer<RecommendedWatcher, NoCache>>,
}

impl LibraryWatcher {
    pub fn new(sender: UnboundedSender<HashSet<PathBuf>>) -> Result<Self> {
        let debouncer = new_debouncer_opt(
            DEBOUNCE_TIMEOUT,
            None,
            move |result: DebounceEventResult| {
                if let Some(paths) = changed_paths(result) {
                    // 앱이 종료되는 중이면 받는 쪽이 없을 수 있다.
                    let _ = sender.send(paths);
                }
            },
            NoCache::new(),
            notify::Config::default(),
        )?;

        Ok(Self {
            debouncer: Mutex::new(debouncer),
        })
    }

    pub fn watch(&self, folder_paths: &[String]) {
        let mut debouncer = self.debouncer();
        for folder_path in folder_paths {
            if let Err(e) = debouncer.watch(folder_path, RecursiveMode::Recursive) {
                eprintln!("ERROR: Failed to watch {}: {}", folder_path, e);
            }
        }
    }

    pub fn unwatch(&self, folder_paths: &[String]) {
        let mut debouncer = self.debouncer();
        for folder_path in folder_paths {
            if let Err(e) = debouncer.unwatch(folder_path) {
                eprintln!("ERROR: Failed to unwatch {}: {}", folder_path, e);
            }
        }
    }

    fn debouncer(&self) -> MutexGuard<'_, Debouncer<RecommendedWatcher, NoCache>> {
        self.debouncer
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }
}

/// 라이브러리와 관련된 변경이 없으면 `None`을 반환한다.
fn changed_paths(result: DebounceEventResult) -> Option<HashSet<PathBuf>> {
    match result {
        Ok(events) => {
            let mut events = events.iter().filter(|event| is_relevant(event)).peekable();
            events.peek()?;
            Some(events.flat_map(|event| event.paths.clone()).collect())
        }
        Err(errors) => {
            for error in errors {
                eprintln!("ERROR: File system event error: {}", error);
            }
            // 놓친 변경이 있을 수 있다.
            Some(HashSet::new())
        }
    }
}

fn is_relevant(event: &DebouncedEvent) -> bool {
    let is_audio = |path: &PathBuf| has_audio_extension(path);

    match event.kind {
        EventKind::Access(_) => false,
        // 하위 항목이 바뀔 때마다 상위 폴더에도 Modify가 발생한다.
        EventKind::Modify(ModifyKind::Any | ModifyKind::Data(_) | ModifyKind::Metadata(_)) => {
            event.paths.iter().any(is_audio)
        }
        // 폴더일 수 있으므로 오디오가 아닌 파일임이 확실할 때만 무시한다.
        _ => {
            event.paths.is_empty()
                || event
                    .paths
                    .iter()
                    .any(|path| is_audio(path) || !Path::is_file(path))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use notify::Event;
    use notify::event::{CreateKind, Flag, RemoveKind, RenameMode};
    use std::time::Instant;

    fn relevant(kind: EventKind, path: &Path) -> bool {
        let event = Event::new(kind).add_path(path.to_path_buf());
        changed_paths(Ok(vec![DebouncedEvent::new(event, Instant::now())])).is_some()
    }

    #[test]
    fn only_library_changes_are_reported() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path();
        let cover = folder.join("cover.jpg");
        std::fs::write(&cover, b"").unwrap();
        let track = folder.join("track.mp3");

        let modified = EventKind::Modify(ModifyKind::Any);
        assert!(relevant(modified, &track));
        assert!(!relevant(modified, folder));
        assert!(!relevant(modified, &cover));

        for kind in [
            EventKind::Create(CreateKind::Any),
            EventKind::Remove(RemoveKind::Any),
            EventKind::Modify(ModifyKind::Name(RenameMode::From)),
            EventKind::Modify(ModifyKind::Name(RenameMode::To)),
        ] {
            assert!(relevant(kind, &track), "{kind:?}");
            assert!(relevant(kind, folder), "{kind:?}");
            assert!(!relevant(kind, &cover), "{kind:?}");
        }
    }

    #[test]
    fn lost_events_are_reported() {
        let rescan = Event::new(EventKind::Other).set_flag(Flag::Rescan);
        let events = vec![DebouncedEvent::new(rescan, Instant::now())];
        assert!(changed_paths(Ok(events)).is_some());
        assert!(changed_paths(Err(vec![notify::Error::generic("lost")])).is_some());
        assert!(changed_paths(Ok(Vec::new())).is_none());
    }
}
