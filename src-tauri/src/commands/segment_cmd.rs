use super::{get_library_root, with_db, AppState};
use crate::db::{config, papers, segments};
use crate::services::{
    crypto,
    mineru::{ExtractionResult, MinerUClient},
};
use serde::Serialize;
use std::{
    fs,
    path::{Path, PathBuf},
};
use tauri::{Emitter, Manager, State};
use tokio::sync::oneshot;

const CANCELLED: &str = "已停止本地提取";

struct ExtractionJob<'a> {
    state: &'a AppState,
    paper_id: i64,
}

impl Drop for ExtractionJob<'_> {
    fn drop(&mut self) {
        if let Ok(mut jobs) = self.state.extraction_jobs.lock() {
            jobs.remove(&self.paper_id);
        }
    }
}

#[derive(Clone, Serialize)]
struct ExtractionProgress<'a> {
    paper_id: i64,
    percent: u32,
    message: &'a str,
    finished: bool,
    error: Option<&'a str>,
}

fn paper_stem(file_path: &str) -> Result<&str, String> {
    Path::new(file_path)
        .file_stem()
        .and_then(|stem| stem.to_str())
        .ok_or_else(|| "PDF 路径格式无效".into())
}

fn recover_extraction_status(
    conn: &rusqlite::Connection,
    library_root: &Path,
    paper: &papers::Paper,
) -> Result<String, String> {
    if paper.extraction_status != "processing" {
        return Ok(paper.extraction_status.clone());
    }
    // Older versions could leave a persisted processing status after interruption.
    let has_segments: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM paper_segments WHERE paper_id = ?1)",
            [paper.id],
            |row| row.get(0),
        )
        .map_err(|error| error.to_string())?;
    let stem = paper_stem(&paper.file_path)?;
    let has_markdown = library_root
        .join("papers")
        .join(stem)
        .join(format!("{stem}.md"))
        .is_file();
    let status = if has_segments || has_markdown {
        "done"
    } else {
        "failed"
    };
    papers::update_extraction_status(conn, paper.id, status)?;
    Ok(status.into())
}

fn stored_extraction_directory(
    conn: &rusqlite::Connection,
    paper_id: i64,
) -> Result<Option<String>, String> {
    conn.query_row(
        "SELECT extraction_dir FROM papers WHERE id = ?1",
        [paper_id],
        |row| row.get(0),
    )
    .map_err(|error| error.to_string())
}

fn get_extraction_directory(state: &AppState, paper_id: i64) -> Result<(PathBuf, String), String> {
    let library_root = get_library_root(state)?;
    with_db(state, |conn| {
        let paper = papers::get_paper(conn, paper_id)?;
        let stem = paper_stem(&paper.file_path)?.to_string();
        let root = library_root.join("papers").join(&stem);
        let dir = match stored_extraction_directory(conn, paper_id)? {
            Some(name) => root.join(name),
            None => root,
        };
        Ok((dir, stem))
    })
}

struct StagedExtraction {
    dir: PathBuf,
    name: String,
    segments: Vec<segments::NewSegment>,
    committed: bool,
}

impl StagedExtraction {
    fn keep(mut self) {
        self.committed = true;
    }
}

impl Drop for StagedExtraction {
    fn drop(&mut self) {
        if !self.committed {
            let _ = fs::remove_dir_all(&self.dir);
        }
    }
}

fn stage_extraction(
    paper_dir: &Path,
    stem: &str,
    zip: Vec<u8>,
    result: ExtractionResult,
) -> Result<StagedExtraction, String> {
    let name = format!("extraction-{}", uuid::Uuid::new_v4());
    let dir = paper_dir.join(&name);
    fs::create_dir(&dir).map_err(|error| format!("创建提取结果目录失败: {error}"))?;
    let mut staged = StagedExtraction {
        dir,
        name,
        segments: Vec::new(),
        committed: false,
    };
    let dir = &staged.dir;
    fs::write(dir.join(format!("{stem}.zip")), zip)
        .map_err(|error| format!("保存结果 ZIP 失败: {error}"))?;
    if !result.markdown.is_empty() {
        fs::write(dir.join(format!("{stem}.md")), result.markdown)
            .map_err(|error| format!("保存 Markdown 失败: {error}"))?;
    }
    if let Some(layout) = result.layout_raw {
        fs::write(dir.join("layout.json"), layout)
            .map_err(|error| format!("保存布局文件失败: {error}"))?;
    }
    if !result.images.is_empty() {
        let images_dir = dir.join("images");
        fs::create_dir(&images_dir).map_err(|error| format!("创建图片目录失败: {error}"))?;
        for image in result.images {
            let filename = Path::new(&image.path)
                .file_name()
                .ok_or("提取图片文件名无效")?;
            fs::write(images_dir.join(filename), image.bytes)
                .map_err(|error| format!("保存图片失败: {error}"))?;
        }
    }

    let new_segments: Vec<_> = result
        .items
        .into_iter()
        .enumerate()
        .map(|(index, item)| {
            let [bbox_x0, bbox_y0, bbox_x1, bbox_y1] = item.bbox.unwrap_or_default();
            segments::NewSegment {
                page_no: item.page_idx.unwrap_or(0) + 1,
                block_no: if item.index != 0 {
                    item.index
                } else {
                    index as i32
                },
                seg_type: item.seg_type().to_string(),
                level: item.level,
                text: item.text,
                bbox_x0,
                bbox_y0,
                bbox_x1,
                bbox_y1,
                page_width: item.page_width,
                page_height: item.page_height,
                content: item.content,
            }
        })
        .collect();

    staged.segments = new_segments;
    Ok(staged)
}

