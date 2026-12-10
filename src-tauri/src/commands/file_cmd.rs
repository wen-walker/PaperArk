use crate::commands::AppState;
use std::fs;
use std::path::Path;
use tauri::State;

/// Read a file from the library's papers directory and return it as base64.
/// This bypasses Tauri's fs plugin scope restrictions since it's a custom command.
#[tauri::command]
pub fn read_paper_file(state: State<'_, AppState>, paper_id: i64) -> Result<String, String> {
    let library_root = {
        let lr = state.library_root.lock().map_err(|e| e.to_string())?;
        lr.clone()
            .ok_or_else(|| "Library root not set".to_string())?
    };

    let db_opt = state.db.lock().map_err(|e| e.to_string())?;
    let db = db_opt
        .as_ref()
        .ok_or_else(|| "Database not opened.".to_string())?;
    let conn = db.conn.lock().map_err(|e| e.to_string())?;

    let paper = crate::db::papers::get_paper(&conn, paper_id)?;
    let file_path = library_root.join("papers").join(&paper.file_path);

    let bytes = fs::read(&file_path).map_err(|e| format!("Failed to read PDF file: {}", e))?;

    Ok(base64::Engine::encode(
        &base64::engine::general_purpose::STANDARD,
        &bytes,
    ))
}

/// Write text content to an arbitrary file path.
/// This bypasses Tauri's fs plugin scope restrictions for user-selected paths (e.g. from save dialogs).
#[tauri::command]
pub fn write_text_file(path: String, content: String) -> Result<(), String> {
    let p = Path::new(&path);
    if let Some(parent) = p.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建目录失败: {}", e))?;
    }
    fs::write(p, content.as_bytes()).map_err(|e| format!("写入文件失败: {}", e))
}
