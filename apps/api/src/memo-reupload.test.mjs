import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { globSync, readFileSync } from "node:fs";
import { Hono } from "hono";
import { fetchEdgeEverApp } from "./index.ts";
import { registerMemoRoutes } from "./memo-routes.ts";
import { reuploadMemoRecord } from "./memo-service.ts";
import { createSelfHostedStorageAdapter } from "./self-hosted-storage-adapter.ts";

const id = "memo_0123456789abcdef0123456789abcdef";
const snapshot = {
  notebookId: "nb_1",
  title: "恢复笔记",
  contentJson: {
    type: "doc",
    content: [{ type: "paragraph", attrs: { textAlign: "center" }, content: [{ type: "text", text: "Recovered", marks: [{ type: "bold" }] }] }],
  },
  contentMarkdown: "**Recovered**",
  tags: ["Recovery"],
  status: "completed",
  isPinned: true,
  isArchived: true,
  theme: "forest",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-02-01T00:00:00.000Z",
};
const seed = new Database(":memory:");
for (const path of globSync("migrations/*.sql").sort()) seed.exec(readFileSync(path, "utf8"));
const migrated = seed.serialize();
seed.close();

let sqlite;
let env;
beforeEach(() => {
  sqlite = new Database(migrated);
  sqlite.exec("PRAGMA foreign_keys = ON");
  sqlite.exec("INSERT INTO notebooks (id, workspace_id, name) VALUES ('nb_1', 'ws_default', 'Recovery')");
  sqlite.exec(`INSERT INTO workspaces (id, name) VALUES ('ws_other', 'Other');
    INSERT INTO notebooks (id, workspace_id, name) VALUES ('nb_other', 'ws_other', 'Other')`);
  env = {
    storage: createSelfHostedStorageAdapter(sqlite, ".unused-test-resources"),
    EDGE_EVER_ALLOW_UNAUTHENTICATED: "true",
    EDGE_EVER_RUNTIME: "self-hosted-bun",
  };
});
afterEach(() => sqlite.close());

const request = (path, body) => fetchEdgeEverApp(new Request(`http://edgeever.test/api/v1/memos${path}`, body && {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
}), env, { waitUntil() {}, passThroughOnException() {} });
const reupload = (body = snapshot, memoId = id) => request(`/${memoId}/reupload`, body);
const changes = () => sqlite.query("SELECT total_changes() AS count").get().count;

test("rejects temporary, noncanonical and malformed IDs without allocating another ID", async () => {
  const before = changes();
  for (const invalid of ["local_123", "memo_welcome", id.slice(0, -1), `${id}0`, id.replace("a", "A"), `${id}%20`]) {
    const response = await reupload(snapshot, invalid);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: "invalid_memo_id" } });
  }
  expect(changes()).toBe(before);
});

const expectConflict = async (response) => {
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({
    error: { code: "memo_reupload_conflict", message: "This memo ID is unavailable for reupload." },
  });
};

test("requires an active personal notebook even if it disappears at the batch boundary", async () => {
  const db = env.storage.db;
  const batch = db.batch.bind(db);
  let before = changes();
  for (const notebookId of ["missing", "nb_other", "nb_1"]) {
    if (notebookId === "nb_1") {
      db.batch = (statements) => {
        sqlite.query("UPDATE notebooks SET is_deleted = 1 WHERE id = ?").run(notebookId);
        before = changes();
        return batch(statements);
      };
    }
    const response = await reupload({ ...snapshot, notebookId });
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ error: { code: "not_found" } });
    expect(changes()).toBe(before);
  }
  expect((await request(`/${id}`)).status).toBe(404);
});

test("refuses retries, existing foreign memos and trash without returning or changing them", async () => {
  expect((await reupload()).status).toBe(201);
  for (const state of ["active", "trash", "foreign"]) {
    if (state === "trash") sqlite.query("UPDATE memos SET is_deleted = 1 WHERE id = ?").run(id);
    if (state === "foreign") sqlite.query("UPDATE memos SET workspace_id = 'ws_other', notebook_id = 'nb_other', is_deleted = 0 WHERE id = ?").run(id);
    const before = changes();
    await expectConflict(await reupload({ ...snapshot, title: "Do not overwrite" }));
    expect(changes()).toBe(before);
  }
});

