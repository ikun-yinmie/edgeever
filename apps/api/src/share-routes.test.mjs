import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { globSync, readFileSync } from "node:fs";
import { Hono } from "hono";
import { hashPassword } from "./auth-crypto.ts";
import { registerMemoShareRoutes, registerPublicShareRoutes } from "./share-routes.ts";
import { registerGroupRoutes } from "./group-routes.ts";
import { createEdgeEverClient, createMemoShareSelection } from "../../../packages/client/src/index.ts";
import { createDefaultDiagramDocument, diagramFallbackMarkdown, docToMarkdown, markdownToDoc, parseDiagramDocument, resolveMemoContentDoc, serializeDiagramDocument } from "@edgeever/shared";
import { resolvePublicShareBody } from "../../web/src/lib/public-share-body.ts";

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

const createDatabaseEnvironment = ({ applyLinkedShareMigration = true } = {}) => {
  const sqlite = new Database(":memory:");
  for (const migration of globSync("migrations/*.sql").sort()) {
    if (!applyLinkedShareMigration && migration === "migrations/0078_linked_memo_shares.sql") continue;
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
  test("filters recovered legacy content before exposing either public representation", async () => {
    const { sqlite, environment } = createDatabaseEnvironment();
    const sentinel = "HIDDEN-CODE-SENTINEL";
    const legacyMarkdown = `Visible note\n\n\`\`\`html\n<p>${sentinel}</p>\n\`\`\``;
    const privateMarkdown = `${legacyMarkdown}\n\n| Header | Value |\n| --- | --- |\n| Table recovery | retained |`;
    const contentJson = markdownToDoc(legacyMarkdown);
    const before = JSON.stringify(contentJson);
    sqlite.query("UPDATE memo_contents SET content_json = ?, content_markdown = ? WHERE memo_id = 'memo_source'")
      .run(before, privateMarkdown);
    sqlite.query("UPDATE memo_shares SET display_policy_json = ? WHERE token = ?")
      .run(JSON.stringify({ html: "hidden", markdown: "hidden" }), sourceToken);
    const storedBefore = sqlite.query("SELECT * FROM memo_contents WHERE memo_id = 'memo_source'").get();
    const app = new Hono();
    registerPublicShareRoutes(app);
    try {
      const response = await app.request(`/api/public/shares/${sourceToken}`, {}, environment);
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      const { share } = await response.json();
      expect(JSON.stringify(share.contentJson)).not.toContain(sentinel);
      expect(share.contentMarkdown).not.toContain(sentinel);
      const body = resolvePublicShareBody(share, sourceToken);
      expect(body.type).toBe("rich-text");
      expect(JSON.stringify(body)).not.toContain(sentinel);
      expect(JSON.stringify(share.contentJson)).toContain('"table"');
      expect(share.contentMarkdown).toContain("Table recovery");
      expect(docToMarkdown(body.content)).not.toContain(sentinel);
      expect(JSON.stringify(resolveMemoContentDoc(null, share.contentMarkdown))).not.toContain(sentinel);
      expect(sqlite.query("SELECT * FROM memo_contents WHERE memo_id = 'memo_source'").get()).toEqual(storedBefore);
      expect(JSON.stringify(contentJson)).toBe(before);
    } finally {
      sqlite.close();
    }
  });

  test("filters normalized HTML and Markdown preview aliases through the public route", async () => {
    const sentinel = "PUBLIC-ALIAS-SECRET";
    const cases = [
      [" HTML ", { html: "hidden", markdown: "rendered" }],
      [" HtM ", { html: "hidden", markdown: "rendered" }],
      ["mdown", { html: "rendered", markdown: "hidden" }],
      [" MDown ", { html: "rendered", markdown: "hidden" }],
      ["MkDn", { html: "rendered", markdown: "hidden" }],
    ];
    for (const [language, policy] of cases) {
      const { sqlite, environment } = createDatabaseEnvironment();
      const codeJson = JSON.stringify({
        type: "doc",
        content: [{ type: "blockquote", content: [{
          type: "codeBlock", attrs: { language }, content: [{
            type: "text", text: sentinel, marks: [{ type: "link", attrs: { href: "#memo=memo_target" } }],
          }],
        }] }],
      });
      const markdown = `\`\`\`${language}\n${sentinel}\n\`\`\``;
      sqlite.query("UPDATE memo_contents SET content_json = ?, content_markdown = ? WHERE memo_id = 'memo_source'")
        .run(codeJson, markdown);
      sqlite.query("UPDATE memo_shares SET display_policy_json = ? WHERE token = ?")
        .run(JSON.stringify(policy), sourceToken);
      const app = new Hono();
      registerPublicShareRoutes(app);
      try {
        const response = await app.request(`/api/public/shares/${sourceToken}`, {}, environment);
        const { share } = await response.json();
        expect(response.status).toBe(200);
        expect(JSON.stringify(share.contentJson), language).not.toContain(sentinel);
        expect(share.contentMarkdown, language).not.toContain(sentinel);
        const body = resolvePublicShareBody(share, sourceToken);
        expect(JSON.stringify(body), language).not.toContain(sentinel);
        expect(docToMarkdown(body.content), language).not.toContain(sentinel);
        expect(share.memoShareTokens.memo_target, language).toBeUndefined();
        const linked = await app.request(`/api/public/shares/${sourceToken}/linked/memo_target`, {}, environment);
        expect(linked.status, language).toBe(404);
        expect(sqlite.query("SELECT content_json, content_markdown FROM memo_contents WHERE memo_id = 'memo_source'").get())
          .toEqual({ content_json: codeJson, content_markdown: markdown });
      } finally {
        sqlite.close();
      }
    }
  });

  test("keeps default-policy Markdown byte-for-byte and recovers rich-content diagrams", async () => {
    const { sqlite, environment } = createDatabaseEnvironment();
    const originalMarkdown = "Visible plain content\n\nLegacy source mirror stays compatible.";
    const diagramMarkdown = serializeDiagramDocument(createDefaultDiagramDocument("mind-map"));
    sqlite.query("UPDATE memo_contents SET content_json = ?, content_markdown = ? WHERE memo_id = 'memo_source'")
      .run(JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Visible rich body" }] }] }), originalMarkdown);
    sqlite.query("UPDATE memo_contents SET content_json = ?, content_markdown = ? WHERE memo_id = 'memo_target'")
      .run(JSON.stringify(markdownToDoc(diagramMarkdown)), diagramMarkdown);
    const app = new Hono();
    registerPublicShareRoutes(app);
    try {
      const plainResponse = await app.request(`/api/public/shares/${sourceToken}`, {}, environment);
      const plainShare = (await plainResponse.json()).share;
      expect(plainShare.contentMarkdown).toBe(originalMarkdown);
      const diagramResponse = await app.request(`/api/public/shares/${targetToken}`, {}, environment);
      const diagramShare = (await diagramResponse.json()).share;
      expect(resolvePublicShareBody(diagramShare, targetToken).type).toBe("diagram");
      expect(diagramShare.contentMarkdown).toBe(diagramMarkdown);
    } finally {
      sqlite.close();
    }
  });

  test("does not re-expose diagram IR embedded in a hidden Markdown block", async () => {
    const { sqlite, environment } = createDatabaseEnvironment();
    const diagram = createDefaultDiagramDocument("mind-map");
    const sentinel = "HIDDEN-DIAGRAM-LABEL-SENTINEL";
    diagram.nodes[0].label = sentinel;
    const marker = serializeDiagramDocument(diagram).split("\n")
      .find((line) => line.startsWith("<!-- edgeever-diagram-v1:"));
    expect(marker).toBeDefined();
    const markdown = `\`\`\`markdown\nPRIVATE-RAW-SOURCE\n${marker}\n\`\`\``;
    const contentJson = JSON.stringify(markdownToDoc(markdown));
    sqlite.query("UPDATE memo_contents SET content_json = ?, content_markdown = ? WHERE memo_id = 'memo_source'")
      .run(contentJson, markdown);
    sqlite.query("UPDATE memo_shares SET display_policy_json = ? WHERE token = ?")
      .run(JSON.stringify({ html: "rendered", markdown: "hidden" }), sourceToken);
    const app = new Hono();
    registerPublicShareRoutes(app);
    try {
      const response = await app.request(`/api/public/shares/${sourceToken}`, {}, environment);
      const { share } = await response.json();
      expect(response.status).toBe(200);
      expect(JSON.stringify(share.contentJson)).not.toContain(sentinel);
      expect(JSON.stringify(share.contentJson)).not.toContain("PRIVATE-RAW-SOURCE");
      expect(share.contentMarkdown).not.toContain(sentinel);
      expect(share.contentMarkdown).not.toContain("PRIVATE-RAW-SOURCE");
      const body = resolvePublicShareBody(share, sourceToken);
      expect(body.type).toBe("rich-text");
      expect(JSON.stringify(body)).not.toContain(sentinel);
      expect(JSON.stringify(body)).not.toContain("PRIVATE-RAW-SOURCE");
      expect(sqlite.query("SELECT content_json, content_markdown FROM memo_contents WHERE memo_id = 'memo_source'").get())
        .toEqual({ content_json: contentJson, content_markdown: markdown });
    } finally {
      sqlite.close();
    }
  });

  test("preserves diagram metadata under non-default display policies", async () => {
    const { sqlite, environment } = createDatabaseEnvironment();
    const app = new Hono();
    registerPublicShareRoutes(app);
    try {
      for (const kind of ["mind-map", "flowchart", "architecture"]) {
        const diagram = createDefaultDiagramDocument(kind);
        const markdown = serializeDiagramDocument(diagram);
        // Match the actual JSON fallback / Markdown IR pair saved by the editor.
        const contentJson = JSON.stringify(markdownToDoc(diagramFallbackMarkdown(diagram)));
        sqlite.query("UPDATE memo_contents SET content_json = ?, content_markdown = ? WHERE memo_id = 'memo_target'")
          .run(contentJson, markdown);
        for (const policy of [
          { html: "hidden", markdown: "rendered" },
          { html: "rendered", markdown: "hidden" },
        ]) {
          sqlite.query("UPDATE memo_shares SET display_policy_json = ? WHERE token = ?")
            .run(JSON.stringify(policy), targetToken);
          const response = await app.request(`/api/public/shares/${targetToken}`, {}, environment);
          const { share } = await response.json();
          expect(response.status).toBe(200);
          expect(parseDiagramDocument(share.contentMarkdown)).toEqual(diagram);
          expect(resolvePublicShareBody(share, targetToken).type).toBe("diagram");
          expect(sqlite.query("SELECT content_json, content_markdown FROM memo_contents WHERE memo_id = 'memo_target'").get())
            .toEqual({ content_json: contentJson, content_markdown: markdown });
        }
      }
    } finally {
      sqlite.close();
    }
  });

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
      { id: "memo_target", title: "Target", alreadyShared: true, independent: true },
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

describe("linked memo share dependencies", () => {
  test("migrates legacy shares as independent and adds the linked-message setting", () => {
    const { sqlite } = createDatabaseEnvironment({ applyLinkedShareMigration: false });
    const migration = readFileSync("migrations/0078_linked_memo_shares.sql", "utf8");

    sqlite.exec(migration);

    expect(sqlite.query("SELECT memo_id, independent FROM memo_shares ORDER BY memo_id").all()).toEqual([
      { memo_id: "memo_source", independent: 1 },
      { memo_id: "memo_target", independent: 1 },
    ]);
    expect(sqlite.query("PRAGMA table_info(instance_settings)").all().some((column) =>
      column.name === "share_linked_missing_message")).toBe(true);
    sqlite.query(
      "INSERT INTO memo_share_dependencies (source_share_id, linked_share_id) VALUES (?, ?)",
    ).run("share_source", "share_target");
    sqlite.query("DELETE FROM memo_shares WHERE id = 'share_source'").run();
    expect(sqlite.query("SELECT COUNT(*) AS count FROM memo_share_dependencies").get().count).toBe(0);
    sqlite.close();
  });

  test("validates the whole selection and atomically creates reusable automatic shares", async () => {
    const { sqlite, environment } = createDatabaseEnvironment();
    const app = createShareApp(environment);
    const before = sqlite.query("SELECT COUNT(*) AS count FROM memo_shares").get().count;

    const invalid = await app.request("/api/v1/memos/memo_source/share", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ linkedMemoIds: ["memo_private", "memo_not_direct"] }),
    }, environment);
    expect(invalid.status).toBe(422);
    expect(sqlite.query("SELECT COUNT(*) AS count FROM memo_shares").get().count).toBe(before);
    expect(sqlite.query("SELECT COUNT(*) AS count FROM memo_share_dependencies").get().count).toBe(0);

    sqlite.query("UPDATE memo_shares SET independent = 0 WHERE memo_id = 'memo_target'").run();
    const first = await app.request("/api/v1/memos/memo_source/share", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ linkedMemoIds: ["memo_target", "memo_private"] }),
    }, environment);
    expect(first.status).toBe(200);
    expect((await first.json()).share).toMatchObject({ token: sourceToken, independent: true });
    expect(sqlite.query("SELECT independent FROM memo_shares WHERE memo_id = 'memo_target'").get().independent).toBe(0);
    expect(sqlite.query("SELECT independent FROM memo_shares WHERE memo_id = 'memo_private'").get().independent).toBe(0);
    expect(sqlite.query("SELECT COUNT(*) AS count FROM memo_share_dependencies").get().count).toBe(2);

    const targetTokenBeforeRetry = sqlite.query("SELECT token FROM memo_shares WHERE memo_id = 'memo_private'").get().token;
    await app.request("/api/v1/memos/memo_source/share", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ linkedMemoIds: ["memo_target", "memo_private"] }),
    }, environment);
    expect(sqlite.query("SELECT token FROM memo_shares WHERE memo_id = 'memo_private'").get().token).toBe(targetTokenBeforeRetry);
    expect(sqlite.query("SELECT COUNT(*) AS count FROM memo_share_dependencies").get().count).toBe(2);

    const promoted = await app.request("/api/v1/memos/memo_private/share", { method: "POST" }, environment);
    expect((await promoted.json()).share.independent).toBe(true);
    sqlite.close();
  });

  test("reports automatic candidates separately without changing group candidate semantics", async () => {
    const { sqlite, environment } = createDatabaseEnvironment();
    addSharingGroup(sqlite);
    sqlite.query("UPDATE memo_shares SET independent = 0 WHERE memo_id = 'memo_target'").run();
    const app = createShareApp(environment);

    const publicCandidates = await app.request("/api/v1/memos/memo_source/share-linked-memos", {}, environment);
    const publicBody = await publicCandidates.json();
    expect(publicBody.candidates.find((candidate) => candidate.id === "memo_target"))
      .toMatchObject({ alreadyShared: true, independent: false });
    expect(publicBody.candidates.find((candidate) => candidate.id === "memo_private")).not.toHaveProperty("independent");

    const groupCandidates = await app.request(
      "/api/v1/memos/memo_source/share-linked-memos?groupId=group_test",
      {},
      environment,
    );
    expect((await groupCandidates.json()).candidates.find((candidate) => candidate.id === "memo_target"))
      .not.toHaveProperty("independent");
    sqlite.close();
  });

  test("revokes only unreferenced automatic shares and returns cache invalidation IDs", async () => {
    const { sqlite, environment } = createDatabaseEnvironment();
    sqlite.query("UPDATE memo_shares SET independent = 0 WHERE memo_id = 'memo_target'").run();
    addLinkedMemo(sqlite, "memo_source_b", { links: ["memo_target"] });
    const app = createShareApp(environment);
    const postSelection = (id, linkedMemoIds) => app.request(`/api/v1/memos/${id}/share`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ linkedMemoIds }),
    }, environment);

    await postSelection("memo_source", ["memo_target", "memo_private"]);
    await postSelection("memo_source_b", ["memo_target"]);
    await app.request("/api/v1/memos/memo_private/share", { method: "POST" }, environment);
    sqlite.query(
      `INSERT INTO resources (id, memo_id, object_key, kind, mime_type, filename, byte_size)
       VALUES (?, ?, ?, 'attachment', 'application/pdf', 'target.pdf', 10)`,
    ).run("res_revoked_target", "memo_target", "target-key");

    const firstRevoke = await app.request("/api/v1/memos/memo_source/share", { method: "DELETE" }, environment);
    expect(await firstRevoke.json()).toEqual({ ok: true, revokedMemoIds: [] });
    expect(sqlite.query("SELECT COUNT(*) AS count FROM memo_shares WHERE memo_id = 'memo_target'").get().count).toBe(1);
    expect(sqlite.query("SELECT independent FROM memo_shares WHERE memo_id = 'memo_private'").get().independent).toBe(1);

    const secondRevoke = await app.request("/api/v1/memos/memo_source_b/share", { method: "DELETE" }, environment);
    expect(await secondRevoke.json()).toEqual({ ok: true, revokedMemoIds: ["memo_target"] });
    expect(sqlite.query("SELECT COUNT(*) AS count FROM memo_shares WHERE memo_id = 'memo_target'").get().count).toBe(0);
    expect(sqlite.query("SELECT COUNT(*) AS count FROM memo_shares WHERE memo_id = 'memo_private'").get().count).toBe(1);
    const revokedResource = await app.request(
      `/api/public/shares/${targetToken}/resources/res_revoked_target/blob`,
      {},
      environment,
    );
    expect(revokedResource.status).toBe(404);
    expect(await (await app.request(`/api/public/shares/${targetToken}`, {}, environment)).json()).toHaveProperty("error");

    const retry = await app.request("/api/v1/memos/memo_source_b/share", { method: "DELETE" }, environment);
    expect(await retry.json()).toEqual({ ok: true, revokedMemoIds: [] });
    sqlite.close();
  });
});

