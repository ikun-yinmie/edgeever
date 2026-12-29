use std::collections::HashMap;
use std::sync::OnceLock;

use rusqlite::{params_from_iter, types::Value as SqlValue, Connection, OptionalExtension};
use serde_json::{json, Value};

use crate::{
    bool_param, content_hash, enqueue_change, markdown_doc, memo_remap_base_key, now_id,
    resolve_remapped_memo_base, string_param, tags_from_json,
};

enum PendingMemoCreate {
    // No unsynced create; the server may know the note and needs the delete.
    None,
    // The create never reached the network and its row is gone; no remote delete.
    Canceled,
    // The create may have reached the server; its dependent delete must wait for
    // the acknowledgement that remaps the entity id.
    InFlight,
}

fn settle_pending_memo_create(
    tx: &rusqlite::Transaction<'_>,
    memo_id: &str,
) -> Result<PendingMemoCreate, String> {
    let create: Option<(i64, i64, String)> = tx
        .query_row(
            "SELECT id, attempt_count, status FROM _edgeever_sidecar_outbox WHERE kind = 'memo.create' AND entity_id = ?1 ORDER BY id LIMIT 1",
            [memo_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let Some((outbox_id, attempt_count, status)) = create else {
        return Ok(PendingMemoCreate::None);
    };
    if status == "pending" && attempt_count == 0 {
        tx.execute(
            "DELETE FROM _edgeever_sidecar_outbox WHERE id = ?1",
            [outbox_id],
        )
        .map_err(|e| e.to_string())?;
        // The note never reached the server, so its queued edits are moot and
        // would otherwise surface as unresolvable missing-memo sync issues.
        tx.execute(
            "DELETE FROM _edgeever_sidecar_outbox WHERE entity_id = ?1 AND kind IN ('memo.update', 'memo.restore', 'memo.setTheme', 'memo.status') AND status <> 'syncing'",
            [memo_id],
        )
        .map_err(|e| e.to_string())?;
        return Ok(PendingMemoCreate::Canceled);
    }
    Ok(PendingMemoCreate::InFlight)
}

fn summary_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Value> {
    let tags: String = row.get("tags_json")?;
    Ok(json!({
        "id": row.get::<_, String>("id")?,
        "notebookId": row.get::<_, String>("notebook_id")?,
        "title": row.get::<_, Option<String>>("title")?,
        "excerpt": row.get::<_, String>("excerpt")?,
        "tags": tags_from_json(&tags),
        "isPinned": row.get::<_, i64>("is_pinned")? != 0,
        "theme": row.get::<_, Option<String>>("theme")?,
        "status": row.get::<_, Option<String>>("status")?,
        "isArchived": row.get::<_, i64>("is_archived")? != 0,
        "isDeleted": row.get::<_, i64>("is_deleted")? != 0,
        "revision": row.get::<_, i64>("revision")?,
        "createdAt": row.get::<_, String>("created_at")?,
        "updatedAt": row.get::<_, String>("updated_at")?,
        "deletedAt": row.get::<_, Option<String>>("deleted_at")?,
    }))
}

pub(crate) fn memo_value(
    database: &Connection,
    memo_id: &str,
    include_deleted: bool,
) -> Result<Value, String> {
    let mut statement = database.prepare(
        "SELECT m.id, m.notebook_id, m.title, m.excerpt, m.tags_json, m.is_pinned, m.theme, m.status, m.is_archived, m.is_deleted,
                m.source_memo_ids, m.merge_source_count, m.merged_into_memo_id, m.created_at, m.updated_at, m.deleted_at,
                c.content_json, c.content_markdown, c.content_text, c.content_hash, c.revision
           FROM memos m JOIN memo_contents c ON c.memo_id = m.id
          WHERE m.id = ?1 AND (?2 OR m.is_deleted = 0)",
    ).map_err(|e| e.to_string())?;
    statement.query_row(rusqlite::params![memo_id, include_deleted as i64], |row| {
        let tags: String = row.get("tags_json")?;
        let source_ids: String = row.get("source_memo_ids")?;
        let content_json: String = row.get("content_json")?;
        Ok(json!({
            "id": row.get::<_, String>("id")?, "notebookId": row.get::<_, String>("notebook_id")?,
            "title": row.get::<_, Option<String>>("title")?, "excerpt": row.get::<_, String>("excerpt")?,
            "tags": tags_from_json(&tags), "isPinned": row.get::<_, i64>("is_pinned")? != 0,
            "theme": row.get::<_, Option<String>>("theme")?,
            "status": row.get::<_, Option<String>>("status")?,
            "isArchived": row.get::<_, i64>("is_archived")? != 0, "isDeleted": row.get::<_, i64>("is_deleted")? != 0,
            "revision": row.get::<_, i64>("revision")?, "createdAt": row.get::<_, String>("created_at")?,
            "updatedAt": row.get::<_, String>("updated_at")?, "deletedAt": row.get::<_, Option<String>>("deleted_at")?,
            "contentJson": serde_json::from_str::<Value>(&content_json).unwrap_or_else(|_| json!({"type":"doc","content":[]})),
            "contentMarkdown": row.get::<_, String>("content_markdown")?, "contentText": row.get::<_, String>("content_text")?,
            "contentHash": row.get::<_, String>("content_hash")?, "sourceMemoIds": tags_from_json(&source_ids),
            "mergeSourceCount": row.get::<_, i64>("merge_source_count")?, "mergedIntoMemoId": row.get::<_, Option<String>>("merged_into_memo_id")?,
        }))
    }).map_err(|e| e.to_string())
}

pub(crate) fn deleted_memos_for_draft_recovery(
    database: &Connection,
    params: &Value,
) -> Result<Value, String> {
    let memo_ids = params
        .get("memoIds")
        .and_then(Value::as_array)
        .filter(|ids| ids.len() <= 200 && ids.iter().all(Value::is_string))
        .ok_or_else(|| "Expected up to 200 memo IDs".to_owned())?;
    // A mirror rebuild can remove and then repopulate notes. Its temporary
    // deletes also run the history trigger, so do not classify during a reset.
    if crate::meta_value(database, crate::sync::SYNC_BOOTSTRAP_RESET_KEY).as_deref() == Some("1") {
        return Ok(json!({ "deletedMemoIds": [], "discardableMemoIds": [] }));
    }
    let mut statement = database
        .prepare(
            "WITH latest AS (
                 SELECT MAX(id) AS change_id FROM mobile_sync_changes
                  WHERE entity_type = 'memo'
                    AND entity_id IN (SELECT value FROM json_each(?1))
                  GROUP BY entity_id
             )
             SELECT c.entity_id, NOT EXISTS (
                 SELECT 1 FROM _edgeever_sidecar_outbox o
                  WHERE o.entity_id = c.entity_id OR instr(o.payload_json, c.entity_id) > 0
             )
               FROM latest JOIN mobile_sync_changes c ON c.id = latest.change_id
              WHERE c.operation = 'delete'
                AND NOT EXISTS (SELECT 1 FROM memos m WHERE m.id = c.entity_id)
                AND NOT EXISTS (SELECT 1 FROM shared_memo_snapshots s WHERE s.memo_id = c.entity_id)
                AND NOT EXISTS (
                    SELECT 1 FROM _edgeever_sidecar_meta m
                     WHERE m.key GLOB (?2 || '*')
                       AND c.id > CAST(m.value AS INTEGER)
                       AND c.id <= CAST(substr(m.key, length(?2) + 1) AS INTEGER)
                )",
        )
        .map_err(|e| e.to_string())?;
    let rows = statement
        .query_map(rusqlite::params![json!(memo_ids).to_string(), crate::sync::SYNC_BOOTSTRAP_HISTORY_PREFIX], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, bool>(1)?))
        })
        .map_err(|e| e.to_string())?;
    let mut deleted = Vec::new();
    let mut discardable = Vec::new();
    for row in rows {
        let (id, can_discard) = row.map_err(|e| e.to_string())?;
        if can_discard {
            discardable.push(id.clone());
        }
        deleted.push(id);
    }
    Ok(json!({ "deletedMemoIds": deleted, "discardableMemoIds": discardable }))
}

