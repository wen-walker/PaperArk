use super::{get_library_root, with_db, AppState};
use crate::db::{config, papers, segments};
use crate::services::{crypto, mineru::MinerUClient};
use tauri::State;

/// Read a paper file's stem (UUID) from its file_path.
fn paper_stem(file_path: &str) -> Option<&str> {
    std::path::Path::new(file_path)
        .file_stem()
        .and_then(|s| s.to_str())
}

/// Start MinerU extraction for a paper.
#[tauri::command]
pub async fn start_extraction(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    paper_id: i64,
) -> Result<(), String> {
    // Single DB read for all preparation data
    let (api_key_raw, paper) = super::with_db(&state, |conn| {
        let raw = config::get_config(conn, "mineru_api_key")?
            .filter(|k| !k.is_empty())
            .ok_or_else(|| "MinerU API Token 未配置，请在设置中填写".to_string())?;
        let paper = papers::get_paper(conn, paper_id)?;
        Ok((raw, paper))
    })?;
    let api_key = crypto::decrypt(&api_key_raw).unwrap_or(api_key_raw);
    let library_root = get_library_root(&state)?;
    let pdf_path = library_root.join("papers").join(&paper.file_path);
    let stem = paper_stem(&paper.file_path)
        .unwrap_or("extracted")
        .to_string();
    let zip_save_path = library_root
        .join("papers")
        .join(&stem)
        .join(format!("{}.zip", stem));

    // Update status to processing
    super::with_db(&state, |conn| {
        papers::update_extraction_status(conn, paper_id, "processing")
    })?;

    let client = MinerUClient::new(api_key);

    match client
        .extract_pdf(&pdf_path, Some(&zip_save_path), &app)
        .await
    {
        Ok(result) => {
            // Save to papers/{stem}/ directory
            let paper_dir = library_root.join("papers").join(&stem);
            std::fs::create_dir_all(&paper_dir).ok();

            // Save Markdown
            if !result.markdown.is_empty() {
                let md_path = paper_dir.join(format!("{}.md", &stem));
                std::fs::write(&md_path, &result.markdown)
                    .map_err(|e| format!("保存 Markdown 失败: {}", e))?;
            }

            // Save extracted images
            if !result.images.is_empty() {
                let img_dir = paper_dir.join("images");
                std::fs::create_dir_all(&img_dir).ok();
                for img in &result.images {
                    let filename = std::path::Path::new(&img.path)
                        .file_name()
                        .unwrap_or_default();
                    std::fs::write(img_dir.join(filename), &img.bytes)
                        .map_err(|e| format!("保存图片失败: {}", e))?;
                }
            }

            // Save layout.json locally
            if let Some(ref layout_bytes) = result.layout_raw {
                std::fs::write(paper_dir.join("layout.json"), layout_bytes)
                    .map_err(|e| format!("保存 layout.json 失败: {}", e))?;
            }

            // Insert segments with bbox
            let new_segs: Vec<segments::NewSegment> = result
                .items
                .iter()
                .enumerate()
                .map(|(i, item)| {
                    let bbox = item.bbox.unwrap_or([0.0, 0.0, 0.0, 0.0]);
                    segments::NewSegment {
                        paper_id,
                        page_no: item.page_idx.unwrap_or(0) + 1,
                        block_no: if item.index != 0 {
                            item.index
                        } else {
                            i as i32
                        },
                        seg_type: item.seg_type().to_string(),
                        level: item.level,
                        text: item.text.clone(),
                        bbox_x0: bbox[0],
                        bbox_y0: bbox[1],
                        bbox_x1: bbox[2],
                        bbox_y1: bbox[3],
                        page_width: item.page_width,
                        page_height: item.page_height,
                        content: item.content.clone(),
                    }
                })
                .collect();

            super::with_db(&state, |conn| {
                segments::delete_segments(conn, paper_id).ok();
                let count = segments::insert_segments(conn, paper_id, &new_segs)?;
                log::info!("Inserted {} segments for paper {}", count, paper_id);
                papers::update_extraction_status(conn, paper_id, "done")
            })?;
        }
        Err(e) => {
            super::with_db(&state, |conn| {
                papers::update_extraction_status(conn, paper_id, "failed")
            })?;
            log::error!("Extraction failed for paper {}: {}", paper_id, e);
            return Err(e);
        }
    }

    Ok(())
}