describe("memo share request body byte limit", () => {
  test.each(["content-length", "lengthless stream"])("rejects oversized share creation without writes (%s)", async (transport) => {
    const { sqlite, environment } = createDatabaseEnvironment();
    sqlite.query("DELETE FROM memo_shares WHERE memo_id = 'memo_source'").run();
    const sharesBefore = sqlite.query("SELECT * FROM memo_shares ORDER BY id").all();
    const body = JSON.stringify({ linkedMemoIds: ["memo_private"], padding: "笔".repeat(64 * 1024) });
    const bytes = new TextEncoder().encode(body);
    expect(body.length).toBeLessThan(128 * 1024);
    expect(bytes.byteLength).toBeGreaterThan(128 * 1024);
    let streamedBytes = 0;
    const headers = { "Content-Type": "application/json" };
    if (transport === "content-length") headers["Content-Length"] = String(bytes.byteLength);
    const request = new Request("http://localhost/api/v1/memos/memo_source/share", {
      method: "POST",
      headers,
      body: transport === "content-length" ? body : new ReadableStream({
        pull(controller) {
          if (streamedBytes === bytes.byteLength) {
            controller.close();
            return;
          }
          const chunk = bytes.subarray(streamedBytes, streamedBytes + 16 * 1024);
          streamedBytes += chunk.byteLength;
          controller.enqueue(chunk);
        },
      }),
      duplex: "half",
    });
    expect(request.headers.has("Content-Length")).toBe(transport === "content-length");

    const response = await createShareApp(environment).request(request, {}, environment);
    expect(response.status).toBe(413);
    expect(sqlite.query("SELECT * FROM memo_shares ORDER BY id").all()).toEqual(sharesBefore);
    expect(sqlite.query("SELECT COUNT(*) AS count FROM memo_share_dependencies").get().count).toBe(0);
    if (transport === "lengthless stream") expect(streamedBytes).toBeLessThan(bytes.byteLength);
    sqlite.close();
  });

  test("still accepts 500 normal linked memo IDs within the byte cap", async () => {
    const { sqlite, environment } = createDatabaseEnvironment();
    const ids = Array.from({ length: 500 }, (_, index) => `memo_${String(index).padStart(32, "0")}`);
    ids.forEach((id) => addLinkedMemo(sqlite, id));
    sqlite.query("UPDATE memo_contents SET content_json = ? WHERE memo_id = 'memo_source'").run(linkedDoc(...ids));
    sqlite.query("DELETE FROM memo_shares WHERE memo_id = 'memo_source'").run();
    const body = JSON.stringify({ linkedMemoIds: ids });
    expect(new TextEncoder().encode(body).byteLength).toBeLessThan(128 * 1024);

    const response = await createShareApp(environment).request("/api/v1/memos/memo_source/share", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
    }, environment);
    expect(response.status).toBe(201);
    expect((await response.json()).share.independent).toBe(true);
    expect(sqlite.query("SELECT COUNT(*) AS count FROM memo_shares WHERE independent = 0").get().count).toBe(500);
    expect(sqlite.query("SELECT COUNT(*) AS count FROM memo_share_dependencies").get().count).toBe(500);
    sqlite.close();
  });

  test("keeps the 500-ID selection limit separate from the byte cap", async () => {
    const { sqlite, environment } = createDatabaseEnvironment();
    sqlite.query("DELETE FROM memo_shares WHERE memo_id = 'memo_source'").run();
    const sharesBefore = sqlite.query("SELECT * FROM memo_shares ORDER BY id").all();
    const body = JSON.stringify({ linkedMemoIds: Array(501).fill("memo_private") });
    expect(new TextEncoder().encode(body).byteLength).toBeLessThan(128 * 1024);

    const response = await createShareApp(environment).request("/api/v1/memos/memo_source/share", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
    }, environment);
    expect(response.status).toBe(422);
    expect((await response.json()).error.code).toBe("too_many_linked_memos");
    expect(sqlite.query("SELECT * FROM memo_shares ORDER BY id").all()).toEqual(sharesBefore);
    expect(sqlite.query("SELECT COUNT(*) AS count FROM memo_share_dependencies").get().count).toBe(0);
    sqlite.close();
  });
});

