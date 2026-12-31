import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { registerAuthRoutes } from "./auth-routes.ts";
import { createSelfHostedStorageAdapter } from "./self-hosted-storage-adapter.ts";
import { sessionFamilySql, sessionPlatformSql, resolveSessionClientKind } from "./auth-session-devices.ts";
import { resolveSessionPlatform } from "@edgeever/shared";
import {
  capDesktopSessionsToRetention,
  capSessionsToRetention,
  createSession,
  getLoginSessionPolicy,
} from "./auth-service.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

const createDatabase = (liveSessions = [], { desktopTtlDays = null } = {}) => {
  const statements = [];
  const db = {
    prepare: (sql) => ({
      first: async () => (sql.includes("desktop_session_ttl_days")
        ? { desktop_session_ttl_days: desktopTtlDays }
        : null),
      bind: (...args) => ({
        sql,
        args,
        all: async () => ({ results: liveSessions }),
        run: async () => ({}),
      }),
    }),
    batch: async (batch) => {
      statements.push(...batch);
      return batch.map(() => ({ meta: { changes: 1 } }));
    },
  };
  return { db, statements };
};

const createPolicyContext = ({
  ip = "203.0.113.5",
  userAgent = "Mozilla/5.0 Chrome/120",
  liveSessions = [],
  desktopTtlDays = null,
} = {}) => {
  const headers = { "user-agent": userAgent };
  if (ip) headers["cf-connecting-ip"] = ip;
  const { db, statements } = createDatabase(liveSessions, { desktopTtlDays });
  return {
    context: {
      req: {
        header: (name) => headers[name.toLowerCase()] ?? null,
        raw: { cf: {} },
      },
      env: { storage: { db } },
    },
    statements,
  };
};

const personalUser = { id: "usr_owner", username: "owner", account_type: "user", session_ttl_days: null };

const insertedSession = (statements) => statements.find((statement) => statement.sql.includes("INSERT INTO sessions"));