/// Get all segments for a paper.
#[tauri::command]
pub fn list_segments(
    state: State<'_, AppState>,
    paper_id: i64,
) -> Result<Vec<segments::PaperSegment>, String> {
    with_db(&state, |conn| segments::list_segments(conn, paper_id))
}

/// Get extracted Markdown content for a paper.
#[tauri::command]
pub fn get_paper_markdown(
    state: State<'_, AppState>,
    paper_id: i64,
) -> Result<Option<String>, String> {
    let library_root = get_library_root(&state)?;

    let stem = {
        let db_opt = state.db.lock().map_err(|e| e.to_string())?;
        let db = db_opt
            .as_ref()
            .ok_or_else(|| "Database not opened.".to_string())?;
        let conn = db.conn.lock().map_err(|e| e.to_string())?;
        let paper = crate::db::papers::get_paper(&conn, paper_id)?;
        paper_stem(&paper.file_path)
            .unwrap_or("extracted")
            .to_string()
    };

    let md_path = library_root
        .join("papers")
        .join(&stem)
        .join(format!("{}.md", stem));
    if md_path.exists() {
        let content =
            std::fs::read_to_string(&md_path).map_err(|e| format!("读取 Markdown 失败: {}", e))?;
        Ok(Some(content))
    } else {
        Ok(None)
    }
}

/// Get the extraction status for a paper.
#[tauri::command]
pub fn get_extraction_status(state: State<'_, AppState>, paper_id: i64) -> Result<String, String> {
    with_db(&state, |conn| {
        papers::get_paper(conn, paper_id).map(|p| p.extraction_status)
    })
}

/// Return the absolute file path of an extraction image (for use with convertFileSrc).
#[tauri::command]
pub fn get_extraction_image_path(
    state: State<'_, AppState>,
    paper_id: i64,
    relative_path: String,
) -> Result<String, String> {
    let library_root = get_library_root(&state)?;

    let stem = {
        let db_opt = state.db.lock().map_err(|e| e.to_string())?;
        let db = db_opt
            .as_ref()
            .ok_or_else(|| "Database not opened.".to_string())?;
        let conn = db.conn.lock().map_err(|e| e.to_string())?;
        let paper = crate::db::papers::get_paper(&conn, paper_id)?;
        paper_stem(&paper.file_path)
            .unwrap_or("extracted")
            .to_string()
    };

    let clean = relative_path
        .trim_start_matches('/')
        .trim_start_matches('\\');
    let img_path = library_root.join("papers").join(&stem).join(clean);

    if !img_path.exists() {
        return Err(format!("图片不存在: {}", img_path.display()));
    }

    Ok(img_path.to_string_lossy().to_string())
}

/// Read an extraction image file and return as base64 data URI.
#[tauri::command]
pub fn get_extraction_image_base64(
    state: State<'_, AppState>,
    paper_id: i64,
    relative_path: String,
) -> Result<String, String> {
    let library_root = get_library_root(&state)?;

    let stem = {
        let db_opt = state.db.lock().map_err(|e| e.to_string())?;
        let db = db_opt
            .as_ref()
            .ok_or_else(|| "Database not opened.".to_string())?;
        let conn = db.conn.lock().map_err(|e| e.to_string())?;
        let paper = crate::db::papers::get_paper(&conn, paper_id)?;
        paper_stem(&paper.file_path)
            .unwrap_or("extracted")
            .to_string()
    };

    let clean = relative_path
        .trim_start_matches('/')
        .trim_start_matches('\\');
    let img_path = library_root.join("papers").join(&stem).join(clean);

    let bytes = std::fs::read(&img_path)
        .map_err(|e| format!("读取图片失败 ({}): {}", img_path.display(), e))?;

    // Detect mime type from extension
    let mime = img_path
        .extension()
        .and_then(|e| e.to_str())
        .map(|ext| match ext.to_lowercase().as_str() {
            "png" => "image/png",
            "jpg" | "jpeg" => "image/jpeg",
            "webp" => "image/webp",
            "bmp" => "image/bmp",
            _ => "image/jpeg",
        })
        .unwrap_or("image/jpeg");

    use base64::Engine;
    let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Ok(format!("data:{};base64,{}", mime, b64))
}