fn insert_revision(
    transaction: &rusqlite::Transaction<'_>,
    memo: &Value,
    created_by: &str,
) -> Result<(), String> {
    let memo_id = string_param(memo, "id")?;
    let content_json = memo
        .get("contentJson")
        .cloned()
        .unwrap_or_else(|| json!({"type":"doc","content":[]}));
    let tags = memo.get("tags").cloned().unwrap_or_else(|| json!([]));
    transaction.execute(
        "INSERT INTO memo_revisions (id, memo_id, revision, title, content_json, content_markdown, content_hash, created_by, created_at, tags_json, content_text) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, strftime('%Y-%m-%dT%H:%M:%fZ','now'), ?9, ?10)",
        rusqlite::params![
            now_id("revision_local"), memo_id,
            memo.get("revision").and_then(Value::as_i64).unwrap_or(0),
            memo.get("title").and_then(Value::as_str), content_json.to_string(),
            memo.get("contentMarkdown").and_then(Value::as_str).unwrap_or(""),
            memo.get("contentHash").and_then(Value::as_str).unwrap_or(""), created_by,
            tags.to_string(), memo.get("contentText").and_then(Value::as_str).unwrap_or(""),
        ],
    ).map(|_| ()).map_err(|e| e.to_string())
}

fn revision_value(
    database: &Connection,
    memo_id: &str,
    revision_id: &str,
) -> Result<Value, String> {
    database.query_row(
        "SELECT id, memo_id, revision, title, tags_json, content_json, content_markdown, content_text, content_hash, created_by, created_at FROM memo_revisions WHERE id = ?1 AND memo_id = ?2",
        rusqlite::params![revision_id, memo_id],
        |row| {
            let tags: String = row.get(4)?;
            let content_json: String = row.get(5)?;
            Ok(json!({
                "id": row.get::<_, String>(0)?, "memoId": row.get::<_, String>(1)?, "revision": row.get::<_, i64>(2)?,
                "title": row.get::<_, Option<String>>(3)?, "tags": tags_from_json(&tags),
                "contentJson": serde_json::from_str::<Value>(&content_json).unwrap_or_else(|_| json!({"type":"doc","content":[]})),
                "contentMarkdown": row.get::<_, String>(6)?, "contentText": row.get::<_, String>(7)?,
                "contentHash": row.get::<_, String>(8)?, "createdBy": row.get::<_, String>(9)?, "createdAt": row.get::<_, String>(10)?,
            }))
        },
    ).map_err(|e| e.to_string())
}

pub(crate) fn list_memo_revisions(database: &Connection, params: &Value) -> Result<Value, String> {
    let memo_id = string_param(params, "memoId")?;
    let limit = params
        .get("limit")
        .and_then(Value::as_i64)
        .unwrap_or(100)
        .clamp(1, 200);
    let mut statement = database.prepare("SELECT id, memo_id, revision, title, tags_json, content_json, content_markdown, content_text, content_hash, created_by, created_at FROM memo_revisions WHERE memo_id = ?1 ORDER BY revision DESC, created_at DESC LIMIT ?2").map_err(|e| e.to_string())?;
    let rows = statement.query_map(rusqlite::params![memo_id, limit], |row| {
        let tags: String = row.get(4)?;
        let content_json: String = row.get(5)?;
        Ok(json!({
            "id": row.get::<_, String>(0)?, "memoId": row.get::<_, String>(1)?, "revision": row.get::<_, i64>(2)?,
            "title": row.get::<_, Option<String>>(3)?, "tags": tags_from_json(&tags),
            "contentJson": serde_json::from_str::<Value>(&content_json).unwrap_or_else(|_| json!({"type":"doc","content":[]})),
            "contentMarkdown": row.get::<_, String>(6)?, "contentText": row.get::<_, String>(7)?,
            "contentHash": row.get::<_, String>(8)?, "createdBy": row.get::<_, String>(9)?, "createdAt": row.get::<_, String>(10)?,
        }))
    }).map_err(|e| e.to_string())?;
    let revisions: Result<Vec<_>, _> = rows.collect();
    Ok(json!({ "revisions": revisions.map_err(|e| e.to_string())? }))
}

pub(crate) fn cache_memo_revision(database: &Connection, params: &Value) -> Result<Value, String> {
    let revision = params
        .get("revision")
        .ok_or_else(|| "Missing revision".to_owned())?;
    let memo_id = string_param(revision, "memoId")?;
    let revision_id = string_param(revision, "id")?;
    let content_json = revision
        .get("contentJson")
        .cloned()
        .unwrap_or_else(|| json!({"type":"doc","content":[]}));
    let tags = revision.get("tags").cloned().unwrap_or_else(|| json!([]));
    database.execute(
        "INSERT INTO memo_revisions (id, memo_id, revision, title, content_json, content_markdown, content_hash, created_by, created_at, tags_json, content_text) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11) ON CONFLICT(id) DO UPDATE SET memo_id=excluded.memo_id, revision=excluded.revision, title=excluded.title, content_json=excluded.content_json, content_markdown=excluded.content_markdown, content_hash=excluded.content_hash, created_by=excluded.created_by, created_at=excluded.created_at, tags_json=excluded.tags_json, content_text=excluded.content_text",
        rusqlite::params![
            revision_id, memo_id, revision.get("revision").and_then(Value::as_i64).unwrap_or(0),
            revision.get("title").and_then(Value::as_str), content_json.to_string(),
            revision.get("contentMarkdown").and_then(Value::as_str).unwrap_or(""),
            revision.get("contentHash").and_then(Value::as_str).unwrap_or(""),
            revision.get("createdBy").and_then(Value::as_str).unwrap_or("remote"),
            revision.get("createdAt").and_then(Value::as_str).unwrap_or(""), tags.to_string(),
            revision.get("contentText").and_then(Value::as_str).unwrap_or(""),
        ],
    ).map_err(|e| e.to_string())?;
    Ok(json!({ "ok": true }))
}

pub(crate) fn move_memos(database: &Connection, params: &Value) -> Result<Value, String> {
    let notebook_id = string_param(params, "notebookId")?;
    let memo_ids = params
        .get("memoIds")
        .and_then(Value::as_array)
        .ok_or_else(|| "Missing memoIds array".to_owned())?;
    if memo_ids.is_empty() {
        return Ok(json!({ "ok": true, "moved": 0 }));
    }
    let exists: bool = database
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM notebooks WHERE id = ?1 AND is_deleted = 0)",
            [&notebook_id],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?;
    if !exists {
        return Err(format!("Notebook not found: {notebook_id}"));
    }
    let tx = database
        .unchecked_transaction()
        .map_err(|e| e.to_string())?;
    let mut moved = 0;
    for memo_id in memo_ids {
        if let Some(id) = memo_id.as_str() {
            moved += tx.execute("UPDATE memos SET notebook_id = ?1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), updated_by = 'desktop' WHERE id = ?2 AND is_deleted = 0", rusqlite::params![notebook_id, id]).map_err(|e| e.to_string())?;
        }
    }
    tx.commit().map_err(|e| e.to_string())?;
    enqueue_change(database, "memo.move", &notebook_id, params)?;
    Ok(json!({ "ok": true, "moved": moved }))
}

