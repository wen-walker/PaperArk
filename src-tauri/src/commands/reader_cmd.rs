use super::{with_db, AppState};
use crate::db::reader_state::{self, ReaderState};
use tauri::State;

#[tauri::command]
pub fn load_reader_state(
    state: State<'_, AppState>,
    paper_id: i64,
) -> Result<Option<ReaderState>, String> {
    with_db(&state, |conn| {
        reader_state::load_reader_state(conn, paper_id)
    })
}

#[tauri::command]
pub fn save_reader_state(
    state: State<'_, AppState>,
    paper_state: ReaderState,
) -> Result<(), String> {
    with_db(&state, |conn| {
        reader_state::save_reader_state(conn, &paper_state)
    })
}
