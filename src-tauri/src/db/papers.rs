use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct Paper {
    pub id: i64,
    pub title: String,
    pub title_cn: String,
    pub authors: String,
    pub year: Option<i64>,
    pub journal: String,
    pub doi: String,
    pub abstract_text: String,
    pub abstract_cn: String,
    pub keywords: String,
    pub research_field: String,
    pub file_path: String,
    pub file_size: i64,
    pub extraction_status: String,
    pub reading_status: String,
    pub deleted: bool,
    pub collection_ids: Vec<i64>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Deserialize, Default)]
pub struct PaperUpdate {
    pub title: Option<String>,
    pub title_cn: Option<String>,
    pub authors: Option<String>,
    pub year: Option<i64>,
    pub journal: Option<String>,
    pub doi: Option<String>,
    pub abstract_text: Option<String>,
    pub abstract_cn: Option<String>,
    pub keywords: Option<String>,
    pub research_field: Option<String>,
    pub reading_status: Option<String>,
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PaperFilters {
    pub reading_status: Option<String>,
    pub year_from: Option<i64>,
    pub year_to: Option<i64>,
}

fn row_to_paper(row: &rusqlite::Row) -> rusqlite::Result<Paper> {
    let collection_ids_csv: String = row.get("collection_ids_csv")?;
    Ok(Paper {
        id: row.get("id")?,
        title: row.get("title")?,
        title_cn: row.get("title_cn")?,
        authors: row.get("authors")?,
        year: row.get("year")?,
        journal: row.get("journal")?,
        doi: row.get("doi")?,
        abstract_text: row.get("abstract")?,
        abstract_cn: row.get("abstract_cn")?,
        keywords: row.get("keywords")?,
        research_field: row.get("research_field")?,
        file_path: row.get("file_path")?,
        file_size: row.get("file_size")?,
        extraction_status: row.get("extraction_status")?,
        reading_status: row.get("reading_status")?,
        deleted: row.get("deleted")?,
        collection_ids: collection_ids_csv
            .split(',')
            .filter_map(|value| value.parse::<i64>().ok())
            .collect(),
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
    })
}

pub fn list_papers(
    conn: &Connection,
    collection_id: Option<i64>,
    search: Option<&str>,
    sort_by: Option<&str>,
    sort_dir: Option<&str>,
    filters: Option<&PaperFilters>,
) -> Result<Vec<Paper>, String> {
    let mut sql = String::from(
        "SELECT id, title, title_cn, authors, year, journal, doi, abstract, abstract_cn, keywords, research_field,
                file_path, file_size, extraction_status, reading_status, deleted,
                COALESCE((SELECT group_concat(pc.collection_id) FROM paper_collections pc WHERE pc.paper_id = papers.id), '') AS collection_ids_csv,
                created_at, updated_at
         FROM papers WHERE deleted = 0",
    );
    let mut param_values: Vec<Box<dyn rusqlite::types::ToSql>> = Vec::new();

    if let Some(cid) = collection_id {
        sql.push_str(" AND EXISTS (SELECT 1 FROM paper_collections pc WHERE pc.paper_id = papers.id AND pc.collection_id = ?)");
        param_values.push(Box::new(cid));
    }
    if let Some(q) = search {
        if !q.is_empty() {
            sql.push_str(
                " AND (title LIKE ? OR authors LIKE ? OR journal LIKE ? OR keywords LIKE ?)",
            );
            let pattern = format!("%{}%", q);
            param_values.push(Box::new(pattern.clone()));
            param_values.push(Box::new(pattern.clone()));
            param_values.push(Box::new(pattern.clone()));
            param_values.push(Box::new(pattern));
        }
    }
    if let Some(filters) = filters {
        if let Some(status) = filters.reading_status.as_deref() {
            if !matches!(status, "unread" | "reading" | "read") {
                return Err("Invalid reading status filter.".to_string());
            }
            sql.push_str(" AND reading_status = ?");
            param_values.push(Box::new(status.to_string()));
        }
        if let Some(year_from) = filters.year_from {
            if !(1000..=9999).contains(&year_from) {
                return Err("Invalid publication year filter.".to_string());
            }
            sql.push_str(" AND year >= ?");
            param_values.push(Box::new(year_from));
        }
        if let Some(year_to) = filters.year_to {
            if !(1000..=9999).contains(&year_to) {
                return Err("Invalid publication year filter.".to_string());
            }
            sql.push_str(" AND year <= ?");
            param_values.push(Box::new(year_to));
        }
        if let (Some(year_from), Some(year_to)) = (filters.year_from, filters.year_to) {
            if year_from > year_to {
                return Err("Publication year range is invalid.".to_string());
            }
        }
    }

    let col = match sort_by.unwrap_or("created_at") {
        "title" => "title",
        "authors" => "authors",
        "year" => "year",
        "journal" => "journal",
        "extraction_status" => "extraction_status",
        "reading_status" => "reading_status",
        _ => "created_at",
    };
    let dir = match sort_dir.unwrap_or("DESC") {
        "ASC" | "asc" => "ASC",
        _ => "DESC",
    };
    sql.push_str(&format!(" ORDER BY {} {}", col, dir));

    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;

    let params_refs: Vec<&dyn rusqlite::types::ToSql> =
        param_values.iter().map(|p| p.as_ref()).collect();

    let rows = stmt
        .query_map(params_refs.as_slice(), row_to_paper)
        .map_err(|e| e.to_string())?;

    let mut result = Vec::new();
    for row in rows {
        result.push(row.map_err(|e| e.to_string())?);
    }
    Ok(result)
}

pub fn get_paper(conn: &Connection, id: i64) -> Result<Paper, String> {
    conn.query_row(
        "SELECT id, title, title_cn, authors, year, journal, doi, abstract, abstract_cn, keywords, research_field,
                file_path, file_size, extraction_status, reading_status, deleted,
                COALESCE((SELECT group_concat(pc.collection_id) FROM paper_collections pc WHERE pc.paper_id = papers.id), '') AS collection_ids_csv,
                created_at, updated_at
         FROM papers WHERE id = ?1",
        params![id],
        row_to_paper,
    )
    .map_err(|e| e.to_string())
}

pub fn insert_paper(
    conn: &Connection,
    title: &str,
    authors: &str,
    year: Option<i64>,
    journal: &str,
    doi: &str,
    abstract_text: &str,
    keywords: &str,
    file_path: &str,
    file_size: i64,
    collection_id: Option<i64>,
) -> Result<Paper, String> {
    let collection_ids: Vec<i64> = collection_id.into_iter().collect();
    insert_paper_with_collections(
        conn, title, authors, year, journal, doi, abstract_text, keywords,
        file_path, file_size, &collection_ids,
    )
}

pub fn insert_paper_with_collections(
    conn: &Connection,
    title: &str,
    authors: &str,
    year: Option<i64>,
    journal: &str,
    doi: &str,
    abstract_text: &str,
    keywords: &str,
    file_path: &str,
    file_size: i64,
    collection_ids: &[i64],
) -> Result<Paper, String> {
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    tx.execute(
        "INSERT INTO papers (title, authors, year, journal, doi, abstract, keywords,
                             file_path, file_size, extraction_status, reading_status)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 'pending', 'unread')",
        params![
            title,
            authors,
            year,
            journal,
            doi,
            abstract_text,
            keywords,
            file_path,
            file_size,
        ],
    )
    .map_err(|e| e.to_string())?;

    let id = tx.last_insert_rowid();
    for collection_id in collection_ids {
        tx.execute(
            "INSERT INTO paper_collections (paper_id, collection_id) VALUES (?1, ?2)",
            params![id, collection_id],
        )
        .map_err(|e| e.to_string())?;
    }
    tx.commit().map_err(|e| e.to_string())?;
    get_paper(conn, id)
}

