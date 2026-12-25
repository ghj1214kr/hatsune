//! Windows의 미디어 컨트롤(SystemMediaTransportControls).
//!
//! WebView2도 미디어 컨트롤을 등록하지만 msedgewebview2.exe의 이름으로 나와 "알 수 없는 앱"이 된다.
//! 그래서 tauri.conf.json의 additionalBrowserArgs에서 HardwareMediaKeyHandling을 꺼 두고 직접 등록한다.

use std::sync::Arc;

use anyhow::{Context, Result};
use base64::{Engine as _, engine::general_purpose};
use serde::{Deserialize, Serialize};
use windows::Foundation::{TimeSpan, TypedEventHandler};
use windows::Media::{
    MediaPlaybackStatus, MediaPlaybackType, PlaybackPositionChangeRequestedEventArgs,
    SystemMediaTransportControls, SystemMediaTransportControlsButton,
    SystemMediaTransportControlsButtonPressedEventArgs,
    SystemMediaTransportControlsTimelineProperties,
};
use windows::Storage::Streams::{
    DataWriter, InMemoryRandomAccessStream, RandomAccessStreamReference,
};
use windows::Win32::Foundation::HWND;
use windows::Win32::System::WinRT::ISystemMediaTransportControlsInterop;
use windows::Win32::UI::Shell::SetCurrentProcessExplicitAppUserModelID;
use windows::core::{HSTRING, Ref};

#[derive(Deserialize)]
pub struct MediaTrack {
    pub path: String,
    title: String,
    artist: String,
    album: String,
}

/// 재생 상태. 시간의 단위는 초다.
#[derive(Deserialize)]
pub struct MediaState {
    playing: bool,
    position: f64,
    duration: f64,
}

/// 미디어 컨트롤이나 키보드의 미디어 키로 한 조작.
#[derive(Clone, Serialize)]
#[serde(rename_all = "lowercase", tag = "type", content = "position")]
pub enum MediaAction {
    Play,
    Pause,
    Stop,
    Previous,
    Next,
    /// 옮길 위치(초).
    Seek(f64),
}

pub struct MediaControls {
    controls: SystemMediaTransportControls,
}

/// 앱 ID를 정한다. Windows는 ID가 같은 시작 메뉴 바로 가기에서 앱의 이름과 아이콘을 가져오므로
/// 설치 프로그램이 바로 가기에 넣는 identifier와 같아야 한다. 창을 만들기 전에 호출한다.
pub fn set_app_id(identifier: &str) {
    if let Err(e) = unsafe { SetCurrentProcessExplicitAppUserModelID(&HSTRING::from(identifier)) } {
        eprintln!("ERROR: Failed to set app id: {e}");
    }
}

impl MediaControls {
    pub fn new(
        window: HWND,
        on_action: impl Fn(MediaAction) + Send + Sync + 'static,
    ) -> Result<Self> {
        let interop = windows::core::factory::<
            SystemMediaTransportControls,
            ISystemMediaTransportControlsInterop,
        >()?;
        let controls: SystemMediaTransportControls = unsafe { interop.GetForWindow(window)? };

        // 재생할 곡이 생길 때까지 나타나지 않게 한다.
        controls.SetIsEnabled(false)?;
        controls.SetIsPlayEnabled(true)?;
        controls.SetIsPauseEnabled(true)?;
        controls.SetIsStopEnabled(true)?;
        controls.SetIsPreviousEnabled(true)?;
        controls.SetIsNextEnabled(true)?;

        let on_action = Arc::new(on_action);
        let on_button = on_action.clone();
        controls.ButtonPressed(&TypedEventHandler::new(
            move |_, args: Ref<'_, SystemMediaTransportControlsButtonPressedEventArgs>| {
                let args = args.ok()?;
                match args.Button()? {
                    SystemMediaTransportControlsButton::Play => on_button(MediaAction::Play),
                    SystemMediaTransportControlsButton::Pause => on_button(MediaAction::Pause),
                    SystemMediaTransportControlsButton::Stop => on_button(MediaAction::Stop),
                    SystemMediaTransportControlsButton::Previous => {
                        on_button(MediaAction::Previous)
                    }
                    SystemMediaTransportControlsButton::Next => on_button(MediaAction::Next),
                    _ => {}
                }
                Ok(())
            },
        ))?;
        controls.PlaybackPositionChangeRequested(&TypedEventHandler::new(
            move |_, args: Ref<'_, PlaybackPositionChangeRequestedEventArgs>| {
                let args = args.ok()?;
                on_action(MediaAction::Seek(seconds(
                    args.RequestedPlaybackPosition()?,
                )));
                Ok(())
            },
        ))?;

        Ok(Self { controls })
    }

    /// 표시할 곡을 바꾼다. 곡이 없으면 미디어 컨트롤에서 사라진다. `cover`는 data URL이다.
    pub fn set_track(&self, track: Option<&MediaTrack>, cover: &str) -> Result<()> {
        let updater = self.controls.DisplayUpdater()?;
        updater.ClearAll()?;
        if let Some(track) = track {
            updater.SetType(MediaPlaybackType::Music)?;
            let properties = updater.MusicProperties()?;
            properties.SetTitle(&HSTRING::from(&track.title))?;
            properties.SetArtist(&HSTRING::from(&track.artist))?;
            properties.SetAlbumTitle(&HSTRING::from(&track.album))?;
            if !cover.is_empty() {
                // 커버에 문제가 있어도 제목은 표시한다.
                match thumbnail(cover) {
                    Ok(thumbnail) => updater.SetThumbnail(&thumbnail)?,
                    Err(e) => eprintln!("ERROR: Failed to show cover art: {e:#}"),
                }
            }
        }
        updater.Update()?;
        self.controls.SetIsEnabled(track.is_some())?;
        Ok(())
    }

    pub fn set_state(&self, state: &MediaState) -> Result<()> {
        self.controls.SetPlaybackStatus(if state.playing {
            MediaPlaybackStatus::Playing
        } else {
            MediaPlaybackStatus::Paused
        })?;
        let timeline = SystemMediaTransportControlsTimelineProperties::new()?;
        timeline.SetEndTime(time_span(state.duration))?;
        timeline.SetMaxSeekTime(time_span(state.duration))?;
        timeline.SetPosition(time_span(state.position))?;
        self.controls.UpdateTimelineProperties(&timeline)?;
        Ok(())
    }
}

fn thumbnail(data_url: &str) -> Result<RandomAccessStreamReference> {
    let (_, data) = data_url
        .split_once(";base64,")
        .context("Cover art is not a data URL")?;
    let data = general_purpose::STANDARD.decode(data)?;

    let stream = InMemoryRandomAccessStream::new()?;
    let writer = DataWriter::CreateDataWriter(&stream)?;
    writer.WriteBytes(&data)?;
    writer.StoreAsync()?.join()?;
    // 스트림은 writer가 닫힌 뒤에도 계속 읽을 수 있어야 한다.
    writer.DetachStream()?;
    Ok(RandomAccessStreamReference::CreateFromStream(&stream)?)
}

/// `TimeSpan`의 단위는 100나노초다.
fn time_span(seconds: f64) -> TimeSpan {
    TimeSpan {
        Duration: (seconds * 10_000_000.0) as i64,
    }
}

fn seconds(time_span: TimeSpan) -> f64 {
    time_span.Duration as f64 / 10_000_000.0
}
