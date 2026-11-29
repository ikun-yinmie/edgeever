import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { globSync, readFileSync } from "node:fs";
import { Hono } from "hono";
import { registerApiTokenRoutes } from "./api-token-routes.ts";
import { registerUserRoutes } from "./user-routes.ts";
import { authenticateSession, getInstanceUser } from "./auth-service.ts";
import { sha256 } from "./hash-utils.ts";
import { resolveMemoAccess } from "./group-service.ts";
import {
  LoginSessionPolicyUpdateSchema,
  RegisterSchema,
  UserCreateSchema,
  UserUpdateSchema,
} from "@edgeever/shared";

// --- Minimal D1-over-sqlite shim (same pattern as group-collab-http.test.mjs) ---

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
    return this.db.transaction(() => statements.map((statement) => ({
      success: true,
      results: [],
      meta: this.db.query(statement.sql).run(...statement.bindings),
    })))();
  }
}

const createEnvironment = () => {
  const sqlite = new Database(":memory:");
  for (const migration of globSync("migrations/*.sql").sort()) {
    sqlite.exec(readFileSync(migration, "utf8"));
  }
  return { sqlite, database: new SqliteD1Database(sqlite) };
};

const iso = "2026-01-01T00:00:00.000Z";

const seedOwner = (sqlite) => {
  sqlite.query(`INSERT INTO users (id, username, password_hash, display_name, account_type, created_at, updated_at) VALUES ('usr_owner', 'owner', 'hash', 'Owner', 'user', ?, ?)`).run(iso, iso);
  sqlite.query(`INSERT INTO workspaces (id, name, is_personal, created_at, updated_at) VALUES ('ws_owner', 'owner ws', 1, ?, ?)`).run(iso, iso);
  sqlite.query(`INSERT INTO workspace_members (workspace_id, user_id, role, created_at) VALUES ('ws_owner', 'usr_owner', 'owner', ?)`).run(iso);
};

const seedGroupAccount = (sqlite) => {
  sqlite.query(`INSERT INTO users (id, username, password_hash, display_name, account_type, created_at, updated_at) VALUES ('usr_shared', 'shared_team', 'hash', 'Team', 'group', ?, ?)`).run(iso, iso);
  sqlite.query(`INSERT INTO workspaces (id, name, is_personal, created_at, updated_at) VALUES ('ws_shared', 'Team (shared)', 1, ?, ?)`).run(iso, iso);
  sqlite.query(`INSERT INTO workspace_members (workspace_id, user_id, role, created_at) VALUES ('ws_shared', 'usr_shared', 'member', ?)`).run(iso);
  sqlite.query(`INSERT INTO sessions (id, user_id, token_hash, device_id, expires_at, created_at, last_seen_at) VALUES ('ses_1', 'usr_shared', 'thash', 'dev', '2099-01-01T00:00:00.000Z', ?, ?)`).run(iso, iso);
  sqlite.query(`INSERT INTO api_tokens (id, workspace_id, name, token_hash, token_value, scopes_json, expires_at, created_at) VALUES ('tok_1', 'ws_shared', 'legacy', 'thash', NULL, '["read:memos"]', NULL, ?)`).run(iso);
};

const authFor = (overrides) => ({
  kind: "user",
  actorType: "user",
  actorId: "usr_owner",
  username: "owner",
  displayName: "Owner",
  scopes: [],
  workspaceId: "ws_owner",
  role: "owner",
  accountType: "user",
  ...overrides,
});

const buildApp = (env, auth, register, dependencies) => {
  const app = new Hono();
  app.onError((error, context) => {
    console.error("[test-app-error]", error instanceof Error ? error.message : error);
    return context.json({ error: "internal" }, 500);
  });
  app.use("/api/v1/*", async (context, next) => {
    context.set("auth", auth);
    await next();
  });
  register(app, dependencies);
  return app;
};

const tokenApp = (env, auth) => buildApp(env, auth, registerApiTokenRoutes, {
  sha256: async () => "hash",
});

const userApp = (env, auth) => buildApp(env, auth, registerUserRoutes, {
  authenticateRequest: async (context) => context.get("auth") ?? null,
  getInstanceUser,
});