fn publish_extraction(
    conn: &rusqlite::Connection,
    paper_id: i64,
    name: &str,
    new_segments: &[segments::NewSegment],
) -> Result<Option<String>, String> {
    if papers::get_paper(conn, paper_id)?.deleted {
        return Err("文献已移入回收站，提取结果未保存".into());
    }
    // Readers keep using the previous files until this transaction switches
    // the active directory and replaces the segments together.
    let previous = stored_extraction_directory(conn, paper_id)?;
    let tx = conn
        .unchecked_transaction()
        .map_err(|error| error.to_string())?;
    segments::delete_segments(&tx, paper_id)?;
    segments::insert_segments(&tx, paper_id, new_segments)?;
    tx.execute(
        "UPDATE papers SET extraction_dir = ?1 WHERE id = ?2",
        rusqlite::params![name, paper_id],
    )
    .map_err(|error| error.to_string())?;
    papers::update_extraction_status(&tx, paper_id, "done")?;
    tx.commit().map_err(|error| error.to_string())?;
    Ok(previous)
}

#[tauri::command]
pub async fn start_extraction(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    paper_id: i64,
) -> Result<(), String> {
    let (cancel, mut cancelled) = oneshot::channel();
    {
        let mut jobs = state.extraction_jobs.lock().map_err(|e| e.to_string())?;
        if jobs.contains_key(&paper_id) {
            return Err("这篇文献正在提取，请等待当前任务结束".into());
        }
        jobs.insert(paper_id, Some(cancel));
    }
    let job = ExtractionJob {
        state: &state,
        paper_id,
    };
    let library_root = get_library_root(&state)?;
    let (paper, previous_status) = with_db(&state, |conn| {
        let paper = papers::get_paper(conn, paper_id)?;
        if paper.deleted {
            return Err("文献已移入回收站，无法提取".into());
        }
        let previous_status = recover_extraction_status(conn, &library_root, &paper)?;
        Ok((paper, previous_status))
    })?;
    let stem = paper_stem(&paper.file_path)?.to_string();
    let paper_dir = library_root.join("papers").join(&stem);
    let pdf_path = library_root.join("papers").join(&paper.file_path);
    let progress = |percent, message: &str| {
        let _ = app.emit(
            "extraction-progress",
            ExtractionProgress {
                paper_id,
                percent,
                message,
                finished: false,
                error: None,
            },
        );
    };

    let result: Result<(), String> = async {
        let raw = with_db(&state, |conn| config::get_config(conn, "mineru_api_key"))?
            .filter(|key| !key.trim().is_empty())
            .ok_or("MinerU API Token 未配置，请在设置中填写")?;
        let token = crypto::decrypt(&raw).unwrap_or(raw);
        let client = MinerUClient::new(token)?;
        let (zip, extracted) = tokio::select! {
            biased;
            _ = &mut cancelled => return Err(CANCELLED.into()),
            result = client.extract_pdf(&pdf_path, &progress) => result?,
        };

        progress(95, "正在写入提取文件…");
        let target_dir = paper_dir.clone();
        let write_files = tokio::task::spawn_blocking(move || {
            stage_extraction(&target_dir, &stem, zip, extracted)
        });
        let staged = tokio::select! {
            biased;
            _ = &mut cancelled => return Err(CANCELLED.into()),
            result = tokio::time::timeout(std::time::Duration::from_secs(60), write_files) => {
                result.map_err(|_| "写入提取文件超时，请检查文献库所在磁盘后重试")?
                    .map_err(|error| format!("写入提取文件异常: {error}"))??
            },
        };

        {
            let mut jobs = state.extraction_jobs.lock().map_err(|e| e.to_string())?;
            // A cancellation is accepted until the result is ready to commit.
            if jobs.get_mut(&paper_id).and_then(Option::take).is_none() {
                return Err(CANCELLED.into());
            }
        }
        progress(98, "正在保存提取结果…");
        let save_app = app.clone();
        tokio::task::spawn_blocking(move || {
            let previous = with_db(&save_app.state::<AppState>(), |conn| {
                publish_extraction(conn, paper_id, &staged.name, &staged.segments)
            })?;
            staged.keep();

            if let Some(previous) = previous {
                // Only clean up versioned directories created by PaperArk.
                if previous
                    .strip_prefix("extraction-")
                    .is_some_and(|id| uuid::Uuid::parse_str(id).is_ok())
                {
                    tokio::task::spawn_blocking(move || {
                        let _ = fs::remove_dir_all(paper_dir.join(previous));
                    });
                }
            }
            Ok(())
        })
        .await
        .map_err(|error| format!("保存提取结果异常: {error}"))?
    }
    .await;

    if let Err(error) = &result {
        if error != CANCELLED && previous_status != "done" {
            if let Err(status_error) = with_db(&state, |conn| {
                papers::update_extraction_status(conn, paper_id, "failed")
            }) {
                log::error!(
                    "Failed to record extraction failure for paper {paper_id}: {status_error}"
                );
            }
        }
    }
    drop(job);
    let _ = app.emit(
        "extraction-progress",
        ExtractionProgress {
            paper_id,
            percent: if result.is_ok() { 100 } else { 0 },
            message: if result.is_ok() {
                "提取完成"
            } else {
                "提取已结束"
            },
            finished: true,
            error: result.as_ref().err().map(String::as_str),
        },
    );
    result
}

