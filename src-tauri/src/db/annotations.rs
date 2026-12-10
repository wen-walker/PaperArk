use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct Annotation {
    pub id: i64,
    pub paper_id: i64,
    pub segment_id: i64,
    pub start_char: i32,
    pub end_char: i32,
    pub annotation_type: String,
    pub color: String,
    pub created_at: String,
}

pub fn add_annotation(
    conn: &Connection,
    paper_id: i64,
    segment_id: i64,
    start_char: i32,
    end_char: i32,
    annotation_type: &str,
    color: &str,
) -> Result<Annotation, String> {
    conn.execute(
        "INSERT INTO annotations (paper_id, segment_id, start_char, end_char, annotation_type, color)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![paper_id, segment_id, start_char, end_char, annotation_type, color],
    )
    .map_err(|e| e.to_string())?;

    let id = conn.last_insert_rowid();
    get_annotation(conn, id)
}

pub fn get_annotation(conn: &Connection, id: i64) -> Result<Annotation, String> {
    conn.query_row(
        "SELECT id, paper_id, segment_id, start_char, end_char, annotation_type, color, created_at
         FROM annotations WHERE id = ?1",
        params![id],
        |row| {
            Ok(Annotation {
                id: row.get(0)?,
                paper_id: row.get(1)?,
                segment_id: row.get(2)?,
                start_char: row.get(3)?,
                end_char: row.get(4)?,
                annotation_type: row.get(5)?,
                color: row.get(6)?,
                created_at: row.get(7)?,
            })
        },
    )
    .map_err(|e| e.to_string())
}

pub fn update_annotation(
    conn: &Connection,
    id: i64,
    annotation_type: Option<&str>,
    color: Option<&str>,
) -> Result<Annotation, String> {
    if let Some(t) = annotation_type {
        conn.execute(
            "UPDATE annotations SET annotation_type = ?1 WHERE id = ?2",
            params![t, id],
        )
        .map_err(|e| e.to_string())?;
    }
    if let Some(c) = color {
        conn.execute(
            "UPDATE annotations SET color = ?1 WHERE id = ?2",
            params![c, id],
        )
        .map_err(|e| e.to_string())?;
    }
    get_annotation(conn, id)
}

pub fn delete_annotation(conn: &Connection, id: i64) -> Result<(), String> {
    conn.execute("DELETE FROM annotations WHERE id = ?1", params![id])
        .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn list_annotations(conn: &Connection, paper_id: i64) -> Result<Vec<Annotation>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, paper_id, segment_id, start_char, end_char, annotation_type, color, created_at
             FROM annotations WHERE paper_id = ?1
             ORDER BY segment_id, start_char",
        )
        .map_err(|e| e.to_string())?;

    let rows = stmt
        .query_map(params![paper_id], |row| {
            Ok(Annotation {
                id: row.get(0)?,
                paper_id: row.get(1)?,
                segment_id: row.get(2)?,
                start_char: row.get(3)?,
                end_char: row.get(4)?,
                annotation_type: row.get(5)?,
                color: row.get(6)?,
                created_at: row.get(7)?,
            })
        })
        .map_err(|e| e.to_string())?;

    let mut result = Vec::new();
    for row in rows {
        result.push(row.map_err(|e| e.to_string())?);
    }
    Ok(result)
}