pub(crate) fn delete_memos(database: &Connection, params: &Value) -> Result<Value, String> {
    let memo_ids = params
        .get("memoIds")
        .and_then(Value::as_array)
        .ok_or_else(|| "Missing memoIds array".to_owned())?;
    let permanent = bool_param(params, "permanent", false);
    if memo_ids.is_empty() {
        return Ok(json!({ "ok": true, "deleted": 0 }));
    }
    let tx = database
        .unchecked_transaction()
        .map_err(|e| e.to_string())?;
    let mut deleted = 0;
    let mut remote_ids: Vec<Value> = Vec::new();
    let mut deferred_ids: Vec<String> = Vec::new();
    for memo_id in memo_ids {
        let Some(id) = memo_id.as_str() else { continue };
        if permanent {
            tx.execute("DELETE FROM resources WHERE memo_id = ?1", [id])
                .map_err(|e| e.to_string())?;
            deleted += tx
                .execute("DELETE FROM memos WHERE id = ?1 AND is_deleted = 1", [id])
                .map_err(|e| e.to_string())?;
        } else {
            deleted += tx.execute("UPDATE memos SET is_deleted = 1, deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?1 AND is_deleted = 0", [id]).map_err(|e| e.to_string())?;
        }
        match settle_pending_memo_create(&tx, id)? {
            PendingMemoCreate::Canceled => {}
            PendingMemoCreate::None => remote_ids.push(json!(id)),
            PendingMemoCreate::InFlight => deferred_ids.push(id.to_owned()),
        }
    }
    tx.commit().map_err(|e| e.to_string())?;
    for id in &deferred_ids {
        enqueue_change(
            database,
            "memo.delete",
            id,
            &json!({ "memoId": id, "permanent": permanent }),
        )?;
    }
    if !remote_ids.is_empty() {
        enqueue_change(
            database,
            "memo.deleteBatch",
            "batch",
            &json!({ "memoIds": remote_ids, "permanent": permanent }),
        )?;
    }
    Ok(json!({ "ok": true, "deleted": deleted }))
}

pub(crate) fn empty_trash(database: &Connection) -> Result<Value, String> {
    let tx = database
        .unchecked_transaction()
        .map_err(|e| e.to_string())?;
    let trashed_ids: Vec<String> = {
        let mut statement = tx
            .prepare("SELECT id FROM memos WHERE is_deleted = 1")
            .map_err(|e| e.to_string())?;
        let rows = statement
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?
    };
    tx.execute(
        "DELETE FROM resources WHERE memo_id IN (SELECT id FROM memos WHERE is_deleted = 1)",
        [],
    )
    .map_err(|e| e.to_string())?;
    let deleted = tx
        .execute("DELETE FROM memos WHERE is_deleted = 1", [])
        .map_err(|e| e.to_string())?;
    let mut remote_ids: Vec<String> = Vec::new();
    let mut deferred_ids: Vec<String> = Vec::new();
    for id in &trashed_ids {
        match settle_pending_memo_create(&tx, id)? {
            PendingMemoCreate::Canceled => {}
            PendingMemoCreate::None => remote_ids.push(id.to_owned()),
            PendingMemoCreate::InFlight => deferred_ids.push(id.to_owned()),
        }
    }
    tx.commit().map_err(|e| e.to_string())?;
    for id in &deferred_ids {
        enqueue_change(
            database,
            "memo.delete",
            id,
            &json!({ "memoId": id, "permanent": true }),
        )?;
    }
    enqueue_change(
        database,
        "memo.emptyTrash",
        "trash",
        &json!({ "memoIds": remote_ids }),
    )?;
    Ok(json!({ "ok": true, "deleted": deleted }))
}

pub(crate) fn pin_memos(database: &Connection, params: &Value) -> Result<Value, String> {
    let memo_ids = params
        .get("memoIds")
        .and_then(Value::as_array)
        .ok_or_else(|| "Missing memoIds array".to_owned())?;
    let is_pinned = bool_param(params, "isPinned", false);
    let tx = database
        .unchecked_transaction()
        .map_err(|e| e.to_string())?;
    let mut updated = 0;
    for memo_id in memo_ids {
        if let Some(id) = memo_id.as_str() {
            updated += tx.execute("UPDATE memos SET is_pinned = ?1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), updated_by = 'desktop' WHERE id = ?2 AND is_deleted = 0", rusqlite::params![is_pinned as i64, id]).map_err(|e| e.to_string())?;
        }
    }
    tx.commit().map_err(|e| e.to_string())?;
    enqueue_change(database, "memo.pinBatch", "batch", params)?;
    Ok(json!({ "ok": true, "updated": updated }))
}

pub(crate) fn set_memo_theme(database: &Connection, params: &Value) -> Result<Value, String> {
    let memo_id = string_param(params, "memoId")?;
    let theme = params
        .get("theme")
        .and_then(Value::as_str)
        .map(str::to_owned);
    database
        .execute(
            "UPDATE memos SET theme = ?1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), updated_by = 'desktop' WHERE id = ?2 AND is_deleted = 0",
            rusqlite::params![theme, memo_id],
        )
        .map_err(|e| e.to_string())?;
    let memo = memo_value(database, &memo_id, false)?;
    enqueue_change(
        database,
        "memo.setTheme",
        &memo_id,
        &json!({ "memoId": memo_id, "theme": theme }),
    )?;
    Ok(memo)
}

pub(crate) fn set_memo_status(database: &Connection, params: &Value) -> Result<Value, String> {
    let memo_id = string_param(params, "memoId")?;
    // Omitted (undefined over JSON) keeps the current status; null explicitly
    // clears it. Reject invalid values instead of silently clearing the note.
    let status = match params.get("status") {
        None => return memo_value(database, &memo_id, false),
        Some(Value::Null) => None,
        Some(Value::String(value))
            if matches!(value.as_str(), "in_progress" | "completed" | "cancelled") =>
        {
            Some(value.as_str())
        }
        _ => return Err("Invalid memo status".to_owned()),
    };
    let tx = database
        .unchecked_transaction()
        .map_err(|e| e.to_string())?;
    let changed = tx.execute(
        "UPDATE memos SET status = ?1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), updated_by = 'desktop' WHERE id = ?2 AND is_deleted = 0",
        rusqlite::params![status, memo_id],
    ).map_err(|e| e.to_string())?;
    if changed == 0 {
        return Err(format!("Memo not found or deleted: {memo_id}"));
    }
    enqueue_change(
        &tx,
        "memo.status",
        &memo_id,
        &json!({ "memoId": memo_id, "status": status }),
    )?;
    let memo = memo_value(&tx, &memo_id, false)?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(memo)
}

