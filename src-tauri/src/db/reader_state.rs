use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};

#[derive(Debug, Serialize, Deserialize, Clone, Default)]
pub struct ReaderState {
    pub paper_id: i64,
    pub pdf_page: i32,
    pub pdf_scale: f64,
    pub pdf_page_offset_ratio: f64,
    pub show_pdf: bool,
    pub show_text: bool,
    pub text_scale: i32,
    pub text_scroll_ratio: f64,
    pub text_anchor_segment_id: Option<i64>,
    pub text_anchor_offset_ratio: f64,
    pub reference_segment_override_id: Option<i64>,
    pub right_panel_width: i32,
    pub active_segment_id: Option<i64>,
    pub updated_at: String,
}

pub fn load_reader_state(conn: &Connection, paper_id: i64) -> Result<Option<ReaderState>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT paper_id, pdf_page, pdf_scale, pdf_page_offset_ratio, show_pdf, show_text, text_scale, text_scroll_ratio, text_anchor_segment_id, text_anchor_offset_ratio, reference_segment_override_id, right_panel_width, active_segment_id, updated_at
             FROM reader_state WHERE paper_id = ?1",
        )
        .map_err(|e| e.to_string())?;

    let mut rows = stmt
        .query_map(params![paper_id], |row| {
            let show_pdf_int: i32 = row.get(4)?;
            let show_text_int: i32 = row.get(5)?;
            Ok(ReaderState {
                paper_id: row.get(0)?,
                pdf_page: row.get(1)?,
                pdf_scale: row.get(2)?,
                pdf_page_offset_ratio: row.get(3)?,
                show_pdf: show_pdf_int != 0,
                show_text: show_text_int != 0,
                text_scale: row.get(6)?,
                text_scroll_ratio: row.get(7)?,
                text_anchor_segment_id: row.get(8)?,
                text_anchor_offset_ratio: row.get(9)?,
                reference_segment_override_id: row.get(10)?,
                right_panel_width: row.get(11)?,
                active_segment_id: row.get(12)?,
                updated_at: row.get(13)?,
            })
        })
        .map_err(|e| e.to_string())?;

    match rows.next() {
        Some(Ok(state)) => Ok(Some(state)),
        Some(Err(e)) => Err(e.to_string()),
        None => Ok(None),
    }
}

pub fn save_reader_state(conn: &Connection, state: &ReaderState) -> Result<(), String> {
    conn.execute(
        "INSERT OR REPLACE INTO reader_state (paper_id, pdf_page, pdf_scale, pdf_page_offset_ratio, show_pdf, show_text, text_scale, text_scroll_ratio, text_anchor_segment_id, text_anchor_offset_ratio, reference_segment_override_id, right_panel_width, active_segment_id, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, datetime('now'))",
        params![
            state.paper_id,
            state.pdf_page,
            state.pdf_scale,
            state.pdf_page_offset_ratio.clamp(0.0, 1.0),
            state.show_pdf as i32,
            state.show_text as i32,
            state.text_scale,
            state.text_scroll_ratio.clamp(0.0, 1.0),
            state.text_anchor_segment_id,
            state.text_anchor_offset_ratio.clamp(0.0, 1.0),
            state.reference_segment_override_id,
            state.right_panel_width,
            state.active_segment_id,
        ],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}
