import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { globSync, readFileSync } from "node:fs";
import { Hono } from "hono";
import { hashPassword } from "./auth-crypto.ts";
import { registerMemoShareRoutes, registerPublicShareRoutes } from "./share-routes.ts";
import { registerGroupRoutes } from "./group-routes.ts";
import { createEdgeEverClient, createMemoShareSelection } from "../../../packages/client/src/index.ts";

class SqliteD1PreparedStatement {
  constructor(db, sql, bindings = []) {
    this.db = db;
    this.sql = sql;
    this.bindings = bindings;
  }

  bind(...bindings) {
    return new SqliteD1PreparedStatement(this.db, this.sql, bindings);
  }

  async all() {
    return { results: this.db.query(this.sql).all(...this.bindings), success: true, meta: {} };
  }

  async first() {
    return this.db.query(this.sql).get(...this.bindings) ?? null;
  }

  async run() {
    this.db.query(this.sql).run(...this.bindings);
    return { success: true, meta: {} };
  }
}

class SqliteD1Database {
  constructor(db) {
    this.db = db;
  }

  prepare(sql) {
    return new SqliteD1PreparedStatement(this.db, sql);
  }

  async batch(statements) {
    return this.db.transaction(() => statements.map((statement) =>
      this.db.query(statement.sql).run(...statement.bindings)))();
  }
}

const sourceToken = "s".repeat(43);
const targetToken = "t".repeat(43);

const createDatabaseEnvironment = () => {
  const sqlite = new Database(":memory:");
  for (const migration of globSync("migrations/*.sql").sort()) {
    sqlite.exec(readFileSync(migration, "utf8"));
  }
  sqlite.query("INSERT INTO workspaces (id, name, is_personal) VALUES (?, ?, 1)")
    .run("ws_member", "Member workspace");
  sqlite.query("INSERT INTO notebooks (id, workspace_id, name) VALUES (?, ?, ?)")
    .run("nb_member", "ws_member", "Inbox");

  const contentJson = JSON.stringify({
    type: "doc",
    content: [{
      type: "paragraph",
      content: [
        { type: "text", text: "Public", marks: [{ type: "link", attrs: { href: "#memo=memo_target" } }] },
        { type: "text", text: "Private", marks: [{ type: "link", attrs: { href: "#memo=memo_private" } }] },
      ],
    }],
  });
  for (const [id, title, content] of [
    ["memo_source", "Source", contentJson],
    ["memo_target", "Target", JSON.stringify({ type: "doc", content: [] })],
    ["memo_private", "Private", JSON.stringify({ type: "doc", content: [] })],
  ]) {
    sqlite.query("INSERT INTO memos (id, workspace_id, notebook_id, title) VALUES (?, ?, ?, ?)")
      .run(id, "ws_member", "nb_member", title);
    sqlite.query("INSERT INTO memo_contents (memo_id, content_json, content_markdown, content_hash) VALUES (?, ?, '', ?)")
      .run(id, content, `${id}-hash`);
  }
  sqlite.query("INSERT INTO memo_shares (id, memo_id, workspace_id, token) VALUES (?, ?, ?, ?)")
    .run("share_source", "memo_source", "ws_member", sourceToken);
  sqlite.query("INSERT INTO memo_shares (id, memo_id, workspace_id, token) VALUES (?, ?, ?, ?)")
    .run("share_target", "memo_target", "ws_member", targetToken);

  return {
    sqlite,
    environment: { storage: { db: new SqliteD1Database(sqlite), resources: {} } },
  };
};

