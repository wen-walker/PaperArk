use super::{with_db, AppState};
use crate::db::{config, Database};
use crate::services::{ai_provider, crypto};
use std::path::PathBuf;
use tauri::{AppHandle, Manager, State};

/// Keys that should be encrypted at rest.
fn maybe_encrypt(key: &str, value: &str) -> String {
    if ai_provider::is_secret_key(key) && !value.is_empty() {
        ai_provider::encrypt_secret(value)
    } else {
        value.to_string()
    }
}

fn maybe_decrypt(key: &str, value: &str) -> String {
    if ai_provider::is_secret_key(key) && !value.is_empty() {
        ai_provider::decrypt_secret(value)
    } else {
        value.to_string()
    }
}

fn get_secret(state: &State<'_, AppState>, key: &str) -> Result<String, String> {
    with_db(state, |conn| {
        let stored =
            config::get_config(conn, key)?.ok_or_else(|| "尚未配置 API Key".to_string())?;
        let value = maybe_decrypt(key, &stored);
        if value.trim().is_empty() {
            Err("尚未配置 API Key".to_string())
        } else {
            Ok(value)
        }
    })
}

#[tauri::command]
pub async fn test_mineru_api(state: State<'_, AppState>) -> Result<String, String> {
    let api_key = get_secret(&state, "mineru_api_key")?;
    crate::services::mineru::test_connection(&api_key).await
}

#[tauri::command]
pub async fn test_deepseek_api(state: State<'_, AppState>) -> Result<String, String> {
    let provider = with_db(&state, |conn| ai_provider::get_by_id(conn, "deepseek"))?;
    crate::services::deepseek::test_connection(&provider).await
}

#[tauri::command]
pub fn get_ai_providers(
    state: State<'_, AppState>,
) -> Result<Vec<ai_provider::AiProviderConfig>, String> {
    with_db(&state, ai_provider::list)
}

#[tauri::command]
pub fn save_ai_provider(
    state: State<'_, AppState>,
    provider: ai_provider::AiProviderConfig,
) -> Result<Vec<ai_provider::AiProviderConfig>, String> {
    with_db(&state, |conn| {
        ai_provider::save(conn, &provider)?;
        ai_provider::list(conn)
    })
}

#[tauri::command]
pub async fn test_ai_provider(
    state: State<'_, AppState>,
    provider: ai_provider::AiProviderConfig,
) -> Result<String, String> {
    let runtime = with_db(&state, |conn| {
        ai_provider::runtime_from_input(conn, &provider)
    })?;
    let result = crate::services::deepseek::test_connection(&runtime).await?;
    with_db(&state, |conn| {
        ai_provider::save(conn, &provider)?;
        let saved = ai_provider::get_by_id(conn, &provider.id)?;
        ai_provider::mark_verified(conn, &saved)
    })?;
    Ok(result)
}

#[tauri::command]
pub fn set_active_ai_provider(
    state: State<'_, AppState>,
    provider_id: String,
) -> Result<Vec<ai_provider::AiProviderConfig>, String> {
    with_db(&state, |conn| {
        ai_provider::set_active(conn, &provider_id)?;
        ai_provider::list(conn)
    })
}

#[tauri::command]
pub fn get_config(state: State<'_, AppState>, key: String) -> Result<Option<String>, String> {
    with_db(&state, |conn| {
        let val = config::get_config(conn, &key)?;
        Ok(val.map(|v| maybe_decrypt(&key, &v)))
    })
}

#[tauri::command]
pub fn set_config(state: State<'_, AppState>, key: String, value: String) -> Result<(), String> {
    with_db(&state, |conn| {
        config::set_config(conn, &key, &maybe_encrypt(&key, &value))
    })
}

#[tauri::command]
pub fn get_all_config(state: State<'_, AppState>) -> Result<Vec<config::ConfigEntry>, String> {
    with_db(&state, |conn| {
        let mut entries = config::get_all_config(conn)?;
        for entry in &mut entries {
            entry.value = maybe_decrypt(&entry.key, &entry.value);
            // Mask sensitive values
            if ai_provider::is_secret_key(&entry.key) && !entry.value.is_empty() {
                entry.value = format!("{}****", &entry.value[..4.min(entry.value.len())]);
            }
        }
        Ok(entries)
    })
}

#[tauri::command]
pub fn get_app_settings(state: State<'_, AppState>) -> Result<crate::AppSettings, String> {
    let settings = state.settings.lock().map_err(|e| e.to_string())?;
    Ok(settings.clone())
}

#[tauri::command]
pub fn initialize_library(
    state: State<'_, AppState>,
    library_root: String,
    mineru_key: Option<String>,
    ai_provider_id: Option<String>,
    ai_api_key: Option<String>,
) -> Result<(), String> {
    let lib_path = PathBuf::from(&library_root);

    // Create directory structure
    let papers_dir = lib_path.join("papers");
    let extractions_dir = lib_path.join("extractions");
    std::fs::create_dir_all(&papers_dir).map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&extractions_dir).map_err(|e| e.to_string())?;

    // Create and open the main database
    let db_path = lib_path.join("PaperArk.db");
    let database =
        Database::open(&db_path).map_err(|e| format!("Failed to create database: {}", e))?;

    // Store config values
    {
        let conn = database.conn.lock().map_err(|e| e.to_string())?;
        config::set_config(&conn, "library_root", &library_root)?;
        if let Some(ref key) = mineru_key {
            if !key.is_empty() {
                let enc =
                    crypto::encrypt(key).map_err(|e| format!("Failed to encrypt key: {}", e))?;
                config::set_config(&conn, "mineru_api_key", &enc)?;
            }
        }
        if let (Some(provider_id), Some(api_key)) =
            (ai_provider_id.as_deref(), ai_api_key.as_deref())
        {
            if !api_key.is_empty() {
                ai_provider::initialize_provider(&conn, provider_id, api_key)?;
                // Keep the legacy DeepSeek key for downgrade compatibility.
                if provider_id == "deepseek" {
                    config::set_config(
                        &conn,
                        "deepseek_api_key",
                        &ai_provider::encrypt_secret(api_key),
                    )?;
                }
            }
        }
        config::set_config(&conn, "app_version", "0.1.0")?;
    }

    // Update app state
    {
        let mut db = state.db.lock().map_err(|e| e.to_string())?;
        *db = Some(database);
    }
    {
        let mut lr = state.library_root.lock().map_err(|e| e.to_string())?;
        *lr = Some(lib_path);
    }

    // Save settings
    let mut settings = state.settings.lock().map_err(|e| e.to_string())?;
    settings.library_root = library_root;
    settings.first_run_completed = true;
    settings.save()?;

    Ok(())
}

