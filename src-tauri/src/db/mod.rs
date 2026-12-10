use rusqlite::{Connection, Result as SqliteResult};
use std::path::PathBuf;
use std::sync::Mutex;

pub mod annotations;
pub mod collections;
pub mod config;
pub mod notes;
pub mod paper_analysis;
pub mod papers;
pub mod reader_state;
pub mod segments;
pub mod translations;
pub mod vocab;

/// Holds the database connection and the library root path.
pub struct Database {
    pub conn: Mutex<Connection>,
    pub library_root: Mutex<Option<PathBuf>>,
}

impl Database {
    /// Open (or create) the SQLite database at `db_path` and run migrations.
    pub fn open(db_path: &std::path::Path) -> SqliteResult<Self> {
        let conn = Connection::open(db_path)?;
        conn.execute_batch("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;")?;
        backup_before_multi_collection_migration(&conn, db_path)?;
        run_migrations(&conn)?;
        Ok(Self {
            conn: Mutex::new(conn),
            library_root: Mutex::new(None),
        })
    }
}

const MULTI_COLLECTION_MIGRATION_KEY: &str = "migration_multi_collection_v1";

/// Create a transactionally consistent snapshot before the one-time ownership
/// migration. New/empty libraries do not need a backup.
fn backup_before_multi_collection_migration(
    conn: &Connection,
    db_path: &std::path::Path,
) -> SqliteResult<()> {
    let has_papers: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='papers')",
        [],
        |row| row.get(0),
    )?;
    if !has_papers {
        return Ok(());
    }
    let has_config: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='config')",
        [],
        |row| row.get(0),
    )?;
    let migrated = has_config
        && conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM config WHERE key = ?1 AND value = '1')",
            [MULTI_COLLECTION_MIGRATION_KEY],
            |row| row.get::<_, bool>(0),
        )?;
    if migrated {
        return Ok(());
    }

    let timestamp = chrono::Local::now().format("%Y%m%d-%H%M%S-%3f");
    let file_name = db_path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("PaperArk.db");
    let backup_path = db_path.with_file_name(format!(
        "{file_name}.pre-multi-collection-{timestamp}.bak"
    ));
    let escaped = backup_path.to_string_lossy().replace('\'', "''");
    conn.execute_batch(&format!("VACUUM INTO '{escaped}';"))?;
    println!(
        "[PaperArk] Created pre-multi-collection backup at {}",
        backup_path.display()
    );
    Ok(())
}

