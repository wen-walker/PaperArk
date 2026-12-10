use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct PaperSegment {
    pub id: i64,
    pub paper_id: i64,
    pub page_no: i32,
    pub block_no: i32,
    #[serde(rename = "type")]
    pub seg_type: String,
    pub level: i32,
    pub text: String,
    pub bbox_x0: f64,
    pub bbox_y0: f64,
    pub bbox_x1: f64,
    pub bbox_y1: f64,
    pub page_width: f64,
    pub page_height: f64,
    pub created_at: String,
    /// Structured content JSON (table HTML, equation LaTeX, image path, etc.).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub content: Option<String>,
}

fn row_to_segment(row: &rusqlite::Row) -> rusqlite::Result<PaperSegment> {
    Ok(PaperSegment {
        id: row.get(0)?,
        paper_id: row.get(1)?,
        page_no: row.get(2)?,
        block_no: row.get(3)?,
        seg_type: row.get(4)?,
        level: row.get(5)?,
        text: row.get(6)?,
        bbox_x0: row.get(7)?,
        bbox_y0: row.get(8)?,
        bbox_x1: row.get(9)?,
        bbox_y1: row.get(10)?,
        page_width: row.get(11)?,
        page_height: row.get(12)?,
        created_at: row.get(13)?,
        content: row.get(14)?,
    })
}

/// Batch insert segments for a paper. Runs in a transaction.
pub fn insert_segments(
    conn: &Connection,
    paper_id: i64,
    segments: &[NewSegment],
) -> Result<usize, String> {
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    let mut count = 0;
    for seg in segments {
        tx.execute(
            "INSERT INTO paper_segments (paper_id, page_no, block_no, type, level, text,
                                         bbox_x0, bbox_y0, bbox_x1, bbox_y1, page_width, page_height, content)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13)",
            params![
                paper_id,
                seg.page_no,
                seg.block_no,
                seg.seg_type,
                seg.level,
                seg.text,
                seg.bbox_x0,
                seg.bbox_y0,
                seg.bbox_x1,
                seg.bbox_y1,
                seg.page_width,
                seg.page_height,
                seg.content,
            ],
        )
        .map_err(|e| e.to_string())?;
        count += 1;
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(count)
}

pub fn delete_segments(conn: &Connection, paper_id: i64) -> Result<(), String> {
    conn.execute(
        "DELETE FROM paper_segments WHERE paper_id = ?1",
        params![paper_id],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn list_segments(conn: &Connection, paper_id: i64) -> Result<Vec<PaperSegment>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, paper_id, page_no, block_no, type, level, text,
                    bbox_x0, bbox_y0, bbox_x1, bbox_y1, page_width, page_height, created_at, content
             FROM paper_segments
             WHERE paper_id = ?1
             ORDER BY page_no, block_no",
        )
        .map_err(|e| e.to_string())?;

    let rows = stmt
        .query_map(params![paper_id], row_to_segment)
        .map_err(|e| e.to_string())?;

    let mut result = Vec::new();
    for row in rows {
        result.push(row.map_err(|e| e.to_string())?);
    }
    Ok(result)
}

pub fn get_segment(conn: &Connection, id: i64) -> Result<PaperSegment, String> {
    conn.query_row(
        "SELECT id, paper_id, page_no, block_no, type, level, text,
                bbox_x0, bbox_y0, bbox_x1, bbox_y1, page_width, page_height, created_at, content
         FROM paper_segments WHERE id = ?1",
        params![id],
        row_to_segment,
    )
    .map_err(|e| e.to_string())
}

/// Helper struct for insertion.
#[derive(Debug, Clone)]
pub struct NewSegment {
    pub paper_id: i64,
    pub page_no: i32,
    pub block_no: i32,
    pub seg_type: String,
    pub level: i32,
    pub text: String,
    pub bbox_x0: f64,
    pub bbox_y0: f64,
    pub bbox_x1: f64,
    pub bbox_y1: f64,
    pub page_width: f64,
    pub page_height: f64,
    /// Structured content JSON (table HTML, equation LaTeX, image path, etc.).
    pub content: Option<String>,
}
