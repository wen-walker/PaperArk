use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct Collection {
    pub id: i64,
    pub parent_id: Option<i64>,
    pub name: String,
    pub sort_order: i64,
    pub created_at: String,
    pub updated_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub children: Option<Vec<Collection>>,
}

/// List all collections, ordered by sort_order.
pub fn list_collections(conn: &Connection) -> Result<Vec<Collection>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, parent_id, name, sort_order, created_at, updated_at
             FROM collections ORDER BY sort_order, id",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            Ok(Collection {
                id: row.get(0)?,
                parent_id: row.get(1)?,
                name: row.get(2)?,
                sort_order: row.get(3)?,
                created_at: row.get(4)?,
                updated_at: row.get(5)?,
                children: None,
            })
        })
        .map_err(|e| e.to_string())?;
    let mut result = Vec::new();
    for row in rows {
        result.push(row.map_err(|e| e.to_string())?);
    }
    Ok(result)
}

pub fn build_tree(collections: Vec<Collection>) -> Vec<Collection> {
    let mut roots: Vec<Collection> = Vec::new();
    let mut map: std::collections::HashMap<i64, Vec<Collection>> = std::collections::HashMap::new();

    for c in collections {
        map.entry(c.parent_id.unwrap_or(0)).or_default().push(c);
    }

    fn attach_children(
        parent: &mut Collection,
        map: &std::collections::HashMap<i64, Vec<Collection>>,
    ) {
        if let Some(children) = map.get(&parent.id) {
            let mut children = children.clone();
            for child in &mut children {
                attach_children(child, map);
            }
            parent.children = Some(children);
        }
    }

    if let Some(root_items) = map.remove(&0) {
        for mut item in root_items {
            attach_children(&mut item, &map);
            roots.push(item);
        }
    }

    roots
}

pub fn create_collection(
    conn: &Connection,
    name: &str,
    parent_id: Option<i64>,
) -> Result<Collection, String> {
    let max_order: i64 = conn
        .query_row(
            "SELECT COALESCE(MAX(sort_order), 0) + 1 FROM collections WHERE parent_id IS ?1",
            params![parent_id],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?;

    conn.execute(
        "INSERT INTO collections (parent_id, name, sort_order) VALUES (?1, ?2, ?3)",
        params![parent_id, name, max_order],
    )
    .map_err(|e| e.to_string())?;

    let id = conn.last_insert_rowid();
    get_collection(conn, id)
}

pub fn get_collection(conn: &Connection, id: i64) -> Result<Collection, String> {
    conn.query_row(
        "SELECT id, parent_id, name, sort_order, created_at, updated_at
         FROM collections WHERE id = ?1",
        params![id],
        |row| {
            Ok(Collection {
                id: row.get(0)?,
                parent_id: row.get(1)?,
                name: row.get(2)?,
                sort_order: row.get(3)?,
                created_at: row.get(4)?,
                updated_at: row.get(5)?,
                children: None,
            })
        },
    )
    .map_err(|e| e.to_string())
}

pub fn update_collection(conn: &Connection, id: i64, name: &str) -> Result<(), String> {
    conn.execute(
        "UPDATE collections SET name = ?1, updated_at = datetime('now') WHERE id = ?2",
        params![name, id],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn delete_collection(conn: &Connection, id: i64) -> Result<(), String> {
    conn.execute("DELETE FROM collections WHERE id = ?1", params![id])
        .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn move_collection(
    conn: &Connection,
    id: i64,
    target_id: Option<i64>,
    placement: &str,
) -> Result<(), String> {
    if !matches!(placement, "before" | "inside" | "after") {
        return Err(format!("Unsupported collection placement: {placement}"));
    }
    if target_id.is_none() && placement != "inside" {
        return Err("Root-level drops must use the inside placement".to_string());
    }
    if target_id == Some(id) {
        return Err("A collection cannot be moved onto itself".to_string());
    }

    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    let old_parent_id: Option<i64> = tx
        .query_row(
            "SELECT parent_id FROM collections WHERE id = ?1",
            params![id],
            |row| row.get(0),
        )
        .map_err(|_| format!("Collection {id} does not exist"))?;

    if let Some(target_id) = target_id {
        let target_exists: bool = tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM collections WHERE id = ?1)",
                params![target_id],
                |row| row.get(0),
            )
            .map_err(|e| e.to_string())?;
        if !target_exists {
            return Err(format!("Target collection {target_id} does not exist"));
        }

        // Moving next to or inside any descendant would create a cycle.
        let target_is_descendant: bool = tx
            .query_row(
                "WITH RECURSIVE descendants(id) AS (
                    SELECT id FROM collections WHERE parent_id = ?1
                    UNION ALL
                    SELECT c.id
                    FROM collections c
                    JOIN descendants d ON c.parent_id = d.id
                 )
                 SELECT EXISTS(SELECT 1 FROM descendants WHERE id = ?2)",
                params![id, target_id],
                |row| row.get(0),
            )
            .map_err(|e| e.to_string())?;
        if target_is_descendant {
            return Err("A collection cannot be moved into its own descendants".to_string());
        }
    }

    let new_parent_id = match (target_id, placement) {
        (None, "inside") => None,
        (Some(target_id), "inside") => Some(target_id),
        (Some(target_id), "before" | "after") => tx
            .query_row(
                "SELECT parent_id FROM collections WHERE id = ?1",
                params![target_id],
                |row| row.get(0),
            )
            .map_err(|e| e.to_string())?,
        _ => unreachable!(),
    };

    let mut ordered_sibling_ids = sibling_ids(&tx, new_parent_id, Some(id))?;
    let insert_at = match (target_id, placement) {
        (None, "inside") | (Some(_), "inside") => ordered_sibling_ids.len(),
        (Some(target_id), "before") => ordered_sibling_ids
            .iter()
            .position(|sibling_id| *sibling_id == target_id)
            .ok_or_else(|| "Target collection is not in the expected parent".to_string())?,
        (Some(target_id), "after") => ordered_sibling_ids
            .iter()
            .position(|sibling_id| *sibling_id == target_id)
            .map(|index| index + 1)
            .ok_or_else(|| "Target collection is not in the expected parent".to_string())?,
        _ => unreachable!(),
    };
    ordered_sibling_ids.insert(insert_at, id);

    tx.execute(
        "UPDATE collections
         SET parent_id = ?1, updated_at = datetime('now')
         WHERE id = ?2",
        params![new_parent_id, id],
    )
    .map_err(|e| e.to_string())?;
    write_sibling_order(&tx, &ordered_sibling_ids)?;

    if old_parent_id != new_parent_id {
        let old_sibling_ids = sibling_ids(&tx, old_parent_id, None)?;
        write_sibling_order(&tx, &old_sibling_ids)?;
    }

    tx.commit().map_err(|e| e.to_string())?;
    Ok(())
}

fn sibling_ids(
    conn: &Connection,
    parent_id: Option<i64>,
    exclude_id: Option<i64>,
) -> Result<Vec<i64>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id
             FROM collections
             WHERE parent_id IS ?1 AND (?2 IS NULL OR id != ?2)
             ORDER BY sort_order, id",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![parent_id, exclude_id], |row| row.get(0))
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())
}