fn run_migrations(conn: &Connection) -> SqliteResult<()> {
    conn.execute_batch(
        "
        CREATE TABLE IF NOT EXISTS config (
            key         TEXT PRIMARY KEY,
            value       TEXT NOT NULL,
            updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS collections (
            id          INTEGER PRIMARY KEY AUTOINCREMENT,
            parent_id   INTEGER DEFAULT NULL,
            name        TEXT    NOT NULL,
            sort_order  INTEGER NOT NULL DEFAULT 0,
            created_at  TEXT    NOT NULL DEFAULT (datetime('now')),
            updated_at  TEXT    NOT NULL DEFAULT (datetime('now')),
            FOREIGN KEY (parent_id) REFERENCES collections(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_collections_parent ON collections(parent_id);

        CREATE TABLE IF NOT EXISTS papers (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            title           TEXT    NOT NULL DEFAULT '未命名文献',
            authors         TEXT    DEFAULT '',
            year            INTEGER DEFAULT NULL,
            journal         TEXT    DEFAULT '',
            doi             TEXT    DEFAULT '',
            abstract        TEXT    DEFAULT '',
            abstract_cn     TEXT    NOT NULL DEFAULT '',
            keywords        TEXT    DEFAULT '',
            research_field  TEXT    NOT NULL DEFAULT '',
            file_path       TEXT    NOT NULL,
            file_size       INTEGER DEFAULT 0,
            extraction_status TEXT  NOT NULL DEFAULT 'pending'
                            CHECK (extraction_status IN ('pending','processing','done','failed')),
            reading_status  TEXT    NOT NULL DEFAULT 'unread'
                            CHECK (reading_status IN ('unread','reading','read')),
            collection_id   INTEGER DEFAULT NULL,
            created_at      TEXT    NOT NULL DEFAULT (datetime('now')),
            updated_at      TEXT    NOT NULL DEFAULT (datetime('now')),
            FOREIGN KEY (collection_id) REFERENCES collections(id) ON DELETE SET NULL
        );
        CREATE INDEX IF NOT EXISTS idx_papers_collection ON papers(collection_id);
        CREATE INDEX IF NOT EXISTS idx_papers_status     ON papers(extraction_status);
        CREATE INDEX IF NOT EXISTS idx_papers_reading_status ON papers(reading_status);
        CREATE INDEX IF NOT EXISTS idx_papers_year ON papers(year);
        CREATE UNIQUE INDEX IF NOT EXISTS idx_papers_file_path ON papers(file_path);

        CREATE TABLE IF NOT EXISTS paper_segments (
            id          INTEGER PRIMARY KEY AUTOINCREMENT,
            paper_id    INTEGER NOT NULL,
            page_no     INTEGER NOT NULL,
            block_no    INTEGER NOT NULL,
            type        TEXT    NOT NULL DEFAULT 'text',
            level       INTEGER DEFAULT 0,
            text        TEXT    NOT NULL,
            bbox_x0     REAL    NOT NULL,
            bbox_y0     REAL    NOT NULL,
            bbox_x1     REAL    NOT NULL,
            bbox_y1     REAL    NOT NULL,
            page_width  REAL    DEFAULT 595.2,
            page_height REAL    DEFAULT 841.92,
            created_at  TEXT    NOT NULL DEFAULT (datetime('now')),
            FOREIGN KEY (paper_id) REFERENCES papers(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_segments_paper ON paper_segments(paper_id);
        CREATE INDEX IF NOT EXISTS idx_segments_page  ON paper_segments(paper_id, page_no);
        CREATE INDEX IF NOT EXISTS idx_segments_order ON paper_segments(paper_id, page_no, block_no);

        CREATE TABLE IF NOT EXISTS translations (
            id          INTEGER PRIMARY KEY AUTOINCREMENT,
            segment_id  INTEGER NOT NULL UNIQUE,
            source_text TEXT    NOT NULL,
            target_text TEXT    NOT NULL,
            model       TEXT    NOT NULL DEFAULT 'deepseek-chat',
            created_at  TEXT    NOT NULL DEFAULT (datetime('now')),
            FOREIGN KEY (segment_id) REFERENCES paper_segments(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_translations_segment ON translations(segment_id);

        CREATE TABLE IF NOT EXISTS notes (
            id          INTEGER PRIMARY KEY AUTOINCREMENT,
            paper_id    INTEGER NOT NULL,
            content     TEXT    NOT NULL DEFAULT '',
            created_at  TEXT    NOT NULL DEFAULT (datetime('now')),
            updated_at  TEXT    NOT NULL DEFAULT (datetime('now')),
            FOREIGN KEY (paper_id) REFERENCES papers(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_notes_paper ON notes(paper_id);

        CREATE TABLE IF NOT EXISTS paper_analysis (
            paper_id           INTEGER PRIMARY KEY,
            reading_method     TEXT NOT NULL DEFAULT ''
                               CHECK (reading_method IN ('','intensive','skimming','selective')),
            problem_statement  TEXT NOT NULL DEFAULT '',
            innovations        TEXT NOT NULL DEFAULT '',
            model_figure_path  TEXT NOT NULL DEFAULT '',
            learning_points    TEXT NOT NULL DEFAULT '',
            limitations        TEXT NOT NULL DEFAULT '',
            proposed_ideas     TEXT NOT NULL DEFAULT '',
            remarks            TEXT NOT NULL DEFAULT '',
            created_at         TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at         TEXT NOT NULL DEFAULT (datetime('now')),
            FOREIGN KEY (paper_id) REFERENCES papers(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS annotations (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            paper_id        INTEGER NOT NULL,
            segment_id      INTEGER NOT NULL,
            start_char      INTEGER NOT NULL,
            end_char        INTEGER NOT NULL,
            annotation_type TEXT    NOT NULL CHECK (annotation_type IN ('highlight','underline')),
            color           TEXT    NOT NULL DEFAULT '#fef08a',
            created_at      TEXT    NOT NULL DEFAULT (datetime('now')),
            FOREIGN KEY (paper_id) REFERENCES papers(id) ON DELETE CASCADE,
            FOREIGN KEY (segment_id) REFERENCES paper_segments(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_annotations_paper ON annotations(paper_id);
        CREATE INDEX IF NOT EXISTS idx_annotations_segment ON annotations(segment_id);

        CREATE TABLE IF NOT EXISTS reader_state (
            paper_id            INTEGER PRIMARY KEY,
            pdf_page            INTEGER NOT NULL DEFAULT 1,
            pdf_scale           REAL    NOT NULL DEFAULT 1.2,
            pdf_page_offset_ratio REAL  NOT NULL DEFAULT 0,
            show_pdf            INTEGER NOT NULL DEFAULT 1,
            show_text           INTEGER NOT NULL DEFAULT 1,
            text_scale          INTEGER NOT NULL DEFAULT 14,
            text_scroll_ratio   REAL    NOT NULL DEFAULT 0,
            text_anchor_segment_id INTEGER,
            text_anchor_offset_ratio REAL NOT NULL DEFAULT 0,
            reference_segment_override_id INTEGER,
            active_segment_id   INTEGER,
            updated_at          TEXT    NOT NULL DEFAULT (datetime('now')),
            FOREIGN KEY (paper_id) REFERENCES papers(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS vocab_words (
            id          INTEGER PRIMARY KEY AUTOINCREMENT,
            word        TEXT    NOT NULL,
            phonetic    TEXT    NOT NULL DEFAULT '',
            pos         TEXT    NOT NULL DEFAULT '',
            meaning     TEXT    NOT NULL DEFAULT '',
            example     TEXT    NOT NULL DEFAULT '',
            context     TEXT    NOT NULL DEFAULT '',
            paper_id    INTEGER,
            segment_id  INTEGER,
            mastery     INTEGER NOT NULL DEFAULT 0,
            next_review TEXT,
            notes       TEXT    NOT NULL DEFAULT '',
            created_at  TEXT    NOT NULL DEFAULT (datetime('now')),
            updated_at  TEXT    NOT NULL DEFAULT (datetime('now')),
            FOREIGN KEY (paper_id) REFERENCES papers(id) ON DELETE SET NULL,
            FOREIGN KEY (segment_id) REFERENCES paper_segments(id) ON DELETE SET NULL
        );
        CREATE INDEX IF NOT EXISTS idx_vocab_word ON vocab_words(word);
        CREATE INDEX IF NOT EXISTS idx_vocab_paper ON vocab_words(paper_id);
        ",
    )?;

    // Migrate the legacy single ownership exactly once. The old column remains
    // physically present for compatibility, but current code never reads or
    // writes it, so a removed relation cannot reappear on restart.
    let multi_collection_migrated: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM config WHERE key = ?1 AND value = '1')",
        [MULTI_COLLECTION_MIGRATION_KEY],
        |row| row.get(0),
    )?;
    if !multi_collection_migrated {
        let tx = conn.unchecked_transaction()?;
        tx.execute_batch(
            "CREATE TABLE IF NOT EXISTS paper_collections (
                paper_id       INTEGER NOT NULL,
                collection_id  INTEGER NOT NULL,
                created_at     TEXT NOT NULL DEFAULT (datetime('now')),
                PRIMARY KEY (paper_id, collection_id),
                FOREIGN KEY (paper_id) REFERENCES papers(id) ON DELETE CASCADE,
                FOREIGN KEY (collection_id) REFERENCES collections(id) ON DELETE CASCADE
             );
             CREATE INDEX IF NOT EXISTS idx_paper_collections_collection
                ON paper_collections(collection_id, paper_id);
             INSERT OR IGNORE INTO paper_collections (paper_id, collection_id)
                SELECT id, collection_id FROM papers WHERE collection_id IS NOT NULL;",
        )?;
        tx.execute(
            "INSERT INTO config (key, value, updated_at) VALUES (?1, '1', datetime('now'))
             ON CONFLICT(key) DO UPDATE SET value='1', updated_at=datetime('now')",
            [MULTI_COLLECTION_MIGRATION_KEY],
        )?;
        tx.commit()?;
        println!("[PaperArk] Migration: paper multi-collection ownership enabled");
    } else {
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS paper_collections (
                paper_id       INTEGER NOT NULL,
                collection_id  INTEGER NOT NULL,
                created_at     TEXT NOT NULL DEFAULT (datetime('now')),
                PRIMARY KEY (paper_id, collection_id),
                FOREIGN KEY (paper_id) REFERENCES papers(id) ON DELETE CASCADE,
                FOREIGN KEY (collection_id) REFERENCES collections(id) ON DELETE CASCADE
             );
             CREATE INDEX IF NOT EXISTS idx_paper_collections_collection
                ON paper_collections(collection_id, paper_id);",
        )?;
    }

    // Migration: expand the original 精读/泛读 choice to 精读/略读/挑读.
    // Existing "extensive" values are preserved semantically as "skimming".
    let paper_analysis_schema: String = conn.query_row(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'paper_analysis'",
        [],
        |row| row.get(0),
    )?;
    if !paper_analysis_schema.contains("selective") {
        conn.execute_batch(
            "BEGIN IMMEDIATE;
             ALTER TABLE paper_analysis RENAME TO paper_analysis_legacy;
             CREATE TABLE paper_analysis (
                paper_id           INTEGER PRIMARY KEY,
                reading_method     TEXT NOT NULL DEFAULT ''
                                   CHECK (reading_method IN ('','intensive','skimming','selective')),
                problem_statement  TEXT NOT NULL DEFAULT '',
                innovations        TEXT NOT NULL DEFAULT '',
                model_figure_path  TEXT NOT NULL DEFAULT '',
                learning_points    TEXT NOT NULL DEFAULT '',
                limitations        TEXT NOT NULL DEFAULT '',
                proposed_ideas     TEXT NOT NULL DEFAULT '',
                remarks            TEXT NOT NULL DEFAULT '',
                created_at         TEXT NOT NULL DEFAULT (datetime('now')),
                updated_at         TEXT NOT NULL DEFAULT (datetime('now')),
                FOREIGN KEY (paper_id) REFERENCES papers(id) ON DELETE CASCADE
             );
             INSERT INTO paper_analysis (
                paper_id, reading_method, problem_statement, innovations,
                model_figure_path, learning_points, limitations, proposed_ideas,
                remarks, created_at, updated_at
             )
             SELECT paper_id,
                    CASE reading_method WHEN 'extensive' THEN 'skimming' ELSE reading_method END,
                    problem_statement, innovations, model_figure_path, learning_points,
                    limitations, proposed_ideas, remarks, created_at, updated_at
             FROM paper_analysis_legacy;
             DROP TABLE paper_analysis_legacy;
             COMMIT;",
        )?;
    }

    // Migration: add deleted column for trash feature
    match conn.execute_batch("ALTER TABLE papers ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0;") {
        Ok(_) => println!("[PaperArk] Migration: added deleted column"),
        Err(e) if e.to_string().contains("duplicate column") => {
            println!("[PaperArk] Migration: deleted column already exists");
        }
        Err(e) => return Err(e),
    }

    // Migration: add reading_status (use println! because logger isn't ready yet)
    match conn.execute_batch(
        "ALTER TABLE papers ADD COLUMN reading_status TEXT NOT NULL DEFAULT 'unread';",
    ) {
        Ok(_) => println!("[PaperArk] Migration: added reading_status column"),
        Err(e) => {
            let msg = e.to_string();
            if msg.contains("duplicate column") {
                println!("[PaperArk] Migration: reading_status already exists");
            } else {
                println!("[PaperArk] Migration FAILED: {}", msg);
                return Err(e);
            }
        }
    }

    // Migration: add title_cn for Chinese title feature
    match conn.execute_batch("ALTER TABLE papers ADD COLUMN title_cn TEXT NOT NULL DEFAULT '';") {
        Ok(_) => println!("[PaperArk] Migration: added title_cn column"),
        Err(e) if e.to_string().contains("duplicate column") => {
            println!("[PaperArk] Migration: title_cn already exists");
        }
        Err(e) => return Err(e),
    }

    // Migration: keep the translated abstract separate from the source abstract.
    match conn.execute_batch("ALTER TABLE papers ADD COLUMN abstract_cn TEXT NOT NULL DEFAULT '';")
    {
        Ok(_) => println!("[PaperArk] Migration: added abstract_cn column"),
        Err(e) if e.to_string().contains("duplicate column") => {
            println!("[PaperArk] Migration: abstract_cn already exists");
        }
        Err(e) => return Err(e),
    }

    // Migration: optional per-paper research field used as translation context.
    match conn
        .execute_batch("ALTER TABLE papers ADD COLUMN research_field TEXT NOT NULL DEFAULT '';")
    {
        Ok(_) => println!("[PaperArk] Migration: added research_field column"),
        Err(e) if e.to_string().contains("duplicate column") => {
            println!("[PaperArk] Migration: research_field already exists");
        }
        Err(e) => return Err(e),
    }

    // Older results are stored directly in the paper folder.
    match conn.execute_batch("ALTER TABLE papers ADD COLUMN extraction_dir TEXT;") {
        Ok(_) => {}
        Err(e) if e.to_string().contains("duplicate column") => {}
        Err(e) => return Err(e),
    }

    // Migration: add content column for structured segment rendering
    match conn.execute_batch("ALTER TABLE paper_segments ADD COLUMN content TEXT;") {
        Ok(_) => println!("[PaperArk] Migration: added content column to paper_segments"),
        Err(e) if e.to_string().contains("duplicate column") => {
            println!("[PaperArk] Migration: content column already exists");
        }
        Err(e) => return Err(e),
    }

    // Migration: add right_panel_width to reader_state
    match conn.execute_batch(
        "ALTER TABLE reader_state ADD COLUMN right_panel_width INTEGER NOT NULL DEFAULT 380;",
    ) {
        Ok(_) => println!("[PaperArk] Migration: added right_panel_width to reader_state"),
        Err(e) if e.to_string().contains("duplicate column") => {
            println!("[PaperArk] Migration: right_panel_width already exists");
        }
        Err(e) => return Err(e),
    }

    // Migration: persist the current position in the extracted full-text pane.
    match conn.execute_batch(
        "ALTER TABLE reader_state ADD COLUMN text_scroll_ratio REAL NOT NULL DEFAULT 0;",
    ) {
        Ok(_) => println!("[PaperArk] Migration: added text_scroll_ratio to reader_state"),
        Err(e) if e.to_string().contains("duplicate column") => {
            println!("[PaperArk] Migration: text_scroll_ratio already exists");
        }
        Err(e) => return Err(e),
    }

    // Migration: optional user-selected reference-section boundary.
    match conn
        .execute_batch("ALTER TABLE reader_state ADD COLUMN reference_segment_override_id INTEGER;")
    {
        Ok(_) => {
            println!("[PaperArk] Migration: added reference_segment_override_id to reader_state")
        }
        Err(e) if e.to_string().contains("duplicate column") => {
            println!("[PaperArk] Migration: reference_segment_override_id already exists");
        }
        Err(e) => return Err(e),
    }

    // Migration: stable content anchors for precise reader-position restore.
    for (sql, label) in [
        (
            "ALTER TABLE reader_state ADD COLUMN pdf_page_offset_ratio REAL NOT NULL DEFAULT 0;",
            "pdf_page_offset_ratio",
        ),
        (
            "ALTER TABLE reader_state ADD COLUMN text_anchor_segment_id INTEGER;",
            "text_anchor_segment_id",
        ),
        (
            "ALTER TABLE reader_state ADD COLUMN text_anchor_offset_ratio REAL NOT NULL DEFAULT 0;",
            "text_anchor_offset_ratio",
        ),
    ] {
        match conn.execute_batch(sql) {
            Ok(_) => println!("[PaperArk] Migration: added {label} to reader_state"),
            Err(e) if e.to_string().contains("duplicate column") => {}
            Err(e) => return Err(e),
        }
    }

    // A paper owns exactly one note. Older builds could create duplicates when
    // blur-save and explicit save raced, so back up older rows and keep the
    // newest one before adding the constraint required by the atomic UPSERT.
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS notes_duplicate_backup (
           id           INTEGER NOT NULL,
           paper_id     INTEGER NOT NULL,
           content      TEXT NOT NULL,
           created_at   TEXT NOT NULL,
           updated_at   TEXT NOT NULL,
           backed_up_at TEXT NOT NULL DEFAULT (datetime('now')),
           PRIMARY KEY (id, paper_id)
         );
         INSERT OR IGNORE INTO notes_duplicate_backup
           (id, paper_id, content, created_at, updated_at)
         SELECT id, paper_id, content, created_at, updated_at
         FROM notes
         WHERE id NOT IN (
           SELECT id FROM (
             SELECT id,
                    ROW_NUMBER() OVER (
                      PARTITION BY paper_id
                      ORDER BY updated_at DESC, id DESC
                    ) AS recency_rank
             FROM notes
           )
           WHERE recency_rank = 1
         );
         DELETE FROM notes
         WHERE id NOT IN (
           SELECT id FROM (
             SELECT id,
                    ROW_NUMBER() OVER (
                      PARTITION BY paper_id
                      ORDER BY updated_at DESC, id DESC
                    ) AS recency_rank
             FROM notes
           )
           WHERE recency_rank = 1
         );
         CREATE UNIQUE INDEX IF NOT EXISTS idx_notes_paper_unique ON notes(paper_id);",
    )?;

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn migrates_legacy_collection_once_without_resurrecting_removed_relation() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "PRAGMA foreign_keys = ON;
             CREATE TABLE config (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT (datetime('now')));
             CREATE TABLE collections (
                id INTEGER PRIMARY KEY, parent_id INTEGER, name TEXT NOT NULL,
                sort_order INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL DEFAULT (datetime('now')),
                updated_at TEXT NOT NULL DEFAULT (datetime('now')),
                FOREIGN KEY(parent_id) REFERENCES collections(id) ON DELETE CASCADE
             );
             CREATE TABLE papers (
                id INTEGER PRIMARY KEY,
                title TEXT NOT NULL DEFAULT '未命名文献', authors TEXT DEFAULT '',
                year INTEGER, journal TEXT DEFAULT '', doi TEXT DEFAULT '', abstract TEXT DEFAULT '',
                keywords TEXT DEFAULT '', file_path TEXT NOT NULL DEFAULT '', file_size INTEGER DEFAULT 0,
                extraction_status TEXT NOT NULL DEFAULT 'pending',
                reading_status TEXT NOT NULL DEFAULT 'unread',
                collection_id INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')),
                updated_at TEXT NOT NULL DEFAULT (datetime('now')),
                FOREIGN KEY(collection_id) REFERENCES collections(id) ON DELETE SET NULL
             );
             INSERT INTO collections (id, name) VALUES (10, 'Legacy');
             INSERT INTO papers (id, collection_id) VALUES (20, 10);",
        ).unwrap();

        run_migrations(&conn).unwrap();
        let migrated: i64 = conn.query_row(
            "SELECT COUNT(*) FROM paper_collections WHERE paper_id=20 AND collection_id=10",
            [], |row| row.get(0),
        ).unwrap();
        assert_eq!(migrated, 1);

        conn.execute("DELETE FROM paper_collections WHERE paper_id=20 AND collection_id=10", []).unwrap();
        run_migrations(&conn).unwrap();
        let resurrected: i64 = conn.query_row(
            "SELECT COUNT(*) FROM paper_collections WHERE paper_id=20 AND collection_id=10",
            [], |row| row.get(0),
        ).unwrap();
        assert_eq!(resurrected, 0);
    }

    #[test]
    fn paper_analysis_migration_is_idempotent() {
        let conn = Connection::open_in_memory().unwrap();
        run_migrations(&conn).unwrap();
        run_migrations(&conn).unwrap();
        let count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'paper_analysis'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(count, 1);
    }

    #[test]
    fn migrates_extensive_reading_to_skimming() {
        let conn = Connection::open_in_memory().unwrap();
        run_migrations(&conn).unwrap();
        let paper = papers::insert_paper(
            &conn,
            "Reading method migration",
            "Author",
            Some(2026),
            "Journal",
            "",
            "",
            "",
            "reading-method.pdf",
            1,
            None,
        )
        .unwrap();
        conn.execute_batch(
            "DROP TABLE paper_analysis;
             CREATE TABLE paper_analysis (
                paper_id INTEGER PRIMARY KEY,
                reading_method TEXT NOT NULL DEFAULT '' CHECK (reading_method IN ('','intensive','extensive')),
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
             );",
        )
        .unwrap();
        conn.execute(
            "INSERT INTO paper_analysis (paper_id, reading_method) VALUES (?1, 'extensive')",
            [paper.id],
        )
        .unwrap();

        run_migrations(&conn).unwrap();
        let reading_method: String = conn
            .query_row(
                "SELECT reading_method FROM paper_analysis WHERE paper_id = ?1",
                [paper.id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(reading_method, "skimming");
    }

    #[test]
    fn creates_and_updates_per_paper_research_field() {
        let conn = Connection::open_in_memory().unwrap();
        run_migrations(&conn).unwrap();
        let paper = papers::insert_paper(
            &conn,
            "Test Paper",
            "Author",
            Some(2026),
            "Journal",
            "",
            "Abstract",
            "",
            "test.pdf",
            1,
            None,
        )
        .unwrap();
        assert_eq!(paper.research_field, "");

        papers::update_paper(
            &conn,
            paper.id,
            &papers::PaperUpdate {
                research_field: Some("自然语言处理".to_string()),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(
            papers::get_paper(&conn, paper.id).unwrap().research_field,
            "自然语言处理"
        );
    }

    #[test]
    fn note_save_is_one_atomic_row_per_paper() {
        let conn = Connection::open_in_memory().unwrap();
        run_migrations(&conn).unwrap();
        let paper = papers::insert_paper(
            &conn,
            "Test Paper",
            "Author",
            Some(2026),
            "Journal",
            "",
            "",
            "",
            "note-test.pdf",
            1,
            None,
        )
        .unwrap();

        notes::save_note(&conn, paper.id, "first").unwrap();
        let saved = notes::save_note(&conn, paper.id, "second").unwrap();
        let count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM notes WHERE paper_id = ?1",
                [paper.id],
                |row| row.get(0),
            )
            .unwrap();

        assert_eq!(count, 1);
        assert_eq!(saved.content, "second");
    }
}