test("a competing request that reaches the batch first wins exactly once", async () => {
  const db = env.storage.db;
  const batch = db.batch.bind(db);
  let winner;
  let afterWinner;
  db.batch = async (statements) => {
    db.batch = batch;
    winner = await reupload({ ...snapshot, title: "Winner", tags: ["Winner"] });
    afterWinner = changes();
    return batch(statements);
  };
  const loser = await reupload();
  expect(winner.status).toBe(201);
  await expectConflict(loser);
  expect(changes()).toBe(afterWinner);
  const { memo } = await winner.json();
  expect(memo).toMatchObject({ id, title: "Winner", tags: ["Winner"] });
  expect(await (await request(`/${id}`)).json()).toEqual({ memo });
  expect(sqlite.query("SELECT action FROM audit_events WHERE entity_id = ?").all(id)).toEqual([{ action: "memo.create" }]);
  expect(sqlite.query("SELECT COUNT(*) AS count FROM memo_write_checks").get().count).toBe(0);
});

for (const [name, sql] of [
  ["sync tombstone", `INSERT INTO mobile_sync_changes (workspace_id, entity_type, entity_id, operation)
    VALUES ('ws_other', 'memo', ?, 'delete')`],
  ["create receipt", `INSERT INTO memo_create_requests (workspace_id, creation_id, memo_id, created_at)
    VALUES ('ws_other', 'local_once', ?, '2026-01-01')`],
  ["group share", `INSERT INTO group_shares (id, group_id, target_type, target_id, source_workspace_id)
    VALUES ('share', 'group', 'memo', ?, 'ws_other')`],
  ["creation audit", `INSERT INTO audit_events (id, actor_type, action, entity_type, entity_id, metadata_json)
    VALUES ('audit', 'user', 'memo.create', 'memo', ?, '{"notebookId":"nb_other"}')`],
  ["update audit", `INSERT INTO audit_events (id, actor_type, action, entity_type, entity_id, metadata_json)
    VALUES ('audit', 'user', 'memo.update', 'memo', ?, '{"learning":{"workspaceId":"ws_other"}}')`],
  ["move audit", `INSERT INTO audit_events (id, actor_type, action, entity_type, entity_id, metadata_json)
    VALUES ('audit', 'user', 'memo.move', 'memo', ?, '{"toNotebookId":"nb_other"}')`],
  ["companion evidence", `INSERT INTO companion_memory_evidence
    (workspace_id, owner_id, rule_key, event_id, memo_id, choice_id, created_at)
    VALUES ('ws_other', 'owner', 'key', 'event', ?, 'choice', '2026-01-01')`],
  ["collaboration document", `INSERT INTO memo_collab_documents (memo_id, state, updated_at) VALUES (?, X'01', '2026-01-01')`],
  ["collaboration presence", `INSERT INTO memo_collab_presence (memo_id, actor_id, last_seen_at, expires_at)
    VALUES (?, 'other', '2026-01-01', '2099-01-01')`],
]) {
  test(`rejects foreign or unscoped history arriving before insert: ${name}`, async () => {
    sqlite.exec("INSERT INTO groups (id, name) VALUES ('group', 'Other')");
    const db = env.storage.db;
    const batch = db.batch.bind(db);
    let before;
    db.batch = (statements) => {
      sqlite.query(sql).run(id);
      before = changes();
      return batch(statements);
    };
    await expectConflict(await reupload());
    expect(changes()).toBe(before);
    expect(sqlite.query("SELECT id FROM memos WHERE id = ?").get(id)).toBeNull();
  });
}

test("allows a missing memo with history confined to this workspace, preserving nullable metadata", async () => {
  const create = await request("", { notebookId: snapshot.notebookId, creationId: "local_once", title: "Original" });
  const { memo } = await create.json();
  sqlite.query("DELETE FROM memos WHERE id = ?").run(memo.id);
  const blank = { ...snapshot, status: null, theme: null, isArchived: false, tags: [], contentJson: { type: "doc", content: [] }, contentMarkdown: "" };
  const response = await reupload(blank, memo.id);
  expect(response.status).toBe(201);
  expect(await response.json()).toMatchObject({ memo: { ...blank, id: memo.id } });
});

