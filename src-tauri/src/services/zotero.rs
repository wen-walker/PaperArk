use serde::Serialize;
use std::path::PathBuf;

// ── Data structures ──

#[derive(Debug, Clone, Serialize)]
pub struct ZoteroItem {
    pub key: String,
    pub title: String,
    pub authors: String,
    pub year: Option<i64>,
    pub journal: String,
    pub doi: String,
    pub abstract_text: String,
    pub keywords: String,
    /// Absolute path to the PDF file (may not exist).
    pub pdf_path: Option<String>,
    pub collection_ids: Vec<i64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ZoteroCollection {
    pub id: i64,
    pub name: String,
    pub parent_id: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub children: Option<Vec<ZoteroCollection>>,
}

// ── Auto-detection ──

/// Try to locate the Zotero data directory (the one that contains `zotero.sqlite` and `storage/`).
pub fn detect_zotero_dir() -> Option<PathBuf> {
    let mut seen = std::collections::HashSet::new();

    // 1) Scan all drive roots' immediate subdirectories for zotero.sqlite.
    //    Covers custom paths like E:\Zotero, D:\MyDocs\ZoteroData, etc.
    //    This is the most universal approach and works for Zotero 7+ where
    //    profiles.ini no longer exists and prefs.js lives inside the data dir.
    for drive in drive_letters() {
        let root = PathBuf::from(format!("{}:\\", drive));
        if !root.exists() {
            continue;
        }
        if let Ok(entries) = std::fs::read_dir(&root) {
            for entry in entries.flatten() {
                let p = entry.path();
                if !p.is_dir() {
                    continue;
                }
                if p.join("zotero.sqlite").exists() {
                    log::info!("Zotero detected at {} (drive scan)", p.display());
                    return Some(p);
                }
            }
        }
    }

    // 2) Check common hardcoded paths (fast fallback).
    let candidates = build_candidates();
    for cand in &candidates {
        if !seen.insert(cand.clone()) {
            continue;
        }
        // Direct match
        if cand.join("zotero.sqlite").exists() {
            log::info!("Zotero detected at {}", cand.display());
            return Some(cand.clone());
        }
        // One level deep (e.g. Profiles/<id>.default/)
        if let Ok(entries) = std::fs::read_dir(cand) {
            for entry in entries.flatten() {
                let p = entry.path();
                if !p.is_dir() {
                    continue;
                }
                if p.join("zotero.sqlite").exists() {
                    log::info!("Zotero detected at {}", p.display());
                    return Some(p);
                }
                // Two levels deep (e.g. Profiles/<id>.default/zotero/)
                let zotero_sub = p.join("zotero");
                if zotero_sub.join("zotero.sqlite").exists() {
                    log::info!("Zotero detected at {}", zotero_sub.display());
                    return Some(zotero_sub);
                }
            }
        }
    }

    None
}

fn build_candidates() -> Vec<PathBuf> {
    let mut v = Vec::new();

    // Parse profiles.ini (Zotero 6.x and earlier).
    let profiles_ini_candidates: Vec<PathBuf> = {
        let mut p = Vec::new();
        if let Ok(appdata) = std::env::var("APPDATA") {
            p.push(PathBuf::from(&appdata).join("Zotero").join("profiles.ini"));
        }
        if let Some(data_dir) = dirs::data_dir() {
            p.push(data_dir.join("Zotero").join("profiles.ini"));
        }
        if let Some(home) = dirs::home_dir() {
            p.push(home.join(".zotero").join("profiles.ini"));
            p.push(
                home.join("AppData")
                    .join("Roaming")
                    .join("Zotero")
                    .join("profiles.ini"),
            );
        }
        p
    };

    for ini_path in &profiles_ini_candidates {
        if let Some(paths) = parse_profiles_ini(ini_path) {
            for p in paths {
                if p.exists() && !v.contains(&p) {
                    v.push(p);
                }
            }
        }
    }

    // ~/Zotero
    if let Some(home) = dirs::home_dir() {
        v.push(home.join("Zotero"));
        v.push(home.join(".zotero").join("zotero"));
    }

    // macOS: ~/Library/Application Support/Zotero/Profiles
    if let Some(data_dir) = dirs::data_dir() {
        v.push(data_dir.join("Zotero").join("Profiles"));
    }

    // Windows defaults
    if let Ok(appdata) = std::env::var("APPDATA") {
        v.push(
            PathBuf::from(appdata)
                .join("Zotero")
                .join("Zotero")
                .join("Profiles"),
        );
    }
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        v.push(
            PathBuf::from(&local)
                .join("Zotero")
                .join("Zotero")
                .join("Profiles"),
        );
        v.push(PathBuf::from(&local).join("Zotero"));
    }

