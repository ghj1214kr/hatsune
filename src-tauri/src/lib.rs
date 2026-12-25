mod db;
#[cfg(windows)]
mod media_controls;

use std::path::PathBuf;
use std::sync::OnceLock;
use std::time::Duration;

use anyhow::Context;
use tauri::async_runtime::block_on;
use tauri::{Emitter, Manager};

/// 초기화에 실패하면 이유를 보관했다가 커맨드의 오류로 돌려주어 화면에 표시한다.
static DB: OnceLock<Result<db::Db, String>> = OnceLock::new();
const LIBRARY_SCAN_PROGRESS_EVENT: &str = "library_scan_progress";
const LIBRARY_CHANGED_EVENT: &str = "library_changed";
#[cfg(windows)]
const MEDIA_ACTION_EVENT: &str = "media_action";
const EXIT_TIMEOUT: Duration = Duration::from_secs(2);

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let context = tauri::generate_context!();
    #[cfg(windows)]
    media_controls::set_app_id(&context.config().identifier);

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_store::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            // Db 초기화
            let db = block_on(open_db(app.handle()));
            if let Err(e) = &db {
                eprintln!("ERROR: Failed to initialize Db: {e:#}");
            }
            let _ = DB.set(db.map_err(error_message));

            // 미디어 컨트롤이 없어도 음악은 들을 수 있으므로 기록만 남긴다.
            #[cfg(windows)]
            if let Err(e) = register_media_controls(app.handle()) {
                eprintln!("ERROR: Failed to register media controls: {e:#}");
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            refresh_allow_directory,
            refresh_library,
            get_cover_art,
            get_track_properties,
            get_library_paths,
            get_library,
            set_library,
            get_selected_library,
            get_playlists,
            create_playlist,
            rename_playlist,
            delete_playlist,
            add_to_playlist,
            remove_from_playlist,
            move_playlist,
            move_in_playlist,
            #[cfg(windows)]
            set_media_track,
            #[cfg(windows)]
            set_media_state
        ])
        .build(context)
        .expect("error while running tauri application");

    app.run(|_app_handle, event| {
        if let tauri::RunEvent::Exit = event
            && let Ok(db) = db()
        {
            // 저장 중이던 내용은 마치게 하되, 오래 걸려도 종료를 막지는 않는다.
            let _ = block_on(async { tokio::time::timeout(EXIT_TIMEOUT, db.close()).await });
        }
    });
}

async fn open_db(app_handle: &tauri::AppHandle) -> anyhow::Result<db::Db> {
    let database_path = app_handle
        .path()
        .app_data_dir()
        .context("Failed to resolve app data directory")?
        .join("database.db");
    let event_handle = app_handle.clone();
    let on_library_changed = move || {
        let _ = event_handle.emit(LIBRARY_CHANGED_EVENT, ());
    };

    db::Db::new(&database_path, on_library_changed)
        .await
        .with_context(|| format!("Failed to open {}", database_path.display()))
}

#[cfg(windows)]
fn register_media_controls(app_handle: &tauri::AppHandle) -> anyhow::Result<()> {
    let window = app_handle
        .get_webview_window("main")
        .context("Main window does not exist")?;
    let event_handle = app_handle.clone();
    let controls = media_controls::MediaControls::new(window.hwnd()?, move |action| {
        let _ = event_handle.emit(MEDIA_ACTION_EVENT, action);
    })?;
    app_handle.manage(controls);
    Ok(())
}

fn db() -> Result<&'static db::Db, String> {
    match DB.get() {
        Some(Ok(db)) => Ok(db),
        Some(Err(e)) => Err(e.clone()),
        None => Err("Db is not initialized".to_string()),
    }
}

fn error_message(error: anyhow::Error) -> String {
    format!("{error:#}")
}

fn scan_progress(app_handle: tauri::AppHandle) -> db::Progress {
    db::Progress::new(move |progress| {
        let _ = app_handle.emit(LIBRARY_SCAN_PROGRESS_EVENT, progress);
    })
}