describe("public memo shares", () => {
  test("returns share tokens only for referenced notes that are also public", async () => {
    const { sqlite, environment } = createDatabaseEnvironment();
    const app = new Hono();
    registerPublicShareRoutes(app);

    const response = await app.request(`/api/public/shares/${sourceToken}`, {}, environment);

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      share: { memoShareTokens: { memo_target: targetToken } },
    });
    sqlite.close();
  });

  test("names the sharer and falls back to the workspace owner", async () => {
    const { sqlite, environment } = createDatabaseEnvironment();
    const app = new Hono();
    registerPublicShareRoutes(app);

    sqlite.query(
      "INSERT INTO users (id, username, password_hash, display_name) VALUES (?, ?, ?, ?)",
    ).run("user_owner", "owner", "hash", null);
    sqlite.query(
      "INSERT INTO users (id, username, password_hash, display_name) VALUES (?, ?, ?, ?)",
    ).run("user_sharer", "sharer", "hash", "Sharer Name");
    sqlite.query(
      "INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (?, ?, 'owner')",
    ).run("ws_member", "user_owner");

    const ownerNamed = await app.request(`/api/public/shares/${sourceToken}`, {}, environment);
    expect((await ownerNamed.json()).share.sharedByName).toBe("owner");

    sqlite.query("UPDATE memo_shares SET created_by = ? WHERE token = ?").run("user_sharer", sourceToken);
    const sharerNamed = await app.request(`/api/public/shares/${sourceToken}`, {}, environment);
    expect((await sharerNamed.json()).share.sharedByName).toBe("Sharer Name");
    sqlite.close();
  });

  test("serves shared PDF byte ranges with public-share cache controls", async () => {
    const { sqlite, environment } = createDatabaseEnvironment();
    sqlite.query(
      `INSERT INTO resources (id, memo_id, object_key, kind, mime_type, filename, byte_size)
       VALUES (?, ?, ?, 'attachment', 'application/pdf', '共享报告.pdf', 10)`,
    ).run("res_shared", "memo_source", "shared-key");
    let requestedOptions;
    environment.storage.resources = {
      get: async (_key, options) => {
        requestedOptions = options;
        return {
          body: new Blob([new TextEncoder().encode("2345")]).stream(),
          size: 10,
          range: { offset: 2, length: 4 },
          writeHttpMetadata: () => {},
        };
      },
    };
    const app = new Hono();
    registerPublicShareRoutes(app);

    const response = await app.request(
      `/api/public/shares/${sourceToken}/resources/res_shared/blob`,
      { headers: { Range: "bytes=2-5" } },
      environment,
    );

    expect(requestedOptions).toEqual({ range: { offset: 2, length: 4 } });
    expect(response.status).toBe(206);
    expect(response.headers.get("Content-Range")).toBe("bytes 2-5/10");
    expect(response.headers.get("Content-Disposition")).toBe(
      "inline; filename=\"download.pdf\"; filename*=UTF-8''%E5%85%B1%E4%BA%AB%E6%8A%A5%E5%91%8A.pdf",
    );
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await response.text()).toBe("2345");
    sqlite.close();
  });

  test("serves filename-detected shared audio inline", async () => {
    const { sqlite, environment } = createDatabaseEnvironment();
    sqlite.query(
      `INSERT INTO resources (id, memo_id, object_key, kind, mime_type, filename, byte_size)
       VALUES (?, ?, ?, 'attachment', 'application/octet-stream', 'recording.mp3', 10)`,
    ).run("res_audio", "memo_source", "audio-key");
    environment.storage.resources = {
      get: async () => ({
        body: new Blob([new Uint8Array(10)]).stream(),
        size: 10,
        writeHttpMetadata: () => {},
      }),
    };
    const app = new Hono();
    registerPublicShareRoutes(app);

    const response = await app.request(
      `/api/public/shares/${sourceToken}/resources/res_audio/blob`,
      {},
      environment,
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("audio/mpeg");
    expect(response.headers.get("Content-Disposition")).toBe(
      "inline; filename=\"recording.mp3\"; filename*=UTF-8''recording.mp3",
    );
    expect(response.headers.get("Accept-Ranges")).toBe("bytes");
    sqlite.close();
  });

  test("serves filename-detected shared video inline", async () => {
    const { sqlite, environment } = createDatabaseEnvironment();
    sqlite.query(
      `INSERT INTO resources (id, memo_id, object_key, kind, mime_type, filename, byte_size)
       VALUES (?, ?, ?, 'attachment', 'application/octet-stream', 'walkthrough.webm', 10)`,
    ).run("res_video", "memo_source", "video-key");
    environment.storage.resources = {
      get: async () => ({
        body: new Blob([new Uint8Array(10)]).stream(),
        size: 10,
        writeHttpMetadata: () => {},
      }),
    };
    const app = new Hono();
    registerPublicShareRoutes(app);

    const response = await app.request(
      `/api/public/shares/${sourceToken}/resources/res_video/blob`,
      {},
      environment,
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("video/webm");
    expect(response.headers.get("Content-Disposition")).toBe(
      "inline; filename=\"walkthrough.webm\"; filename*=UTF-8''walkthrough.webm",
    );
    expect(response.headers.get("Accept-Ranges")).toBe("bytes");
    sqlite.close();
  });
});

