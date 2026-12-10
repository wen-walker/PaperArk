use super::{with_db, AppState};
use crate::db::collections;
use tauri::State;

#[tauri::command]
pub fn list_collections(
    state: State<'_, AppState>,
) -> Result<Vec<collections::Collection>, String> {
    with_db(&state, |conn| {
        let flat = collections::list_collections(conn)?;
        Ok(collections::build_tree(flat))
    })
}

#[tauri::command]
pub fn create_collection(
    state: State<'_, AppState>,
    name: String,
    parent_id: Option<i64>,
) -> Result<collections::Collection, String> {
    with_db(&state, |conn| {
        collections::create_collection(conn, &name, parent_id)
    })
}

#[tauri::command]
pub fn update_collection(state: State<'_, AppState>, id: i64, name: String) -> Result<(), String> {
    with_db(&state, |conn| {
        collections::update_collection(conn, id, &name)
    })
}

#[tauri::command]
pub fn delete_collection(state: State<'_, AppState>, id: i64) -> Result<(), String> {
    with_db(&state, |conn| collections::delete_collection(conn, id))
}

#[tauri::command]
pub fn move_collection(
    state: State<'_, AppState>,
    id: i64,
    target_id: Option<i64>,
    placement: String,
) -> Result<(), String> {
    with_db(&state, |conn| {
        collections::move_collection(conn, id, target_id, &placement)
    })
}
