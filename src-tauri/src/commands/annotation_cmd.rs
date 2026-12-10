use super::{with_db, AppState};
use crate::db::annotations::{self, Annotation};
use tauri::State;

#[tauri::command]
pub fn add_annotation(
    state: State<'_, AppState>,
    paper_id: i64,
    segment_id: i64,
    start_char: i32,
    end_char: i32,
    annotation_type: String,
    color: String,
) -> Result<Annotation, String> {
    with_db(&state, |conn| {
        annotations::add_annotation(
            conn,
            paper_id,
            segment_id,
            start_char,
            end_char,
            &annotation_type,
            &color,
        )
    })
}

#[tauri::command]
pub fn update_annotation(
    state: State<'_, AppState>,
    id: i64,
    annotation_type: Option<String>,
    color: Option<String>,
) -> Result<Annotation, String> {
    with_db(&state, |conn| {
        annotations::update_annotation(conn, id, annotation_type.as_deref(), color.as_deref())
    })
}

#[tauri::command]
pub fn delete_annotation(state: State<'_, AppState>, id: i64) -> Result<(), String> {
    with_db(&state, |conn| annotations::delete_annotation(conn, id))
}

#[tauri::command]
pub fn list_annotations(
    state: State<'_, AppState>,
    paper_id: i64,
) -> Result<Vec<Annotation>, String> {
    with_db(&state, |conn| annotations::list_annotations(conn, paper_id))
}