/// Migrate the library to a new root directory.
#[tauri::command]
pub async fn change_library_root(
    state: State<'_, AppState>,
    _app: AppHandle,
    new_root: String,
    delete_old: bool,
) -> Result<String, String> {
    let extraction_jobs = state.extraction_jobs.lock().map_err(|e| e.to_string())?;
    if !extraction_jobs.is_empty() {
        return Err("请等全文提取结束或取消提取后再迁移文献库".into());
    }
    let new_path = PathBuf::from(&new_root);
    let old_root = {
        let lr = state.library_root.lock().map_err(|e| e.to_string())?;
        lr.clone()
            .ok_or_else(|| "Library root not set".to_string())?
    };

    if new_path == old_root {
        return Err("新路径与当前路径相同".into());
    }

    // Create directory structure
    let new_papers = new_path.join("papers");
    let new_extractions = new_path.join("extractions");
    std::fs::create_dir_all(&new_papers).map_err(|e| format!("创建 papers 目录失败: {}", e))?;
    std::fs::create_dir_all(&new_extractions)
        .map_err(|e| format!("创建 extractions 目录失败: {}", e))?;

    // Copy PDFs (recursively, because each paper dir contains files)
    let old_papers = old_root.join("papers");
    if old_papers.exists() {
        copy_dir_recursive(&old_papers, &new_papers)?;
    }

    // Copy extractions
    let old_extractions = old_root.join("extractions");
    if old_extractions.exists() {
        copy_dir_recursive(&old_extractions, &new_extractions)?;
    }

    // Copy database
    let old_db = old_root.join("PaperArk.db");
    let new_db = new_path.join("PaperArk.db");
    if old_db.exists() {
        // Close current DB connection first
        {
            let mut db_opt = state.db.lock().map_err(|e| e.to_string())?;
            *db_opt = None;
        }
        std::fs::copy(&old_db, &new_db).map_err(|e| format!("复制数据库失败: {}", e))?;

        // Re-open database at new path
        let database =
            crate::db::Database::open(&new_db).map_err(|e| format!("打开新数据库失败: {}", e))?;
        let mut db_opt = state.db.lock().map_err(|e| e.to_string())?;
        *db_opt = Some(database);
    }

    // Update library_root in new database
    {
        let db_opt = state.db.lock().map_err(|e| e.to_string())?;
        if let Some(ref db) = *db_opt {
            let conn = db.conn.lock().map_err(|e| e.to_string())?;
            crate::db::config::set_config(&conn, "library_root", &new_root)?;
        }
    }

    // Update in-memory state
    {
        let mut lr = state.library_root.lock().map_err(|e| e.to_string())?;
        *lr = Some(new_path.clone());
    }

    // Save settings
    let mut settings = state.settings.lock().map_err(|e| e.to_string())?;
    settings.library_root = new_root.clone();
    settings.save()?;

    // Delete old files if moving (not copying)
    if delete_old {
        let _ = std::fs::remove_dir_all(old_root.join("papers"));
        let _ = std::fs::remove_dir_all(old_root.join("extractions"));
        let _ = std::fs::remove_file(old_root.join("PaperArk.db"));
        log::info!("Old library at {:?} deleted", old_root);
    }

    log::info!("Library migrated from {:?} to {:?}", old_root, new_path);
    Ok(format!("文献库已迁移至 {}", new_root))
}

fn copy_dir_recursive(src: &PathBuf, dst: &PathBuf) -> Result<(), String> {
    std::fs::create_dir_all(dst).map_err(|e| format!("创建目录失败: {}", e))?;
    for entry in std::fs::read_dir(src).map_err(|e| format!("读取目录失败: {}", e))? {
        let entry = entry.map_err(|e| e.to_string())?;
        let dest = dst.join(entry.file_name());
        if entry.file_type().map_err(|e| e.to_string())?.is_dir() {
            copy_dir_recursive(&entry.path(), &dest)?;
        } else {
            std::fs::copy(entry.path(), &dest)
                .map_err(|e| format!("复制 {} 失败: {}", entry.path().display(), e))?;
        }
    }
    Ok(())
}

/// Set the native window theme (light/dark) from frontend.
#[tauri::command]
pub fn set_window_theme(app: tauri::AppHandle, theme: String) -> Result<(), String> {
    if let Some(window) = app.get_webview_window("main") {
        let t = match theme.as_str() {
            "dark" => Some(tauri::Theme::Dark),
            "light" => Some(tauri::Theme::Light),
            _ => None,
        };
        window.set_theme(t).map_err(|e| e.to_string())?;
    }
    Ok(())
}