describe("shared account credential boundaries", () => {
  test("a shared account cannot mint API tokens", async () => {
    const env = createEnvironment();
    seedOwner(env.sqlite);
    seedGroupAccount(env.sqlite);
    const app = tokenApp(env, authFor({
      actorId: "usr_shared",
      username: "shared_team",
      displayName: "Team",
      workspaceId: "ws_shared",
      role: "member",
      accountType: "group",
    }));
    const response = await app.request(
      "/api/v1/api-tokens",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "sneaky", scopes: ["read:memos"] }),
      },
      { storage: { db: env.database }, env: {} },
    );
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: { code: "forbidden" } });
    // Nothing was minted.
    const rows = env.sqlite.query(`SELECT COUNT(*) AS n FROM api_tokens WHERE workspace_id = 'ws_shared' AND id != 'tok_1'`).get();
    expect(rows.n).toBe(0);
  });

  test("a personal account can still mint API tokens", async () => {
    const env = createEnvironment();
    seedOwner(env.sqlite);
    const app = tokenApp(env, authFor({}));
    const response = await app.request(
      "/api/v1/api-tokens",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "automation", scopes: ["read:memos"] }),
      },
      { storage: { db: env.database }, env: {} },
    );
    expect(response.status).toBe(201);
  });

  test("resetting the password revokes sessions and API tokens together", async () => {
    const env = createEnvironment();
    seedOwner(env.sqlite);
    seedGroupAccount(env.sqlite);
    const app = userApp(env, authFor({}));
    const response = await app.request(
      "/api/v1/group-accounts/usr_shared",
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ password: "rotated-secret-pass" }),
      },
      { storage: { db: env.database }, env: {} },
    );
    expect(response.status).toBe(200);
    const session = env.sqlite.query(`SELECT revoked_at FROM sessions WHERE id = 'ses_1'`).get();
    expect(session.revoked_at).not.toBe(null);
    const token = env.sqlite.query(`SELECT is_revoked FROM api_tokens WHERE id = 'tok_1'`).get();
    expect(token.is_revoked).toBe(1);
  });

  test("disabling the account revokes sessions and API tokens together", async () => {
    const env = createEnvironment();
    seedOwner(env.sqlite);
    seedGroupAccount(env.sqlite);
    const app = userApp(env, authFor({}));
    const patch = await app.request(
      "/api/v1/group-accounts/usr_shared",
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ isDisabled: true }),
      },
      { storage: { db: env.database }, env: {} },
    );
    expect(patch.status).toBe(200);
    expect(env.sqlite.query(`SELECT revoked_at FROM sessions WHERE id = 'ses_1'`).get().revoked_at).not.toBe(null);
    expect(env.sqlite.query(`SELECT is_revoked FROM api_tokens WHERE id = 'tok_1'`).get().is_revoked).toBe(1);
    expect(env.sqlite.query(`SELECT is_disabled FROM users WHERE id = 'usr_shared'`).get().is_disabled).toBe(1);
  });
});