pub(crate) fn merge_memos(database: &Connection, params: &Value) -> Result<Value, String> {
    let memo_ids = params
        .get("memoIds")
        .and_then(Value::as_array)
        .ok_or_else(|| "Missing memoIds array".to_owned())?;
    let ids: Vec<String> = memo_ids
        .iter()
        .filter_map(Value::as_str)
        .map(str::to_owned)
        .collect();
    if ids.len() < 2 {
        return Err("At least two memos are required to merge".to_owned());
    }
    let target_notebook = params
        .get("notebookId")
        .and_then(Value::as_str)
        .map(str::to_owned);
    let mut first_notebook_id: Option<String> = None;
    let mut titles = Vec::new();
    let mut markdowns = Vec::new();
    let mut tags = Vec::<String>::new();
    for id in &ids {
        let row = database.query_row("SELECT m.title, m.notebook_id, c.content_markdown, m.tags_json, c.content_text, c.content_json FROM memos m JOIN memo_contents c ON c.memo_id = m.id WHERE m.id = ?1 AND m.is_deleted = 0", [id], |row| Ok((row.get::<_, Option<String>>(0)?, row.get::<_, String>(1)?, row.get::<_, String>(2)?, row.get::<_, String>(3)?, row.get::<_, String>(4)?, row.get::<_, String>(5)?))).map_err(|e| e.to_string())?;
        if first_notebook_id.is_none() {
            first_notebook_id = Some(row.1);
        }
        if let Some(title) = row.0 {
            if !title.trim().is_empty() {
                titles.push(title);
            }
        }
        markdowns.push(resolve_sidecar_merge_markdown(&row.2, &row.4, &row.5)?);
        let memo_tags: Vec<String> = serde_json::from_str(&row.3).unwrap_or_default();
        tags.extend(memo_tags);
    }
    let notebook_id = target_notebook.or(first_notebook_id).unwrap_or_default();
    if notebook_id.is_empty() {
        return Err("Target notebook not found".to_owned());
    }
    let title = params
        .get("title")
        .and_then(Value::as_str)
        .filter(|value| !value.trim().is_empty())
        .map(|value| value.trim().to_owned())
        .or_else(|| resolve_custom_merge_title(titles.iter().map(String::as_str)))
        .unwrap_or_default();
    tags.sort();
    tags.dedup();
    let markdown = markdowns.join("\n\n---\n\n");
    let content_json = markdown_doc(&markdown);
    let content_json_text = content_json.to_string();
    let content_text = markdown.lines().collect::<Vec<_>>().join(" ");
    let id = now_id("memo_local");
    let source_ids = serde_json::to_string(&ids).unwrap_or_else(|_| "[]".to_owned());
    let tx = database
        .unchecked_transaction()
        .map_err(|e| e.to_string())?;
    tx.execute("INSERT INTO memos (id, notebook_id, title, excerpt, tags_json, source_memo_ids, merge_source_count, created_by, updated_by) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'desktop', 'desktop')", rusqlite::params![id, notebook_id, if title.is_empty() { None } else { Some(title.clone()) }, content_text.chars().take(180).collect::<String>(), serde_json::to_string(&tags).unwrap_or_else(|_| "[]".to_owned()), source_ids, ids.len() as i64]).map_err(|e| e.to_string())?;
    tx.execute("INSERT INTO memo_contents (memo_id, content_json, content_markdown, content_text, content_hash) VALUES (?1, ?2, ?3, ?4, ?5)", rusqlite::params![id, content_json_text, markdown, content_text, content_hash(&markdown, &content_json_text)]).map_err(|e| e.to_string())?;
    for source_id in &ids {
        tx.execute("UPDATE memos SET is_deleted = 1, deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), merged_into_memo_id = ?1, merged_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?2", rusqlite::params![id, source_id]).map_err(|e| e.to_string())?;
        tx.execute("UPDATE resources SET original_memo_id = COALESCE(original_memo_id, memo_id), memo_id = ?1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE memo_id = ?2", rusqlite::params![id, source_id]).map_err(|e| e.to_string())?;
    }
    tx.commit().map_err(|e| e.to_string())?;
    enqueue_change(
        database,
        "memo.merge",
        &id,
        &json!({ "memoIds": ids, "notebookId": notebook_id, "title": title, "temporaryId": id }),
    )?;
    memo_value(database, &id, true).map(|memo| json!({ "memo": memo }))
}

pub(crate) fn resolve_custom_merge_title<'a>(
    titles: impl IntoIterator<Item = &'a str>,
) -> Option<String> {
    titles
        .into_iter()
        .map(str::trim)
        .find(|title| !title.is_empty() && *title != "无标题笔记")
        .map(str::to_owned)
}

pub(crate) fn resolve_sidecar_merge_markdown(
    markdown: &str,
    content_text: &str,
    content_json: &str,
) -> Result<String, String> {
    if !markdown.trim().is_empty() {
        return Ok(markdown.to_owned());
    }

    if !content_text.trim().is_empty() {
        return Ok(content_text.to_owned());
    }

    let content: Value = serde_json::from_str(content_json).unwrap_or(Value::Null);
    if sidecar_doc_has_non_text_content(&content) {
        return Err(
            "Source note content could not be recovered safely. Merge was cancelled.".to_owned(),
        );
    }

    Ok(String::new())
}

fn sidecar_doc_has_non_text_content(value: &Value) -> bool {
    let node_type = value.get("type").and_then(Value::as_str).unwrap_or("");
    if matches!(
        node_type,
        "image"
            | "table"
            | "codeBlock"
            | "bulletList"
            | "orderedList"
            | "blockquote"
            | "horizontalRule"
            | "edgeeverThemeBlock"
    ) {
        return true;
    }

    value
        .get("content")
        .and_then(Value::as_array)
        .is_some_and(|children| children.iter().any(sidecar_doc_has_non_text_content))
}

fn escape_search_glob(value: &str) -> String {
    value
        .chars()
        .map(|character| match character {
            '*' => "[*]".to_owned(),
            '?' => "[?]".to_owned(),
            '[' => "[[]".to_owned(),
            ']' => "[]]".to_owned(),
            other => other.to_string(),
        })
        .collect()
}

const SIMPLE_CASE_FOLD_DATA: &str =
    include_str!("../../../packages/shared/src/unicode-simple-case-fold.json");

type SimpleCaseFoldTables = (HashMap<u32, u32>, HashMap<u32, Vec<u32>>);

fn simple_case_fold_tables() -> &'static SimpleCaseFoldTables {
    static TABLES: OnceLock<SimpleCaseFoldTables> = OnceLock::new();
    TABLES.get_or_init(|| {
        let data: Value =
            serde_json::from_str(SIMPLE_CASE_FOLD_DATA).expect("shared Unicode fold data is valid");
        let ranges = data["simpleCaseFoldRanges"]
            .as_array()
            .expect("shared Unicode fold ranges exist");
        let mut direct = HashMap::new();
        for range in ranges {
            let values = range.as_array().expect("fold range is an array");
            let start = values[0].as_u64().expect("fold range start is numeric") as u32;
            let end = values[1].as_u64().expect("fold range end is numeric") as u32;
            let delta = values[2].as_i64().expect("fold range delta is numeric");
            for code_point in start..=end {
                direct.insert(code_point, (i64::from(code_point) + delta) as u32);
            }
        }

        let mut code_points: Vec<u32> = direct.keys().chain(direct.values()).copied().collect();
        code_points.sort_unstable();
        code_points.dedup();
        let canonical = |code_point: u32| {
            let mut folded = code_point;
            for _ in 0..8 {
                let Some(next) = direct.get(&folded).copied() else {
                    break;
                };
                if next == folded {
                    break;
                }
                folded = next;
            }
            folded
        };
        let mut folds = HashMap::new();
        for code_point in code_points {
            folds.insert(code_point, canonical(code_point));
        }
        let mut variants: HashMap<u32, Vec<u32>> = HashMap::new();
        for (code_point, folded) in &folds {
            variants.entry(*folded).or_default().push(*code_point);
        }
        for (folded, characters) in &mut variants {
            if !characters.contains(folded) {
                characters.push(*folded);
            }
            characters.sort_unstable();
        }
        (folds, variants)
    })
}

fn case_insensitive_search_glob(value: &str) -> String {
    let (folds, variants) = simple_case_fold_tables();
    value
        .chars()
        .map(|character| {
            let code_point = character as u32;
            let Some(folded) = folds.get(&code_point) else {
                return escape_search_glob(&character.to_string());
            };
            let Some(characters) = variants.get(folded) else {
                return escape_search_glob(&character.to_string());
            };
            if characters.len() < 2 {
                return escape_search_glob(&character.to_string());
            }
            let class: String = characters
                .iter()
                .filter_map(|code_point| char::from_u32(*code_point))
                .collect();
            format!("[{class}]")
        })
        .collect()
}