test("uses the authenticated workspace and requires write:memos before writing", async () => {
  const app = new Hono();
  const auth = { kind: "agent", actorType: "agent", actorId: "test", workspaceId: "ws_other", scopes: ["read:memos"] };
  app.use("*", async (context, next) => {
    context.set("auth", auth);
    await next();
  });
  registerMemoRoutes(app, { reuploadMemo: reuploadMemoRecord });
  const post = (notebookId) => app.request(`/api/v1/memos/${id}/reupload`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...snapshot, notebookId }),
  }, env);
  const before = changes();
  expect((await post("nb_other")).status).toBe(403);
  auth.scopes = ["write:memos"];
  expect((await post("nb_1")).status).toBe(404);
  expect(changes()).toBe(before);
  expect((await post("nb_other")).status).toBe(201);
  expect(sqlite.query("SELECT workspace_id, created_by FROM memos WHERE id = ?").get(id))
    .toEqual({ workspace_id: "ws_other", created_by: "agent:test" });
  expect((await request(`/${id}`)).status).toBe(404);
});

test("ordinary creation does not accept an explicit ID or internal reupload metadata", async () => {
  const response = await request("", { ...snapshot, id, reupload: { id } });
  expect(response.status).toBe(201);
  const { memo } = await response.json();
  expect(memo.id).not.toBe(id);
  expect(memo).toMatchObject({ isPinned: false, isArchived: false, theme: null });
});

test("rejects internal options and malformed snapshot fields before any insert", async () => {
  const before = changes();
  for (const invalid of [
    { creationId: "local_once" }, { id }, { workspaceId: "ws_other" }, { reupload: { id } },
    { revision: 5 }, { isDeleted: true }, { contentJson: [] }, { contentJson: { type: "paragraph" } },
    { contentJson: undefined, contentMarkdown: undefined },
    { status: "bad" }, { isPinned: "true" }, { theme: 2 }, { isArchived: 1 }, { updatedAt: "bad" },
  ]) {
    const response = await reupload({ ...snapshot, ...invalid });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: "invalid_memo_snapshot" } });
  }
  expect(changes()).toBe(before);
});

// Model a partial restore with dangling rows. Foreign keys are on again for the request.
for (const [name, sql] of [
  ["merge target", `INSERT INTO memos (id, notebook_id, workspace_id, merged_into_memo_id)
    VALUES ('original', 'nb_other', 'ws_other', ?)`],
  ["resource origin", `INSERT INTO resources (id, memo_id, original_memo_id, object_key, kind)
    VALUES ('r', 'memo_welcome', ?, 'old', 'attachment')`],
  ["action result", `INSERT INTO companion_actions (id, workspace_id, turn_id, owner_id, payload_json, result_memo_id, created_at, expires_at)
    VALUES ('a', 'ws_other', 'turn', 'owner', '{}', ?, '0', '1')`],
  ["public share", `INSERT INTO memo_shares (id, memo_id, workspace_id, token) VALUES ('s', ?, 'ws_other', 't')`],
  ["resource", `INSERT INTO resources (id, memo_id, object_key, kind) VALUES ('r', ?, 'old', 'attachment')`],
  ["revision", `INSERT INTO memo_revisions (id, memo_id, revision, content_json, content_hash) VALUES ('r', ?, 1, '{}', 'old')`],
  ["body", `INSERT INTO memo_contents (memo_id, content_json, content_hash) VALUES (?, '{}', 'old')`],
  ["index", `INSERT INTO memo_search_documents (memo_id, title, content_text, tags) VALUES (?, 'old', 'private', '')`],
  ["tag", `INSERT INTO memo_tags (memo_id, workspace_id, name, normalized_name) VALUES (?, 'ws_other', 'old', 'old')`],
  ["import", `INSERT INTO memo_import_sources (memo_id, workspace_id, source, external_id) VALUES (?, 'ws_other', 'test', 'old')`],
  ["edit session", `INSERT INTO memo_edit_sessions (id, memo_id, actor_type, actor_id, base_revision, base_content_hash, expires_at)
    VALUES ('e', ?, 'user', 'other', 1, 'old', '2099-01-01')`],
  ["upload", `INSERT INTO resource_uploads (id, memo_id, workspace_id, resource_id, storage_config_id, bucket_name, object_key,
    provider_upload_id, kind, mime_type, filename, byte_size, part_size, part_count, created_at, updated_at, expires_at)
    VALUES ('u', ?, 'ws_other', 'r', 'c', 'bucket', 'k', 'p', 'image', 'image/jpeg', 'old', 1, 1, 1, '0', '0', '1')`],
]) {
  test(`does not reclaim an ID with an orphaned ${name}`, async () => {
    sqlite.exec("PRAGMA foreign_keys = OFF");
    sqlite.query(sql).run(id);
    sqlite.exec("PRAGMA foreign_keys = ON");
    const before = changes();
    await expectConflict(await reupload());
    expect(changes()).toBe(before);
  });
}