    v.sort();
    v.dedup();
    v
}

/// Return all available logical drive letters by checking A-Z for existence.
fn drive_letters() -> Vec<char> {
    ('A'..='Z')
        .filter(|c| PathBuf::from(format!("{}:\\", c)).exists())
        .collect()
}

/// Parse Zotero's profiles.ini and return absolute profile paths.
/// Format:
///   [Profile0]
///   Name=default
///   IsRelative=0   ; 0 = absolute, 1 = relative to the profiles.ini directory
///   Path=E:\Zotero
///   Default=1
fn parse_profiles_ini(ini_path: &std::path::Path) -> Option<Vec<PathBuf>> {
    let content = std::fs::read_to_string(ini_path).ok()?;
    let base_dir = ini_path.parent()?;

    let mut paths = Vec::new();
    let mut current_path: Option<String> = None;
    let mut is_relative = true;

    for line in content.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('[') {
            // Flush previous profile
            if let Some(ref p) = current_path {
                let abs = if is_relative {
                    base_dir.join(p)
                } else {
                    PathBuf::from(p)
                };
                paths.push(abs);
            }
            current_path = None;
            is_relative = true;
        } else if let Some(value) = line.strip_prefix("Path=") {
            current_path = Some(value.trim().to_string());
        } else if let Some(value) = line.strip_prefix("IsRelative=") {
            is_relative = value.trim() == "1";
        }
    }
    // Flush last profile
    if let Some(ref p) = current_path {
        let abs = if is_relative {
            base_dir.join(p)
        } else {
            PathBuf::from(p)
        };
        paths.push(abs);
    }

    if paths.is_empty() {
        None
    } else {
        Some(paths)
    }
}

// ── Database helpers ──

/// Cached column name mappings for Zotero's SQLite schema.
/// Detected once, used by all query functions to handle Zotero 6 vs 7 differences.
struct ZoteroSchema {
    id_col: String,
    name_col: String,
    parent_col: String,
    has_parent: bool,
}

impl ZoteroSchema {
    fn detect(conn: &rusqlite::Connection) -> Result<Self, String> {
        let cols: Vec<String> = conn
            .prepare("SELECT name FROM pragma_table_info('collections')")
            .map_err(|e| format!("查询 collections schema 失败: {}", e))?
            .query_map([], |r| r.get::<_, String>(0))
            .map_err(|e| format!("遍历 schema 失败: {}", e))?
            .filter_map(|r| r.ok())
            .collect();

        log::info!("Zotero collections columns: {:?}", cols);

        let id_col = if cols.contains(&"collectionID".to_string()) {
            "collectionID"
        } else if cols.contains(&"id".to_string()) {
            "id"
        } else {
            return Err("collections 表无 id/collectionID 列".into());
        };

        let name_col = if cols.contains(&"collectionName".to_string()) {
            "collectionName"
        } else if cols.contains(&"name".to_string()) {
            "name"
        } else {
            return Err("collections 表无 name/collectionName 列".into());
        };

        let (parent_col, has_parent) = if cols.contains(&"parentCollectionID".to_string()) {
            ("parentCollectionID", true)
        } else if cols.contains(&"parentID".to_string()) {
            ("parentID", true)
        } else if cols.contains(&"parentId".to_string()) {
            ("parentId", true)
        } else {
            ("NULL", false)
        };

        Ok(Self {
            id_col: id_col.to_string(),
            name_col: name_col.to_string(),
            parent_col: parent_col.to_string(),
            has_parent,
        })
    }

