pub mod annotation_cmd;
pub mod collection_cmd;
pub mod config_cmd;
pub mod file_cmd;
pub mod paper_analysis_cmd;
pub mod paper_cmd;
pub mod reader_cmd;
pub mod segment_cmd;
pub mod translate_cmd;
pub mod vocab_cmd;
pub mod zotero_cmd;

/// Re-export AppState so command files can reference it.
pub use crate::AppState;

use std::path::PathBuf;

/// Execute a closure with a reference to the SQLite connection.
/// Returns an error if the database has not been opened yet.
pub fn with_db<T>(
    state: &AppState,
    f: impl FnOnce(&rusqlite::Connection) -> Result<T, String>,
) -> Result<T, String> {
    let db_opt = state.db.lock().map_err(|e| e.to_string())?;
    let db = db_opt
        .as_ref()
        .ok_or_else(|| "Database not opened. Please initialize library first.".to_string())?;
    let conn = db.conn.lock().map_err(|e| e.to_string())?;
    f(&conn)
}

/// Return the library root path, or an error if not set.
pub fn get_library_root(state: &AppState) -> Result<PathBuf, String> {
    let lr = state.library_root.lock().map_err(|e| e.to_string())?;
    lr.clone().ok_or_else(|| "Library root not set".to_string())
}
