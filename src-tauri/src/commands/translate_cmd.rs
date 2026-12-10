use super::{with_db, AppState};
use crate::db::{papers, segments, translations};
use crate::services::{ai_provider, deepseek};
use futures_util::StreamExt;
use serde::Serialize;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, State};

fn optional_context_value(value: &str) -> Option<String> {
    let trimmed = value.trim();
    (!trimmed.is_empty()).then(|| trimmed.to_string())
}

fn normalized_heading(value: &str) -> String {
    value
        .chars()
        .filter(|character| character.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

fn valid_section_heading(text: &str, paper_title: &str) -> Option<String> {
    let compact = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if compact.is_empty() || compact.chars().count() > 120 {
        return None;
    }
    if normalized_heading(&compact) == normalized_heading(paper_title) {
        return None;
    }
    let lower = compact.to_lowercase();
    if lower.starts_with("figure ")
        || lower.starts_with("figure.")
        || lower.starts_with("fig. ")
        || lower.starts_with("table ")
        || lower.starts_with("table.")
    {
        return None;
    }
    Some(compact)
}

/// Resolve the section context that applies *before* each segment. Inserting
/// the context before processing a title means a title is translated using its
/// parents, while following body text sees that title as its current section.
fn build_section_contexts(
    ordered_segments: &[segments::PaperSegment],
    paper_title: &str,
) -> HashMap<i64, String> {
    let mut result = HashMap::new();
    let mut stack: Vec<(i32, String)> = Vec::new();

    for segment in ordered_segments {
        let heading = (segment.seg_type == "title")
            .then(|| valid_section_heading(&segment.text, paper_title))
            .flatten();
        if heading.is_some() {
            let level = segment.level.max(1);
            while stack
                .last()
                .is_some_and(|(previous_level, _)| *previous_level >= level)
            {
                stack.pop();
            }
        }

        let current = stack
            .iter()
            .rev()
            .take(2)
            .map(|(_, title)| title.as_str())
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .collect::<Vec<_>>()
            .join(" > ");
        if !current.is_empty() {
            result.insert(segment.id, current);
        }

        if let Some(title) = heading {
            stack.push((segment.level.max(1), title));
        }
    }

    result
}

fn translation_context(
    paper: &papers::Paper,
    section_path: Option<String>,
) -> deepseek::TranslationContext {
    deepseek::TranslationContext {
        paper_title: optional_context_value(&paper.title),
        research_field: optional_context_value(&paper.research_field),
        section_path,
    }
}

/// Event payload for streaming translation chunks.
#[derive(Debug, Clone, Serialize)]
pub struct TranslationChunkEvent {
    pub segment_id: i64,
    pub chunk: String,
    pub done: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// Event payload for streaming title translation.
#[derive(Debug, Clone, Serialize)]
pub struct TitleTranslationChunkEvent {
    pub paper_id: i64,
    pub chunk: String,
    pub done: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// Event payload for streaming abstract translation.
#[derive(Debug, Clone, Serialize)]
pub struct AbstractTranslationChunkEvent {
    pub paper_id: i64,
    pub chunk: String,
    pub done: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// Start streaming translation for a segment. Results are delivered via events.
/// The frontend should call `save_translation` after receiving `done: true`.
#[tauri::command]
pub async fn translate_segment(
    app: AppHandle,
    state: State<'_, AppState>,
    segment_id: i64,
) -> Result<(), String> {
    // 1. Check cache first
    let cached = with_db(&state, |conn| {
        translations::get_translation(conn, segment_id)
    })?;

    if let Some(t) = cached {
        let _ = app.emit(
            "translation-chunk",
            TranslationChunkEvent {
                segment_id,
                chunk: t.target_text,
                done: true,
                error: None,
            },
        );
        return Ok(());
    }

    // 2. Get segment text, context and active AI provider.
    let (segment_text, translation_context, provider) = with_db(&state, |conn| {
        let segment = segments::get_segment(conn, segment_id)?;
        let paper = papers::get_paper(conn, segment.paper_id)?;
        let ordered_segments = segments::list_segments(conn, segment.paper_id)?;
        let section_path =
            build_section_contexts(&ordered_segments, &paper.title).remove(&segment_id);
        Ok((
            segment.text,
            translation_context(&paper, section_path),
            ai_provider::get_active(conn)?,
        ))
    })?;

    // 3. Spawn background task for SSE streaming
    let app_clone = app.clone();
    let seg_id = segment_id;

    tokio::spawn(async move {
        match deepseek::translate_stream(&provider, &segment_text, Some(&translation_context)).await
        {
            Ok(mut stream) => {
                while let Some(chunk_result) = stream.next().await {
                    match chunk_result {
                        Ok(chunk) => {
                            let _ = app_clone.emit(
                                "translation-chunk",
                                TranslationChunkEvent {
                                    segment_id: seg_id,
                                    chunk,
                                    done: false,
                                    error: None,
                                },
                            );
                        }
                        Err(e) => {
                            if e == "empty_chunk" {
                                continue;
                            }
                            let _ = app_clone.emit(
                                "translation-chunk",
                                TranslationChunkEvent {
                                    segment_id: seg_id,
                                    chunk: String::new(),
                                    done: true,
                                    error: Some(e),
                                },
                            );
                            return;
                        }
                    }
                }
                // Signal completion
                let _ = app_clone.emit(
                    "translation-chunk",
                    TranslationChunkEvent {
                        segment_id: seg_id,
                        chunk: String::new(),
                        done: true,
                        error: None,
                    },
                );
            }
            Err(e) => {
                let _ = app_clone.emit(
                    "translation-chunk",
                    TranslationChunkEvent {
                        segment_id: seg_id,
                        chunk: String::new(),
                        done: true,
                        error: Some(e),
                    },
                );
            }
        }
    });

    Ok(())
}

/// Save a completed translation to the cache.
#[tauri::command]
pub fn save_translation(
    state: State<'_, AppState>,
    segment_id: i64,
    source_text: String,
    target_text: String,
) -> Result<translations::Translation, String> {
    with_db(&state, |conn| {
        translations::save_translation(
            conn,
            segment_id,
            &source_text,
            &target_text,
            "deepseek-chat",
        )
    })
}

/// Get cached translation for a segment.
#[tauri::command]
pub fn get_translation(
    state: State<'_, AppState>,
    segment_id: i64,
) -> Result<Option<translations::Translation>, String> {
    with_db(&state, |conn| {
        translations::get_translation(conn, segment_id)
    })
}

/// Delete cached translation (for retry).
#[tauri::command]
pub fn delete_translation(state: State<'_, AppState>, segment_id: i64) -> Result<(), String> {
    with_db(&state, |conn| {
        translations::delete_translation(conn, segment_id)
    })
}

/// Event payload for full-paper translation progress.
#[derive(Debug, Clone, Serialize)]
pub struct PaperTranslationProgress {
    pub paper_id: i64,
    pub current: i64,
    pub total: i64,
}

/// Event payload when a full-paper translation batch finishes.
#[derive(Debug, Clone, Serialize)]
pub struct PaperTranslationFinished {
    pub paper_id: i64,
    pub translated: i64,
    pub skipped: i64,
    pub failed: i64,
    pub cancelled: bool,
}

/// Translate all untranslated segments of a paper, in reading order.
/// Reuses the per-segment `translation-chunk` event so the frontend renders and
/// caches each segment exactly as it does for single-segment translation.
/// Already-cached segments are emitted immediately (counted as `skipped`) and not
/// re-requested. Segments are processed sequentially to respect API rate limits.
#[tauri::command]
pub async fn translate_paper(
    app: AppHandle,
    state: State<'_, AppState>,
    paper_id: i64,
) -> Result<(), String> {
    // Prepare API config + ordered segments in a single DB read.
    let (provider, paper, segs, section_contexts) = with_db(&state, |conn| {
        let provider = ai_provider::get_active(conn)?;
        let paper = papers::get_paper(conn, paper_id)?;
        let segs = segments::list_segments(conn, paper_id)?;
        let section_contexts = build_section_contexts(&segs, &paper.title);
        Ok((provider, paper, segs, section_contexts))
    })?;

    let total = segs.len() as i64;
    if total == 0 {
        let _ = app.emit(
            "paper-translation-finished",
            PaperTranslationFinished {
                paper_id,
                translated: 0,
                skipped: 0,
                failed: 0,
                cancelled: false,
            },
        );
        return Ok(());
    }

    // Register a cancel flag for this paper (overwriting any stale one).
    let flag = Arc::new(AtomicBool::new(false));
    {
        let mut map = state
            .paper_translation_cancels
            .lock()
            .map_err(|e| e.to_string())?;
        map.insert(paper_id, flag.clone());
    }

    let mut translated: i64 = 0;
    let mut skipped: i64 = 0;
    let mut failed: i64 = 0;
    let mut current: i64 = 0;

    for seg in segs {
        // Honour cancellation requested between segments.
        if flag.load(Ordering::Relaxed) {
            let mut map = state
                .paper_translation_cancels
                .lock()
                .map_err(|e| e.to_string())?;
            map.remove(&paper_id);
            let _ = app.emit(
                "paper-translation-finished",
                PaperTranslationFinished {
                    paper_id,
                    translated,
                    skipped,
                    failed,
                    cancelled: true,
                },
            );
            return Ok(());
        }

        let seg_id = seg.id;

        // Cache hit → emit immediately, no API call.
        let cached = with_db(&state, |conn| translations::get_translation(conn, seg_id))?;
        if let Some(t) = cached {
            let _ = app.emit(
                "translation-chunk",
                TranslationChunkEvent {
                    segment_id: seg_id,
                    chunk: t.target_text,
                    done: true,
                    error: None,
                },
            );
            skipped += 1;
        } else {
            let context = translation_context(&paper, section_contexts.get(&seg_id).cloned());
            match deepseek::translate_stream(&provider, &seg.text, Some(&context)).await {
                Ok(mut stream) => {
                    let mut full = String::new();
                    let mut errored = false;
                    while let Some(chunk_result) = stream.next().await {
                        match chunk_result {
                            Ok(chunk) => {
                                full.push_str(&chunk);
                                let _ = app.emit(
                                    "translation-chunk",
                                    TranslationChunkEvent {
                                        segment_id: seg_id,
                                        chunk,
                                        done: false,
                                        error: None,
                                    },
                                );
                            }
                            Err(e) => {
                                if e == "empty_chunk" {
                                    continue;
                                }
                                errored = true;
                                let _ = app.emit(
                                    "translation-chunk",
                                    TranslationChunkEvent {
                                        segment_id: seg_id,
                                        chunk: String::new(),
                                        done: true,
                                        error: Some(e),
                                    },
                                );
                                break;
                            }
                        }
                    }
                    if errored {
                        failed += 1;
                    } else {
                        // Finalize the stream for this segment.
                        let _ = app.emit(
                            "translation-chunk",
                            TranslationChunkEvent {
                                segment_id: seg_id,
                                chunk: String::new(),
                                done: true,
                                error: None,
                            },
                        );
                        translated += 1;
                    }
                }
                Err(e) => {
                    let _ = app.emit(
                        "translation-chunk",
                        TranslationChunkEvent {
                            segment_id: seg_id,
                            chunk: String::new(),
                            done: true,
                            error: Some(e),
                        },
                    );
                    failed += 1;
                }
            }
        }

        current += 1;
        let _ = app.emit(
            "paper-translation-progress",
            PaperTranslationProgress {
                paper_id,
                current,
                total,
            },
        );
    }

    let _ = state
        .paper_translation_cancels
        .lock()
        .map_err(|e| e.to_string())?
        .remove(&paper_id);

    let _ = app.emit(
        "paper-translation-finished",
        PaperTranslationFinished {
            paper_id,
            translated,
            skipped,
            failed,
            cancelled: false,
        },
    );
    Ok(())
}

/// Request cancellation of an in-progress full-paper translation.
/// The running `translate_paper` task checks this flag between segments and
/// stops at the next boundary. Safe to call when no translation is running.
#[tauri::command]
pub fn cancel_paper_translation(state: State<'_, AppState>, paper_id: i64) -> Result<(), String> {
    let map = state
        .paper_translation_cancels
        .lock()
        .map_err(|e| e.to_string())?;
    if let Some(flag) = map.get(&paper_id) {
        flag.store(true, Ordering::Relaxed);
    }
    Ok(())
}

/// Translate a paper's English title to Chinese via the active AI provider.
/// Streams the result via "title-translation-chunk" events.
#[tauri::command]
pub async fn translate_title(
    app: AppHandle,
    state: State<'_, AppState>,
    paper_id: i64,
    title: String,
) -> Result<(), String> {
    let (provider, paper) = with_db(&state, |conn| {
        Ok((
            ai_provider::get_active(conn)?,
            papers::get_paper(conn, paper_id)?,
        ))
    })?;
    let context = deepseek::TranslationContext {
        paper_title: None,
        research_field: optional_context_value(&paper.research_field),
        section_path: None,
    };

    let prompt = format!(
        "将以下英文论文标题翻译成中文。只返回中文译文，不要添加解释、引号或其他内容。\n\n{}",
        title
    );

    let app_clone = app.clone();
    let pid = paper_id;

    tokio::spawn(async move {
        match deepseek::translate_stream(&provider, &prompt, Some(&context)).await {
            Ok(mut stream) => {
                while let Some(chunk_result) = stream.next().await {
                    match chunk_result {
                        Ok(chunk) => {
                            let _ = app_clone.emit(
                                "title-translation-chunk",
                                TitleTranslationChunkEvent {
                                    paper_id: pid,
                                    chunk,
                                    done: false,
                                    error: None,
                                },
                            );
                        }
                        Err(e) => {
                            if e == "empty_chunk" {
                                continue;
                            }
                            let _ = app_clone.emit(
                                "title-translation-chunk",
                                TitleTranslationChunkEvent {
                                    paper_id: pid,
                                    chunk: String::new(),
                                    done: true,
                                    error: Some(e),
                                },
                            );
                            return;
                        }
                    }
                }
                // Signal completion
                let _ = app_clone.emit(
                    "title-translation-chunk",
                    TitleTranslationChunkEvent {
                        paper_id: pid,
                        chunk: String::new(),
                        done: true,
                        error: None,
                    },
                );
            }
            Err(e) => {
                let _ = app_clone.emit(
                    "title-translation-chunk",
                    TitleTranslationChunkEvent {
                        paper_id: pid,
                        chunk: String::new(),
                        done: true,
                        error: Some(e),
                    },
                );
            }
        }
    });

    Ok(())
}

/// Translate a paper abstract to Chinese without overwriting its source text.
/// Streams the result via "abstract-translation-chunk" events.
#[tauri::command]
pub async fn translate_abstract(
    app: AppHandle,
    state: State<'_, AppState>,
    paper_id: i64,
    abstract_text: String,
) -> Result<(), String> {
    if abstract_text.trim().is_empty() {
        return Err("摘要为空，无法翻译".to_string());
    }

    let (provider, paper) = with_db(&state, |conn| {
        Ok((
            ai_provider::get_active(conn)?,
            papers::get_paper(conn, paper_id)?,
        ))
    })?;
    let context = translation_context(&paper, None);

    let prompt = format!(
        "将以下英文学术论文摘要准确翻译成中文。保留术语、缩写、数字和引用，只返回中文译文，不要添加解释、标题或其他内容。\n\n{}",
        abstract_text
    );
    let app_clone = app.clone();

    tokio::spawn(async move {
        match deepseek::translate_stream(&provider, &prompt, Some(&context)).await {
            Ok(mut stream) => {
                while let Some(chunk_result) = stream.next().await {
                    match chunk_result {
                        Ok(chunk) => {
                            let _ = app_clone.emit(
                                "abstract-translation-chunk",
                                AbstractTranslationChunkEvent {
                                    paper_id,
                                    chunk,
                                    done: false,
                                    error: None,
                                },
                            );
                        }
                        Err(e) => {
                            if e == "empty_chunk" {
                                continue;
                            }
                            let _ = app_clone.emit(
                                "abstract-translation-chunk",
                                AbstractTranslationChunkEvent {
                                    paper_id,
                                    chunk: String::new(),
                                    done: true,
                                    error: Some(e),
                                },
                            );
                            return;
                        }
                    }
                }
                let _ = app_clone.emit(
                    "abstract-translation-chunk",
                    AbstractTranslationChunkEvent {
                        paper_id,
                        chunk: String::new(),
                        done: true,
                        error: None,
                    },
                );
            }
            Err(e) => {
                let _ = app_clone.emit(
                    "abstract-translation-chunk",
                    AbstractTranslationChunkEvent {
                        paper_id,
                        chunk: String::new(),
                        done: true,
                        error: Some(e),
                    },
                );
            }
        }
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn segment(id: i64, seg_type: &str, level: i32, text: &str) -> segments::PaperSegment {
        segments::PaperSegment {
            id,
            paper_id: 1,
            page_no: 0,
            block_no: id as i32,
            seg_type: seg_type.to_string(),
            level,
            text: text.to_string(),
            bbox_x0: 0.0,
            bbox_y0: 0.0,
            bbox_x1: 1.0,
            bbox_y1: 1.0,
            page_width: 1.0,
            page_height: 1.0,
            created_at: String::new(),
            content: None,
        }
    }

    #[test]
    fn resolves_two_level_section_context_for_body_and_headings() {
        let paper_title = "A Paper About Translation";
        let segments = vec![
            segment(1, "title", 1, paper_title),
            segment(2, "title", 1, "2 Methods"),
            segment(3, "text", 0, "Body under methods"),
            segment(4, "title", 2, "2.1 Model Architecture"),
            segment(5, "text", 0, "Body under architecture"),
            segment(6, "title", 3, "2.1.1 Attention Module"),
            segment(7, "text", 0, "Body under attention"),
            segment(8, "title", 1, "3 Results"),
            segment(9, "text", 0, "Body under results"),
        ];

        let contexts = build_section_contexts(&segments, paper_title);
        assert_eq!(contexts.get(&3).map(String::as_str), Some("2 Methods"));
        assert_eq!(contexts.get(&4).map(String::as_str), Some("2 Methods"));
        assert_eq!(
            contexts.get(&5).map(String::as_str),
            Some("2 Methods > 2.1 Model Architecture")
        );
        assert_eq!(
            contexts.get(&6).map(String::as_str),
            Some("2 Methods > 2.1 Model Architecture")
        );
        assert_eq!(
            contexts.get(&7).map(String::as_str),
            Some("2.1 Model Architecture > 2.1.1 Attention Module")
        );
        assert!(!contexts.contains_key(&8));
        assert_eq!(contexts.get(&9).map(String::as_str), Some("3 Results"));
    }

    #[test]
    fn ignores_document_title_and_figure_like_headings() {
        let segments = vec![
            segment(1, "title", 1, "Paper Title"),
            segment(2, "title", 1, "1 Introduction"),
            segment(3, "title", 2, "Figure 1. Overview"),
            segment(4, "text", 0, "Body"),
        ];
        let contexts = build_section_contexts(&segments, "Paper Title");
        assert_eq!(contexts.get(&4).map(String::as_str), Some("1 Introduction"));
    }
}