const memberAuth = {
  kind: "user",
  actorType: "user",
  actorId: "user_member",
  username: "member",
  displayName: "Member",
  scopes: [],
  workspaceId: "ws_member",
  role: "member",
};

const createShareApp = (environment) => {
  const app = new Hono();
  app.use("/api/v1/*", async (c, next) => {
    c.set("auth", memberAuth);
    await next();
  });
  registerPublicShareRoutes(app);
  registerMemoShareRoutes(app);
  return app;
};

const readCookieValue = (response, name) => {
  const header = response.headers.get("Set-Cookie") ?? "";
  const prefix = `${name}=`;
  const part = header.split(";").find((item) => item.trim().startsWith(prefix));
  return part ? part.trim().slice(prefix.length) : "";
};

describe("password-protected memo shares", () => {
  test("keeps existing shares public until a password is enabled", async () => {
    const { sqlite, environment } = createDatabaseEnvironment();
    const app = createShareApp(environment);

    const publicResponse = await app.request(`/api/public/shares/${sourceToken}`, {}, environment);
    expect(publicResponse.status).toBe(200);
    expect(await publicResponse.json()).toMatchObject({ share: { title: "Source" } });

    const enabled = await app.request(`/api/v1/memos/memo_source/share`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ passwordProtected: true }),
    }, environment);
    expect(enabled.status).toBe(200);
    const enabledBody = await enabled.json();
    expect(enabledBody.share.passwordProtected).toBe(true);
    expect(enabledBody.share.password).toHaveLength(8);
    expect(enabledBody.share).not.toHaveProperty("passwordHash");

    const locked = await app.request(`/api/public/shares/${sourceToken}`, {}, environment);
    expect(locked.status).toBe(403);
    expect(await locked.json()).toEqual({
      error: { code: "share_password_required", message: "Password required to view this shared note" },
    });
    sqlite.close();
  });

  test("unlocks with the generated password and then serves the note and attachments", async () => {
    const { sqlite, environment } = createDatabaseEnvironment();
    const password = "testPass";
    sqlite.query("UPDATE memo_shares SET password_hash = ? WHERE token = ?")
      .run(await hashPassword(password), sourceToken);
    sqlite.query(
      `INSERT INTO resources (id, memo_id, object_key, kind, mime_type, filename, byte_size)
       VALUES (?, ?, ?, 'attachment', 'application/pdf', 'shared.pdf', 10)`,
    ).run("res_locked", "memo_source", "locked-key");
    environment.storage.resources = {
      get: async () => ({
        body: new Blob([new Uint8Array(10)]).stream(),
        size: 10,
        writeHttpMetadata: () => {},
      }),
    };
    const app = createShareApp(environment);

    const deniedResource = await app.request(
      `/api/public/shares/${sourceToken}/resources/res_locked/blob`,
      {},
      environment,
    );
    expect(deniedResource.status).toBe(403);

    const wrong = await app.request(`/api/public/shares/${sourceToken}/unlock`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: "wrong-password" }),
    }, environment);
    expect(wrong.status).toBe(403);
    expect((await wrong.json()).error.code).toBe("share_password_invalid");

    const unlocked = await app.request(`/api/public/shares/${sourceToken}/unlock`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password }),
    }, environment);
    expect(unlocked.status).toBe(200);
    const cookie = readCookieValue(unlocked, "ee_share");
    expect(cookie).toBeTruthy();

    const headers = { Cookie: `ee_share=${cookie}` };
    const share = await app.request(`/api/public/shares/${sourceToken}`, { headers }, environment);
    expect(share.status).toBe(200);
    expect(await share.json()).toMatchObject({ share: { title: "Source" } });

    const resource = await app.request(
      `/api/public/shares/${sourceToken}/resources/res_locked/blob`,
      { headers },
      environment,
    );
    expect(resource.status).toBe(200);
    sqlite.close();
  });

  test("clearing the password makes the existing link public again", async () => {
    const { sqlite, environment } = createDatabaseEnvironment();
    sqlite.query("UPDATE memo_shares SET password_hash = ? WHERE token = ?")
      .run(await hashPassword("secretPwd"), sourceToken);
    const app = createShareApp(environment);

    const cleared = await app.request(`/api/v1/memos/memo_source/share`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ passwordProtected: false }),
    }, environment);
    expect(cleared.status).toBe(200);
    const clearedBody = await cleared.json();
    expect(clearedBody.share).toMatchObject({ passwordProtected: false });
    expect(clearedBody.share.password).toBeUndefined();

    const publicResponse = await app.request(`/api/public/shares/${sourceToken}`, {}, environment);
    expect(publicResponse.status).toBe(200);
    sqlite.close();
  });
});