describe("public linked memo share endpoint", () => {
  test("returns only the configured public contact email, never sharer or owner account emails", async () => {
    const { sqlite, environment } = createDatabaseEnvironment();
    sqlite.query(
      "INSERT INTO users (id, username, password_hash, display_name, email) VALUES (?, ?, ?, ?, ?)",
    ).run("user_sharer", "sharer", "hash", "Sharer Name", "sharer@example.com");
    sqlite.query(
      "INSERT INTO users (id, username, password_hash, display_name, email) VALUES (?, ?, ?, ?, ?)",
    ).run("user_owner", "owner", "hash", "Owner Name", "owner@example.com");
    sqlite.query("INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (?, ?, 'owner')")
      .run("ws_member", "user_owner");
    sqlite.query("UPDATE memo_shares SET created_by = ? WHERE memo_id = 'memo_source'").run("user_sharer");
    sqlite.query("UPDATE instance_settings SET share_linked_missing_message = ? WHERE id = 'instance'")
      .run("Ask the author for this note.");
    const app = createShareApp(environment);

    const response = await app.request(`/api/public/shares/${sourceToken}/linked/memo_private`, {}, environment);
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(response.headers.get("X-Robots-Tag")).toBe("noindex, nofollow, noarchive");
    expect(await response.json()).toEqual({ linkedShare: {
      token: null,
      memoTitle: "Private",
      authorName: "Sharer Name",
      authorEmail: null,
      messageTemplate: "Ask the author for this note.",
    } });

    for (const [createdBy, authorName] of [["user_sharer", "Sharer Name"], [null, "Owner Name"]]) {
      sqlite.query("UPDATE memo_shares SET created_by = ? WHERE memo_id = 'memo_source'").run(createdBy);
      sqlite.query("UPDATE instance_settings SET contact_email = ? WHERE id = 'instance'")
        .run("  public-contact@example.com  ");
      const withContact = await app.request(`/api/public/shares/${sourceToken}/linked/memo_private`, {}, environment);
      expect((await withContact.json()).linkedShare).toEqual({
        token: null,
        memoTitle: "Private",
        authorName,
        authorEmail: "public-contact@example.com",
        messageTemplate: "Ask the author for this note.",
      });

      for (const contactEmail of [null, "", "   "]) {
        sqlite.query("UPDATE instance_settings SET contact_email = ? WHERE id = 'instance'").run(contactEmail);
        const withoutContact = await app.request(`/api/public/shares/${sourceToken}/linked/memo_private`, {}, environment);
        expect((await withoutContact.json()).linkedShare).toMatchObject({ authorName, authorEmail: null });
      }
    }
    sqlite.close();
  });

  test("requires source unlock, direct audience-visible links, and leaves target passwords in force", async () => {
    const { sqlite, environment } = createDatabaseEnvironment();
    const app = createShareApp(environment);
    sqlite.query("UPDATE memo_shares SET password_hash = ? WHERE memo_id = 'memo_source'")
      .run(await hashPassword("source-password"));
    const locked = await app.request(`/api/public/shares/${sourceToken}/linked/memo_private`, {}, environment);
    expect(locked.status).toBe(403);
    expect((await locked.json()).error.code).toBe("share_password_required");

    sqlite.query("UPDATE memo_shares SET password_hash = NULL WHERE memo_id = 'memo_source'").run();

    const hiddenLinkDoc = {
      type: "doc",
      content: [{
        type: "codeBlock",
        attrs: { language: "markdown" },
        content: [{ type: "text", text: "hidden link", marks: [{ type: "link", attrs: { href: "#memo=memo_private" } }] }],
      }],
    };
    sqlite.query("UPDATE memo_contents SET content_json = ?, content_markdown = '' WHERE memo_id = 'memo_source'")
      .run(JSON.stringify(hiddenLinkDoc));
    sqlite.query("UPDATE memo_shares SET display_policy_json = ? WHERE memo_id = 'memo_source'")
      .run(JSON.stringify({ html: "rendered", markdown: "hidden" }));
    const policyHidden = await app.request(`/api/public/shares/${sourceToken}/linked/memo_private`, {}, environment);
    expect(policyHidden.status).toBe(404);

    sqlite.query("UPDATE memo_shares SET display_policy_json = ? WHERE memo_id = 'memo_source'")
      .run(JSON.stringify({ html: "rendered", markdown: "rendered" }));
    sqlite.query("UPDATE memo_contents SET content_json = ?, content_markdown = '' WHERE memo_id = 'memo_source'")
      .run(linkedDoc("memo_target", "memo_private"));
    const notDirect = await app.request(`/api/public/shares/${sourceToken}/linked/memo_deleted`, {}, environment);
    expect(notDirect.status).toBe(404);

    addLinkedMemo(sqlite, "memo_deleted", { deleted: 1 });
    sqlite.query("UPDATE memo_contents SET content_json = ? WHERE memo_id = 'memo_source'").run(linkedDoc("memo_deleted"));
    const deletedTarget = await app.request(`/api/public/shares/${sourceToken}/linked/memo_deleted`, {}, environment);
    expect(deletedTarget.status).toBe(404);
    sqlite.query("UPDATE memo_contents SET content_json = ? WHERE memo_id = 'memo_source'")
      .run(linkedDoc("memo_target", "memo_private"));

    const sharedTarget = await app.request(`/api/public/shares/${sourceToken}/linked/memo_target`, {}, environment);
    expect(await sharedTarget.json()).toEqual({ linkedShare: { token: targetToken } });
    sqlite.query("UPDATE memo_shares SET password_hash = 'target-password-hash' WHERE memo_id = 'memo_target'").run();
    const targetUnlockRequired = await app.request(`/api/public/shares/${targetToken}`, {}, environment);
    expect(targetUnlockRequired.status).toBe(403);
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