const databases = [];
const directories = [];
afterEach(() => {
  for (const database of databases.splice(0)) database.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

const windowsChrome = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0";
const windowsFirefox = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Firefox/132.0";
const linuxChrome = "Mozilla/5.0 (X11; Linux x86_64) Chrome/130.0";
const androidWeb = "Mozilla/5.0 (Linux; Android 14; Pixel) Mobile Chrome/130.0";
const migrations = readdirSync(new URL("../../../migrations/", import.meta.url)).filter((name) => name.endsWith(".sql")).sort();
const migrate = (sqlite, names) => {
  for (const name of names) sqlite.exec(readFileSync(new URL(`../../../migrations/${name}`, import.meta.url), "utf8"));
};

const createRealDatabase = ({ beforeUpgrade = false } = {}) => {
  const directory = mkdtempSync(join(tmpdir(), "edgeever-session-"));
  directories.push(directory);
  const filename = join(directory, "sessions.sqlite");
  const sqlite = new Database(filename, { create: true });
  databases.push(sqlite);
  sqlite.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
  migrate(sqlite, migrations.filter((name) => !beforeUpgrade || name < "0077"));
  sqlite.query(`INSERT INTO users (id, username, password_hash, display_name, account_type)
    VALUES (?, 'owner', 'hash', 'Owner', 'user')`).run(personalUser.id);
  const storage = createSelfHostedStorageAdapter(sqlite, join(directory, "resources"));
  return { sqlite, storage, filename };
};

const seedSession = (sqlite, row = {}) => {
  const values = {
    id: "sess_old", user_id: personalUser.id, token_hash: "old-token-hash", device_id: "other-device-identifier",
    client_kind: "web", user_agent: windowsChrome, ip_address: "203.0.113.5",
    expires_at: "2099-01-01T00:00:00.000Z", created_at: "2026-01-01T00:00:00.000Z", ...row,
  };
  const columns = Object.keys(values);
  sqlite.query(`INSERT INTO sessions (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`).run(...Object.values(values));
};

const contextFor = (storage, { userAgent = windowsChrome, ip = "203.0.113.5" } = {}) => ({
  req: {
    header: (name) => ({ "user-agent": userAgent, "cf-connecting-ip": ip })[name.toLowerCase()] ?? null,
    raw: { cf: {} },
  },
  env: { storage },
});
const activeSessions = (sqlite) => sqlite.query("SELECT * FROM sessions WHERE revoked_at IS NULL AND expires_at > ?").all(new Date().toISOString());

const createLoginApp = () => {
  const app = new Hono();
  app.onError((error, c) => c.json({ error: { code: error.code, message: error.message, ...(error.details !== undefined ? { details: error.details } : {}) } }, error.status ?? 500));
  registerAuthRoutes(app, {
    getInstanceAuthMode: async () => "required",
    getLoginAttemptKeys: async () => [],
    verifyLogin: async () => personalUser,
    ensureUserWorkspace: async () => ({ workspaceId: "ws_owner", role: "owner" }),
    createSession,
    setSessionCookie: (c, token) => c.header("Set-Cookie", `edgeever_session=${token}`),
    isDemoEnvironment: () => false,
  });
  return app;
};
const loginRequest = (app, storage, deviceId, userAgent = windowsChrome, extra = {}) => app.request("/api/v1/auth/login", {
  method: "POST",
  headers: { "Content-Type": "application/json", "User-Agent": userAgent, "CF-Connecting-IP": "203.0.113.5" },
  body: JSON.stringify({ username: "owner", password: "secret", deviceId, ...extra }),
}, { storage });

describe("personal session guard on real SQLite", () => {
  test.each(["203.0.113.5", "198.51.100.9", null])("refuses another Windows browser regardless of IP %s without evicting the old session", async (ip) => {
    const { sqlite, storage } = createRealDatabase();
    seedSession(sqlite);
    await expect(createSession(contextFor(storage, { userAgent: windowsFirefox, ip }), personalUser, "firefox-device-identifier", "web"))
      .rejects.toMatchObject({ code: "session_platform_conflict", status: 409 });
    expect(activeSessions(sqlite).map((row) => row.id)).toEqual(["sess_old"]);
    expect(sqlite.query("SELECT token_hash, revoked_at FROM sessions WHERE id = 'sess_old'").get()).toEqual({ token_hash: "old-token-hash", revoked_at: null });
  });

  test("Windows Chrome and Linux Chrome coexist", async () => {
    const { sqlite, storage } = createRealDatabase();
    seedSession(sqlite);
    await createSession(contextFor(storage, { userAgent: linuxChrome }), personalUser, "linux-device-identifier", "web");
    expect(activeSessions(sqlite)).toHaveLength(2);
  });

  test.each([
    ["android", androidWeb, "okhttp/4.12"],
    ["ios", "Mozilla/5.0 (iPhone) Mobile Safari/605", "EdgeEver/1.0 CFNetwork/1490 Darwin/23"],
  ])("%s mobile web is separate from native, including legacy mobile-web kind", async (platform, webUa, nativeUa) => {
    const { sqlite, storage } = createRealDatabase();
    seedSession(sqlite, { client_kind: "mobile", user_agent: webUa });
    await createSession(contextFor(storage, { userAgent: nativeUa }), personalUser, "native-device-identifier", "mobile", platform);
    await expect(createSession(contextFor(storage, { userAgent: webUa }), personalUser, "second-web-identifier", "web", platform))
      .rejects.toMatchObject({ code: "session_platform_conflict" });
    expect(activeSessions(sqlite)).toHaveLength(2);
  });

  test("desktop and mobile compatibility kinds share the native OS slot", async () => {
    const { sqlite, storage } = createRealDatabase();
    seedSession(sqlite, { client_kind: "desktop", user_agent: "EdgeEver/1.0", client_platform: "windows" });
    await expect(createSession(contextFor(storage, { userAgent: "EdgeEver/1.1" }), personalUser, "native-device-identifier", "mobile", "windows"))
      .rejects.toMatchObject({ code: "session_platform_conflict" });
  });

  test("same explicit device reauthentication rotates its token after insertion", async () => {
    const { sqlite, storage } = createRealDatabase();
    const device = "same-device-identifier";
    seedSession(sqlite, { device_id: device });
    const next = await createSession(contextFor(storage, { ip: "198.51.100.9" }), personalUser, device, "web");
    expect(activeSessions(sqlite).map((row) => row.id)).toEqual([next.id]);
    expect(sqlite.query("SELECT revoked_at FROM sessions WHERE id = 'sess_old'").get().revoked_at).toBeTruthy();
  });

  test("a matching device cannot hide a legacy duplicate on another device", async () => {
    const { sqlite, storage } = createRealDatabase();
    seedSession(sqlite, { device_id: "same-device-identifier" });
    seedSession(sqlite, { id: "sess_other", token_hash: "another-token", device_id: "other-device-identifier" });
    await expect(createSession(contextFor(storage), personalUser, "same-device-identifier", "web"))
      .rejects.toMatchObject({ code: "session_platform_conflict" });
    expect(activeSessions(sqlite)).toHaveLength(2);
  });

  test("legacy UA fallback does not impersonate an explicitly matching device", async () => {
    const { sqlite, storage } = createRealDatabase();
    seedSession(sqlite, { device_id: `legacy-ua:${windowsChrome}` });
    await expect(createSession(contextFor(storage), personalUser, undefined, "web"))
      .rejects.toMatchObject({ code: "session_platform_conflict" });
  });

  test("records the browser origin and returns it with the blocking session", async () => {
    const { sqlite, storage } = createRealDatabase();
    seedSession(sqlite, { client_origin: "https://first.example.com" });
    const error = await createSession(
      contextFor(storage, { userAgent: windowsFirefox }),
      personalUser,
      "firefox-device-identifier",
      "web",
      undefined,
      "https://second.example.com/notes",
    ).catch((caught) => caught);
    expect(error).toMatchObject({ code: "session_platform_conflict", status: 409 });
    expect(error.details).toEqual({
      conflict: {
        sessionId: "sess_old",
        clientOrigin: "https://first.example.com",
        deviceLabel: null,
        createdAt: "2026-01-01T00:00:00.000Z",
        lastSeenAt: null,
      },
    });
    const next = await createSession(
      contextFor(storage, { userAgent: windowsFirefox }),
      personalUser,
      "firefox-device-identifier",
      "web",
      undefined,
      "https://second.example.com/notes",
      "sess_old",
    );
    expect(activeSessions(sqlite).map((row) => row.id)).toEqual([next.id]);
    expect(sqlite.query("SELECT client_origin FROM sessions WHERE id = ?").get(next.id).client_origin)
      .toBe("https://second.example.com");
    expect(sqlite.query("SELECT revoked_at FROM sessions WHERE id = 'sess_old'").get().revoked_at).toBeTruthy();
  });

  test("cannot revoke a session from another platform slot", async () => {
    const { sqlite, storage } = createRealDatabase();
    seedSession(sqlite, { client_origin: "https://windows.example.com" });
    seedSession(sqlite, {
      id: "sess_linux",
      token_hash: "linux-token-hash",
      device_id: "linux-device-identifier",
      user_agent: linuxChrome,
      client_platform: "linux",
      client_origin: "https://linux.example.com",
    });
    await expect(createSession(
      contextFor(storage, { userAgent: linuxChrome }),
      personalUser,
      "new-linux-identifier",
      "web",
      "linux",
      "https://other.example.com",
      "sess_old",
    )).rejects.toMatchObject({
      code: "session_platform_conflict",
      details: { conflict: { sessionId: "sess_linux", clientOrigin: "https://linux.example.com" } },
    });
    expect(activeSessions(sqlite).map((row) => row.id).sort()).toEqual(["sess_linux", "sess_old"]);
    expect(sqlite.query("SELECT revoked_at FROM sessions WHERE id = 'sess_old'").get().revoked_at).toBeNull();
  });

  test("group accounts are exempt in the database, including same-device reauthentication", async () => {
    const { sqlite, storage } = createRealDatabase();
    sqlite.query("UPDATE users SET account_type = 'group' WHERE id = ?").run(personalUser.id);
    seedSession(sqlite, { device_id: "same-device-identifier" });
    await Promise.all(Array.from({ length: 4 }, () => createSession(contextFor(storage), { ...personalUser, account_type: "group" }, "same-device-identifier", "web")));
    expect(activeSessions(sqlite)).toHaveLength(5);
  });

  test.each(["expired", "revoked"])("%s sessions do not occupy the slot", async (state) => {
    const { sqlite, storage } = createRealDatabase();
    seedSession(sqlite, state === "expired" ? { expires_at: "2020-01-01T00:00:00.000Z" } : { revoked_at: "2026-01-01T00:00:00.000Z" });
    await createSession(contextFor(storage), personalUser, "new-device-identifier", "web");
    expect(activeSessions(sqlite)).toHaveLength(1);
  });

  test("upgrades a real old SQLite database without revoking duplicate legacy sessions", async () => {
    const { sqlite, storage } = createRealDatabase({ beforeUpgrade: true });
    seedSession(sqlite, { client_kind: null });
    seedSession(sqlite, { id: "sess_duplicate", token_hash: "duplicate-hash", client_kind: null });
    migrate(sqlite, migrations.filter((name) => name >= "0077"));
    expect(activeSessions(sqlite)).toHaveLength(2);
    await expect(createSession(contextFor(storage, { userAgent: windowsFirefox }), personalUser, "new-device-identifier"))
      .rejects.toMatchObject({ code: "session_platform_conflict" });
    await createSession(contextFor(storage, { userAgent: linuxChrome }), personalUser, "linux-device-identifier");
    expect(activeSessions(sqlite)).toHaveLength(3);
  });

  test("legacy inserts after migration remain classified without platform metadata", async () => {
    const { sqlite, storage } = createRealDatabase();
    for (const [index, ua] of [windowsChrome, linuxChrome, androidWeb, "EdgeEver/1.0 CFNetwork/1490 Darwin/23", "okhttp/4.12", "EdgeEver/1.0", "Mozilla/5.0 (Macintosh) Mobile Safari", null].entries()) {
      const id = `legacy_${index}`;
      seedSession(sqlite, { id, token_hash: id, client_kind: null, user_agent: ua });
      const row = sqlite.query(`SELECT ${sessionPlatformSql} AS platform, ${sessionFamilySql} AS family FROM sessions s WHERE id = ?`).get(id);
      expect(row.platform).toBe(resolveSessionPlatform(undefined, ua));
      expect(row.family).toBe(resolveSessionClientKind(undefined, ua) === "web" ? "web" : "native");
    }
    await expect(createSession(contextFor(storage, { userAgent: "okhttp/4.13" }), personalUser, "android-new-identifier", "mobile"))
      .rejects.toMatchObject({ code: "session_platform_conflict" });
  });

  test("simultaneous HTTP requests on separate SQLite connections produce exactly one winner", async () => {
    const { sqlite, storage, filename } = createRealDatabase();
    const second = new Database(filename);
    databases.push(second);
    second.exec("PRAGMA busy_timeout = 5000;");
    const secondStorage = createSelfHostedStorageAdapter(second, join(tmpdir(), "unused-session-resources"));
    const app = createLoginApp();
    const responses = await Promise.all(Array.from({ length: 12 }, (_, i) => loginRequest(app, i % 2 ? secondStorage : storage, `browser-device-${String(i).padStart(4, "0")}`, i % 2 ? windowsFirefox : windowsChrome)));
    expect(responses.map((response) => response.status).sort()).toEqual([200, ...Array(11).fill(409)]);
    for (const response of responses.filter((response) => response.status === 409)) {
      expect(response.headers.get("Set-Cookie")).toBeNull();
      expect(await response.json()).toMatchObject({ error: { code: "session_platform_conflict" } });
    }
    const successful = await responses.find((response) => response.status === 200).json();
    expect(successful.sessionToken).toBeTruthy();
    expect(activeSessions(sqlite)).toHaveLength(1);
    expect(sqlite.query("SELECT COUNT(*) AS count FROM sessions WHERE revoked_at IS NOT NULL").get().count).toBe(0);
  });

  test("HTTP login accepts old payloads and forwards explicit client platform", async () => {
    const { sqlite, storage } = createRealDatabase();
    const app = createLoginApp();
    expect((await loginRequest(app, storage, undefined)).status).toBe(200);
    expect((await loginRequest(app, storage, "linux-device-identifier", windowsChrome, { clientKind: "web", clientPlatform: "linux" })).status).toBe(200);
    expect(activeSessions(sqlite).map((row) => row.client_platform).sort()).toEqual(["linux", "windows"]);
  });

  test("HTTP login exposes the conflicting domain and replaces it only on explicit consent", async () => {
    const { sqlite, storage } = createRealDatabase();
    const app = createLoginApp();
    const first = await loginRequest(app, storage, "first-browser-device", windowsChrome, {
      clientOrigin: "https://first.example.com",
    });
    expect(first.status).toBe(200);
    const firstSession = sqlite.query("SELECT id, client_origin FROM sessions WHERE revoked_at IS NULL").get();
    expect(firstSession.client_origin).toBe("https://first.example.com");

    const conflict = await loginRequest(app, storage, "second-browser-device", windowsFirefox, {
      clientOrigin: "https://second.example.com",
    });
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toMatchObject({
      error: {
        code: "session_platform_conflict",
        details: {
          conflict: { sessionId: firstSession.id, clientOrigin: "https://first.example.com" },
        },
      },
    });
    expect(activeSessions(sqlite).map((row) => row.id)).toEqual([firstSession.id]);

    const replaced = await loginRequest(app, storage, "second-browser-device", windowsFirefox, {
      clientOrigin: "https://second.example.com",
      revokeConflictSessionId: firstSession.id,
    });
    expect(replaced.status).toBe(200);
    expect(activeSessions(sqlite)).toHaveLength(1);
    expect(sqlite.query("SELECT client_origin FROM sessions WHERE revoked_at IS NULL").get().client_origin)
      .toBe("https://second.example.com");
    expect(sqlite.query("SELECT revoked_at FROM sessions WHERE id = ?").get(firstSession.id).revoked_at).toBeTruthy();
  });
});

describe("configurable login retention", () => {
  test("browser and mobile sessions use the personal retention setting", async () => {
    const { context, statements } = createPolicyContext();
    const before = Date.now();
    await createSession(context, { ...personalUser, session_ttl_days: 7 }, "web-device-device-id", "web");
    const expiresAt = Date.parse(insertedSession(statements).args[12]);
    expect(expiresAt - before).toBeGreaterThan((7 * DAY_MS) - 60_000);
    expect(expiresAt - before).toBeLessThan((7 * DAY_MS) + 60_000);
  });

  test("the desktop client keeps the long instance default", async () => {
    const { context, statements } = createPolicyContext();
    const before = Date.now();
    await createSession(context, { ...personalUser, session_ttl_days: 3 }, "desktop-client-device", "desktop");
    const expiresAt = Date.parse(insertedSession(statements).args[12]);
    expect(expiresAt - before).toBeGreaterThan(399 * DAY_MS);
  });

  test("the admin console owns the desktop lifetime", async () => {
    const { context, statements } = createPolicyContext({ desktopTtlDays: 45 });
    const before = Date.now();
    await createSession(context, { ...personalUser, session_ttl_days: 3 }, "desktop-client-device", "desktop");
    const expiresAt = Date.parse(insertedSession(statements).args[12]);
    expect(expiresAt - before).toBeGreaterThan((45 * DAY_MS) - 60_000);
    expect(expiresAt - before).toBeLessThan((45 * DAY_MS) + 60_000);

    // Browser sessions still follow the personal setting, not the admin one.
    const web = createPolicyContext({ desktopTtlDays: 45 });
    const webBefore = Date.now();
    await createSession(web.context, { ...personalUser, session_ttl_days: 7 }, "web-device-device-id", "web");
    const webExpiry = Date.parse(insertedSession(web.statements).args[12]);
    expect(webExpiry - webBefore).toBeLessThan((8 * DAY_MS));
  });

  test("expiry ignores out-of-range choices and clamps into policy", () => {
    expect(getLoginSessionPolicy({}, null, "user")).toMatchObject({
      sessionTtlDays: 400,
      defaultSessionTtlDays: 400,
      minSessionTtlDays: 1,
      maxSessionTtlDays: 400,
      mutable: true,
    });
    expect(getLoginSessionPolicy({}, 90, "user").sessionTtlDays).toBe(90);
    expect(getLoginSessionPolicy({}, 9999, "user").sessionTtlDays).toBe(400);
    expect(getLoginSessionPolicy({}, 7, "group").mutable).toBe(false);
    expect(getLoginSessionPolicy({}, null, "user")).toMatchObject({ desktopSessionTtlDays: 400 });
    expect(getLoginSessionPolicy({}, null, "user", 30).desktopSessionTtlDays).toBe(30);
    expect(getLoginSessionPolicy({}, null, "user", 9999).desktopSessionTtlDays).toBe(3650);
  });

  test("an admin change caps desktop sessions only", async () => {
    const farFuture = new Date(Date.now() + 200 * DAY_MS).toISOString();
    const { db, statements } = createDatabase([
      { id: "sess_desktop", client_kind: "desktop", user_agent: "EdgeEver/1.0", ip_address: "1.1.1.1", expires_at: farFuture },
      { id: "sess_web", client_kind: "web", user_agent: "Chrome", ip_address: "1.1.1.1", expires_at: farFuture },
      { id: "sess_legacy_desktop", client_kind: null, user_agent: "EdgeEver/1.0", ip_address: "1.1.1.1", expires_at: farFuture },
    ]);
    const capped = await capDesktopSessionsToRetention(db, 30);
    expect(capped).toBe(2);
    expect(statements.map((statement) => statement.args[1]).sort()).toEqual(
      ["sess_desktop", "sess_legacy_desktop"].sort(),
    );
  });

  test("saving a shorter window caps browser and mobile sessions only", async () => {
    const farFuture = new Date(Date.now() + 200 * DAY_MS).toISOString();
    const { db, statements } = createDatabase([
      { id: "sess_desktop", client_kind: "desktop", user_agent: "EdgeEver/1.0", ip_address: "1.1.1.1", expires_at: farFuture },
      { id: "sess_web", client_kind: "web", user_agent: "Chrome", ip_address: "1.1.1.1", expires_at: farFuture },
      { id: "sess_legacy_web", client_kind: null, user_agent: "Firefox", ip_address: "1.1.1.1", expires_at: farFuture },
    ]);
    const capped = await capSessionsToRetention(db, "usr_owner", 7);
    expect(capped).toBe(2);
    expect(statements.map((statement) => statement.args[1]).sort()).toEqual(
      ["sess_legacy_web", "sess_web"].sort(),
    );
  });
});