pub fn update_paper(conn: &Connection, id: i64, data: &PaperUpdate) -> Result<(), String> {
    if let Some(ref title) = data.title {
        conn.execute(
            "UPDATE papers SET title = ?1, updated_at = datetime('now') WHERE id = ?2",
            params![title, id],
        )
        .map_err(|e| e.to_string())?;
    }
    if let Some(ref title_cn) = data.title_cn {
        conn.execute(
            "UPDATE papers SET title_cn = ?1, updated_at = datetime('now') WHERE id = ?2",
            params![title_cn, id],
        )
        .map_err(|e| e.to_string())?;
    }
    if let Some(ref authors) = data.authors {
        conn.execute(
            "UPDATE papers SET authors = ?1, updated_at = datetime('now') WHERE id = ?2",
            params![authors, id],
        )
        .map_err(|e| e.to_string())?;
    }
    if let Some(year) = data.year {
        conn.execute(
            "UPDATE papers SET year = ?1, updated_at = datetime('now') WHERE id = ?2",
            params![year, id],
        )
        .map_err(|e| e.to_string())?;
    }
    if let Some(ref journal) = data.journal {
        conn.execute(
            "UPDATE papers SET journal = ?1, updated_at = datetime('now') WHERE id = ?2",
            params![journal, id],
        )
        .map_err(|e| e.to_string())?;
    }
    if let Some(ref doi) = data.doi {
        conn.execute(
            "UPDATE papers SET doi = ?1, updated_at = datetime('now') WHERE id = ?2",
            params![doi, id],
        )
        .map_err(|e| e.to_string())?;
    }
    if let Some(ref abstract_text) = data.abstract_text {
        conn.execute(
            "UPDATE papers SET abstract = ?1, updated_at = datetime('now') WHERE id = ?2",
            params![abstract_text, id],
        )
        .map_err(|e| e.to_string())?;
    }
    if let Some(ref abstract_cn) = data.abstract_cn {
        conn.execute(
            "UPDATE papers SET abstract_cn = ?1, updated_at = datetime('now') WHERE id = ?2",
            params![abstract_cn, id],
        )
        .map_err(|e| e.to_string())?;
    }
    if let Some(ref keywords) = data.keywords {
        conn.execute(
            "UPDATE papers SET keywords = ?1, updated_at = datetime('now') WHERE id = ?2",
            params![keywords, id],
        )
        .map_err(|e| e.to_string())?;
    }
    if let Some(ref research_field) = data.research_field {
        conn.execute(
            "UPDATE papers SET research_field = ?1, updated_at = datetime('now') WHERE id = ?2",
            params![research_field, id],
        )
        .map_err(|e| e.to_string())?;
    }
    if let Some(ref status) = data.reading_status {
        conn.execute(
            "UPDATE papers SET reading_status = ?1, updated_at = datetime('now') WHERE id = ?2",
            params![status, id],
        )
        .map_err(|e| e.to_string())?;
    }

    Ok(())
}