fn add_search_condition(
    column: &str,
    query: &str,
    case_sensitive: bool,
    whole_word: bool,
    word_character_glob_class: &str,
    bindings: &mut Vec<SqlValue>,
) -> String {
    if !whole_word {
        if case_sensitive {
            return format!("instr({column}, ?2) > 0");
        }
        bindings.push(SqlValue::Text(format!(
            "*{}*",
            case_insensitive_search_glob(query)
        )));
        return format!("{column} GLOB ?{}", bindings.len());
    }

    let literal = if case_sensitive {
        escape_search_glob(query)
    } else {
        case_insensitive_search_glob(query)
    };
    let word_class = if word_character_glob_class.is_empty() {
        "0-9A-Z_a-z"
    } else {
        word_character_glob_class
    };
    let non_word = format!("[^{word_class}]");
    let patterns = [
        literal.clone(),
        format!("{literal}{non_word}*"),
        format!("*{non_word}{literal}"),
        format!("*{non_word}{literal}{non_word}*"),
    ];
    let conditions = patterns
        .iter()
        .map(|pattern| {
            bindings.push(SqlValue::Text(pattern.clone()));
            format!("{column} GLOB ?{}", bindings.len())
        })
        .collect::<Vec<_>>();
    format!("({})", conditions.join(" OR "))
}

pub(crate) fn list_memos(database: &Connection, params: &Value) -> Result<Value, String> {
    let trash = bool_param(params, "trash", false);
    let q = params
        .get("q")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_owned();
    let notebook_ids = params
        .get("notebookIds")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    // A notebookIds collection represents the complete notebook subtree and
    // therefore supersedes the singular notebookId. Applying both filters
    // would reduce the subtree back to the parent notebook alone.
    let notebook_id = if notebook_ids.is_empty() {
        params.get("notebookId").and_then(Value::as_str)
    } else {
        None
    };
    let include_descendants = bool_param(params, "includeDescendants", false)
        && notebook_id.is_some()
        && notebook_ids.is_empty();
    let notebook_ids_json = Value::Array(notebook_ids).to_string();
    let tag = params
        .get("tag")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_owned();
    let filter = match params.get("filter").and_then(Value::as_str) {
        Some("pinned") => " AND m.is_pinned = 1",
        Some("tagged") => " AND json_array_length(m.tags_json) > 0",
        Some("untagged") => " AND json_array_length(m.tags_json) = 0",
        Some("in_progress") => " AND m.status = 'in_progress'",
        Some("completed") => " AND m.status = 'completed'",
        Some("cancelled") => " AND m.status = 'cancelled'",
        Some("no-status") => " AND m.status IS NULL",
        _ => "",
    };
    let sort_order = match params.get("sort").and_then(Value::as_str) {
        Some("updated-asc") => "m.updated_at ASC, m.id DESC",
        Some("created-desc") => "m.created_at DESC, m.id DESC",
        Some("created-asc") => "m.created_at ASC, m.id DESC",
        Some("title-asc") => {
            "LOWER(COALESCE(NULLIF(m.title, ''), '无标题笔记')) ASC, m.updated_at DESC, m.id DESC"
        }
        Some("title-desc") => {
            "LOWER(COALESCE(NULLIF(m.title, ''), '无标题笔记')) DESC, m.updated_at DESC, m.id DESC"
        }
        _ => "m.updated_at DESC, m.id DESC",
    };
    let order = if trash {
        "m.deleted_at DESC, m.id DESC".to_owned()
    } else {
        format!("m.is_pinned DESC, {sort_order}")
    };
    let limit = params
        .get("limit")
        .and_then(Value::as_i64)
        .unwrap_or(100)
        .clamp(1, 200);
    let offset = params
        .get("offset")
        .and_then(Value::as_i64)
        .unwrap_or(0)
        .max(0);
    let has_advanced_search = [
        "searchId",
        "searchTitle",
        "searchContent",
        "searchTags",
        "caseSensitive",
        "wholeWord",
    ]
    .iter()
    .any(|key| params.get(*key).is_some());
    let has_field_selection = ["searchId", "searchTitle", "searchContent", "searchTags"]
        .iter()
        .any(|key| params.get(*key).is_some());
    let search_id = bool_param(params, "searchId", false);
    let search_title = if has_field_selection {
        bool_param(params, "searchTitle", false)
    } else {
        true
    };
    let search_content = if has_field_selection {
        bool_param(params, "searchContent", false)
    } else {
        true
    };
    let search_tags = bool_param(params, "searchTags", false);
    let case_sensitive = bool_param(params, "caseSensitive", false);
    let whole_word = bool_param(params, "wholeWord", false);
    let word_character_glob_class = params
        .get("wordCharacterGlobClass")
        .and_then(Value::as_str)
        .unwrap_or("0-9A-Z_a-z");
    let mut bindings = vec![
        SqlValue::Integer(trash as i64),
        SqlValue::Text(q.clone()),
        notebook_id
            .map(|value| SqlValue::Text(value.to_owned()))
            .unwrap_or(SqlValue::Null),
        SqlValue::Text(notebook_ids_json),
        SqlValue::Text(tag),
        SqlValue::Integer(include_descendants as i64),
    ];
    let search_clause = if q.is_empty() {
        String::new()
    } else if has_advanced_search {
        let mut conditions = Vec::new();
        if search_id {
            conditions.push(add_search_condition(
                "m.id",
                &q,
                case_sensitive,
                whole_word,
                word_character_glob_class,
                &mut bindings,
            ));
        }
        if search_title {
            conditions.push(add_search_condition(
                "m.title",
                &q,
                case_sensitive,
                whole_word,
                word_character_glob_class,
                &mut bindings,
            ));
        }
        if search_content {
            conditions.push(add_search_condition(
                "c.content_text",
                &q,
                case_sensitive,
                whole_word,
                word_character_glob_class,
                &mut bindings,
            ));
        }
        if search_tags {
            let tag_condition = add_search_condition(
                "CAST(search_tag.value AS TEXT)",
                &q,
                case_sensitive,
                whole_word,
                word_character_glob_class,
                &mut bindings,
            );
            conditions.push(format!(
                "EXISTS (SELECT 1 FROM json_each(m.tags_json) AS search_tag WHERE {tag_condition})"
            ));
        }
        if conditions.is_empty() {
            " AND 0".to_owned()
        } else {
            format!(" AND ({})", conditions.join(" OR "))
        }
    } else {
        " AND (?2 = '' OR lower(COALESCE(m.title, '') || ' ' || m.excerpt || ' ' || c.content_text || ' ' || m.tags_json) LIKE '%' || lower(?2) || '%')".to_owned()
    };
    let where_clause = format!(
        "m.is_deleted = ?1{search_clause}
            AND (?3 IS NULL OR m.notebook_id = ?3 OR (?6 = 1 AND m.notebook_id IN (SELECT id FROM notebook_descendants)))
            AND (?4 = '[]' OR m.notebook_id IN (SELECT value FROM json_each(?4)))
            AND (?5 = '' OR EXISTS (
                SELECT 1 FROM json_each(m.tags_json) AS memo_tag
                WHERE LOWER(TRIM(CAST(memo_tag.value AS TEXT))) = LOWER(?5)
            )){filter}"
    );
    let limit_parameter = bindings.len() + 1;
    let offset_parameter = bindings.len() + 2;
    let notebook_descendants = "WITH RECURSIVE notebook_descendants(id) AS (
        SELECT id FROM notebooks WHERE ?6 = 1 AND parent_id = ?3 AND is_deleted = 0
        UNION
        SELECT child.id FROM notebooks child
        INNER JOIN notebook_descendants parent ON child.parent_id = parent.id
        WHERE child.is_deleted = 0
    ) ";
    let query = format!("{notebook_descendants}SELECT m.id, m.notebook_id, m.title, m.excerpt, m.tags_json, m.is_pinned, m.theme, m.status, m.is_archived, m.is_deleted,
                c.revision, m.created_at, m.updated_at, m.deleted_at
           FROM memos m JOIN memo_contents c ON c.memo_id = m.id
          WHERE {where_clause}
          ORDER BY {order} LIMIT ?{limit_parameter} OFFSET ?{offset_parameter}");
    let mut query_bindings = bindings.clone();
    query_bindings.push(SqlValue::Integer(limit));
    query_bindings.push(SqlValue::Integer(offset));
    let mut statement = database.prepare(&query).map_err(|e| e.to_string())?;
    let rows = statement
        .query_map(params_from_iter(query_bindings.iter()), summary_from_row)
        .map_err(|e| e.to_string())?;
    let memos: Result<Vec<_>, _> = rows.collect();
    let count_query = format!(
        "{notebook_descendants}SELECT COUNT(*) FROM memos m JOIN memo_contents c ON c.memo_id = m.id WHERE {where_clause}"
    );
    let total: i64 = database
        .query_row(&count_query, params_from_iter(bindings.iter()), |row| {
            row.get(0)
        })
        .map_err(|e| e.to_string())?;
    let memos = memos.map_err(|e| e.to_string())?;
    let next_cursor = if offset + (memos.len() as i64) < total {
        Some((offset + memos.len() as i64).to_string())
    } else {
        None
    };
    Ok(json!({ "memos": memos, "totalCount": total, "nextCursor": next_cursor }))
}