const linkedDoc = (...ids) => JSON.stringify({
  type: "doc",
  content: [{ type: "paragraph", content: ids.map((id) => ({
    type: "text", text: id, marks: [{ type: "link", attrs: { href: `#memo=${id}` } }],
  })) }],
});

const addLinkedMemo = (sqlite, id, { workspace = "ws_member", notebook = "nb_member", links = [], deleted = 0 } = {}) => {
  sqlite.query("INSERT INTO memos (id, workspace_id, notebook_id, title, is_deleted) VALUES (?, ?, ?, ?, ?)")
    .run(id, workspace, notebook, id, deleted);
  sqlite.query("INSERT INTO memo_contents (memo_id, content_json, content_markdown, content_hash) VALUES (?, ?, '', ?)")
    .run(id, linkedDoc(...links), id);
};

const addSharingGroup = (sqlite) => {
  sqlite.query("INSERT INTO users (id, username, password_hash) VALUES ('user_member', 'member', 'hash')").run();
  sqlite.query("INSERT INTO groups (id, name) VALUES ('group_test', 'Group')").run();
  sqlite.query("INSERT INTO group_members (group_id, user_id, role) VALUES ('group_test', 'user_member', 'member')").run();
};

const selectionClient = (app, environment) => createEdgeEverClient({
  baseUrl: "https://notes.test",
  fetch: (url, init) => app.request(url, init, environment),
});