fn ensure_active_paper(conn: &Connection, paper_id: i64) -> Result<(), String> {
    let active: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM papers WHERE id = ?1 AND deleted = 0)",
            [paper_id],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?;
    if active { Ok(()) } else { Err("文献不存在或位于回收站中".to_string()) }
}

fn ensure_collection(conn: &Connection, collection_id: i64) -> Result<(), String> {
    let exists: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM collections WHERE id = ?1)",
            [collection_id],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?;
    if exists { Ok(()) } else { Err("目标分类不存在".to_string()) }
}

/// Add ownership without duplicating the paper or an existing relation.
pub fn add_to_collection(conn: &Connection, paper_id: i64, collection_id: i64) -> Result<(), String> {
    ensure_active_paper(conn, paper_id)?;
    ensure_collection(conn, collection_id)?;
    conn.execute(
        "INSERT OR IGNORE INTO paper_collections (paper_id, collection_id) VALUES (?1, ?2)",
        params![paper_id, collection_id],
    ).map_err(|e| e.to_string())?;
    Ok(())
}

/// Remove only the explicitly selected ownership.
pub fn remove_from_collection(conn: &Connection, paper_id: i64, collection_id: i64) -> Result<(), String> {
    ensure_active_paper(conn, paper_id)?;
    let changed = conn.execute(
        "DELETE FROM paper_collections WHERE paper_id = ?1 AND collection_id = ?2",
        params![paper_id, collection_id],
    ).map_err(|e| e.to_string())?;
    if changed == 0 { Err("文献不属于当前分类".to_string()) } else { Ok(()) }
}

