use super::{get_library_root, with_db, AppState};
use crate::db::notes::{self, Note};
use crate::db::papers::{self, Paper, PaperUpdate};
use crate::util;
use std::path::PathBuf;
use tauri::State;

/// Import PDFs: copy to library, parse metadata, insert into DB.
#[tauri::command]
pub async fn import_papers(
    state: State<'_, AppState>,
    file_paths: Vec<String>,
    collection_id: Option<i64>,
) -> Result<Vec<Paper>, String> {
    let library_root = get_library_root(&state)?;
    let papers_dir = library_root.join("papers");
    std::fs::create_dir_all(&papers_dir).map_err(|e| e.to_string())?;

    let db_opt = state.db.lock().map_err(|e| e.to_string())?;
    let db = db_opt
        .as_ref()
        .ok_or_else(|| "Database not opened.".to_string())?;
    let conn = db.conn.lock().map_err(|e| e.to_string())?;
    let mut results = Vec::new();

    for src_path_str in &file_paths {
        let src = PathBuf::from(src_path_str);
        if !src.exists() {
            continue;
        }

        let ext = src.extension().and_then(|e| e.to_str()).unwrap_or("pdf");
        let uuid_str = uuid::Uuid::new_v4().to_string();
        let uuid_name = format!("{}.{}", uuid_str, ext);
        let paper_dir = papers_dir.join(&uuid_str);
        std::fs::create_dir_all(&paper_dir).map_err(|e| format!("Create dir failed: {}", e))?;
        let dest = paper_dir.join(&uuid_name);
        // Relative path stored in DB: {uuid}/{uuid}.pdf
        let rel_path = format!("{}/{}", uuid_str, uuid_name);

        std::fs::copy(&src, &dest).map_err(|e| format!("Copy failed: {}", e))?;
        let file_size = dest.metadata().map(|m| m.len() as i64).unwrap_or(0);

        let stem = src
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("未命名文献");

        let (authors, title) = if let Some(pos) = stem.find(" - ") {
            (stem[..pos].to_string(), stem[pos + 3..].to_string())
        } else if let Some(pos) = stem.find('-') {
            (
                stem[..pos].trim().to_string(),
                stem[pos + 1..].trim().to_string(),
            )
        } else {
            (String::new(), stem.to_string())
        };

        let year = util::extract_year(stem);

        let paper = papers::insert_paper(
            &conn,
            &title,
            &authors,
            year,
            "",
            "",
            "",
            "",
            &rel_path,
            file_size,
            collection_id,
        )?;

        results.push(paper);
    }

    Ok(results)
}

#[tauri::command]
pub fn list_papers(
    state: State<'_, AppState>,
    collection_id: Option<i64>,
    search: Option<String>,
    sort_by: Option<String>,
    sort_dir: Option<String>,
    filters: Option<papers::PaperFilters>,
) -> Result<Vec<Paper>, String> {
    with_db(&state, |conn| {
        papers::list_papers(
            conn,
            collection_id,
            search.as_deref(),
            sort_by.as_deref(),
            sort_dir.as_deref(),
            filters.as_ref(),
        )
    })
}

#[tauri::command]
pub fn get_paper(state: State<'_, AppState>, id: i64) -> Result<Paper, String> {
    with_db(&state, |conn| papers::get_paper(conn, id))
}

#[tauri::command]
pub fn update_paper(state: State<'_, AppState>, id: i64, data: PaperUpdate) -> Result<(), String> {
    with_db(&state, |conn| papers::update_paper(conn, id, &data))
}

/// Move a paper to trash.
#[tauri::command]
pub fn move_to_trash(state: State<'_, AppState>, id: i64) -> Result<(), String> {
    with_db(&state, |conn| papers::move_to_trash(conn, id))
}

/// Restore a paper from trash.
#[tauri::command]
pub fn restore_paper(state: State<'_, AppState>, id: i64) -> Result<(), String> {
    with_db(&state, |conn| papers::restore_paper(conn, id))
}

/// List papers in trash.
#[tauri::command]
pub fn list_trash(state: State<'_, AppState>) -> Result<Vec<Paper>, String> {
    with_db(&state, |conn| papers::list_trash(conn))
}