pub(crate) fn create_memo(database: &Connection, params: &Value) -> Result<Value, String> {
    let notebook_id = string_param(params, "notebookId")?;
    let title = params
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_owned();
    let markdown = params
        .get("contentMarkdown")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    let tags = params.get("tags").cloned().unwrap_or_else(|| json!([]));
    let status = params
        .get("status")
        .and_then(Value::as_str)
        .filter(|status| matches!(*status, "in_progress" | "completed" | "cancelled"))
        .map(str::to_owned);
    let content_json = params
        .get("contentJson")
        .cloned()
        .unwrap_or_else(|| markdown_doc(&markdown));
    let content_json_text = content_json.to_string();
    let text = params
        .get("contentText")
        .and_then(Value::as_str)
        .map(str::to_owned)
        .unwrap_or_else(|| markdown.lines().collect::<Vec<_>>().join(" "));
    let id = now_id("memo_local");
    let hash = content_hash(&markdown, &content_json_text);
    let tx = database
        .unchecked_transaction()
        .map_err(|e| e.to_string())?;
    tx.execute("INSERT INTO memos (id, notebook_id, title, excerpt, tags_json, status, created_by, updated_by) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'desktop', 'desktop')", rusqlite::params![id, notebook_id, if title.is_empty() { None } else { Some(title.clone()) }, text.chars().take(180).collect::<String>(), tags.to_string(), status.clone()]).map_err(|e| e.to_string())?;
    tx.execute("INSERT INTO memo_contents (memo_id, content_json, content_markdown, content_text, content_hash) VALUES (?1, ?2, ?3, ?4, ?5)", rusqlite::params![id, content_json_text, markdown, text, hash]).map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    let memo = memo_value(database, &id, true)?;
    enqueue_change(database, "memo.create", &id, &{
        let mut payload = json!({
            "temporaryId": id, "notebookId": notebook_id, "title": title, "contentJson": content_json,
            "contentMarkdown": markdown,
            "tags": tags, "createdAt": memo.get("createdAt").and_then(Value::as_str).unwrap_or(""),
            "updatedAt": memo.get("updatedAt").and_then(Value::as_str).unwrap_or("")
        });
        if let Some(status) = status.as_deref() {
            payload["status"] = json!(status);
        }
        payload
    })?;
    Ok(memo)
}

pub(crate) fn update_memo(database: &Connection, params: &Value) -> Result<Value, String> {
    let memo_id = string_param(params, "memoId")?;
    let previous = memo_value(database, &memo_id, true)?;
    let requested_revision = params
        .get("expectedRevision")
        .and_then(Value::as_i64)
        .unwrap_or(0);
    let requested_content_hash = params
        .get("expectedContentHash")
        .and_then(Value::as_str)
        .unwrap_or("");
    // A freshly-created desktop note changes from its local id/revision 0 to
    // the server id/revision while the editor is still live. If an autosave
    // was already scheduled, translate that one known local base to the exact
    // create acknowledgement instead of misclassifying our own create as a
    // remote edit. The marker retains both sides of the mapping, so a genuine
    // later remote revision still conflicts normally.
    let (expected_revision, expected_content_hash, consumed_remap_base) =
        resolve_remapped_memo_base(
            database,
            &memo_id,
            requested_revision,
            requested_content_hash,
        );
    let title = params
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_owned();
    let content_json = params.get("contentJson").cloned().unwrap_or_else(|| {
        markdown_doc(
            params
                .get("contentMarkdown")
                .and_then(Value::as_str)
                .unwrap_or(""),
        )
    });
    let content_json_text = content_json.to_string();
    let markdown = params
        .get("contentMarkdown")
        .and_then(Value::as_str)
        .or_else(|| previous.get("contentMarkdown").and_then(Value::as_str))
        .unwrap_or("")
        .to_owned();
    let text = params
        .get("contentText")
        .and_then(Value::as_str)
        .unwrap_or(&markdown)
        .to_owned();
    let tags = params.get("tags").cloned().unwrap_or_else(|| json!([]));
    let hash = content_hash(&markdown, &content_json_text);
    let tx = database
        .unchecked_transaction()
        .map_err(|e| e.to_string())?;
    insert_revision(&tx, &previous, "desktop")?;
    let changed = tx.execute("UPDATE memos SET title = ?2, excerpt = ?3, tags_json = ?4, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), updated_by = 'desktop' WHERE id = ?1 AND is_deleted = 0", rusqlite::params![memo_id, if title.is_empty() { None } else { Some(title) }, text.chars().take(180).collect::<String>(), tags.to_string()]).map_err(|e| e.to_string())?;
    if changed == 0 {
        return Err(format!("Memo not found or deleted: {memo_id}"));
    }
    // `revision` is the last acknowledged cloud revision, not a counter for
    // local autosaves. Advancing it here makes several saves on one device
    // look newer than the cloud and produces a false revision conflict once
    // the coalesced outbox item is synced.
    tx.execute("UPDATE memo_contents SET content_json = ?2, content_markdown = ?3, content_text = ?4, content_hash = ?5, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE memo_id = ?1", rusqlite::params![memo_id, content_json_text, markdown, text, hash]).map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    enqueue_change(
        database,
        "memo.update",
        &memo_id,
        &json!({
            "memoId": memo_id, "expectedRevision": expected_revision,
            "expectedContentHash": expected_content_hash,
            "title": params.get("title").and_then(Value::as_str).unwrap_or(""), "contentJson": content_json,
            "contentMarkdown": markdown, "tags": tags
        }),
    )?;
    if consumed_remap_base {
        database
            .execute(
                "DELETE FROM _edgeever_sidecar_meta WHERE key = ?1",
                [memo_remap_base_key(&memo_id)],
            )
            .map_err(|e| e.to_string())?;
    }
    memo_value(database, &memo_id, true)
}

pub(crate) fn delete_memo(database: &Connection, params: &Value) -> Result<Value, String> {
    let memo_id = string_param(params, "memoId")?;
    let permanent = bool_param(params, "permanent", false);
    let tx = database
        .unchecked_transaction()
        .map_err(|e| e.to_string())?;
    if permanent {
        tx.execute("DELETE FROM resources WHERE memo_id = ?1", [&memo_id])
            .map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM memos WHERE id = ?1", [&memo_id])
            .map_err(|e| e.to_string())?;
    } else {
        tx.execute("UPDATE memos SET is_deleted = 1, deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?1", [&memo_id]).map_err(|e| e.to_string())?;
    }
    let create = settle_pending_memo_create(&tx, &memo_id)?;
    tx.commit().map_err(|e| e.to_string())?;
    if let PendingMemoCreate::Canceled = create {
        return Ok(json!({ "ok": true }));
    }
    enqueue_change(
        database,
        "memo.delete",
        &memo_id,
        &json!({ "memoId": memo_id, "permanent": permanent }),
    )?;
    Ok(json!({ "ok": true }))
}

