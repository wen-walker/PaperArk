use super::{get_library_root, with_db, AppState};
use crate::db::{collections, papers};
use crate::services::zotero;
use serde::Serialize;
use std::path::PathBuf;
use tauri::{AppHandle, Emitter, State};

// ── Progress event ──

#[derive(Debug, Clone, Serialize)]
pub struct ImportProgressEvent {
    pub current: usize,
    pub total: usize,
    pub skipped: usize,
    pub failed: usize,
    pub message: String,
}

// ── Commands ──

/// Auto-detect Zotero data directory.
#[tauri::command]
pub fn detect_zotero_dir() -> Result<Option<String>, String> {
    Ok(zotero::detect_zotero_dir().map(|p| p.to_string_lossy().to_string()))
}

/// List Zotero collections as a tree.
#[tauri::command]
pub fn list_zotero_collections(data_dir: String) -> Result<Vec<zotero::ZoteroCollection>, String> {
    zotero::list_collections(&PathBuf::from(&data_dir))
}

/// List Zotero items with PDF attachments, optionally filtered by collection and/or search.
#[tauri::command]
pub fn list_zotero_items(
    data_dir: String,
    collection_id: Option<i64>,
    search: Option<String>,
) -> Result<Vec<zotero::ZoteroItem>, String> {
    zotero::list_items(&PathBuf::from(&data_dir), collection_id, search.as_deref())
}

