use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct VocabWord {
    pub id: i64,
    pub word: String,
    pub phonetic: String,
    pub pos: String,
    pub meaning: String,
    pub example: String,
    pub context: String,
    pub paper_id: Option<i64>,
    pub segment_id: Option<i64>,
    pub mastery: i64,
    pub next_review: Option<String>,
    pub notes: String,
    pub created_at: String,
    pub updated_at: String,
}

fn row_to_vocab(row: &rusqlite::Row) -> rusqlite::Result<VocabWord> {
    Ok(VocabWord {
        id: row.get(0)?,
        word: row.get(1)?,
        phonetic: row.get(2)?,
        pos: row.get(3)?,
        meaning: row.get(4)?,
        example: row.get(5)?,
        context: row.get(6)?,
        paper_id: row.get(7)?,
        segment_id: row.get(8)?,
        mastery: row.get(9)?,
        next_review: row.get(10)?,
        notes: row.get(11)?,
        created_at: row.get(12)?,
        updated_at: row.get(13)?,
    })
}

const SELECT_COLS: &str = "id, word, phonetic, pos, meaning, example, context, paper_id, segment_id, mastery, next_review, notes, created_at, updated_at";

/// Add a word to the vocabulary. If the same word from the same paper already exists, skip.
pub fn add_word(
    conn: &Connection,
    word: &str,
    context: &str,
    paper_id: Option<i64>,
    segment_id: Option<i64>,
    phonetic: &str,
    pos: &str,
    meaning: &str,
    example: &str,
) -> Result<VocabWord, String> {
    // Check for duplicate
    let existing = if let Some(pid) = paper_id {
        conn.query_row(
            &format!(
                "SELECT {} FROM vocab_words WHERE word = ?1 AND paper_id = ?2",
                SELECT_COLS
            ),
            params![word, pid],
            row_to_vocab,
        )
        .map(Some)
        .or_else(|e| match e {
            rusqlite::Error::QueryReturnedNoRows => Ok(None),
            _ => Err(e.to_string()),
        })?
    } else {
        None
    };

    if let Some(ex) = existing {
        return Ok(ex);
    }

    conn.execute(
        "INSERT INTO vocab_words (word, context, paper_id, segment_id, phonetic, pos, meaning, example)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![word, context, paper_id, segment_id, phonetic, pos, meaning, example],
    )
    .map_err(|e| e.to_string())?;

    let id = conn.last_insert_rowid();
    get_word(conn, id)?.ok_or_else(|| "Vocab word not found after insert".into())
}

/// Get a single vocab word by id.
pub fn get_word(conn: &Connection, id: i64) -> Result<Option<VocabWord>, String> {
    conn.query_row(
        &format!("SELECT {} FROM vocab_words WHERE id = ?1", SELECT_COLS),
        params![id],
        row_to_vocab,
    )
    .map(Some)
    .or_else(|e| match e {
        rusqlite::Error::QueryReturnedNoRows => Ok(None),
        _ => Err(e.to_string()),
    })
}

/// Update editable fields of a vocab word. Reads current data first, merges, then writes back.
pub fn update_word(
    conn: &Connection,
    id: i64,
    phonetic: Option<&str>,
    pos: Option<&str>,
    meaning: Option<&str>,
    example: Option<&str>,
    context: Option<&str>,
    notes: Option<&str>,
    mastery: Option<i64>,
    next_review: Option<Option<&str>>,
) -> Result<VocabWord, String> {
    // Read current word first
    let current = get_word(conn, id)?.ok_or_else(|| "Vocab word not found".to_string())?;

    // Merge: use new value if provided, otherwise keep current
    let new_phonetic = phonetic.unwrap_or(&current.phonetic);
    let new_pos = pos.unwrap_or(&current.pos);
    let new_meaning = meaning.unwrap_or(&current.meaning);
    let new_example = example.unwrap_or(&current.example);
    let new_context = context.unwrap_or(&current.context);
    let new_notes = notes.unwrap_or(&current.notes);
    let new_mastery = mastery.unwrap_or(current.mastery);
    let new_next_review: Option<&str> = match next_review {
        Some(nr) => nr,
        None => current.next_review.as_deref(),
    };

    conn.execute(
        "UPDATE vocab_words SET phonetic = ?1, pos = ?2, meaning = ?3, example = ?4,
         context = ?5, notes = ?6, mastery = ?7, next_review = ?8, updated_at = datetime('now')
         WHERE id = ?9",
        params![
            new_phonetic,
            new_pos,
            new_meaning,
            new_example,
            new_context,
            new_notes,
            new_mastery,
            new_next_review,
            id
        ],
    )
    .map_err(|e| e.to_string())?;

    get_word(conn, id)?.ok_or_else(|| "Vocab word not found after update".into())
}

/// Delete a single vocab word.
pub fn delete_word(conn: &Connection, id: i64) -> Result<(), String> {
    conn.execute("DELETE FROM vocab_words WHERE id = ?1", params![id])
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// Batch delete vocab words.
pub fn delete_words(conn: &Connection, ids: &[i64]) -> Result<(), String> {
    if ids.is_empty() {
        return Ok(());
    }
    let placeholders: Vec<String> = ids.iter().map(|_| "?1".to_string()).collect();
    let sql = format!(
        "DELETE FROM vocab_words WHERE id IN ({})",
        placeholders.join(",")
    );
    conn.execute(&sql, rusqlite::params_from_iter(ids))
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// List all vocab words, ordered by created_at DESC.
pub fn list_words(conn: &Connection) -> Result<Vec<VocabWord>, String> {
    let mut stmt = conn
        .prepare(&format!(
            "SELECT {} FROM vocab_words ORDER BY created_at DESC",
            SELECT_COLS
        ))
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], row_to_vocab)
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())
}

/// List vocab words for a specific paper.
pub fn list_by_paper(conn: &Connection, paper_id: i64) -> Result<Vec<VocabWord>, String> {
    let mut stmt = conn
        .prepare(&format!(
            "SELECT {} FROM vocab_words WHERE paper_id = ?1 ORDER BY created_at DESC",
            SELECT_COLS
        ))
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![paper_id], row_to_vocab)
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())
}

/// Search vocab words by keyword (matches word, meaning, or notes).
pub fn search_words(conn: &Connection, keyword: &str) -> Result<Vec<VocabWord>, String> {
    let pattern = format!("%{}%", keyword);
    let mut stmt = conn
        .prepare(&format!(
            "SELECT {} FROM vocab_words WHERE word LIKE ?1 OR meaning LIKE ?1 OR notes LIKE ?1 ORDER BY created_at DESC",
            SELECT_COLS
        ))
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![pattern], row_to_vocab)
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())
}