pub(crate) fn restore_memo(database: &Connection, params: &Value) -> Result<Value, String> {
    let memo_id = string_param(params, "memoId")?;
    let changed = database.execute("UPDATE memos SET is_deleted = 0, deleted_at = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?1", [&memo_id]).map_err(|e| e.to_string())?;
    if changed == 0 {
        return Err(format!("Memo not found: {memo_id}"));
    }
    let has_create: bool = database
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM _edgeever_sidecar_outbox WHERE kind = 'memo.create' AND entity_id = ?1)",
            [&memo_id],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?;
    if memo_id.starts_with("memo_local_") && !has_create {
        // Its create was canceled together with an earlier delete, so the
        // server never saw the note; restoring must upload the snapshot again
        // instead of sending a restore for an unknown id.
        let memo = memo_value(database, &memo_id, true)?;
        let (content_json_text, markdown, _text): (String, String, String) = database
            .query_row(
                "SELECT content_json, content_markdown, content_text FROM memo_contents WHERE memo_id = ?1",
                [&memo_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .map_err(|e| e.to_string())?;
        let content_json = serde_json::from_str(&content_json_text)
            .unwrap_or_else(|_| json!({ "type": "doc", "content": [] }));
        enqueue_change(
            database,
            "memo.create",
            &memo_id,
            &json!({
                "temporaryId": memo_id,
                "notebookId": memo.get("notebookId").and_then(Value::as_str).unwrap_or(""),
                "title": memo.get("title").and_then(Value::as_str).unwrap_or(""),
                "contentJson": content_json,
                "contentMarkdown": markdown,
                "tags": memo.get("tags").cloned().unwrap_or_else(|| json!([])),
                "createdAt": memo.get("createdAt").and_then(Value::as_str).unwrap_or(""),
                "updatedAt": memo.get("updatedAt").and_then(Value::as_str).unwrap_or("")
            }),
        )?;
    } else {
        enqueue_change(
            database,
            "memo.restore",
            &memo_id,
            &json!({ "memoId": memo_id }),
        )?;
    }
    memo_value(database, &memo_id, true)
}

pub(crate) fn restore_memo_revision(
    database: &Connection,
    params: &Value,
) -> Result<Value, String> {
    let memo_id = string_param(params, "memoId")?;
    let revision_id = string_param(params, "revisionId")?;
    let current = memo_value(database, &memo_id, true)?;
    let revision = revision_value(database, &memo_id, &revision_id)?;
    let title = revision
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_owned();
    let content_json = revision
        .get("contentJson")
        .cloned()
        .unwrap_or_else(|| json!({"type":"doc","content":[]}));
    let content_json_text = content_json.to_string();
    let markdown = revision
        .get("contentMarkdown")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    let text = revision
        .get("contentText")
        .and_then(Value::as_str)
        .unwrap_or(&markdown)
        .to_owned();
    let tags = revision.get("tags").cloned().unwrap_or_else(|| json!([]));
    let hash = content_hash(&markdown, &content_json_text);
    let next_revision = current.get("revision").and_then(Value::as_i64).unwrap_or(0) + 1;
    let tx = database
        .unchecked_transaction()
        .map_err(|e| e.to_string())?;
    insert_revision(&tx, &current, "desktop")?;
    tx.execute("UPDATE memos SET title = ?2, excerpt = ?3, tags_json = ?4, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), updated_by = 'desktop' WHERE id = ?1", rusqlite::params![memo_id, if title.is_empty() { None } else { Some(title.clone()) }, text.chars().take(180).collect::<String>(), tags.to_string()]).map_err(|e| e.to_string())?;
    tx.execute("UPDATE memo_contents SET content_json = ?2, content_markdown = ?3, content_text = ?4, content_hash = ?5, revision = ?6, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE memo_id = ?1", rusqlite::params![memo_id, content_json_text, markdown, text, hash, next_revision]).map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    enqueue_change(
        database,
        "memo.update",
        &memo_id,
        &json!({
            "memoId": memo_id, "expectedRevision": current.get("revision").and_then(Value::as_i64).unwrap_or(0),
            "expectedContentHash": current.get("contentHash").and_then(Value::as_str).unwrap_or(""),
            "title": title, "contentJson": content_json, "contentMarkdown": markdown, "tags": tags,
        }),
    )?;
    memo_value(database, &memo_id, true).map(|memo| json!({ "memo": memo }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::{params, Connection};

    fn test_database(rows: &[(&str, &str, &str)]) -> Connection {
        let database = Connection::open_in_memory().expect("open test database");
        database
            .execute_batch(
                "CREATE TABLE memos (
               id TEXT PRIMARY KEY,
               notebook_id TEXT NOT NULL,
               title TEXT,
               excerpt TEXT NOT NULL DEFAULT '',
               tags_json TEXT NOT NULL DEFAULT '[]',
               is_pinned INTEGER NOT NULL DEFAULT 0,
               theme TEXT,
               status TEXT,
               is_archived INTEGER NOT NULL DEFAULT 0,
               is_deleted INTEGER NOT NULL DEFAULT 0,
               created_at TEXT NOT NULL,
               updated_at TEXT NOT NULL,
               deleted_at TEXT
             );
             CREATE TABLE notebooks (
               id TEXT PRIMARY KEY,
               parent_id TEXT,
               is_deleted INTEGER NOT NULL DEFAULT 0
             );
             CREATE TABLE memo_contents (
               memo_id TEXT PRIMARY KEY,
               revision INTEGER NOT NULL DEFAULT 1,
               content_text TEXT NOT NULL DEFAULT ''
             );",
            )
            .expect("create search fixture schema");
        for (id, title, content) in rows {
            database.execute(
                "INSERT INTO memos (id, notebook_id, title, excerpt, created_at, updated_at) VALUES (?1, 'inbox', ?2, '', '2026-01-01', '2026-01-01')",
                params![id, title],
            ).expect("insert memo summary");
            database
                .execute(
                    "INSERT INTO memo_contents (memo_id, content_text) VALUES (?1, ?2)",
                    params![id, content],
                )
                .expect("insert memo content");
        }
        database
    }

    fn memo_ids(result: &Value) -> Vec<String> {
        result["memos"]
            .as_array()
            .expect("memo array")
            .iter()
            .map(|memo| memo["id"].as_str().expect("memo id").to_owned())
            .collect()
    }

    #[test]
    fn memo_list_expands_a_parent_notebook_when_descendants_are_requested() {
        let database = test_database(&[("memo-child", "Child memo", "Ordinary")]);
        database
            .execute_batch(
                "INSERT INTO notebooks (id, parent_id) VALUES ('parent', NULL), ('child', 'parent'), ('grandchild', 'child');
                 UPDATE memos SET notebook_id = 'grandchild' WHERE id = 'memo-child';",
            )
            .expect("seed notebook hierarchy");

        let result = list_memos(
            &database,
            &json!({ "notebookId": "parent", "includeDescendants": true }),
        )
        .expect("list child notebook memo");

        assert_eq!(memo_ids(&result), vec!["memo-child"]);
    }

    #[test]
    fn memo_list_clamps_page_limits_and_uses_the_shared_default() {
        let rows: Vec<(String, String, String)> = (0..201)
            .map(|index| {
                (
                    format!("memo-{index:03}"),
                    format!("Memo {index}"),
                    "Ordinary".to_owned(),
                )
            })
            .collect();
        let row_refs: Vec<(&str, &str, &str)> = rows
            .iter()
            .map(|(id, title, content)| (id.as_str(), title.as_str(), content.as_str()))
            .collect();
        let database = test_database(&row_refs);

        let default = list_memos(&database, &json!({})).expect("default memo page");
        let zero = list_memos(&database, &json!({ "limit": 0 })).expect("zero limit page");
        let negative =
            list_memos(&database, &json!({ "limit": -10 })).expect("negative limit page");
        let oversized = list_memos(&database, &json!({ "limit": 500 })).expect("oversized page");

        assert_eq!(default["memos"].as_array().unwrap().len(), 100);
        assert_eq!(default["nextCursor"], "100");
        assert_eq!(zero["memos"].as_array().unwrap().len(), 1);
        assert_eq!(negative["memos"].as_array().unwrap().len(), 1);
        assert_eq!(oversized["memos"].as_array().unwrap().len(), 200);
        assert_eq!(oversized["nextCursor"], "200");
    }

    #[test]
    fn advanced_search_uses_only_selected_fields_including_note_ids() {
        let database = test_database(&[
            ("memo-needle-id", "Ordinary title", "Ordinary content"),
            ("memo-title", "Needle in title", "Ordinary content"),
            ("memo-content", "Ordinary title", "Needle in content"),
        ]);

        let id_only = list_memos(
            &database,
            &json!({
                "q": "needle-id", "searchId": true, "searchTitle": false,
                "searchContent": false, "caseSensitive": false, "wholeWord": false,
            }),
        )
        .expect("search note IDs");
        let title_only = list_memos(
            &database,
            &json!({
                "q": "Needle", "searchId": false, "searchTitle": true,
                "searchContent": false, "caseSensitive": false, "wholeWord": false,
            }),
        )
        .expect("search titles only");

        assert_eq!(memo_ids(&id_only), vec!["memo-needle-id"]);
        assert_eq!(memo_ids(&title_only), vec!["memo-title"]);
    }

    #[test]
    fn advanced_search_can_select_note_tags_without_matching_title_or_content() {
        let database = test_database(&[
            ("memo-tag", "Ordinary title", "Ordinary content"),
            ("memo-title", "Project Alpha", "Ordinary content"),
        ]);
        database
            .execute(
                "UPDATE memos SET tags_json = '[\"Project Alpha\"]' WHERE id = 'memo-tag'",
                [],
            )
            .expect("set tag fixture");

        let tag_only = list_memos(
            &database,
            &json!({
                "q": "alpha", "searchId": false, "searchTitle": false,
                "searchContent": false, "searchTags": true,
                "caseSensitive": false, "wholeWord": false,
            }),
        )
        .expect("search note tags");

        assert_eq!(memo_ids(&tag_only), vec!["memo-tag"]);
    }

    #[test]
    fn advanced_search_honors_case_and_unicode_whole_word_boundaries() {
        let database = test_database(&[
            ("memo-case-hit", "Needle!", "Ordinary"),
            ("memo-case-miss", "needle!", "Ordinary"),
            ("memo-accent-upper", "Éclair", "Ordinary"),
            ("memo-accent-lower", "éclair", "Ordinary"),
            ("memo-accented", "cafe\u{301}!", "Ordinary"),
            ("memo-separated", "cafe!", "Ordinary"),
        ]);
        let word_class = "0-9A-Z_a-z\u{300}-\u{36f}";

        let case_sensitive = list_memos(
            &database,
            &json!({
                "q": "Needle", "searchTitle": true, "searchContent": false,
                "caseSensitive": true, "wholeWord": false,
            }),
        )
        .expect("case-sensitive title search");
        let whole_word = list_memos(
            &database,
            &json!({
                "q": "cafe", "searchTitle": true, "searchContent": false,
                "caseSensitive": false, "wholeWord": true,
                "wordCharacterGlobClass": word_class,
            }),
        )
        .expect("Unicode whole-word title search");
        let unicode_case = list_memos(
            &database,
            &json!({
                "q": "é", "searchTitle": true, "searchContent": false,
                "caseSensitive": false, "wholeWord": false,
            }),
        )
        .expect("Unicode case-insensitive title search");

        assert_eq!(memo_ids(&case_sensitive), vec!["memo-case-hit"]);
        assert_eq!(memo_ids(&whole_word), vec!["memo-separated"]);
        let mut unicode_case_ids = memo_ids(&unicode_case);
        unicode_case_ids.sort();
        assert_eq!(
            unicode_case_ids,
            vec!["memo-accent-lower", "memo-accent-upper"]
        );
    }

    #[test]
    fn case_insensitive_search_uses_unicode_simple_case_folding() {
        let database = test_database(&[
            ("memo-sharp-s", "ẞeta", "Ordinary"),
            ("memo-final-sigma", "ςigma", "Ordinary"),
            ("memo-kelvin", "Kelvin", "Ordinary"),
        ]);
        let search = |query: &str| {
            list_memos(
                &database,
                &json!({
                    "q": query, "searchTitle": true, "searchContent": false,
                    "caseSensitive": false, "wholeWord": false,
                }),
            )
            .expect("Unicode case-insensitive search")
        };

        assert_eq!(memo_ids(&search("ß")), vec!["memo-sharp-s"]);
        assert_eq!(memo_ids(&search("Σ")), vec!["memo-final-sigma"]);
        assert_eq!(memo_ids(&search("k")), vec!["memo-kelvin"]);
    }

    #[test]
    fn case_insensitive_search_glob_matches_every_shared_unicode_fold_mapping() {
        let database = Connection::open_in_memory().expect("open Unicode-fold test database");
        let data: Value = serde_json::from_str(SIMPLE_CASE_FOLD_DATA).expect("shared fold data");
        let mut checked = 0;
        for range in data["simpleCaseFoldRanges"]
            .as_array()
            .expect("fold ranges")
        {
            let values = range.as_array().expect("fold range array");
            let start = values[0].as_u64().expect("range start") as u32;
            let end = values[1].as_u64().expect("range end") as u32;
            let delta = values[2].as_i64().expect("range delta");
            for source in start..=end {
                let target = (i64::from(source) + delta) as u32;
                let source_char = char::from_u32(source).expect("valid source character");
                let target_char = char::from_u32(target).expect("valid target character");
                let pattern = case_insensitive_search_glob(&source_char.to_string());
                let matches: bool = database
                    .query_row(
                        "SELECT ?1 GLOB ?2",
                        params![target_char.to_string(), pattern],
                        |row| row.get(0),
                    )
                    .expect("evaluate Unicode fold pattern");
                assert!(matches, "U+{source:04X} must match U+{target:04X}");
                checked += 1;
            }
        }
        assert_eq!(checked, 1484);
    }

    #[test]
    fn whole_word_search_rejects_matches_inside_unicode_words() {
        let database = test_database(&[
            ("memo-ascii-word", "concatenate", "Ordinary"),
            ("memo-unicode-word", "caté", "Ordinary"),
            ("memo-standalone", "cat!", "Ordinary"),
        ]);

        let result = list_memos(
            &database,
            &json!({
                "q": "cat", "searchTitle": true, "searchContent": false,
                "caseSensitive": false, "wholeWord": true,
                "wordCharacterGlobClass": "0-9A-Z_a-z\u{00c0}-\u{02ff}\u{0300}-\u{036f}",
            }),
        )
        .expect("Unicode whole-word search");

        assert_eq!(memo_ids(&result), vec!["memo-standalone"]);
    }

    #[test]
    fn whole_word_search_treats_glob_metacharacters_as_literals() {
        let database = test_database(&[
            ("memo-literal", "literal * character", "Ordinary"),
            ("memo-wildcard", "literal x character", "Ordinary"),
        ]);

        let result = list_memos(
            &database,
            &json!({
                "q": "*", "searchTitle": true, "searchContent": false,
                "caseSensitive": false, "wholeWord": true,
                "wordCharacterGlobClass": "0-9A-Z_a-z",
            }),
        )
        .expect("literal wildcard search");
        let contains = list_memos(
            &database,
            &json!({
                "q": "*", "searchTitle": true, "searchContent": false,
                "caseSensitive": false, "wholeWord": false,
            }),
        )
        .expect("literal wildcard contains search");

        assert_eq!(memo_ids(&result), vec!["memo-literal"]);
        assert_eq!(memo_ids(&contains), vec!["memo-literal"]);
    }
}
