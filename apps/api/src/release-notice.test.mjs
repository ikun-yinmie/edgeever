import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import releaseSummary from "../../../release-summary.json";
import { registerReleaseNoticeRoutes } from "./release-notice-routes.ts";
import { createSelfHostedStorageAdapter } from "./self-hosted-storage-adapter.ts";
import {
  RELEASE_NOTICE_WINDOW_MS,
  getReleaseMetadata,
  getReleaseNoticeStatus,
  markReleaseNoticeSeen,
} from "./release-notice-service.ts";
import { isReleaseNoticeEnabled } from "./instance-settings-service.ts";

const migrations = readdirSync(new URL("../../../migrations/", import.meta.url))
  .filter((name) => name.endsWith(".sql"))
  .sort();
const databases = [];
const directories = [];

const createRealDatabase = () => {
  const directory = mkdtempSync(join(tmpdir(), "edgeever-release-notice-"));
  directories.push(directory);
  const sqlite = new Database(join(directory, "release.sqlite"), { create: true });
  databases.push(sqlite);
  sqlite.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
  for (const name of migrations) sqlite.exec(readFileSync(new URL(`../../../migrations/${name}`, import.meta.url), "utf8"));
  const storage = createSelfHostedStorageAdapter(sqlite, join(directory, "resources"));
  return { sqlite, storage };
};

afterEach(() => {
  for (const database of databases.splice(0)) database.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("release notice metadata", () => {
  test("records the first observation of a deployment once", async () => {
    const { sqlite, storage } = createRealDatabase();
    const first = await getReleaseMetadata(storage.db);
    expect(first.version).toBe(releaseSummary.version);
    expect(first.releasedAt).toBeTruthy();
    const second = await getReleaseMetadata(storage.db);
    expect(second.releasedAt).toBe(first.releasedAt);
    const count = sqlite.query("SELECT COUNT(*) AS count FROM release_notices").get().count;
    expect(count).toBe(1);
  });

  test("stays active for three hours and then expires", async () => {
    const { storage } = createRealDatabase();
    const release = await getReleaseMetadata(storage.db);
    const releasedMs = Date.parse(release.releasedAt);
    const fresh = await getReleaseNoticeStatus(storage.db, null, releasedMs + RELEASE_NOTICE_WINDOW_MS - 1);
    expect(fresh.active).toBe(true);
    expect(fresh.remainingMs).toBe(1);
    const expired = await getReleaseNoticeStatus(storage.db, null, releasedMs + RELEASE_NOTICE_WINDOW_MS);
    expect(expired.active).toBe(false);
    expect(expired.remainingMs).toBe(0);
  });

  test("tracks seen state independently per account", async () => {
    const { storage } = createRealDatabase();
    const release = await getReleaseMetadata(storage.db);
    expect((await getReleaseNoticeStatus(storage.db, "usr_a")).seen).toBe(false);
    await markReleaseNoticeSeen(storage.db, "usr_a", release);
    expect((await getReleaseNoticeStatus(storage.db, "usr_a")).seen).toBe(true);
    expect((await getReleaseNoticeStatus(storage.db, "usr_b")).seen).toBe(false);
    expect((await getReleaseNoticeStatus(storage.db, null)).authenticated).toBe(false);
  });

  test("administrators can hide the release notice and restore it within the window", async () => {
    const { sqlite, storage } = createRealDatabase();
    const release = await getReleaseMetadata(storage.db);
    const releasedMs = Date.parse(release.releasedAt);
    const insideWindow = releasedMs + 1_000;
    sqlite.query("UPDATE instance_settings SET release_notice_enabled = 0 WHERE id = 'instance'").run();
    expect(await isReleaseNoticeEnabled(storage.db)).toBe(false);
    const disabled = await getReleaseNoticeStatus(storage.db, null, insideWindow);
    expect(disabled.active).toBe(false);
    expect(disabled.remainingMs).toBeGreaterThan(0);
    sqlite.query("UPDATE instance_settings SET release_notice_enabled = 1 WHERE id = 'instance'").run();
    expect(await isReleaseNoticeEnabled(storage.db)).toBe(true);
    expect((await getReleaseNoticeStatus(storage.db, null, insideWindow)).active).toBe(true);
    sqlite.query("DELETE FROM instance_settings WHERE id = 'instance'").run();
    expect(await isReleaseNoticeEnabled(storage.db)).toBe(true);
  });
});

describe("release notice routes", () => {
  const createApp = (userId) => {
    const app = new Hono();
    app.onError((error, c) => c.json({ error: { code: error.code, message: error.message } }, error.status ?? 500));
    registerReleaseNoticeRoutes(app, {
      authenticateRequest: async () => userId
        ? { kind: "user", actorType: "user", actorId: userId, username: "owner", displayName: null, scopes: [], workspaceId: "ws", role: "owner", accountType: "user" }
        : null,
    });
    return app;
  };

  test("anonymous reads get device-scoped status and cannot mark seen", async () => {
    const { storage } = createRealDatabase();
    const app = createApp(null);
    const statusResponse = await app.request("/api/v1/release-notice", {}, { storage });
    expect(statusResponse.status).toBe(200);
    expect(await statusResponse.json()).toMatchObject({
      active: true,
      authenticated: false,
      seen: false,
      release: { version: releaseSummary.version },
    });
    const seenResponse = await app.request("/api/v1/release-notice/seen", { method: "POST" }, { storage });
    expect(seenResponse.status).toBe(401);
  });

  test("an authenticated account marks the current release seen once", async () => {
    const { sqlite, storage } = createRealDatabase();
    const app = createApp("usr_owner");
    const before = await (await app.request("/api/v1/release-notice", {}, { storage })).json();
    expect(before).toMatchObject({ authenticated: true, seen: false });
    const marked = await app.request("/api/v1/release-notice/seen", { method: "POST" }, { storage });
    expect(marked.status).toBe(200);
    expect(await marked.json()).toEqual({ ok: true });
    const after = await (await app.request("/api/v1/release-notice", {}, { storage })).json();
    expect(after).toMatchObject({ authenticated: true, seen: true });
    expect(sqlite.query("SELECT user_id, release_key FROM release_notice_views").all()).toEqual([
      { user_id: "usr_owner", release_key: before.release.releaseKey },
    ]);
  });

  test("the public status reports inactive while the administrator disabled the notice", async () => {
    const { sqlite, storage } = createRealDatabase();
    sqlite.query("UPDATE instance_settings SET release_notice_enabled = 0 WHERE id = 'instance'").run();
    const app = createApp(null);
    const response = await app.request("/api/v1/release-notice", {}, { storage });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ active: false, remainingMs: expect.any(Number) });
  });
});
