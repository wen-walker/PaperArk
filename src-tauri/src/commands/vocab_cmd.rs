use super::{with_db, AppState};
use crate::db::vocab;
use crate::services::{ai_provider, word_lookup};
use serde::Serialize;
use tauri::{AppHandle, Emitter, State};

/// Event payload for streaming word lookup chunks.
#[derive(Debug, Clone, Serialize)]
pub struct WordLookupChunkEvent {
    pub word: String,
    pub chunk: String,
    pub done: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// Add a word to vocabulary.
#[tauri::command]
pub fn add_vocab_word(
    state: State<'_, AppState>,
    word: String,
    context: String,
    paper_id: Option<i64>,
    segment_id: Option<i64>,
    phonetic: Option<String>,
    pos: Option<String>,
    meaning: Option<String>,
    example: Option<String>,
) -> Result<vocab::VocabWord, String> {
    with_db(&state, |conn| {
        vocab::add_word(
            conn,
            &word,
            &context,
            paper_id,
            segment_id,
            phonetic.as_deref().unwrap_or(""),
            pos.as_deref().unwrap_or(""),
            meaning.as_deref().unwrap_or(""),
            example.as_deref().unwrap_or(""),
        )
    })
}

/// Get a single vocab word.
#[tauri::command]
pub fn get_vocab_word(
    state: State<'_, AppState>,
    id: i64,
) -> Result<Option<vocab::VocabWord>, String> {
    with_db(&state, |conn| vocab::get_word(conn, id))
}

/// Update a vocab word's editable fields. None = keep current, Some = set new value.
#[tauri::command]
pub fn update_vocab_word(
    state: State<'_, AppState>,
    id: i64,
    phonetic: Option<String>,
    pos: Option<String>,
    meaning: Option<String>,
    example: Option<String>,
    context: Option<String>,
    notes: Option<String>,
    mastery: Option<i64>,
    next_review: Option<Option<String>>,
) -> Result<vocab::VocabWord, String> {
    with_db(&state, |conn| {
        vocab::update_word(
            conn,
            id,
            phonetic.as_deref(),
            pos.as_deref(),
            meaning.as_deref(),
            example.as_deref(),
            context.as_deref(),
            notes.as_deref(),
            mastery,
            next_review.as_ref().map(|o| o.as_deref()),
        )
    })
}

/// Delete a single vocab word.
#[tauri::command]
pub fn delete_vocab_word(state: State<'_, AppState>, id: i64) -> Result<(), String> {
    with_db(&state, |conn| vocab::delete_word(conn, id))
}

/// Batch delete vocab words.
#[tauri::command]
pub fn delete_vocab_words(state: State<'_, AppState>, ids: Vec<i64>) -> Result<(), String> {
    with_db(&state, |conn| vocab::delete_words(conn, &ids))
}

/// List all vocab words.
#[tauri::command]
pub fn list_vocab_words(state: State<'_, AppState>) -> Result<Vec<vocab::VocabWord>, String> {
    with_db(&state, |conn| vocab::list_words(conn))
}

/// List vocab words for a specific paper.
#[tauri::command]
pub fn list_vocab_by_paper(
    state: State<'_, AppState>,
    paper_id: i64,
) -> Result<Vec<vocab::VocabWord>, String> {
    with_db(&state, |conn| vocab::list_by_paper(conn, paper_id))
}

/// Search vocab words by keyword.
#[tauri::command]
pub fn search_vocab_words(
    state: State<'_, AppState>,
    keyword: String,
) -> Result<Vec<vocab::VocabWord>, String> {
    with_db(&state, |conn| vocab::search_words(conn, &keyword))
}

/// Lookup a word definition via the active AI provider.
/// The validated JSON result is delivered through the existing event channel.
#[tauri::command]
pub async fn lookup_word(
    app: AppHandle,
    state: State<'_, AppState>,
    word: String,
    context: String,
) -> Result<(), String> {
    let provider = with_db(&state, ai_provider::get_active)?;

    let app_clone = app.clone();
    let word_clone = word.clone();

    tokio::spawn(async move {
        match word_lookup::lookup(&provider, &word_clone, &context).await {
            Ok(result) => {
                let _ = app_clone.emit(
                    "word-lookup-chunk",
                    WordLookupChunkEvent {
                        word: word_clone.clone(),
                        chunk: result,
                        done: true,
                        error: None,
                    },
                );
            }
            Err(e) => {
                let _ = app_clone.emit(
                    "word-lookup-chunk",
                    WordLookupChunkEvent {
                        word: word_clone.clone(),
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

/// Escape a CSV field value: wrap in quotes, double any internal quotes,
/// and handle newlines/commas by always quoting.
fn csv_escape(s: &str) -> String {
    let needs_quotes = s.contains('"') || s.contains('\n') || s.contains('\r') || s.contains(',');
    if needs_quotes {
        format!("\"{}\"", s.replace('"', "\"\""))
    } else {
        s.to_string()
    }
}

/// Export all vocab words as CSV string.
#[tauri::command]
pub fn export_vocab_csv(state: State<'_, AppState>) -> Result<String, String> {
    let words = with_db(&state, |conn| vocab::list_words(conn))?;
    let mut csv =
        String::from("word,phonetic,pos,meaning,example,context,notes,mastery,created_at\n");
    for w in &words {
        csv.push_str(&format!(
            "{},{},{},{},{},{},{},{},{}\n",
            csv_escape(&w.word),
            csv_escape(&w.phonetic),
            csv_escape(&w.pos),
            csv_escape(&w.meaning),
            csv_escape(&w.example),
            csv_escape(&w.context),
            csv_escape(&w.notes),
            w.mastery,
            csv_escape(&w.created_at),
        ));
    }
    Ok(csv)
}

/// Export all vocab words as Markdown string.
#[tauri::command]
pub fn export_vocab_markdown(state: State<'_, AppState>) -> Result<String, String> {
    let words = with_db(&state, |conn| vocab::list_words(conn))?;
    let mut md = String::from("# 单词本\n\n");

    // Group by first letter
    let mut grouped: std::collections::BTreeMap<char, Vec<&vocab::VocabWord>> =
        std::collections::BTreeMap::new();
    for w in &words {
        let first = w.word.chars().next().unwrap_or('#').to_ascii_uppercase();
        grouped.entry(first).or_default().push(w);
    }

    for (letter, group) in &grouped {
        md.push_str(&format!("## {}\n\n", letter));
        md.push_str("| 单词 | 音标 | 词性 | 释义 | 掌握度 |\n");
        md.push_str("|------|------|------|------|--------|\n");
        for w in group {
            let stars = "★".repeat(w.mastery as usize) + &"☆".repeat(5 - w.mastery as usize);
            md.push_str(&format!(
                "| {} | {} | {} | {} | {} |\n",
                w.word, w.phonetic, w.pos, w.meaning, stars
            ));
        }
        md.push('\n');
    }

    Ok(md)
}