    fn list_query(&self) -> String {
        if self.has_parent {
            format!(
                "SELECT {}, {}, {} FROM collections ORDER BY {}",
                self.id_col, self.name_col, self.parent_col, self.name_col
            )
        } else {
            format!(
                "SELECT {}, {}, NULL FROM collections ORDER BY {}",
                self.id_col, self.name_col, self.name_col
            )
        }
    }
}

/// Open Zotero's SQLite database read-only via URI mode.
fn open_zotero_db(data_dir: &std::path::Path) -> Result<rusqlite::Connection, String> {
    let db_path = data_dir.join("zotero.sqlite");
    if !db_path.exists() {
        return Err(format!("未找到 Zotero 数据库: {}", db_path.display()));
    }
    // Use URI mode with immutable=1 for best read-only safety
    let path_str = db_path.to_string_lossy().replace('\\', "/");
    let uri = format!("file:{}?immutable=1", path_str);
    rusqlite::Connection::open_with_flags(
        &uri,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_URI,
    )
    .or_else(|_| {
        // Fallback: open normally (immutable mode may fail on some platforms)
        rusqlite::Connection::open_with_flags(db_path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
    })
    .map_err(|e| {
        if e.to_string().contains("locked") || e.to_string().contains("busy") {
            "Zotero 数据库被占用，请先关闭 Zotero 后再试。".to_string()
        } else {
            format!("无法打开 Zotero 数据库: {}", e)
        }
    })
}

/// Check if the Zotero DB has the expected schema (basic sanity check).
fn check_schema(conn: &rusqlite::Connection) -> Result<(), String> {
    let expected = ["items", "itemAttachments", "collections", "creators"];
    for table in &expected {
        let exists: bool = conn
            .query_row(
                "SELECT COUNT(*) > 0 FROM sqlite_master WHERE type='table' AND name=?1",
                rusqlite::params![table],
                |r| r.get(0),
            )
            .map_err(|e| format!("Schema check failed: {}", e))?;
        if !exists {
            return Err(format!(
                "Zotero 数据库缺少核心表 '{}'，可能是版本不兼容。",
                table
            ));
        }
    }
    Ok(())
}

// ── Reading items ──

/// Get all parent items that have PDF attachments.
pub fn list_items(
    data_dir: &std::path::Path,
    collection_id: Option<i64>,
    search: Option<&str>,
) -> Result<Vec<ZoteroItem>, String> {
    let conn = open_zotero_db(data_dir)?;
    check_schema(&conn)?;

    // First, get all items that have PDF attachments
    // We query attachment items whose parentItemID points to a regular item
    let mut base_query = String::from(
        "SELECT DISTINCT p.itemID, p.key, it.typeName
         FROM items p
         JOIN itemTypes it ON p.itemTypeID = it.itemTypeID
         JOIN itemAttachments a ON a.parentItemID = p.itemID
         WHERE a.contentType = 'application/pdf'
           AND it.typeName NOT IN ('attachment', 'note', 'annotation')",
    );

    // Filter by the selected collection only. Zotero collections are not
    // hierarchical ownership: a parent should not implicitly include items
    // assigned to its child collections.
    base_query.push_str(
        " AND (?1 IS NULL OR p.itemID IN (
              SELECT itemID FROM collectionItems WHERE collectionID = ?1
            ))",
    );

    let mut stmt = conn
        .prepare(&base_query)
        .map_err(|e| format!("查询 Zotero 文献失败: {}", e))?;

    let item_rows: Vec<(i64, String, String)> = stmt
        .query_map(rusqlite::params![collection_id], |row| {
            Ok((row.get(0)?, row.get::<_, String>(1)?, row.get(2)?))
        })
        .map_err(|e| format!("遍历 Zotero 条目失败: {}", e))?
        .filter_map(|r| r.ok())
        .collect();

    log::info!("Found {} Zotero items with PDFs", item_rows.len());

    // Pre-build author cache for efficiency
    let authors_cache = build_authors_cache(&conn)?;
    let pdf_cache = build_pdf_cache(&conn, data_dir)?;
    let collection_cache = build_collection_membership_cache(&conn)?;

    // Build metadata cache: itemID -> Vec<(fieldName, value)>
    let meta_cache = build_meta_cache(&conn)?;

    let mut items = Vec::with_capacity(item_rows.len());

    for (item_id, key, _type_name) in &item_rows {
        let meta = meta_cache.get(item_id);
        let title = meta_field(meta, "title").unwrap_or("未命名文献");
        let journal = meta_field(meta, "publicationTitle")
            .or_else(|| meta_field(meta, "proceedingsTitle"))
            .or_else(|| meta_field(meta, "bookTitle"))
            .unwrap_or("");
        let doi = meta_field(meta, "DOI").unwrap_or("");
        let abstract_text = meta_field(meta, "abstractNote").unwrap_or("");
        let date_str = meta_field(meta, "date").unwrap_or("");
        let year = extract_year(date_str);

        let authors = authors_cache.get(item_id).cloned().unwrap_or_default();
        // Keywords: skip Zotero tags — user prefers manual entry
        let keywords = String::new();
        let pdf_path = pdf_cache.get(item_id).cloned();
        let collection_ids = collection_cache.get(item_id).cloned().unwrap_or_default();

        // Search filter
        if let Some(q) = search {
            let q = q.to_lowercase();
            if !q.is_empty()
                && !title.to_lowercase().contains(&q)
                && !authors.to_lowercase().contains(&q)
                && !journal.to_lowercase().contains(&q)
            {
                continue;
            }
        }

        items.push(ZoteroItem {
            key: key.clone(),
            title: title.to_string(),
            authors: authors.to_string(),
            year,
            journal: journal.to_string(),
            doi: doi.to_string(),
            abstract_text: abstract_text.to_string(),
            keywords: keywords.to_string(),
            pdf_path,
            collection_ids,
        });
    }

    Ok(items)
}

