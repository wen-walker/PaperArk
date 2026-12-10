use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct Translation {
    pub id: i64,
    pub segment_id: i64,
    pub source_text: String,
    pub target_text: String,
    pub model: String,
    pub created_at: String,
}

/// Get cached translation for a segment.
pub fn get_translation(conn: &Connection, segment_id: i64) -> Result<Option<Translation>, String> {
    conn.query_row(
        "SELECT id, segment_id, source_text, target_text, model, created_at
         FROM translations WHERE segment_id = ?1",
        params![segment_id],
        |row| {
            Ok(Translation {
                id: row.get(0)?,
                segment_id: row.get(1)?,
                source_text: row.get(2)?,
                target_text: row.get(3)?,
                model: row.get(4)?,
                created_at: row.get(5)?,
            })
        },
    )
    .map(Some)
    .or_else(|e| match e {
        rusqlite::Error::QueryReturnedNoRows => Ok(None),
        _ => Err(e.to_string()),
    })
}

/// Insert or update a translation.
pub fn save_translation(
    conn: &Connection,
    segment_id: i64,
    source_text: &str,
    target_text: &str,
    model: &str,
) -> Result<Translation, String> {
    conn.execute(
        "INSERT INTO translations (segment_id, source_text, target_text, model)
         VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(segment_id) DO UPDATE SET
           source_text = ?2, target_text = ?3, model = ?4, created_at = datetime('now')",
        params![segment_id, source_text, target_text, model],
    )
    .map_err(|e| e.to_string())?;

    let _id = conn.last_insert_rowid();
    get_translation(conn, segment_id)?.ok_or_else(|| "Translation not found after save".into())
}

/// Delete a translation for a segment.
pub fn delete_translation(conn: &Connection, segment_id: i64) -> Result<(), String> {
    conn.execute(
        "DELETE FROM translations WHERE segment_id = ?1",
        params![segment_id],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}