/// Import selected Zotero items into PaperArk.
///
/// `item_keys` — list of Zotero item keys to import.
/// `target_collection_id` — if provided, all papers go here (PaperArk collection ID).
/// `preserve_structure` — if true, Zotero collections are mapped to PaperArk collections.
#[tauri::command]
pub async fn import_zotero_items(
    app: AppHandle,
    state: State<'_, AppState>,
    data_dir: String,
    item_keys: Vec<String>,
    target_collection_id: Option<i64>,
    preserve_structure: bool,
) -> Result<ImportSummary, String> {
    let library_root = get_library_root(&state)?;
    let papers_dir = library_root.join("papers");
    std::fs::create_dir_all(&papers_dir).map_err(|e| e.to_string())?;

    let all_items = zotero::list_items(&PathBuf::from(&data_dir), None, None)?;
    let selected: Vec<&zotero::ZoteroItem> = all_items
        .iter()
        .filter(|it| item_keys.contains(&it.key))
        .collect();

    let total = selected.len();
    let mut imported = 0usize;
    let mut skipped = 0usize;
    let mut failed = 0usize;
    let mut messages: Vec<String> = Vec::new();

    // Pre-fetch existing DOIs for dedup
    let existing_dois = with_db(&state, |conn| papers::get_all_dois(conn))?;

    // Build Zotero collection ID -> name map for preserve_structure
    let zotero_col_name: std::collections::HashMap<i64, String> = if preserve_structure {
        zotero::list_collections(&PathBuf::from(&data_dir))
            .map(|cs| flatten_ids(&cs))
            .unwrap_or_default()
    } else {
        std::collections::HashMap::new()
    };

    // Cache for: Zotero collection ID -> PaperArk collection ID
    let mut col_id_map: std::collections::HashMap<i64, i64> = std::collections::HashMap::new();

    let emit_progress =
        |app: &AppHandle, current: usize, skipped_now: usize, failed_now: usize, msg: &str| {
            let _ = app.emit(
                "import-progress",
                ImportProgressEvent {
                    current,
                    total,
                    skipped: skipped_now,
                    failed: failed_now,
                    message: msg.to_string(),
                },
            );
        };

    // Lock the DB once for the entire import
    let db_opt = state.db.lock().map_err(|e| e.to_string())?;
    let db = db_opt
        .as_ref()
        .ok_or_else(|| "Database not opened.".to_string())?;
    let conn = db.conn.lock().map_err(|e| e.to_string())?;

    for (i, item) in selected.iter().enumerate() {
        // Dedup: skip by DOI (case-insensitive)
        if !item.doi.is_empty() && existing_dois.contains(&item.doi.to_lowercase()) {
            skipped += 1;
            let msg = format!("跳过 (已有DOI): {}", item.title);
            messages.push(msg.clone());
            log::info!("Zotero import: {}", msg);
            emit_progress(&app, i + 1, skipped, failed, &msg);
            continue;
        }

        // Copy PDF
        let pdf_source = match &item.pdf_path {
            Some(p) => PathBuf::from(p),
            None => {
                failed += 1;
                let msg = format!("无 PDF: {}", item.title);
                messages.push(msg.clone());
                log::warn!("Zotero import: {}", msg);
                emit_progress(&app, i + 1, skipped, failed, &msg);
                continue;
            }
        };

        if !pdf_source.exists() {
            failed += 1;
            let msg = format!("文件缺失: {} ({})", item.title, pdf_source.display());
            messages.push(msg.clone());
            log::warn!("Zotero import: {}", msg);
            emit_progress(&app, i + 1, skipped, failed, &msg);
            continue;
        }

        let uuid_str = uuid::Uuid::new_v4().to_string();
        let paper_dir = papers_dir.join(&uuid_str);
        std::fs::create_dir_all(&paper_dir).map_err(|e| format!("创建目录失败: {}", e))?;
        let ext = pdf_source
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("pdf");
        let uuid_name = format!("{}.{}", uuid_str, ext);
        let dest = paper_dir.join(&uuid_name);
        let rel_path = format!("{}/{}", uuid_str, uuid_name);

        if let Err(e) = std::fs::copy(&pdf_source, &dest) {
            failed += 1;
            let msg = format!("拷贝失败: {} → {}", item.title, e);
            messages.push(msg.clone());
            log::error!("Zotero import: {}", msg);
            emit_progress(&app, i + 1, skipped, failed, &msg);
            continue;
        }

        let file_size = dest.metadata().map(|m| m.len() as i64).unwrap_or(0);

        // Preserve every Zotero source collection while inserting only one
        // PaperArk paper/PDF. Duplicate mappings collapse via the join-table key.
        let mut final_collection_ids = Vec::new();
        if preserve_structure {
            for zid in &item.collection_ids {
                let mapped = if let Some(&pid) = col_id_map.get(zid) {
                    Some(pid)
                } else if let Some(name) = zotero_col_name.get(zid) {
                    match collections::create_collection(&conn, name, target_collection_id) {
                        Ok(c) => {
                            let pid = c.id;
                            col_id_map.insert(*zid, pid);
                            Some(pid)
                        }
                        Err(e) => {
                            log::warn!("Failed to create collection '{}': {}", name, e);
                            target_collection_id
                        }
                    }
                } else {
                    target_collection_id
                };
                if let Some(pid) = mapped {
                    if !final_collection_ids.contains(&pid) {
                        final_collection_ids.push(pid);
                    }
                }
            }
            if final_collection_ids.is_empty() {
                if let Some(target) = target_collection_id {
                    final_collection_ids.push(target);
                }
            }
        } else if let Some(target) = target_collection_id {
            final_collection_ids.push(target);
        }

        // Insert paper
        match papers::insert_paper_with_collections(
            &conn,
            item.title.trim(),
            item.authors.trim(),
            item.year,
            item.journal.trim(),
            item.doi.trim(),
            item.abstract_text.trim(),
            item.keywords.trim(),
            &rel_path,
            file_size,
            &final_collection_ids,
        ) {
            Ok(_paper) => {
                imported += 1;
                log::info!("Zotero import: '{}' → paper #{}", item.title, _paper.id);
                emit_progress(
                    &app,
                    i + 1,
                    skipped,
                    failed,
                    &format!("已导入: {}", item.title),
                );
            }
            Err(e) => {
                failed += 1;
                let msg = format!("写入数据库失败: {} — {}", item.title, e);
                messages.push(msg.clone());
                log::error!("Zotero import: {}", msg);
                // Clean up the copied file on insert failure
                let _ = std::fs::remove_dir_all(&paper_dir);
                emit_progress(
                    &app,
                    i + 1,
                    skipped,
                    failed,
                    &format!("失败: {}", item.title),
                );
                continue;
            }
        }
    }

    Ok(ImportSummary {
        imported,
        skipped,
        failed,
        messages,
    })
}

#[derive(Debug, Clone, Serialize)]
pub struct ImportSummary {
    pub imported: usize,
    pub skipped: usize,
    pub failed: usize,
    pub messages: Vec<String>,
}

/// Flatten a nested collection tree into id→name map.
fn flatten_ids(collections: &[zotero::ZoteroCollection]) -> std::collections::HashMap<i64, String> {
    let mut map = std::collections::HashMap::new();
    fn recurse(cs: &[zotero::ZoteroCollection], out: &mut std::collections::HashMap<i64, String>) {
        for c in cs {
            out.insert(c.id, c.name.clone());
            if let Some(ref children) = c.children {
                recurse(children, out);
            }
        }
    }
    recurse(collections, &mut map);
    map
}