fn write_sibling_order(conn: &Connection, sibling_ids: &[i64]) -> Result<(), String> {
    for (sort_order, sibling_id) in sibling_ids.iter().enumerate() {
        conn.execute(
            "UPDATE collections SET sort_order = ?1 WHERE id = ?2",
            params![sort_order as i64, sibling_id],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_connection() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "PRAGMA foreign_keys = ON;
             CREATE TABLE collections (
                 id INTEGER PRIMARY KEY AUTOINCREMENT,
                 parent_id INTEGER,
                 name TEXT NOT NULL,
                 sort_order INTEGER NOT NULL DEFAULT 0,
                 created_at TEXT NOT NULL DEFAULT (datetime('now')),
                 updated_at TEXT NOT NULL DEFAULT (datetime('now')),
                 FOREIGN KEY (parent_id) REFERENCES collections(id) ON DELETE CASCADE
             );",
        )
        .unwrap();
        conn
    }

    fn ids(conn: &Connection, parent_id: Option<i64>) -> Vec<i64> {
        sibling_ids(conn, parent_id, None).unwrap()
    }

    #[test]
    fn reorders_siblings_and_moves_between_parents() {
        let conn = test_connection();
        let first = create_collection(&conn, "First", None).unwrap();
        let second = create_collection(&conn, "Second", None).unwrap();
        let third = create_collection(&conn, "Third", None).unwrap();

        move_collection(&conn, third.id, Some(first.id), "before").unwrap();
        assert_eq!(ids(&conn, None), vec![third.id, first.id, second.id]);

        move_collection(&conn, third.id, Some(second.id), "inside").unwrap();
        assert_eq!(ids(&conn, None), vec![first.id, second.id]);
        assert_eq!(ids(&conn, Some(second.id)), vec![third.id]);

        move_collection(&conn, third.id, None, "inside").unwrap();
        assert_eq!(ids(&conn, None), vec![first.id, second.id, third.id]);
        assert!(ids(&conn, Some(second.id)).is_empty());
    }

    #[test]
    fn rejects_moves_into_descendants_without_partial_updates() {
        let conn = test_connection();
        let parent = create_collection(&conn, "Parent", None).unwrap();
        let child = create_collection(&conn, "Child", Some(parent.id)).unwrap();
        let grandchild = create_collection(&conn, "Grandchild", Some(child.id)).unwrap();

        let error = move_collection(&conn, parent.id, Some(grandchild.id), "inside").unwrap_err();
        assert!(error.contains("descendants"));
        assert_eq!(get_collection(&conn, parent.id).unwrap().parent_id, None);
        assert_eq!(
            get_collection(&conn, child.id).unwrap().parent_id,
            Some(parent.id)
        );
    }
}