/// Delete all files related to a paper.
fn remove_paper_files(library_root: &std::path::Path, file_path: &str) {
    if let Some(stem) = std::path::Path::new(file_path)
        .file_stem()
        .and_then(|s| s.to_str())
    {
        let _ = std::fs::remove_dir_all(library_root.join("papers").join(stem));
    }
}

/// Permanently delete all papers in trash.
#[tauri::command]
pub fn empty_trash(state: State<'_, AppState>) -> Result<usize, String> {
    let library_root = get_library_root(&state)?;
    let trash_papers = with_db(&state, |conn| papers::list_trash(conn))?;
    for paper in &trash_papers {
        remove_paper_files(&library_root, &paper.file_path);
    }
    with_db(&state, |conn| papers::empty_trash(conn).map(|c| c))
}

#[tauri::command]
pub fn add_paper_to_collection(
    state: State<'_, AppState>,
    paper_id: i64,
    collection_id: i64,
) -> Result<(), String> {
    with_db(&state, |conn| papers::add_to_collection(conn, paper_id, collection_id))
}

#[tauri::command]
pub fn remove_paper_from_collection(
    state: State<'_, AppState>,
    paper_id: i64,
    collection_id: i64,
) -> Result<(), String> {
    with_db(&state, |conn| papers::remove_from_collection(conn, paper_id, collection_id))
}

#[tauri::command]
pub fn move_paper_between_collections(
    state: State<'_, AppState>,
    paper_id: i64,
    source_collection_id: i64,
    target_collection_id: i64,
) -> Result<(), String> {
    with_db(&state, |conn| {
        papers::move_between_collections(
            conn,
            paper_id,
            source_collection_id,
            target_collection_id,
        )
    })
}

#[tauri::command]
pub fn delete_paper(state: State<'_, AppState>, id: i64) -> Result<(), String> {
    let library_root = get_library_root(&state)?;
    with_db(&state, |conn| {
        if let Ok(paper) = papers::get_paper(conn, id) {
            remove_paper_files(&library_root, &paper.file_path);
        }
        papers::delete_paper(conn, id)
    })
}

#[tauri::command]
pub fn get_paper_file_path(state: State<'_, AppState>, id: i64) -> Result<String, String> {
    let library_root = get_library_root(&state)?;
    with_db(&state, |conn| {
        let paper = papers::get_paper(conn, id)?;
        Ok(library_root
            .join("papers")
            .join(&paper.file_path)
            .to_string_lossy()
            .to_string())
    })
}

/// Open the paper's folder in Windows Explorer.
#[tauri::command]
pub fn open_paper_folder(state: State<'_, AppState>, paper_id: i64) -> Result<(), String> {
    let library_root = get_library_root(&state)?;
    let paper = with_db(&state, |conn| papers::get_paper(conn, paper_id))?;
    let stem = std::path::Path::new(&paper.file_path)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("");
    let target = library_root.join("papers").join(stem);
    std::process::Command::new("explorer")
        .arg(&target)
        .spawn()
        .map_err(|e| format!("打开目录失败: {}", e))?;
    Ok(())
}

// ── Notes ──

#[tauri::command]
pub fn get_note(state: State<'_, AppState>, paper_id: i64) -> Result<Option<Note>, String> {
    with_db(&state, |conn| notes::get_note_by_paper(conn, paper_id))
}

#[tauri::command]
pub fn save_note(
    state: State<'_, AppState>,
    paper_id: i64,
    content: String,
) -> Result<Note, String> {
    with_db(&state, |conn| notes::save_note(conn, paper_id, &content))
}

#[tauri::command]
pub fn delete_note(state: State<'_, AppState>, paper_id: i64) -> Result<(), String> {
    with_db(&state, |conn| notes::delete_note(conn, paper_id))
}

/// List recently read papers (ordered by reader_state.updated_at DESC, max 20).
#[tauri::command]
pub fn list_recent_papers(state: State<'_, AppState>) -> Result<Vec<Paper>, String> {
    with_db(&state, |conn| papers::list_recent_papers(conn))
}