describe("administrator-managed account identity", () => {
  const request = (app, env, method, path, body) => app.request(path, {
    method,
    headers: { "content-type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}),
  }, { storage: { db: env.database } });

  test("lists legacy shared identities and reuses shared-account creation for new members", async () => {
    const env = createEnvironment();
    try {
      seedOwner(env.sqlite);
      seedGroupAccount(env.sqlite);
      const app = userApp(env, authFor({ role: "admin" }));
      const listed = await request(app, env, "GET", "/api/v1/users");
      expect((await listed.json()).users.find((user) => user.id === "usr_shared")).toMatchObject({ accountType: "group", role: "member" });
      const created = await request(app, env, "POST", "/api/v1/users", {
        username: "new_team", password: "shared-password", accountType: "group",
      });
      expect(created.status).toBe(201);
      const { user } = await created.json();
      expect(user).toMatchObject({ username: "shared_new_team", accountType: "group", role: "member" });
      const duplicate = await request(app, env, "POST", "/api/v1/group-accounts", { name: "new_team", password: "shared-password" });
      expect(duplicate.status).toBe(409);
      const personal = await request(app, env, "POST", "/api/v1/users", { username: "personal", password: "personal-password" });
      expect(personal.status).toBe(201);
      expect((await personal.json()).user).toMatchObject({ username: "personal", accountType: "user", role: "member" });
    } finally { env.sqlite.close(); }
  });

  test("switches identity in both directions while preserving existing sessions and credentials", async () => {
    const env = createEnvironment();
    try {
      seedOwner(env.sqlite);
      seedGroupAccount(env.sqlite);
      env.sqlite.query("UPDATE sessions SET token_hash = ? WHERE id = 'ses_1'").run(await sha256("existing-session"));
      const app = userApp(env, authFor({ role: "admin" }));
      app.get("/test-session", async (context) => context.json(await authenticateSession(context, false)));
      const before = env.sqlite.query("SELECT password_hash, account_email_version FROM users WHERE id = 'usr_shared'").get();
      for (const accountType of ["user", "group"]) {
        const response = await request(app, env, "PATCH", "/api/v1/users/usr_shared", { accountType });
        expect(response.status).toBe(200);
        expect((await response.json()).user).toMatchObject({ accountType, role: "member", username: "shared_team" });
        expect(env.sqlite.query("SELECT revoked_at, expires_at FROM sessions WHERE id = 'ses_1'").get()).toEqual({
          revoked_at: null, expires_at: "2099-01-01T00:00:00.000Z",
        });
        const session = await app.request("/test-session", { headers: { cookie: "edgeever_session=existing-session" } }, { storage: { db: env.database } });
        expect(await session.json()).toMatchObject({ actorId: "usr_shared", accountType, role: "member" });
      }
      expect(env.sqlite.query("SELECT password_hash, account_email_version FROM users WHERE id = 'usr_shared'").get()).toEqual({
        password_hash: before.password_hash, account_email_version: before.account_email_version + 2,
      });
      expect(env.sqlite.query("SELECT is_revoked FROM api_tokens WHERE id = 'tok_1'").get().is_revoked).toBe(0);
    } finally { env.sqlite.close(); }
  });

  test("the member API keeps legacy shared credential revocation behavior", async () => {
    for (const input of [{ password: "rotated-shared-password" }, { isDisabled: true }, { isDeleted: true }]) {
      const env = createEnvironment();
      try {
        seedOwner(env.sqlite);
        seedGroupAccount(env.sqlite);
        const response = await request(userApp(env, authFor({})), env, "PATCH", "/api/v1/users/usr_shared", input);
        expect(response.status).toBe(200);
        expect(env.sqlite.query("SELECT revoked_at FROM sessions WHERE id = 'ses_1'").get().revoked_at).not.toBeNull();
        expect(env.sqlite.query("SELECT is_revoked FROM api_tokens WHERE id = 'tok_1'").get().is_revoked).toBe(1);
      } finally { env.sqlite.close(); }
    }
  });

  test("identity changes preserve group roles and read/write grants", async () => {
    const env = createEnvironment();
    try {
      seedOwner(env.sqlite);
      seedGroupAccount(env.sqlite);
      env.sqlite.exec(`INSERT INTO groups (id, name) VALUES ('grp_manager', 'Managers'), ('grp_member', 'Members');
        INSERT INTO group_members (group_id, user_id, role) VALUES ('grp_manager', 'usr_shared', 'manager'), ('grp_member', 'usr_shared', 'member');
        INSERT INTO notebooks (id, workspace_id, name) VALUES ('nb_owner', 'ws_owner', 'Owner notes');
        INSERT INTO memos (id, workspace_id, notebook_id, title, created_at, updated_at) VALUES ('memo_read', 'ws_owner', 'nb_owner', 'read only', '${iso}', '${iso}'), ('memo_write', 'ws_owner', 'nb_owner', 'editable', '${iso}', '${iso}');
        INSERT INTO group_shares (id, group_id, target_type, target_id, source_workspace_id, edit_mode) VALUES ('share_read', 'grp_manager', 'memo', 'memo_read', 'ws_owner', 'author'), ('share_write', 'grp_member', 'memo', 'memo_write', 'ws_owner', 'group');`);
      const app = userApp(env, authFor({}));
      for (const accountType of ["group", "user", "group"]) {
        expect((await request(app, env, "PATCH", "/api/v1/users/usr_shared", { accountType })).status).toBe(200);
        expect(env.sqlite.query("SELECT group_id, role FROM group_members WHERE user_id = 'usr_shared' ORDER BY group_id").all()).toEqual([
          { group_id: "grp_manager", role: "manager" }, { group_id: "grp_member", role: "member" },
        ]);
        for (const [memoId, canEdit] of [["memo_read", false], ["memo_write", true]]) {
          expect(await resolveMemoAccess(env.database, { userId: "usr_shared", ownWorkspaceId: "ws_shared", memoId })).toMatchObject({ canRead: true, canEdit });
        }
      }
    } finally { env.sqlite.close(); }
  });

  test("members, group managers, and API tokens cannot assign shared identity", async () => {
    const env = createEnvironment();
    try {
      seedOwner(env.sqlite);
      seedGroupAccount(env.sqlite);
      env.sqlite.exec("INSERT INTO groups (id, name) VALUES ('grp', 'Group'); INSERT INTO group_members (group_id, user_id, role) VALUES ('grp', 'usr_shared', 'manager');");
      for (const auth of [authFor({ actorId: "usr_shared", role: "member", accountType: "group" }), authFor({ kind: "api_token", role: "owner" })]) {
        const app = userApp(env, auth);
        for (const [method, path, body] of [
          ["PATCH", "/api/v1/users/usr_shared", { accountType: "user" }],
          ["POST", "/api/v1/users", { username: "sneaky", password: "long-password", accountType: "group" }],
        ]) expect((await request(app, env, method, path, body)).status).toBe(403);
      }
      expect(env.sqlite.query("SELECT account_type FROM users WHERE id = 'usr_shared'").get().account_type).toBe("group");
    } finally { env.sqlite.close(); }
  });

  test("protects owner/admin identities and refuses shared administrator promotion", async () => {
    const env = createEnvironment();
    try {
      seedOwner(env.sqlite);
      seedGroupAccount(env.sqlite);
      const app = userApp(env, authFor({}));
      expect((await request(app, env, "PATCH", "/api/v1/users/usr_owner", { accountType: "group" })).status).toBe(400);
      expect((await request(app, env, "PATCH", "/api/v1/users/usr_shared", { role: "admin" })).status).toBe(400);
      env.sqlite.exec("UPDATE users SET account_type = 'user' WHERE id = 'usr_shared'; UPDATE workspace_members SET role = 'admin' WHERE user_id = 'usr_shared';");
      expect((await request(app, env, "PATCH", "/api/v1/users/usr_shared", { accountType: "group", role: "member" })).status).toBe(400);
      expect((await request(userApp(env, authFor({ role: "admin" })), env, "PATCH", "/api/v1/users/usr_shared", { accountType: "group" })).status).toBe(403);
      expect(env.sqlite.query("SELECT account_type FROM users WHERE id = 'usr_shared'").get().account_type).toBe("user");
    } finally { env.sqlite.close(); }
  });

  test("concurrent identity conversion and administrator promotion cannot create a shared administrator", async () => {
    for (const [staleInput, winningInput] of [
      [{ accountType: "group" }, { role: "admin" }],
      [{ role: "admin" }, { accountType: "group" }],
    ]) {
      const env = createEnvironment();
      try {
        seedOwner(env.sqlite);
        seedGroupAccount(env.sqlite);
        env.sqlite.exec("UPDATE users SET account_type = 'user' WHERE id = 'usr_shared'");
        let releaseRead;
        const pausedRead = new Promise((resolve) => { releaseRead = resolve; });
        let markRead;
        const firstRead = new Promise((resolve) => { markRead = resolve; });
        let paused = false;
        const app = new Hono();
        registerUserRoutes(app, {
          authenticateRequest: async () => authFor({}),
          getInstanceUser: async (database, id) => {
            const row = await getInstanceUser(database, id);
            if (!paused) {
              paused = true;
              markRead();
              await pausedRead;
            }
            return row;
          },
        });
        const staleRequest = request(app, env, "PATCH", "/api/v1/users/usr_shared", staleInput);
        await firstRead;
        const winner = await request(app, env, "PATCH", "/api/v1/users/usr_shared", winningInput);
        expect(winner.status).toBe(200);
        releaseRead();
        expect((await staleRequest).status).toBe(409);
        const user = await getInstanceUser(env.database, "usr_shared");
        expect(user.account_type === "group" && user.role !== "member").toBe(false);
        expect(user).toMatchObject(winningInput.role ? { role: "admin", account_type: "user" } : { role: "member", account_type: "group" });
      } finally { env.sqlite.close(); }
    }
  });

  test("registration and personal settings strip administrator-only identity", () => {
    expect(RegisterSchema.parse({ username: "alice", email: "alice@example.com", password: "long-password", emailCode: "123456", accountType: "group" })).not.toHaveProperty("accountType");
    expect(LoginSessionPolicyUpdateSchema.parse({ sessionTtlDays: 30, accountType: "group" })).toEqual({ sessionTtlDays: 30 });
    expect(UserUpdateSchema.safeParse({ accountType: "group" }).success).toBe(true);
    expect(UserUpdateSchema.safeParse({ accountType: "admin" }).success).toBe(false);
    expect(UserCreateSchema.safeParse({ username: "x".repeat(74), password: "long-password", accountType: "group" }).success).toBe(false);
  });
});

describe("shared_ username reservation", () => {
  test("public registration rejects the reserved prefix", () => {
    const parsed = RegisterSchema.safeParse({
      username: "Shared_Team",
      displayName: "squat",
      email: "squat@example.com",
      password: "long-enough-pass",
      emailCode: "123456",
    });
    expect(parsed.success).toBe(false);
  });

  test("owner-created members reject the reserved prefix", () => {
    expect(UserCreateSchema.safeParse({ username: "shared_team", password: "long-enough-pass" }).success).toBe(false);
    expect(UserCreateSchema.safeParse({ username: "alice", password: "long-enough-pass" }).success).toBe(true);
  });

  test("renaming a member into the reserved prefix is rejected", () => {
    expect(UserUpdateSchema.safeParse({ username: "shared_ops" }).success).toBe(false);
    expect(UserUpdateSchema.safeParse({ username: "ops" }).success).toBe(true);
    expect(UserUpdateSchema.safeParse({ displayName: "Ops" }).success).toBe(true);
  });
});