#[tauri::command]
async fn refresh_allow_directory(app_handle: tauri::AppHandle) -> Result<(), String> {
    let asset_protocol_scope = app_handle.asset_protocol_scope();
    for path in db()?.get_library_paths().await.map_err(error_message)? {
        // 폴더 하나의 문제로 앱 전체가 시작되지 못하는 일이 없도록 기록만 남긴다.
        if let Err(e) = asset_protocol_scope.allow_directory(&path, true) {
            eprintln!("ERROR: Failed to allow directory {}: {}", path, e);
        }
    }
    Ok(())
}

#[tauri::command]
async fn refresh_library(app_handle: tauri::AppHandle) -> Result<bool, String> {
    db()?
        .refresh_library(scan_progress(app_handle))
        .await
        .map_err(error_message)
}

#[tauri::command]
async fn get_cover_art(path: PathBuf) -> Result<String, String> {
    db()?.get_cover_art(path).await.map_err(error_message)
}

#[tauri::command]
async fn get_track_properties(path: PathBuf) -> Result<db::TrackProperties, String> {
    db()?
        .get_track_properties(path)
        .await
        .map_err(error_message)
}

#[tauri::command]
async fn get_library_paths() -> Result<Vec<String>, String> {
    db()?.get_library_paths().await.map_err(error_message)
}

#[tauri::command]
async fn get_library() -> Result<Vec<db::LibraryTree>, String> {
    db()?.get_library_tree().await.map_err(error_message)
}

#[tauri::command]
async fn set_library(
    app_handle: tauri::AppHandle,
    library_paths: Vec<String>,
) -> Result<(), String> {
    db()?
        .set_library(library_paths, scan_progress(app_handle))
        .await
        .map_err(error_message)
}

#[tauri::command]
async fn get_selected_library(path: String) -> Result<Vec<db::Track>, String> {
    db()?.get_library_tracks(&path).await.map_err(error_message)
}

#[tauri::command]
async fn get_playlists() -> Result<Vec<db::Playlist>, String> {
    db()?.get_playlists().await.map_err(error_message)
}

#[tauri::command]
async fn create_playlist(uid: String, name: String) -> Result<(), String> {
    db()?
        .create_playlist(&uid, &name)
        .await
        .map_err(error_message)
}

#[tauri::command]
async fn rename_playlist(uid: String, name: String) -> Result<(), String> {
    db()?
        .rename_playlist(&uid, &name)
        .await
        .map_err(error_message)
}

#[tauri::command]
async fn delete_playlist(uid: String) -> Result<(), String> {
    db()?.delete_playlist(&uid).await.map_err(error_message)
}

#[tauri::command]
async fn add_to_playlist(uid: String, path: String) -> Result<Vec<db::Track>, String> {
    db()?
        .add_to_playlist(&uid, &path)
        .await
        .map_err(error_message)
}

#[tauri::command]
async fn remove_from_playlist(uid: String, path: String) -> Result<Vec<db::Track>, String> {
    db()?
        .remove_from_playlist(&uid, &path)
        .await
        .map_err(error_message)
}

#[tauri::command]
async fn move_playlist(uid: String, before: Option<String>) -> Result<(), String> {
    db()?
        .move_playlist(&uid, before.as_deref())
        .await
        .map_err(error_message)
}

#[tauri::command]
async fn move_in_playlist(
    uid: String,
    path: String,
    before: Option<String>,
) -> Result<Vec<db::Track>, String> {
    db()?
        .move_in_playlist(&uid, &path, before.as_deref())
        .await
        .map_err(error_message)
}

#[cfg(windows)]
#[tauri::command]
async fn set_media_track(
    app_handle: tauri::AppHandle,
    track: Option<media_controls::MediaTrack>,
) -> Result<(), String> {
    let Some(controls) = app_handle.try_state::<media_controls::MediaControls>() else {
        return Ok(());
    };
    let cover = match &track {
        // 커버를 읽지 못해도 제목은 표시한다.
        Some(track) => get_cover_art(PathBuf::from(&track.path))
            .await
            .unwrap_or_default(),
        None => String::new(),
    };
    controls
        .set_track(track.as_ref(), &cover)
        .map_err(error_message)
}

#[cfg(windows)]
#[tauri::command]
async fn set_media_state(
    app_handle: tauri::AppHandle,
    state: media_controls::MediaState,
) -> Result<(), String> {
    match app_handle.try_state::<media_controls::MediaControls>() {
        Some(controls) => controls.set_state(&state).map_err(error_message),
        None => Ok(()),
    }
}