fn meta_field<'a>(meta: Option<&'a Vec<(String, String)>>, field: &str) -> Option<&'a str> {
    meta.and_then(|m| m.iter().find(|(f, _)| f == field).map(|(_, v)| v.as_str()))
}

fn extract_year(s: &str) -> Option<i64> {
    crate::util::extract_year(s)
}

// ── Caches ──

type MetaCache = std::collections::HashMap<i64, Vec<(String, String)>>;

fn build_meta_cache(conn: &rusqlite::Connection) -> Result<MetaCache, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id.itemID, f.fieldName, idv.value
             FROM itemData id
             JOIN fields f ON id.fieldID = f.fieldID
             JOIN itemDataValues idv ON id.valueID = idv.valueID",
        )
        .map_err(|e| format!("查询元数据失败: {}", e))?;

    let mut cache: MetaCache = std::collections::HashMap::new();
    let rows = stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
            ))
        })
        .map_err(|e| format!("遍历元数据失败: {}", e))?;

    for r in rows.flatten() {
        cache.entry(r.0).or_default().push((r.1, r.2));
    }
    Ok(cache)
}

fn build_authors_cache(
    conn: &rusqlite::Connection,
) -> Result<std::collections::HashMap<i64, String>, String> {
    // Zotero 7 schema: creators(firstName, lastName) + itemCreators(itemID, creatorID, creatorTypeID, orderIndex)
    // creatorTypeID = 8 means "author"
    let mut cache: std::collections::HashMap<i64, Vec<(i32, String)>> =
        std::collections::HashMap::new();

    let mut stmt = conn
        .prepare(
            "SELECT ic.itemID, ic.orderIndex, c.firstName, c.lastName
             FROM itemCreators ic
             JOIN creators c ON ic.creatorID = c.creatorID
             WHERE ic.creatorTypeID = 8
             ORDER BY ic.orderIndex",
        )
        .map_err(|e| format!("查询作者失败: {}", e))?;

    let rows = stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, i32>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
            ))
        })
        .map_err(|e| format!("遍历作者失败: {}", e))?;

    for r in rows.flatten() {
        let entry = cache.entry(r.0).or_default();
        let first = r.2.trim().to_string();
        let last = r.3.trim().to_string();
        let name = if first.is_empty() {
            last
        } else if last.is_empty() {
            first
        } else {
            format!("{}, {}", last, first)
        };
        entry.push((r.1, name));
    }

    let mut out = std::collections::HashMap::new();
    for (item_id, mut entries) in cache {
        entries.sort_by_key(|e| e.0);
        let names: Vec<String> = entries
            .into_iter()
            .map(|(_, n)| n)
            .filter(|n| !n.is_empty())
            .collect();
        out.insert(item_id, names.join("; "));
    }
    Ok(out)
}

