mod commands;
mod db;
mod services;
mod util;

use db::Database;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;

/// App-level settings stored as JSON in %APPDATA%/PaperArk/settings.json
#[derive(Debug, Serialize, Deserialize, Clone, Default)]
pub struct AppSettings {
    pub library_root: String,
    pub first_run_completed: bool,
}

impl AppSettings {
    fn path() -> PathBuf {
        dirs::data_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .join("PaperArk")
            .join("settings.json")
    }

    fn load() -> Self {
        let path = Self::path();
        if path.exists() {
            std::fs::read_to_string(&path)
                .ok()
                .and_then(|s| serde_json::from_str(&s).ok())
                .unwrap_or_default()
        } else {
            Self::default()
        }
    }

    fn save(&self) -> Result<(), String> {
        let path = Self::path();
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let json = serde_json::to_string_pretty(self).map_err(|e| e.to_string())?;
        std::fs::write(&path, json).map_err(|e| e.to_string())
    }
}

/// State managed by Tauri: either a DB (when library is open) or None.
pub struct AppState {
    pub db: std::sync::Mutex<Option<Database>>,
    pub library_root: std::sync::Mutex<Option<PathBuf>>,
    pub settings: std::sync::Mutex<AppSettings>,
    /// Per-paper flags to cancel an in-progress full-paper translation.
    pub paper_translation_cancels: std::sync::Mutex<HashMap<i64, Arc<AtomicBool>>>,
    pub extraction_jobs: std::sync::Mutex<HashMap<i64, Option<tokio::sync::oneshot::Sender<()>>>>,
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let settings = AppSettings::load();

    let app_state = AppState {
        db: std::sync::Mutex::new(None),
        library_root: std::sync::Mutex::new(None),
        settings: std::sync::Mutex::new(settings.clone()),
        paper_translation_cancels: std::sync::Mutex::new(HashMap::new()),
        extraction_jobs: std::sync::Mutex::new(HashMap::new()),
    };

    if !settings.library_root.is_empty() {
        let lib_path = PathBuf::from(&settings.library_root);
        if lib_path.exists() {
            let db_path = lib_path.join("PaperArk.db");
            if db_path.exists() {
                match Database::open(&db_path) {
                    Ok(database) => {
                        let mut db = app_state.db.lock().unwrap();
                        *db = Some(database);
                    }
                    Err(e) => {
                        log::error!("Failed to open main database: {}", e);
                    }
                }
                let mut lr = app_state.library_root.lock().unwrap();
                *lr = Some(lib_path);
            }
        }
    }

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_shell::init())
        .manage(app_state)
        .setup(|app| {
            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .build(),
                )?;
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::config_cmd::get_config,
            commands::config_cmd::set_config,
            commands::config_cmd::get_all_config,
            commands::config_cmd::get_app_settings,
            commands::config_cmd::test_mineru_api,
            commands::config_cmd::test_deepseek_api,
            commands::config_cmd::get_ai_providers,
            commands::config_cmd::save_ai_provider,
            commands::config_cmd::test_ai_provider,
            commands::config_cmd::set_active_ai_provider,
            commands::config_cmd::initialize_library,
            commands::config_cmd::change_library_root,
            commands::config_cmd::set_window_theme,
            commands::collection_cmd::list_collections,
            commands::collection_cmd::create_collection,
            commands::collection_cmd::update_collection,
            commands::collection_cmd::delete_collection,
            commands::collection_cmd::move_collection,
            commands::paper_cmd::import_papers,
            commands::paper_cmd::list_papers,
            commands::paper_cmd::get_paper,
            commands::paper_cmd::update_paper,
            commands::paper_cmd::delete_paper,
            commands::paper_cmd::add_paper_to_collection,
            commands::paper_cmd::remove_paper_from_collection,
            commands::paper_cmd::move_paper_between_collections,
            commands::paper_cmd::move_to_trash,
            commands::paper_cmd::restore_paper,
            commands::paper_cmd::list_trash,
            commands::paper_cmd::empty_trash,
            commands::paper_cmd::get_paper_file_path,
            commands::paper_cmd::open_paper_folder,
            commands::paper_cmd::get_note,
            commands::paper_cmd::save_note,
            commands::paper_cmd::delete_note,
            commands::paper_cmd::list_recent_papers,
            commands::paper_analysis_cmd::list_paper_analyses,
            commands::paper_analysis_cmd::update_paper_analysis,
            commands::paper_analysis_cmd::set_paper_model_figure,
            commands::paper_analysis_cmd::remove_paper_model_figure,
            commands::paper_analysis_cmd::get_paper_model_figure_path,
            commands::segment_cmd::start_extraction,
            commands::segment_cmd::cancel_extraction,
            commands::segment_cmd::list_segments,
            commands::segment_cmd::get_extraction_status,
            commands::segment_cmd::get_paper_markdown,
            commands::segment_cmd::get_extraction_image_base64,
            commands::segment_cmd::get_extraction_image_path,
            commands::file_cmd::read_paper_file,
            commands::file_cmd::write_text_file,
            commands::reader_cmd::load_reader_state,
            commands::reader_cmd::save_reader_state,
            commands::translate_cmd::translate_segment,
            commands::translate_cmd::translate_paper,
            commands::translate_cmd::cancel_paper_translation,
            commands::translate_cmd::save_translation,
            commands::translate_cmd::get_translation,
            commands::translate_cmd::delete_translation,
            commands::translate_cmd::translate_title,
            commands::translate_cmd::translate_abstract,
            commands::annotation_cmd::add_annotation,
            commands::annotation_cmd::update_annotation,
            commands::annotation_cmd::delete_annotation,
            commands::annotation_cmd::list_annotations,
            commands::vocab_cmd::add_vocab_word,
            commands::vocab_cmd::get_vocab_word,
            commands::vocab_cmd::update_vocab_word,
            commands::vocab_cmd::delete_vocab_word,
            commands::vocab_cmd::delete_vocab_words,
            commands::vocab_cmd::list_vocab_words,
            commands::vocab_cmd::list_vocab_by_paper,
            commands::vocab_cmd::search_vocab_words,
            commands::vocab_cmd::lookup_word,
            commands::vocab_cmd::export_vocab_csv,
            commands::vocab_cmd::export_vocab_markdown,
            commands::zotero_cmd::detect_zotero_dir,
            commands::zotero_cmd::list_zotero_collections,
            commands::zotero_cmd::list_zotero_items,
            commands::zotero_cmd::import_zotero_items,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
