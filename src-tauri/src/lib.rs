mod db;

use std::sync::{Arc, OnceLock};

use anyhow::Context;
use tauri::{Emitter, Manager, async_runtime::spawn};
use tokio::sync::RwLock;

/// 초기화에 실패하면 이유를 보관했다가 커맨드의 오류로 돌려주어 화면에 표시한다.
static DB: OnceLock<Result<RwLock<db::Db>, String>> = OnceLock::new();
const LIBRARY_SCAN_PROGRESS_EVENT: &str = "library_scan_progress";
const LIBRARY_CHANGED_EVENT: &str = "library_changed";

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_store::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            // Db 초기화
            let db = tauri::async_runtime::block_on(open_db(app.handle()));
            if let Err(e) = &db {
                eprintln!("ERROR: Failed to initialize Db: {e:#}");
            }
            let _ = DB.set(db.map(RwLock::new).map_err(|e| format!("{e:#}")));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            refresh_allow_directory,
            refresh_library,
            get_cover_art,
            get_library_paths,
            get_library,
            set_library,
            get_selected_library,
            get_playlists
        ])
        .build(tauri::generate_context!())
        .expect("error while running tauri application");

    app.run(|_app_handle, event| {
        spawn(async move {
            match event {
                tauri::RunEvent::Exit => {
                    if let Ok(db) = db() {
                        let db = db.write().await;
                        db.close().await.expect("Failed to close sync_db");
                    }
                }
                _ => (),
            }
        });
    });
}

async fn open_db(app_handle: &tauri::AppHandle) -> anyhow::Result<db::Db> {
    let database_path = app_handle
        .path()
        .app_data_dir()
        .context("Failed to resolve app data directory")?
        .join("database.db");
    let event_handle = app_handle.clone();
    let on_library_changed = Arc::new(move || {
        let _ = event_handle.emit(LIBRARY_CHANGED_EVENT, ());
    });

    db::Db::new(database_path.clone(), on_library_changed)
        .await
        .with_context(|| format!("Failed to open {}", database_path.display()))
}

fn db() -> Result<&'static RwLock<db::Db>, String> {
    match DB.get() {
        Some(Ok(db)) => Ok(db),
        Some(Err(e)) => Err(e.clone()),
        None => Err("Db is not initialized".to_string()),
    }
}

#[tauri::command]
async fn refresh_allow_directory(app_handle: tauri::AppHandle) -> Result<(), String> {
    let asset_protocol_scope = app_handle.asset_protocol_scope();
    let sync_db = db()?;
    let sync_db = sync_db.read().await;
    for path in sync_db.get_library_paths() {
        // 폴더 하나의 문제로 앱 전체가 시작되지 못하는 일이 없도록 기록만 남긴다.
        if let Err(e) = asset_protocol_scope.allow_directory(&path, true) {
            eprintln!("ERROR: Failed to allow directory {}: {}", path, e);
        }
    }
    Ok(())
}

#[tauri::command]
async fn refresh_library(app_handle: tauri::AppHandle) -> Result<bool, String> {
    let sync_db = db()?;
    // 스캔 중에도 커버아트 등 다른 조회가 막히지 않도록 읽기 락만 사용한다.
    let sync_db = sync_db.read().await;
    let progress = library_scan_progress_callback(app_handle);
    sync_db
        .refresh_library(Some(progress))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn get_cover_art(path: String) -> Result<String, String> {
    let sync_db = db()?;
    let sync_db = sync_db.read().await;
    sync_db.get_cover_art(path).map_err(|e| e.to_string())
}

#[tauri::command]
async fn get_library_paths() -> Result<Vec<String>, String> {
    let sync_db = db()?;
    let sync_db = sync_db.read().await;
    Ok(sync_db.get_library_paths())
}

#[tauri::command]
async fn get_library() -> Result<Vec<db::LibraryTree>, String> {
    let sync_db = db()?;
    let sync_db = sync_db.read().await;
    sync_db
        .build_library_tree()
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn set_library(
    app_handle: tauri::AppHandle,
    library_paths: Vec<String>,
) -> Result<(), String> {
    let sync_db = db()?;
    let mut sync_db = sync_db.write().await;
    let progress = library_scan_progress_callback(app_handle);
    sync_db
        .set_library(library_paths, Some(progress))
        .await
        .map_err(|e| e.to_string())
}

fn library_scan_progress_callback(app_handle: tauri::AppHandle) -> db::ProgressCallback {
    Arc::new(move |progress| {
        let _ = app_handle.emit(LIBRARY_SCAN_PROGRESS_EVENT, progress);
    })
}

#[tauri::command]
async fn get_selected_library(path: String) -> Result<Vec<db::Track>, String> {
    let sync_db = db()?;
    let sync_db = sync_db.read().await;
    sync_db
        .get_selected_library(path)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn get_playlists() -> Result<Vec<db::Playlist>, String> {
    let sync_db = db()?;
    let sync_db = sync_db.read().await;
    sync_db.get_playlists().await.map_err(|e| e.to_string())
}