#[tauri::command]
pub fn cancel_extraction(state: State<'_, AppState>, paper_id: i64) -> Result<(), String> {
    let mut jobs = state
        .extraction_jobs
        .lock()
        .map_err(|error| error.to_string())?;
    if let Some(cancel) = jobs.get_mut(&paper_id) {
        let sender = cancel.take().ok_or("提取即将结束，正在取消或保存结果")?;
        sender
            .send(())
            .map_err(|_| "提取即将结束，请稍候".to_string())?;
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
    let (dir, stem) = get_extraction_directory(&state, paper_id)?;
    let md_path = dir.join(format!("{stem}.md"));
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
    let jobs = state.extraction_jobs.lock().map_err(|e| e.to_string())?;
    if jobs.contains_key(&paper_id) {
        return Ok("processing".into());
    }
    let library_root = get_library_root(&state)?;
    with_db(&state, |conn| {
        let paper = papers::get_paper(conn, paper_id)?;
        recover_extraction_status(conn, &library_root, &paper)
    })
}

/// Return the absolute file path of an extraction image (for use with convertFileSrc).
#[tauri::command]
pub fn get_extraction_image_path(
    state: State<'_, AppState>,
    paper_id: i64,
    relative_path: String,
) -> Result<String, String> {
    let (dir, _) = get_extraction_directory(&state, paper_id)?;
    let img_path = dir.join(relative_path.trim_start_matches(['/', '\\']));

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
    let (dir, _) = get_extraction_directory(&state, paper_id)?;
    let img_path = dir.join(relative_path.trim_start_matches(['/', '\\']));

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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Database;

    #[test]
    fn failed_replacement_keeps_previous_segments_and_directory() {
        let database = Database::open(Path::new(":memory:")).unwrap();
        let conn = database.conn.lock().unwrap();
        conn.execute_batch(
            "INSERT INTO papers (id, file_path, extraction_status, extraction_dir)
             VALUES (1, 'paper.pdf', 'done', 'previous');
             INSERT INTO paper_segments (paper_id, page_no, block_no, text, bbox_x0, bbox_y0, bbox_x1, bbox_y1)
             VALUES (1, 1, 1, 'Previous paragraph', 0, 0, 1, 1);
             CREATE TRIGGER fail_result_update BEFORE UPDATE OF extraction_dir ON papers
             BEGIN SELECT RAISE(ABORT, 'simulated write failure'); END;",
        ).unwrap();

        assert!(publish_extraction(&conn, 1, "replacement", &[]).is_err());
        assert_eq!(
            stored_extraction_directory(&conn, 1).unwrap().as_deref(),
            Some("previous")
        );
        assert_eq!(
            segments::list_segments(&conn, 1).unwrap()[0].text,
            "Previous paragraph"
        );
        assert_eq!(
            papers::get_paper(&conn, 1).unwrap().extraction_status,
            "done"
        );
    }

    #[test]
    fn legacy_processing_status_recovers_on_opening_a_paper() {
        let database = Database::open(Path::new(":memory:")).unwrap();
        let conn = database.conn.lock().unwrap();
        conn.execute_batch(
            "INSERT INTO papers (id, file_path, extraction_status)
             VALUES (1, 'first.pdf', 'processing'), (2, 'second.pdf', 'processing');
             INSERT INTO paper_segments (paper_id, page_no, block_no, text, bbox_x0, bbox_y0, bbox_x1, bbox_y1)
             VALUES (2, 1, 1, 'Previous paragraph', 0, 0, 1, 1);",
        ).unwrap();
        let root = Path::new("unused-test-library");
        for (paper_id, expected) in [(1, "failed"), (2, "done")] {
            let paper = papers::get_paper(&conn, paper_id).unwrap();
            assert_eq!(
                recover_extraction_status(&conn, root, &paper).unwrap(),
                expected
            );
            assert_eq!(
                papers::get_paper(&conn, paper_id)
                    .unwrap()
                    .extraction_status,
                expected
            );
        }
    }
}
