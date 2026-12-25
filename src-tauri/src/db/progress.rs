use std::sync::Arc;

use serde::Serialize;

#[derive(Serialize, Clone)]
pub struct LibraryScanProgress {
    phase: &'static str,
    current: u64,
    total: Option<u64>,
    message: String,
    path: Option<String>,
}

/// 라이브러리 스캔 진행 상황을 받을 곳. 알릴 필요가 없으면 `Progress::none()`을 쓴다.
#[derive(Clone)]
pub struct Progress(Option<Arc<dyn Fn(LibraryScanProgress) + Send + Sync>>);

impl Progress {
    pub fn new(callback: impl Fn(LibraryScanProgress) + Send + Sync + 'static) -> Self {
        Self(Some(Arc::new(callback)))
    }

    pub fn none() -> Self {
        Self(None)
    }

    pub(super) fn started(&self, message: &str) {
        self.report("started", 0, None, message.to_string(), None);
    }

    pub(super) fn completed(&self, message: &str) {
        self.report("completed", 1, Some(1), message.to_string(), None);
    }

    pub(super) fn report(
        &self,
        phase: &'static str,
        current: usize,
        total: Option<usize>,
        message: String,
        path: Option<&str>,
    ) {
        if let Some(callback) = &self.0 {
            callback(LibraryScanProgress {
                phase,
                current: current as u64,
                total: total.map(|total| total as u64),
                message,
                path: path.map(str::to_string),
            });
        }
    }
}