fn build_pdf_cache(
    conn: &rusqlite::Connection,
    data_dir: &std::path::Path,
) -> Result<std::collections::HashMap<i64, String>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT a.parentItemID, i.key, a.path, a.linkMode
             FROM itemAttachments a
             JOIN items i ON a.itemID = i.itemID
             WHERE a.contentType = 'application/pdf'",
        )
        .map_err(|e| format!("查询 PDF 附件失败: {}", e))?;

    let mut cache: std::collections::HashMap<i64, Vec<String>> = std::collections::HashMap::new();
    let rows = stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, Option<i32>>(3)?,
            ))
        })
        .map_err(|e| format!("遍历 PDF 附件失败: {}", e))?;

    for r in rows.flatten() {
        let parent_id = r.0;
        let attach_key = r.1;
        let rel_path = r.2;
        let link_mode = r.3.unwrap_or(1);

        let abs_path = match link_mode {
            2 => {
                // Linked file — path is absolute
                let p = PathBuf::from(&rel_path);
                if p.exists() {
                    Some(p.to_string_lossy().to_string())
                } else {
                    None
                }
            }
            _ => {
                // linkMode 0 (imported URL) or 1 (imported file) — both store files in storage
                // The `path` field can be in several formats:
                //   "paper.pdf"        — just the filename
                //   "storage:KEY/paper.pdf" — old Zotero format
                //   "storage/KEY/paper.pdf" — could be relative to data_dir

                // Strip "storage:" prefix if present
                let clean_path = rel_path.strip_prefix("storage:").unwrap_or(&rel_path);

                let storage_dir = data_dir.join("storage");
                let key_dir = storage_dir.join(&attach_key);

                // Candidate 1: storage/{attach_key}/{clean_path}
                let c1 = key_dir.join(clean_path);
                if c1.exists() {
                    Some(c1.to_string_lossy().to_string())
                } else {
                    // Candidate 2: clean_path relative to storage dir
                    let c2 = storage_dir.join(clean_path);
                    if c2.exists() && c2.is_file() {
                        Some(c2.to_string_lossy().to_string())
                    } else if key_dir.exists() {
                        // Candidate 3: scan key_dir for any .pdf file
                        let mut found: Option<String> = None;
                        if let Ok(entries) = std::fs::read_dir(&key_dir) {
                            for e in entries.flatten() {
                                let p = e.path();
                                if p.is_file()
                                    && p.extension()
                                        .and_then(|x| x.to_str())
                                        .map(|e| e.eq_ignore_ascii_case("pdf"))
                                        .unwrap_or(false)
                                {
                                    found = Some(p.to_string_lossy().to_string());
                                    break;
                                }
                            }
                        }
                        found
                    } else {
                        None
                    }
                }
            }
        };

        log::info!(
            "Zotero PDF: parent={} key={} path={} linkMode={} -> {:?}",
            parent_id,
            attach_key,
            rel_path,
            link_mode,
            abs_path.as_ref().map(|p| p.as_str())
        );

        if let Some(p) = abs_path {
            cache.entry(parent_id).or_default().push(p);
        }
    }

    // Take the first PDF for each item
    let mut out = std::collections::HashMap::new();
    for (k, mut v) in cache {
        if !v.is_empty() {
            out.insert(k, v.remove(0));
        }
    }
    Ok(out)
}