describe("linked-note share candidates", () => {
  test("requires an interactive user for lookup", async () => {
    const { sqlite, environment } = createDatabaseEnvironment();
    for (const auth of [null, { ...memberAuth, kind: "token" }]) {
      const app = new Hono();
      app.use("*", async (c, next) => { if (auth) c.set("auth", auth); await next(); });
      registerMemoShareRoutes(app);
      expect((await app.request("/api/v1/memos/memo_source/share-linked-memos", {}, environment)).status).toBe(403);
    }
    sqlite.close();
  });

  test("returns only manageable live direct targets, without disclosing tokens or traversing links", async () => {
    const { sqlite, environment } = createDatabaseEnvironment();
    addSharingGroup(sqlite);
    sqlite.query("INSERT INTO workspaces (id, name, is_personal) VALUES ('ws_foreign', 'Foreign', 1)").run();
    sqlite.query("INSERT INTO notebooks (id, workspace_id, name) VALUES ('nb_foreign', 'ws_foreign', 'Foreign')").run();
    addLinkedMemo(sqlite, "memo_foreign", { workspace: "ws_foreign", notebook: "nb_foreign" });
    // Even an editable incoming group share cannot be republished by this account.
    sqlite.query(`INSERT INTO group_shares (id, group_id, target_type, target_id, source_workspace_id, edit_mode)
      VALUES ('incoming', 'group_test', 'memo', 'memo_foreign', 'ws_foreign', 'group')`).run();
    addLinkedMemo(sqlite, "memo_deleted", { deleted: 1 });
    addLinkedMemo(sqlite, "memo_transitive");
    addLinkedMemo(sqlite, "memo_backlink", { links: ["memo_source"] });
    sqlite.query("UPDATE memo_contents SET content_json = ? WHERE memo_id = 'memo_target'").run(linkedDoc("memo_transitive"));
    sqlite.query("UPDATE memo_contents SET content_json = ? WHERE memo_id = 'memo_source'")
      .run(linkedDoc("memo_target", "memo_private", "memo_target", "memo_source", "memo_deleted", "memo_foreign", "memo_missing"));
    sqlite.query("UPDATE memo_shares SET password_hash = 'protected' WHERE memo_id = 'memo_target'").run();
    const app = createShareApp(environment);
    const response = await app.request("/api/v1/memos/memo_source/share-linked-memos", {}, environment);
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ candidates: [
      { id: "memo_target", title: "Target", alreadyShared: true },
      { id: "memo_private", title: "Private", alreadyShared: false },
    ], truncated: false });
    for (const id of ["memo_foreign", "memo_missing", "memo_deleted"]) {
      expect((await app.request(`/api/v1/memos/${id}/share-linked-memos`, {}, environment)).status).toBe(404);
    }
    expect(sqlite.query("SELECT COUNT(*) AS n FROM memo_shares").get().n).toBe(2);
    sqlite.close();
  });

  test("uses resolved Markdown links when the source has no rich content", async () => {
    const { sqlite, environment } = createDatabaseEnvironment();
    sqlite.query("UPDATE memo_contents SET content_json = ?, content_markdown = ? WHERE memo_id = 'memo_source'")
      .run('{"type":"doc","content":[]}', "[Private](#memo=memo_private)");
    const app = createShareApp(environment);
    expect(await (await app.request("/api/v1/memos/memo_source/share-linked-memos", {}, environment)).json())
      .toEqual({ candidates: [{ id: "memo_private", title: "Private", alreadyShared: false }], truncated: false });
    sqlite.close();
  });

  test("checks group membership and recognizes direct and ancestor-notebook grants only in that group", async () => {
    const { sqlite, environment } = createDatabaseEnvironment();
    addSharingGroup(sqlite);
    sqlite.query("INSERT INTO groups (id, name) VALUES ('group_other', 'Other')").run();
    sqlite.query("INSERT INTO group_members (group_id, user_id, role) VALUES ('group_other', 'user_member', 'member')").run();
    sqlite.query("INSERT INTO notebooks (id, workspace_id, name, parent_id) VALUES ('nb_child', 'ws_member', 'Child', 'nb_member')").run();
    sqlite.query("UPDATE memos SET notebook_id = 'nb_child' WHERE id = 'memo_private'").run();
    sqlite.query(`INSERT INTO group_shares (id, group_id, target_type, target_id, source_workspace_id, edit_mode)
      VALUES ('direct', 'group_test', 'memo', 'memo_target', 'ws_member', 'author')`).run();
    const app = createShareApp(environment);
    const path = "/api/v1/memos/memo_source/share-linked-memos";
    expect((await app.request(`${path}?groupId=absent`, {}, environment)).status).toBe(403);
    expect((await app.request(`${path}?groupId=`, {}, environment)).status).toBe(403);
    const read = async (groupId) => (await (await app.request(`${path}?groupId=${groupId}`, {}, environment)).json()).candidates;
    expect((await read("group_test")).map((item) => item.alreadyShared)).toEqual([true, false]);
    expect((await read("group_other")).map((item) => item.alreadyShared)).toEqual([false, false]);
    sqlite.query(`INSERT INTO group_shares (id, group_id, target_type, target_id, source_workspace_id, edit_mode)
      VALUES ('notebook', 'group_test', 'notebook', 'nb_member', 'ws_member', 'author')`).run();
    expect((await read("group_test")).map((item) => item.alreadyShared)).toEqual([true, true]);
    sqlite.query("UPDATE group_shares SET revoked_at = '2026-11-29' WHERE id = 'notebook'").run();
    expect((await read("group_test")).map((item) => item.alreadyShared)).toEqual([true, false]);
    sqlite.close();
  });

  test("handles more than one bounded SQL batch", async () => {
    const { sqlite, environment } = createDatabaseEnvironment();
    const ids = Array.from({ length: 85 }, (_, i) => `memo_link_${i}`);
    ids.forEach((id) => addLinkedMemo(sqlite, id));
    sqlite.query("UPDATE memo_contents SET content_json = ? WHERE memo_id = 'memo_source'").run(linkedDoc(...ids));
    const response = await createShareApp(environment).request("/api/v1/memos/memo_source/share-linked-memos", {}, environment);
    expect((await response.json()).candidates.map((candidate) => candidate.id)).toEqual(ids);
    sqlite.close();
  });

  test("public selection preserves independent tokens, passwords, and revocation", async () => {
    const { sqlite, environment } = createDatabaseEnvironment();
    sqlite.query("UPDATE memo_shares SET password_hash = 'keep-password', display_policy_json = ? WHERE memo_id = 'memo_target'")
      .run('{"html":"hidden","markdown":"source"}');
    const before = sqlite.query("SELECT * FROM memo_shares WHERE memo_id = 'memo_target'").get();
    const client = selectionClient(createShareApp(environment), environment);
    await createMemoShareSelection({
      memoId: "memo_source", selectedMemoIds: ["memo_private", "memo_target", "memo_private"],
      loadCandidates: () => client.listLinkedMemoShareCandidates("memo_source"),
      shareMemo: client.createMemoShare,
    });
    expect(sqlite.query("SELECT * FROM memo_shares WHERE memo_id = 'memo_target'").get()).toEqual(before);
    const linked = await client.getMemoShare("memo_private");
    expect(linked.share.passwordProtected).toBe(false);
    expect(linked.share.token).not.toBe(sourceToken);
    await client.updateMemoShare("memo_source", { passwordProtected: true });
    expect((await client.getMemoShare("memo_private")).share).toEqual(linked.share);
    await client.revokeMemoShare("memo_source");
    expect((await client.getMemoShare("memo_private")).share).toEqual(linked.share);
    expect(sqlite.query("SELECT COUNT(*) AS n FROM memo_shares").get().n).toBe(2);
    sqlite.close();
  });

  test("group retries do not duplicate or update existing grants and revocation is independent", async () => {
    const { sqlite, environment } = createDatabaseEnvironment();
    addSharingGroup(sqlite);
    const app = createShareApp(environment);
    registerGroupRoutes(app, { authenticateRequest: async () => memberAuth });
    const client = selectionClient(app, environment);
    await client.createGroupShare("group_test", { targetType: "memo", targetId: "memo_target", editMode: "author", allowCopy: false });
    const before = sqlite.query("SELECT * FROM group_shares WHERE target_id = 'memo_target'").get();
    const options = {
      memoId: "memo_source", selectedMemoIds: ["memo_target", "memo_private"],
      loadCandidates: () => client.listLinkedMemoShareCandidates("memo_source", "group_test"),
      shareMemo: (targetId) => client.createGroupShare("group_test", { targetType: "memo", targetId, editMode: "group", allowCopy: true }),
    };
    await createMemoShareSelection(options);
    await createMemoShareSelection(options);
    expect(sqlite.query("SELECT * FROM group_shares WHERE target_id = 'memo_target'").get()).toEqual(before);
    expect(sqlite.query("SELECT COUNT(*) AS n FROM group_shares WHERE revoked_at IS NULL").get().n).toBe(3);
    const source = sqlite.query("SELECT id FROM group_shares WHERE target_id = 'memo_source'").get();
    await client.revokeGroupShare("group_test", source.id);
    expect(sqlite.query("SELECT target_id FROM group_shares WHERE revoked_at IS NULL ORDER BY target_id").all())
      .toEqual([{ target_id: "memo_private" }, { target_id: "memo_target" }]);
    sqlite.close();
  });
});

describe("share server picker config", () => {
  test("returns configured servers and falls back to the first default", async () => {
    const { sqlite, environment } = createDatabaseEnvironment();
    sqlite.query(
      "UPDATE instance_settings SET share_servers = ?, default_share_server_url = ? WHERE id = 'instance'",
    ).run(
      JSON.stringify([
        { url: "https://notes.example.com", label: "Public" },
        { url: "http://192.168.1.9:9634", label: null },
      ]),
      "https://removed.example.com",
    );
    const app = createShareApp(environment);

    const response = await app.request("/api/v1/share-servers", {}, environment);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      servers: [
        { url: "https://notes.example.com", label: "Public" },
        { url: "http://192.168.1.9:9634", label: null },
      ],
      defaultUrl: "https://notes.example.com",
    });
    sqlite.close();
  });

  test("requires a signed-in user", async () => {
    const { sqlite, environment } = createDatabaseEnvironment();
    const app = new Hono();
    registerMemoShareRoutes(app);

    const response = await app.request("/api/v1/share-servers", {}, environment);

    expect(response.status).toBe(403);
    sqlite.close();
  });
});