test("a failed audit rolls back the entire insert and allows a clean retry", async () => {
  sqlite.exec(`CREATE TRIGGER reject_audit BEFORE INSERT ON audit_events
    BEGIN SELECT RAISE(ABORT, 'audit unavailable'); END`);
  await expect(reuploadMemoRecord(env.storage.db, "ws_default", id, snapshot,
    { actorType: "user", actorId: "tester" }, "user:tester")).rejects.toThrow("audit unavailable");
  expect(sqlite.query("SELECT id FROM memos WHERE id = ?").get(id)).toBeNull();
  expect(sqlite.query("SELECT id FROM mobile_sync_changes WHERE entity_id = ?").get(id)).toBeNull();
  expect(sqlite.query("SELECT memo_id FROM memo_search_documents WHERE memo_id = ?").get(id)).toBeNull();
  sqlite.exec("DROP TRIGGER reject_audit");
  expect((await reupload()).status).toBe(201);
});

test("returns a structured bad request for non-JSON or truncated JSON without writing", async () => {
  const before = changes();
  for (const [type, body] of [["text/plain", JSON.stringify(snapshot)], ["application/json", "{"]]) {
    const response = await fetchEdgeEverApp(new Request(`http://edgeever.test/api/v1/memos/${id}/reupload`, {
      method: "POST", headers: { "Content-Type": type }, body,
    }), env, { waitUntil() {}, passThroughOnException() {} });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: "invalid_memo_snapshot" } });
  }
  expect(changes()).toBe(before);
});

test("derives missing Markdown for JSON-only recovery and preserves an explicit empty string", async () => {
  const doc = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Body" }] }] };
  const response = await reupload({ ...snapshot, contentJson: doc, contentMarkdown: undefined });
  expect(response.status).toBe(201);
  expect(await response.json()).toMatchObject({ memo: { contentMarkdown: "Body", contentJson: doc } });
  const explicit = await reupload({ ...snapshot, contentJson: doc, contentMarkdown: "" }, id.replace("0", "f"));
  expect(explicit.status).toBe(201);
  expect(await explicit.json()).toMatchObject({ memo: { contentMarkdown: "", contentJson: doc } });
});

test("reuploads a missing ID with no server history and reads the indexed snapshot back", async () => {
  expect((await request(`/${id}`)).status).toBe(404);
  const response = await reupload();
  expect(response.status).toBe(201);
  const { memo } = await response.json();
  expect(memo).toMatchObject({ ...snapshot, id, isDeleted: false, revision: 0, contentText: "Recovered" });
  expect(await (await request(`/${id}`)).json()).toEqual({ memo });
  expect(sqlite.query("SELECT memo_id FROM memos_fts WHERE memos_fts MATCH 'Recovered'").all()).toEqual([{ memo_id: id }]);
  expect(sqlite.query("SELECT name FROM memo_tags WHERE memo_id = ?").all(id)).toEqual([{ name: "Recovery" }]);
  expect(sqlite.query("SELECT operation, workspace_id FROM mobile_sync_changes WHERE entity_id = ?").all(id))
    .toEqual([{ operation: "upsert", workspace_id: "ws_default" }]);
  expect(sqlite.query("SELECT memo_id FROM memo_create_requests WHERE memo_id = ?").get(id)).toBeNull();
  expect(sqlite.query("SELECT action FROM audit_events WHERE entity_id = ?").all(id)).toEqual([{ action: "memo.create" }]);
});
