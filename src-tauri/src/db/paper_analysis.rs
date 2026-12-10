use rusqlite::{params, params_from_iter, Connection};
use serde::{Deserialize, Serialize};

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq)]
pub struct PaperAnalysis {
    pub paper_id: i64,
    pub reading_method: String,
    pub problem_statement: String,
    pub innovations: String,
    pub model_figure_path: String,
    pub learning_points: String,
    pub limitations: String,
    pub proposed_ideas: String,
    pub remarks: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Deserialize, Default)]
pub struct PaperAnalysisUpdate {
    pub reading_method: Option<String>,
    pub problem_statement: Option<String>,
    pub innovations: Option<String>,
    pub learning_points: Option<String>,
    pub limitations: Option<String>,
    pub proposed_ideas: Option<String>,
    pub remarks: Option<String>,
}

const SELECT_COLUMNS: &str = "paper_id, reading_method, problem_statement, innovations,
    model_figure_path, learning_points, limitations, proposed_ideas, remarks, created_at, updated_at";

fn row_to_analysis(row: &rusqlite::Row) -> rusqlite::Result<PaperAnalysis> {
    Ok(PaperAnalysis {
        paper_id: row.get("paper_id")?,
        reading_method: row.get("reading_method")?,
        problem_statement: row.get("problem_statement")?,
        innovations: row.get("innovations")?,
        model_figure_path: row.get("model_figure_path")?,
        learning_points: row.get("learning_points")?,
        limitations: row.get("limitations")?,
        proposed_ideas: row.get("proposed_ideas")?,
        remarks: row.get("remarks")?,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
    })
}

pub fn get_analysis(conn: &Connection, paper_id: i64) -> Result<Option<PaperAnalysis>, String> {
    let sql = format!("SELECT {SELECT_COLUMNS} FROM paper_analysis WHERE paper_id = ?1");
    match conn.query_row(&sql, [paper_id], row_to_analysis) {
        Ok(value) => Ok(Some(value)),
        Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
        Err(error) => Err(error.to_string()),
    }
}

pub fn list_analyses(conn: &Connection, paper_ids: &[i64]) -> Result<Vec<PaperAnalysis>, String> {
    if paper_ids.is_empty() {
        return Ok(Vec::new());
    }

    let placeholders = std::iter::repeat("?")
        .take(paper_ids.len())
        .collect::<Vec<_>>()
        .join(",");
    let sql =
        format!("SELECT {SELECT_COLUMNS} FROM paper_analysis WHERE paper_id IN ({placeholders})");
    let mut statement = conn.prepare(&sql).map_err(|error| error.to_string())?;
    let rows = statement
        .query_map(params_from_iter(paper_ids.iter()), row_to_analysis)
        .map_err(|error| error.to_string())?;

    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|error| error.to_string())
}

fn ensure_analysis(conn: &Connection, paper_id: i64) -> Result<(), String> {
    conn.execute(
        "INSERT OR IGNORE INTO paper_analysis (paper_id) VALUES (?1)",
        [paper_id],
    )
    .map_err(|error| error.to_string())?;
    Ok(())
}

pub fn update_analysis(
    conn: &Connection,
    paper_id: i64,
    data: &PaperAnalysisUpdate,
) -> Result<PaperAnalysis, String> {
    if let Some(method) = data.reading_method.as_deref() {
        if !matches!(method, "" | "intensive" | "skimming" | "selective") {
            return Err("Invalid reading method.".to_string());
        }
    }

    ensure_analysis(conn, paper_id)?;
    conn.execute(
        "UPDATE paper_analysis SET
            reading_method = COALESCE(?1, reading_method),
            problem_statement = COALESCE(?2, problem_statement),
            innovations = COALESCE(?3, innovations),
            learning_points = COALESCE(?4, learning_points),
            limitations = COALESCE(?5, limitations),
            proposed_ideas = COALESCE(?6, proposed_ideas),
            remarks = COALESCE(?7, remarks),
            updated_at = datetime('now')
         WHERE paper_id = ?8",
        params![
            data.reading_method,
            data.problem_statement,
            data.innovations,
            data.learning_points,
            data.limitations,
            data.proposed_ideas,
            data.remarks,
            paper_id,
        ],
    )
    .map_err(|error| error.to_string())?;

    get_analysis(conn, paper_id)?.ok_or_else(|| "Paper analysis was not created.".to_string())
}

pub fn set_model_figure_path(
    conn: &Connection,
    paper_id: i64,
    relative_path: &str,
) -> Result<PaperAnalysis, String> {
    ensure_analysis(conn, paper_id)?;
    conn.execute(
        "UPDATE paper_analysis
         SET model_figure_path = ?1, updated_at = datetime('now')
         WHERE paper_id = ?2",
        params![relative_path, paper_id],
    )
    .map_err(|error| error.to_string())?;
    get_analysis(conn, paper_id)?.ok_or_else(|| "Paper analysis was not created.".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn setup() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "PRAGMA foreign_keys = ON;
             CREATE TABLE papers (id INTEGER PRIMARY KEY);
             CREATE TABLE paper_analysis (
                paper_id INTEGER PRIMARY KEY,
                reading_method TEXT NOT NULL DEFAULT '' CHECK (reading_method IN ('','intensive','skimming','selective')),
                problem_statement TEXT NOT NULL DEFAULT '',
                innovations TEXT NOT NULL DEFAULT '',
                model_figure_path TEXT NOT NULL DEFAULT '',
                learning_points TEXT NOT NULL DEFAULT '',
                limitations TEXT NOT NULL DEFAULT '',
                proposed_ideas TEXT NOT NULL DEFAULT '',
                remarks TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL DEFAULT (datetime('now')),
                updated_at TEXT NOT NULL DEFAULT (datetime('now')),
                FOREIGN KEY (paper_id) REFERENCES papers(id) ON DELETE CASCADE
             );
             INSERT INTO papers (id) VALUES (1), (2);",
        )
        .unwrap();
        conn
    }

    #[test]
    fn creates_updates_and_lists_analysis() {
        let conn = setup();
        let saved = update_analysis(
            &conn,
            1,
            &PaperAnalysisUpdate {
                reading_method: Some("intensive".to_string()),
                innovations: Some("A new architecture".to_string()),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(saved.reading_method, "intensive");
        assert_eq!(saved.innovations, "A new architecture");

        let listed = list_analyses(&conn, &[1, 2]).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].paper_id, 1);
    }

    #[test]
    fn rejects_invalid_reading_method() {
        let conn = setup();
        let result = update_analysis(
            &conn,
            1,
            &PaperAnalysisUpdate {
                reading_method: Some("invalid".to_string()),
                ..Default::default()
            },
        );
        assert!(result.is_err());
    }

    #[test]
    fn cascades_when_paper_is_deleted() {
        let conn = setup();
        update_analysis(&conn, 1, &PaperAnalysisUpdate::default()).unwrap();
        conn.execute("DELETE FROM papers WHERE id = 1", []).unwrap();
        assert!(get_analysis(&conn, 1).unwrap().is_none());
    }
}