/// Move means: ensure the target relation and remove the current relation in
/// one transaction. If the target already exists, only the source is removed.
pub fn move_between_collections(
    conn: &Connection,
    paper_id: i64,
    source_collection_id: i64,
    target_collection_id: i64,
) -> Result<(), String> {
    if source_collection_id == target_collection_id {
        return Err("目标分类不能是当前分类".to_string());
    }
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    ensure_active_paper(&tx, paper_id)?;
    ensure_collection(&tx, target_collection_id)?;
    let source_exists: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM paper_collections WHERE paper_id=?1 AND collection_id=?2)",
        params![paper_id, source_collection_id],
        |row| row.get(0),
    ).map_err(|e| e.to_string())?;
    if !source_exists {
        return Err("文献不属于当前分类".to_string());
    }
    tx.execute(
        "INSERT OR IGNORE INTO paper_collections (paper_id, collection_id) VALUES (?1, ?2)",
        params![paper_id, target_collection_id],
    ).map_err(|e| e.to_string())?;
    tx.execute(
        "DELETE FROM paper_collections WHERE paper_id = ?1 AND collection_id = ?2",
        params![paper_id, source_collection_id],
    ).map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(())
}

pub fn update_extraction_status(conn: &Connection, id: i64, status: &str) -> Result<(), String> {
    conn.execute(
        "UPDATE papers SET extraction_status = ?1, updated_at = datetime('now') WHERE id = ?2",
        params![status, id],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn delete_paper(conn: &Connection, id: i64) -> Result<(), String> {
    conn.execute("DELETE FROM papers WHERE id = ?1", params![id])
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// Move a paper to trash (set deleted = 1).
pub fn move_to_trash(conn: &Connection, id: i64) -> Result<(), String> {
    conn.execute(
        "UPDATE papers SET deleted = 1, updated_at = datetime('now') WHERE id = ?1",
        params![id],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// Restore a paper from trash (set deleted = 0).
pub fn restore_paper(conn: &Connection, id: i64) -> Result<(), String> {
    conn.execute(
        "UPDATE papers SET deleted = 0, updated_at = datetime('now') WHERE id = ?1",
        params![id],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// List papers in trash.
pub fn list_trash(conn: &Connection) -> Result<Vec<Paper>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, title, title_cn, authors, year, journal, doi, abstract, abstract_cn, keywords, research_field,
                    file_path, file_size, extraction_status, reading_status, deleted,
                    COALESCE((SELECT group_concat(pc.collection_id) FROM paper_collections pc WHERE pc.paper_id = papers.id), '') AS collection_ids_csv,
                    created_at, updated_at
             FROM papers WHERE deleted = 1 ORDER BY updated_at DESC",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], row_to_paper)
        .map_err(|e| e.to_string())?;
    let mut result = Vec::new();
    for row in rows {
        result.push(row.map_err(|e| e.to_string())?);
    }
    Ok(result)
}

/// Permanently delete ALL papers in trash.
pub fn empty_trash(conn: &Connection) -> Result<usize, String> {
    let count = conn
        .execute("DELETE FROM papers WHERE deleted = 1", [])
        .map_err(|e| e.to_string())?;
    Ok(count)
}

pub fn count_papers_by_status(conn: &Connection, status: &str) -> Result<i64, String> {
    conn.query_row(
        "SELECT COUNT(*) FROM papers WHERE extraction_status = ?1",
        params![status],
        |row| row.get(0),
    )
    .map_err(|e| e.to_string())
}

/// Get all non-empty DOIs from existing papers (for dedup).
pub fn get_all_dois(conn: &Connection) -> Result<std::collections::HashSet<String>, String> {
    let mut stmt = conn
        .prepare("SELECT DISTINCT doi FROM papers WHERE doi != '' AND deleted = 0")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(|e| e.to_string())?;
    let mut set = std::collections::HashSet::new();
    for r in rows {
        if let Ok(doi) = r {
            set.insert(doi.to_lowercase());
        }
    }
    Ok(set)
}

pub fn list_recent_papers(conn: &Connection) -> Result<Vec<Paper>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT p.id, p.title, p.title_cn, p.authors, p.year, p.journal, p.doi, p.abstract, p.abstract_cn, p.keywords, p.research_field,
                    p.file_path, p.file_size, p.extraction_status, p.reading_status, p.deleted,
                    COALESCE((SELECT group_concat(pc.collection_id) FROM paper_collections pc WHERE pc.paper_id = p.id), '') AS collection_ids_csv,
                    p.created_at, p.updated_at
             FROM papers p
             INNER JOIN reader_state rs ON rs.paper_id = p.id
             WHERE p.deleted = 0
             ORDER BY rs.updated_at DESC
             LIMIT 20",
        )
        .map_err(|e| e.to_string())?;

    let rows = stmt
        .query_map([], row_to_paper)
        .map_err(|e| e.to_string())?;

    let mut result = Vec::new();
    for row in rows {
        result.push(row.map_err(|e| e.to_string())?);
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{collections, run_migrations};

    fn setup() -> (Connection, Paper, i64, i64, i64) {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
        run_migrations(&conn).unwrap();
        let a = collections::create_collection(&conn, "A", None).unwrap();
        let b = collections::create_collection(&conn, "B", None).unwrap();
        let c = collections::create_collection(&conn, "C", None).unwrap();
        let paper = insert_paper(&conn, "Paper", "", None, "", "", "", "", "paper.pdf", 1, Some(a.id)).unwrap();
        (conn, paper, a.id, b.id, c.id)
    }

    #[test]
    fn copy_is_idempotent_and_does_not_duplicate_paper() {
        let (conn, paper, _a, b, _c) = setup();
        add_to_collection(&conn, paper.id, b).unwrap();
        add_to_collection(&conn, paper.id, b).unwrap();
        assert_eq!(get_paper(&conn, paper.id).unwrap().collection_ids.len(), 2);
        assert_eq!(list_papers(&conn, None, None, None, None, None).unwrap().len(), 1);
        assert_eq!(list_papers(&conn, Some(b), None, None, None, None).unwrap().len(), 1);
    }

    #[test]
    fn move_to_existing_target_only_removes_source() {
        let (conn, paper, a, b, _c) = setup();
        add_to_collection(&conn, paper.id, b).unwrap();
        move_between_collections(&conn, paper.id, a, b).unwrap();
        assert_eq!(get_paper(&conn, paper.id).unwrap().collection_ids, vec![b]);
    }

    #[test]
    fn invalid_move_rolls_back_source_relation() {
        let (conn, paper, a, _b, _c) = setup();
        assert!(move_between_collections(&conn, paper.id, a, 999_999).is_err());
        assert_eq!(get_paper(&conn, paper.id).unwrap().collection_ids, vec![a]);
    }

    #[test]
    fn removing_last_relation_keeps_unclassified_paper() {
        let (conn, paper, a, _b, _c) = setup();
        remove_from_collection(&conn, paper.id, a).unwrap();
        let stored = get_paper(&conn, paper.id).unwrap();
        assert!(stored.collection_ids.is_empty());
        assert_eq!(list_papers(&conn, None, None, None, None, None).unwrap().len(), 1);
    }

    #[test]
    fn trash_preserves_relations_and_blocks_category_changes() {
        let (conn, paper, a, b, _c) = setup();
        move_to_trash(&conn, paper.id).unwrap();
        assert!(add_to_collection(&conn, paper.id, b).is_err());
        assert!(list_papers(&conn, Some(a), None, None, None, None).unwrap().is_empty());
        assert_eq!(list_trash(&conn).unwrap()[0].collection_ids, vec![a]);
        restore_paper(&conn, paper.id).unwrap();
        assert_eq!(list_papers(&conn, Some(a), None, None, None, None).unwrap().len(), 1);
    }

    #[test]
    fn deleting_collection_keeps_paper_and_other_relations() {
        let (conn, paper, a, b, _c) = setup();
        add_to_collection(&conn, paper.id, b).unwrap();
        collections::delete_collection(&conn, a).unwrap();
        assert_eq!(get_paper(&conn, paper.id).unwrap().collection_ids, vec![b]);
    }
}