fn build_collection_membership_cache(
    conn: &rusqlite::Connection,
) -> Result<std::collections::HashMap<i64, Vec<i64>>, String> {
    let mut stmt = conn
        .prepare("SELECT itemID, collectionID FROM collectionItems")
        .map_err(|e| format!("查询分类关系失败: {}", e))?;

    let mut cache: std::collections::HashMap<i64, Vec<i64>> = std::collections::HashMap::new();
    let rows = stmt
        .query_map([], |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?)))
        .map_err(|e| format!("遍历分类关系失败: {}", e))?;

    for r in rows.flatten() {
        cache.entry(r.0).or_default().push(r.1);
    }
    Ok(cache)
}

// ── Reading collections ──

pub fn list_collections(data_dir: &std::path::Path) -> Result<Vec<ZoteroCollection>, String> {
    let conn = open_zotero_db(data_dir)?;
    check_schema(&conn)?;
    let schema = ZoteroSchema::detect(&conn)?;

    let sql = schema.list_query();
    log::info!("Zotero collections query: {}", sql);

    let mut stmt = conn
        .prepare(&sql)
        .map_err(|e| format!("查询 Zotero 分类失败: {}", e))?;

    let flat: Vec<ZoteroCollection> = stmt
        .query_map([], |row| {
            Ok(ZoteroCollection {
                id: row.get(0)?,
                name: row.get(1)?,
                parent_id: row.get::<_, Option<i64>>(2).ok().flatten(),
                children: None,
            })
        })
        .map_err(|e| format!("遍历分类失败: {}", e))?
        .filter_map(|r| r.ok())
        .collect();

    log::info!("Zotero: {} collections found, building tree...", flat.len());

    Ok(build_tree(flat))
}

fn build_tree(flat: Vec<ZoteroCollection>) -> Vec<ZoteroCollection> {
    let mut map: std::collections::HashMap<i64, ZoteroCollection> =
        std::collections::HashMap::new();
    let mut roots = Vec::new();

    for col in flat {
        if col.parent_id.is_none() {
            roots.push(col.id);
        }
        map.insert(col.id, col);
    }

    // Rebuild: move children under parents
    let ids: Vec<i64> = map.keys().copied().collect();
    let mut children_map: std::collections::HashMap<i64, Vec<i64>> =
        std::collections::HashMap::new();
    for id in &ids {
        if let Some(col) = map.get(id) {
            if let Some(pid) = col.parent_id {
                children_map.entry(pid).or_default().push(*id);
            }
        }
    }

    // Recursively build
    fn build(
        id: i64,
        map: &std::collections::HashMap<i64, ZoteroCollection>,
        children_map: &std::collections::HashMap<i64, Vec<i64>>,
    ) -> ZoteroCollection {
        let mut col = map[&id].clone();
        if let Some(child_ids) = children_map.get(&id) {
            let children: Vec<ZoteroCollection> = child_ids
                .iter()
                .map(|cid| build(*cid, map, children_map))
                .collect();
            col.children = Some(children);
        } else {
            col.children = Some(Vec::new());
        }
        col
    }

    roots
        .into_iter()
        .map(|id| build(id, &map, &children_map))
        .collect()
}
