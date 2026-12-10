use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct Note {
    pub id: i64,
    pub paper_id: i64,
    pub content: String,
    pub created_at: String,
    pub updated_at: String,
}

pub fn get_note_by_paper(conn: &Connection, paper_id: i64) -> Result<Option<Note>, String> {
    conn.query_row(
        "SELECT id, paper_id, content, created_at, updated_at
         FROM notes WHERE paper_id = ?1",
        params![paper_id],
        |row| {
            Ok(Note {
                id: row.get(0)?,
                paper_id: row.get(1)?,
                content: row.get(2)?,
                created_at: row.get(3)?,
                updated_at: row.get(4)?,
            })
        },
    )
    .map(Some)
    .or_else(|e| match e {
        rusqlite::Error::QueryReturnedNoRows => Ok(None),
        _ => Err(e.to_string()),
    })
}

pub fn save_note(conn: &Connection, paper_id: i64, content: &str) -> Result<Note, String> {
    conn.execute(
        "INSERT INTO notes (paper_id, content) VALUES (?1, ?2)
         ON CONFLICT(paper_id) DO UPDATE SET
           content = excluded.content,
           updated_at = datetime('now')",
        params![paper_id, content],
    )
    .map_err(|e| e.to_string())?;
    get_note_by_paper(conn, paper_id)?.ok_or("Note not found after save".into())
}

pub fn delete_note(conn: &Connection, paper_id: i64) -> Result<(), String> {
    conn.execute("DELETE FROM notes WHERE paper_id = ?1", params![paper_id])
        .map_err(|e| e.to_string())?;
    Ok(())
}
