import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, globSync, readFileSync } from "node:fs";
import { Hono } from "hono";
import { sha256 } from "./hash-utils.ts";
import { registerInstanceAdminRoutes } from "./instance-admin-routes.ts";
import { InstanceAdminSettingsUpdateSchema } from "@edgeever/shared";
import {
  getInstanceSettingsRow,
  getShareLinkedMissingMessage,
  getShareServerConfig,
  mapInstanceSettingsRow,
} from "./instance-settings-service.ts";
import { encryptSecret } from "./secret-encryption.ts";
import { createSelfHostedStorageAdapter } from "./self-hosted-storage-adapter.ts";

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
    return this.db.transaction(() => statements.map((statement) => {
      const result = this.db.query(statement.sql).run(...statement.bindings);
      return { success: true, meta: { changes: result.changes } };
    }))();
  }
}

const AUTH_PASSWORD = "test-password";
const ENCRYPTION_KEY = `edgeever:object-storage:v1:${AUTH_PASSWORD}`;

const createEnvironment = ({ beforeSmtpCompatibility = false, beforeAnnouncement = false } = {}) => {
  const sqlite = new Database(":memory:");
  for (const migration of globSync("migrations/*.sql").sort()) {
    if (beforeSmtpCompatibility && migration.endsWith("0075_smtp_mode_compat.sql")) continue;
    if (beforeAnnouncement && migration.endsWith("0080_instance_announcement.sql")) continue;
    sqlite.exec(readFileSync(migration, "utf8"));
  }
  return {
    sqlite,
    environment: {
      EDGE_EVER_AUTH_PASSWORD: AUTH_PASSWORD,
      storage: { db: new SqliteD1Database(sqlite) },
    },
  };
};

const createTestApp = (role = "owner", overrides = {}) => {
  const app = new Hono();
  registerInstanceAdminRoutes(app, {
    // Delivery is injectable so route tests never perform DNS/SMTP.
    sendRegistrationCodeEmail: overrides.sendRegistrationCodeEmail ?? (async () => {}),
    sendSmtpTestEmail: overrides.sendSmtpTestEmail ?? (async () => {}),
    authenticateRequest: overrides.authenticateRequest ?? (async () => ({
      kind: "user",
      actorType: "user",
      actorId: "usr_owner",
      username: "admin",
      displayName: "Admin",
      scopes: [],
      workspaceId: "ws_owner",
      role,
    })),
  });
  return app;
};

const updateSettings = (sqlite, patch) => {
  const entries = Object.entries(patch);
  sqlite
    .query(`UPDATE instance_settings SET ${entries.map(([column]) => `${column} = ?`).join(", ")} WHERE id = 'instance'`)
    .run(...entries.map(([, value]) => value));
};

const configureSmtp = async (sqlite) => {
  updateSettings(sqlite, {
    smtp_host: "smtp.example.com",
    smtp_port: 587,
    smtp_from_address: "noreply@example.com",
    smtp_password_encrypted: await encryptSecret("smtp-pass", ENCRYPTION_KEY),
  });
};

const jsonRequest = (app, path, body, environment, headers = {}) => app.request(
  path,
  {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  },
  environment,
);

const seedCode = async (sqlite, { email, code, expiresInMs = 60_000, attempts = 0, ip = null, deviceId = null }) => {
  sqlite
    .query(
      `INSERT INTO email_verifications (id, email, code_hash, attempts, expires_at, created_at, ip, device_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      `evc_${email}`,
      email,
      await sha256(`${email}:${code}`),
      attempts,
      new Date(Date.now() + expiresInMs).toISOString(),
      new Date().toISOString(),
      ip,
      deviceId,
    );
};

const createInvite = async (app, environment, payload = {}) => {
  const response = await jsonRequest(app, "/api/v1/admin/registration/invites", payload, environment);
  expect(response.status).toBe(201);
  return (await response.json()).invite;
};

const registerPayload = (overrides = {}) => ({
  username: "newcomer",
  email: "newcomer@example.com",
  password: "password123",
  emailCode: "123456",
  ...overrides,
});

describe("instance announcement migration compatibility", () => {
  test("upgrades existing settings with a hidden empty announcement without touching legacy configuration", () => {
    const { sqlite } = createEnvironment({ beforeAnnouncement: true });
    try {
      updateSettings(sqlite, {
        registration_enabled: 1,
        smtp_host: "smtp.example.com",
        smtp_password_encrypted: "encrypted-secret",
        site_name: "Existing site",
        updated_at: "2026-01-01T00:00:00.000Z",
      });
      const before = sqlite.query("SELECT * FROM instance_settings WHERE id = 'instance'").get();
      const migration = "migrations/0080_instance_announcement.sql";
      if (existsSync(migration)) sqlite.exec(readFileSync(migration, "utf8"));
      // Reprepare after ALTER TABLE; cached SQLite statements retain the old columns.
      const after = sqlite.prepare("SELECT * FROM instance_settings WHERE id = 'instance'").get();
      expect(after).toMatchObject({
        ...before,
        announcement_enabled: 0,
        announcement_title: "",
        announcement_content: "",
        announcement_client_version: null,
        announcement_revision: null,
        announcement_updated_at: null,
      });
    } finally {
      sqlite.close();
    }
  });
});

describe("instance announcements", () => {
  const patchSettings = (app, environment, payload) => app.request("/api/v1/admin/instance-settings", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  }, environment);

  test("returns hidden empty defaults in administrator settings including when the row is absent", async () => {
    const { sqlite, environment } = createEnvironment();
    try {
      const defaults = {
        announcementEnabled: false,
        announcementTitle: "",
        announcementContent: "",
        announcementClientVersion: null,
        announcementRevision: null,
        announcementRefreshToastSeconds: 10,
        releaseNoticeEnabled: true,
      };
      const app = createTestApp();
      const response = await app.request("/api/v1/admin/instance-settings", {}, environment);
      expect(response.status).toBe(200);
      expect((await response.json()).settings).toMatchObject(defaults);
      sqlite.query("DELETE FROM instance_settings WHERE id = 'instance'").run();
      expect(mapInstanceSettingsRow(await getInstanceSettingsRow(environment.storage.db))).toMatchObject(defaults);
    } finally {
      sqlite.close();
    }
  });

  test("returns a non-cacheable null announcement publicly without invoking authentication", async () => {
    const { sqlite, environment } = createEnvironment();
    try {
      const app = createTestApp("member", { authenticateRequest: async () => { throw new Error("Public route authenticated"); } });
      const response = await app.request("/api/v1/public/announcement", {}, environment);
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.json()).toEqual({ announcement: null, refreshToastSeconds: 10 });
      sqlite.query("DELETE FROM instance_settings WHERE id = 'instance'").run();
      const absent = await app.request("/api/v1/public/announcement", {}, environment);
      expect(absent.status).toBe(200);
      expect(absent.headers.get("cache-control")).toBe("no-store");
      expect(await absent.json()).toEqual({ announcement: null, refreshToastSeconds: 10 });
    } finally {
      sqlite.close();
    }
  });

  test.each(["owner", "admin"])("allows %s to publish a trimmed announcement with a server revision and safe public projection", async (role) => {
    const { sqlite, environment } = createEnvironment();
    try {
      updateSettings(sqlite, {
        smtp_host: "private.smtp.example.com",
        smtp_password_encrypted: "private-encrypted-secret",
        feedback_recipient_email: "private-feedback@example.com",
        registration_enabled: 1,
      });
      const app = createTestApp(role);
      const response = await patchSettings(app, environment, {
        announcementEnabled: true,
        announcementTitle: "  Release notice  ",
        announcementContent: "  New client available.\nSave before updating.  ",
        announcementClientVersion: "1.120.0",
        announcementRevision: "untrusted-revision",
      });
      expect(response.status).toBe(200);
      const { settings } = await response.json();
      expect(settings).toMatchObject({
        announcementEnabled: true,
        announcementTitle: "Release notice",
        announcementContent: "New client available.\nSave before updating.",
        announcementClientVersion: "1.120.0",
        registrationEnabled: true,
      });
      expect(settings.announcementRevision).toMatch(/^ann_[0-9a-f]{32}$/);
      expect(settings.announcementRevision).not.toBe("untrusted-revision");
      const stored = sqlite.query(`SELECT announcement_enabled, announcement_title, announcement_content,
        announcement_client_version, announcement_revision, announcement_updated_at FROM instance_settings`).get();
      expect(stored).toEqual({
        announcement_enabled: 1,
        announcement_title: settings.announcementTitle,
        announcement_content: settings.announcementContent,
        announcement_client_version: settings.announcementClientVersion,
        announcement_revision: settings.announcementRevision,
        announcement_updated_at: expect.any(String),
      });
      expect(new Date(stored.announcement_updated_at).toISOString()).toBe(stored.announcement_updated_at);
      const readback = await app.request("/api/v1/admin/instance-settings", {}, environment);
      expect((await readback.json()).settings).toMatchObject(settings);
      const publicApp = createTestApp("member", { authenticateRequest: async () => { throw new Error("Public route authenticated"); } });
      const publicResponse = await publicApp.request("/api/v1/public/announcement", {}, environment);
      expect(publicResponse.status).toBe(200);
      expect(publicResponse.headers.get("cache-control")).toBe("no-store");
      expect(await publicResponse.json()).toEqual({
        announcement: {
          revision: settings.announcementRevision,
          title: settings.announcementTitle,
          content: settings.announcementContent,
          clientVersion: "1.120.0",
          updatedAt: stored.announcement_updated_at,
        },
        refreshToastSeconds: 10,
      });
      expect(sqlite.query("SELECT smtp_host, smtp_password_encrypted FROM instance_settings").get()).toEqual({
        smtp_host: "private.smtp.example.com", smtp_password_encrypted: "private-encrypted-secret",
      });
    } finally {
      sqlite.close();
    }
  });
  test("validates announcement text limits after trimming through the write endpoint", async () => {
    const { sqlite, environment } = createEnvironment();
    try {
      const app = createTestApp();
      const before = sqlite.query("SELECT * FROM instance_settings").get();
      for (const payload of [
        { announcementTitle: "x".repeat(121) },
        { announcementContent: "x".repeat(5001) },
        { announcementTitle: null },
        { announcementContent: null },
        { announcementTitle: 123 },
        { announcementContent: 123 },
        { announcementEnabled: 1 },
        { announcementRefreshToastSeconds: 0 },
        { announcementRefreshToastSeconds: 61 },
        { announcementRefreshToastSeconds: 2.5 },
        { announcementRefreshToastSeconds: "10" },
        { releaseNoticeEnabled: 1 },
      ]) {
        expect(InstanceAdminSettingsUpdateSchema.safeParse(payload).success).toBe(false);
        expect((await patchSettings(app, environment, payload)).status).toBe(400);
        expect(sqlite.query("SELECT * FROM instance_settings").get()).toEqual(before);
      }
      const valid = await patchSettings(app, environment, {
        announcementTitle: `  ${"x".repeat(120)}  `,
        announcementContent: `  ${"x".repeat(5000)}  `,
      });
      expect(valid.status).toBe(200);
      expect((await valid.json()).settings).toMatchObject({
        announcementTitle: "x".repeat(120), announcementContent: "x".repeat(5000), announcementEnabled: false,
      });
    } finally {
      sqlite.close();
    }
  });

  test("persists toast duration and release notice visibility without republishing the announcement", async () => {
    const { sqlite, environment } = createEnvironment();
    try {
      const app = createTestApp();
      const published = await patchSettings(app, environment, {
        announcementEnabled: true,
        announcementContent: "Existing notice",
      });
      const publishedRevision = (await published.json()).settings.announcementRevision;
      const response = await patchSettings(app, environment, {
        announcementRefreshToastSeconds: 4,
        releaseNoticeEnabled: false,
      });
      expect(response.status).toBe(200);
      const { settings } = await response.json();
      expect(settings).toMatchObject({
        announcementRefreshToastSeconds: 4,
        releaseNoticeEnabled: false,
        announcementEnabled: true,
        announcementContent: "Existing notice",
        announcementRevision: publishedRevision,
      });
      expect(sqlite.query(
        "SELECT announcement_refresh_toast_seconds, release_notice_enabled FROM instance_settings WHERE id = 'instance'",
      ).get()).toEqual({ announcement_refresh_toast_seconds: 4, release_notice_enabled: 0 });
      const publicResponse = await app.request("/api/v1/public/announcement", {}, environment);
      const publicBody = await publicResponse.json();
      expect(publicBody.refreshToastSeconds).toBe(4);
      expect(publicBody.announcement.revision).toBe(publishedRevision);
    } finally {
      sqlite.close();
    }
  });

  test("accepts only strict three-part decimal client versions with no numeric range limit", async () => {
    const { sqlite, environment } = createEnvironment();
    try {
      const app = createTestApp();
      const before = sqlite.query("SELECT * FROM instance_settings").get();
      for (const version of ["v1.2.3", "1.2", "1.2.3.4", "1.2.3-beta.1", "1.2.3+build", "01.2.3", "1.02.3", "1.2.03", "-1.2.3", "1e2.2.3", 123, false]) {
        const payload = { announcementClientVersion: version };
        expect(InstanceAdminSettingsUpdateSchema.safeParse(payload).success).toBe(false);
        expect((await patchSettings(app, environment, payload)).status).toBe(400);
        expect(sqlite.query("SELECT * FROM instance_settings").get()).toEqual(before);
      }
      for (const [input, expected] of [["0.0.0", "0.0.0"], ["  1.2.3  ", "1.2.3"], [`${"9".repeat(100)}.2.3`, `${"9".repeat(100)}.2.3`], ["", null], ["   ", null], [null, null]]) {
        expect(InstanceAdminSettingsUpdateSchema.parse({ announcementClientVersion: input })).toEqual({ announcementClientVersion: expected });
        const response = await patchSettings(app, environment, { announcementClientVersion: input });
        expect(response.status).toBe(200);
        expect((await response.json()).settings.announcementClientVersion).toBe(expected);
      }
    } finally {
      sqlite.close();
    }
  });
  test.each(["", "   \n  "])("rejects enabling an empty announcement content %j before any settings write", async (content) => {
    const { sqlite, environment } = createEnvironment();
    try {
      const app = createTestApp();
      const before = sqlite.query("SELECT * FROM instance_settings").get();
      const auditCount = sqlite.query("SELECT COUNT(*) AS count FROM audit_events").get().count;
      for (const payload of [
        { announcementEnabled: true },
        { announcementEnabled: true, announcementContent: content, siteName: "Must not save" },
      ]) {
        const response = await patchSettings(app, environment, payload);
        expect(response.status).toBe(400);
        expect(await response.json()).toMatchObject({ error: { code: "announcement_content_required" } });
        expect(sqlite.query("SELECT * FROM instance_settings").get()).toEqual(before);
        expect(sqlite.query("SELECT COUNT(*) AS count FROM audit_events").get().count).toBe(auditCount);
      }
      const published = await patchSettings(app, environment, { announcementEnabled: true, announcementContent: "Visible notice" });
      expect(published.status).toBe(200);
      const publishedSettings = sqlite.query("SELECT * FROM instance_settings").get();
      const cleared = await patchSettings(app, environment, { announcementContent: content, siteName: "Must not save" });
      expect(cleared.status).toBe(400);
      expect(await cleared.json()).toMatchObject({ error: { code: "announcement_content_required" } });
      expect(sqlite.query("SELECT * FROM instance_settings").get()).toEqual(publishedSettings);
      const hidden = await patchSettings(app, environment, { announcementEnabled: false, announcementContent: content });
      expect(hidden.status).toBe(200);
      expect((await hidden.json()).settings).toMatchObject({
        announcementEnabled: false,
        announcementContent: "Visible notice",
      });
      const preservedAfterHide = sqlite.query("SELECT * FROM instance_settings").get();
      expect(preservedAfterHide.announcement_content).toBe("Visible notice");
      const savedRevision = preservedAfterHide.announcement_revision;
      const unrelated = await patchSettings(app, environment, { siteName: "Saved while hidden" });
      expect(unrelated.status).toBe(200);
      expect((await unrelated.json()).settings.announcementRevision).toBe(savedRevision);
      expect(sqlite.query("SELECT announcement_content FROM instance_settings").get().announcement_content).toBe("Visible notice");
    } finally {
      sqlite.close();
    }
  });
  test("a concurrent announcement change rejects the stale write without changing settings or audit", async () => {
    const { sqlite, environment } = createEnvironment();
    try {
      const app = createTestApp();
      await patchSettings(app, environment, { announcementContent: "Original", announcementEnabled: true });
      const originalBatch = environment.storage.db.batch.bind(environment.storage.db);
      let resume;
      let reached;
      const paused = new Promise((resolve) => { resume = resolve; });
      const atWrite = new Promise((resolve) => { reached = resolve; });
      let first = true;
      environment.storage.db.batch = async (statements) => {
        if (first) { first = false; reached(); await paused; }
        return originalBatch(statements);
      };
      const stale = patchSettings(app, environment, { announcementTitle: "Stale", siteName: "Must not write" });
      await atWrite;
      expect((await patchSettings(app, environment, { announcementContent: "Winning content" })).status).toBe(200);
      const winner = sqlite.query("SELECT * FROM instance_settings").get();
      const auditCount = sqlite.query("SELECT COUNT(*) AS count FROM audit_events").get().count;
      resume();
      const response = await stale;
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ error: { code: "announcement_changed" } });
      expect(sqlite.query("SELECT * FROM instance_settings").get()).toEqual(winner);
      expect(sqlite.query("SELECT COUNT(*) AS count FROM audit_events").get().count).toBe(auditCount);
    } finally { sqlite.close(); }
  });
});

describe("SMTP transport migration compatibility", () => {
  test.each([
    [587, 0],
    [465, 1],
    [null, 0],
  ])("preserves the legacy transport mode for SMTP port %s", (port, secure) => {
    const { sqlite } = createEnvironment({ beforeSmtpCompatibility: true });
    updateSettings(sqlite, {
      smtp_host: "smtp.example.com",
      smtp_port: port,
      smtp_secure: 1,
      smtp_password_encrypted: "encrypted-secret",
    });

    sqlite.exec(readFileSync("migrations/0075_smtp_mode_compat.sql", "utf8"));
    const settings = sqlite.query(
      "SELECT smtp_port, smtp_secure, smtp_host, smtp_password_encrypted FROM instance_settings WHERE id = 'instance'",
    ).get();
    expect(settings).toMatchObject({
      smtp_port: port,
      smtp_secure: secure,
      smtp_host: "smtp.example.com",
      smtp_password_encrypted: "encrypted-secret",
    });
    sqlite.close();
  });
});

describe("share message settings schema", () => {
  test.each(["shareMissingMessage", "shareLinkedMissingMessage"])("validates partial updates for %s", (field) => {
    expect(InstanceAdminSettingsUpdateSchema.parse({ [field]: "  {memoTitle}: {authorName}  " }))
      .toEqual({ [field]: "{memoTitle}: {authorName}" });
    expect(InstanceAdminSettingsUpdateSchema.parse({ [field]: null })).toEqual({ [field]: null });
    expect(InstanceAdminSettingsUpdateSchema.parse({ [field]: "   " })).toEqual({ [field]: "" });
    expect(InstanceAdminSettingsUpdateSchema.safeParse({ [field]: "x".repeat(500) }).success).toBe(true);
    expect(InstanceAdminSettingsUpdateSchema.safeParse({ [field]: "x".repeat(501) }).success).toBe(false);
    expect(InstanceAdminSettingsUpdateSchema.safeParse({ [field]: 123 }).success).toBe(false);
  });
});

describe("linked share message settings", () => {
  const patchSettings = (app, environment, payload) => app.request("/api/v1/admin/instance-settings", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  }, environment);

  test("defaults to null and falls back when the instance row is absent", async () => {
    const { sqlite, environment } = createEnvironment();
    try {
      const response = await createTestApp().request("/api/v1/admin/instance-settings", {}, environment);
      expect(response.status).toBe(200);
      expect((await response.json()).settings.shareLinkedMissingMessage).toBeNull();
      expect(await getShareLinkedMissingMessage(environment.storage.db)).toBeNull();
      sqlite.query("DELETE FROM instance_settings WHERE id = 'instance'").run();
      expect(mapInstanceSettingsRow(await getInstanceSettingsRow(environment.storage.db)).shareLinkedMissingMessage).toBeNull();
      expect(await getShareLinkedMissingMessage(environment.storage.db)).toBeNull();
    } finally {
      sqlite.close();
    }
  });

  test("normalizes stored templates for public callers", async () => {
    const { sqlite, environment } = createEnvironment();
    try {
      updateSettings(sqlite, { share_linked_missing_message: "  {memoTitle}: {authorName}  " });
      expect(await getShareLinkedMissingMessage(environment.storage.db)).toBe("{memoTitle}: {authorName}");
      updateSettings(sqlite, { share_linked_missing_message: "   " });
      expect(await getShareLinkedMissingMessage(environment.storage.db)).toBeNull();
    } finally {
      sqlite.close();
    }
  });

  test.each(["owner", "admin"])("allows %s to save both messages without changing other settings", async (role) => {
    const { sqlite, environment } = createEnvironment();
    try {
      const app = createTestApp(role);
      updateSettings(sqlite, { registration_enabled: 1, contact_email: "contact@example.com", site_name: "Site" });
      const response = await patchSettings(app, environment, {
        shareMissingMessage: "  Original missing message  ",
        shareLinkedMissingMessage: "  《{memoTitle}》: {authorName}  ",
      });
      expect(response.status).toBe(200);
      expect((await response.json()).settings).toMatchObject({
        shareMissingMessage: "Original missing message",
        shareLinkedMissingMessage: "《{memoTitle}》: {authorName}",
        registrationEnabled: true,
        contactEmail: "contact@example.com",
        siteName: "Site",
      });
      expect(await getShareLinkedMissingMessage(environment.storage.db)).toBe("《{memoTitle}》: {authorName}");
      expect(sqlite.query("SELECT share_missing_message, share_linked_missing_message FROM instance_settings").get())
        .toEqual({ share_missing_message: "Original missing message", share_linked_missing_message: "《{memoTitle}》: {authorName}" });

      const partial = await patchSettings(app, environment, { shareMissingMessage: "Updated original" });
      expect(partial.status).toBe(200);
      expect((await partial.json()).settings.shareLinkedMissingMessage).toBe("《{memoTitle}》: {authorName}");
      const linkedOnly = await patchSettings(app, environment, { shareLinkedMissingMessage: "Linked only" });
      expect(linkedOnly.status).toBe(200);
      expect((await linkedOnly.json()).settings.shareMissingMessage).toBe("Updated original");
    } finally {
      sqlite.close();
    }
  });

  test.each([null, "   "])("uses default copy when the template is cleared with %j", async (value) => {
    const { sqlite, environment } = createEnvironment();
    try {
      updateSettings(sqlite, { share_linked_missing_message: "Custom template" });
      const response = await patchSettings(createTestApp(), environment, { shareLinkedMissingMessage: value });
      expect(response.status).toBe(200);
      expect((await response.json()).settings.shareLinkedMissingMessage).toBe(value === null ? null : "");
      expect(await getShareLinkedMissingMessage(environment.storage.db)).toBeNull();
    } finally {
      sqlite.close();
    }
  });

  test("rejects invalid templates without changing the stored value", async () => {
    const { sqlite, environment } = createEnvironment();
    try {
      updateSettings(sqlite, { share_linked_missing_message: "Original template" });
      for (const value of ["x".repeat(501), 123]) {
        const response = await patchSettings(createTestApp(), environment, { shareLinkedMissingMessage: value });
        expect(response.status).toBe(400);
      }
      expect(await getShareLinkedMissingMessage(environment.storage.db)).toBe("Original template");
    } finally {
      sqlite.close();
    }
  });
});

describe("verification email template settings", () => {
  const patchSettings = (app, environment, payload) => app.request("/api/v1/admin/instance-settings", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  }, environment);

  test("persists owner templates, returns them to admins, and permits blank defaults", async () => {
    const { sqlite, environment } = createEnvironment();
    try {
      const app = createTestApp();
      const initial = await app.request("/api/v1/admin/instance-settings", {}, environment);
      expect((await initial.json()).settings).toMatchObject({ verificationEmailSubject: null, verificationEmailText: null });
      const saved = await patchSettings(app, environment, {
        verificationEmailSubject: "Sign in to {siteName}",
        verificationEmailText: "Your code is {code}; valid for {expiresMinutes} minutes at {siteName}.",
      });
      expect(saved.status).toBe(200);
      expect((await saved.json()).settings).toMatchObject({
        verificationEmailSubject: "Sign in to {siteName}",
        verificationEmailText: "Your code is {code}; valid for {expiresMinutes} minutes at {siteName}.",
      });
      expect(sqlite.query("SELECT verification_email_subject, verification_email_text FROM instance_settings").get()).toEqual({
        verification_email_subject: "Sign in to {siteName}",
        verification_email_text: "Your code is {code}; valid for {expiresMinutes} minutes at {siteName}.",
      });
      const cleared = await patchSettings(app, environment, { verificationEmailSubject: "  ", verificationEmailText: null });
      expect((await cleared.json()).settings).toMatchObject({ verificationEmailSubject: "", verificationEmailText: null });
    } finally {
      sqlite.close();
    }
  });

  test("validates template lengths, subject safety and required body code placeholder", () => {
    for (const invalid of [
      { verificationEmailSubject: `Custom subject\r\nBcc: victim@example.com` },
      { verificationEmailSubject: "Code {code}" },
      { verificationEmailSubject: "x".repeat(201) },
      { verificationEmailText: "No code here" },
      { verificationEmailText: `{code}${"x".repeat(10000)}` },
    ]) {
      expect(InstanceAdminSettingsUpdateSchema.safeParse(invalid).success).toBe(false);
    }
    expect(InstanceAdminSettingsUpdateSchema.safeParse({ verificationEmailText: "  " }).success).toBe(true);
    expect(InstanceAdminSettingsUpdateSchema.safeParse({ verificationEmailText: "Use {code}" }).success).toBe(true);
  });

  test("allows admins to read but only the owner to edit the templates", async () => {
    const { sqlite, environment } = createEnvironment();
    try {
      const admin = createTestApp("admin");
      const read = await admin.request("/api/v1/admin/instance-settings", {}, environment);
      expect(read.status).toBe(200);
      const edit = await patchSettings(admin, environment, { verificationEmailText: "{code}" });
      expect(edit.status).toBe(403);
    } finally {
      sqlite.close();
    }
  });
});

describe("SMTP test send endpoint", () => {
  test("requires a saved configuration, rejects mailbox ports, and accepts a delivery", async () => {
    const { sqlite, environment } = createEnvironment();
    try {
      let sends = 0;
      const sentConfigs = [];
      const app = createTestApp("owner", { sendSmtpTestEmail: async (config) => { sends++; sentConfigs.push(config); } });
      const unconfigured = await jsonRequest(app, "/api/v1/admin/smtp/test", { to: "smtp-test-unconfigured@example.com" }, environment);
      expect(unconfigured.status).toBe(400);
      expect(sends).toBe(0);
      await configureSmtp(sqlite);
      updateSettings(sqlite, {
        site_name: "Relay QA",
        verification_email_subject: "Test {siteName}",
        verification_email_text: "Use {code} in {siteName}.",
      });
      updateSettings(sqlite, { smtp_port: 993 });
      const mailboxPort = await jsonRequest(app, "/api/v1/admin/smtp/test", { to: "smtp-test-imap@example.com" }, environment);
      expect(mailboxPort.status).toBe(400);
      expect((await mailboxPort.json()).error.code).toBe("smtp_port_not_supported");
      expect(sends).toBe(0);
      updateSettings(sqlite, { smtp_port: 465, smtp_secure: 1 });
      const accepted = await jsonRequest(app, "/api/v1/admin/smtp/test", { to: "smtp-test-accepted@example.com" }, environment);
      expect(accepted.status).toBe(200);
      expect(await accepted.json()).toEqual({ ok: true, accepted: true });
      expect(sends).toBe(1);
      expect(sentConfigs[0]).toMatchObject({
        verificationEmailSubject: "Test {siteName}",
        verificationEmailText: "Use {code} in {siteName}.",
        siteName: "Relay QA",
      });
    } finally {
      sqlite.close();
    }
  });

  test("is owner-only, sanitized on failure, and rate-limited", async () => {
    const { sqlite, environment } = createEnvironment();
    try {
      await configureSmtp(sqlite);
      const admin = createTestApp("admin");
      expect((await jsonRequest(admin, "/api/v1/admin/smtp/test", { to: "smtp-test-admin@example.com" }, environment)).status).toBe(403);

      const failure = createTestApp("owner", { sendSmtpTestEmail: async () => { throw new Error("private-password raw server line"); } });
      const failed = await jsonRequest(failure, "/api/v1/admin/smtp/test", { to: "smtp-test-failure@example.com" }, environment);
      expect(failed.status).toBe(502);
      const failureBody = await failed.text();
      expect(failureBody).not.toContain("private-password");
      expect(failureBody).not.toContain("raw server line");
      const sends = [];
      const app = createTestApp("owner", { sendSmtpTestEmail: async (_config, to) => { sends.push(to); } });
      for (let index = 0; index < 3; index++) {
        expect((await jsonRequest(app, "/api/v1/admin/smtp/test", { to: "smtp-test-limited@example.com" }, environment)).status).toBe(200);
      }
      const limited = await jsonRequest(app, "/api/v1/admin/smtp/test", { to: "smtp-test-limited@example.com" }, environment);
      expect(limited.status).toBe(429);
      expect(sends).toHaveLength(3);
    } finally {
      sqlite.close();
    }
  });
});

describe("feedback email settings", () => {
  const patchSettings = (app, environment, payload) => app.request("/api/v1/admin/instance-settings", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  }, environment);

  test("starts disabled and allows a public contact without SMTP", async () => {
    const { sqlite, environment } = createEnvironment();
    try {
      const app = createTestApp();
      const initial = await app.request("/api/v1/admin/instance-settings", {}, environment);
      expect((await initial.json()).settings).toMatchObject({
        feedbackEnabled: false, feedbackRecipientEmail: null, contactEmail: null,
      });
      const response = await patchSettings(app, environment, { contactEmail: "  CONTACT@EXAMPLE.COM  " });
      expect(response.status).toBe(200);
      expect((await response.json()).settings).toMatchObject({ feedbackEnabled: false, contactEmail: "contact@example.com" });
    } finally {
      sqlite.close();
    }
  });

  test("requires valid effective delivery settings when enabling feedback", async () => {
    const { sqlite, environment } = createEnvironment();
    try {
      const response = await patchSettings(createTestApp(), environment, {
        feedbackEnabled: true, feedbackRecipientEmail: "feedback@example.com",
      });
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: { code: "feedback_not_configured" } });
      expect(sqlite.query("SELECT feedback_enabled FROM instance_settings").get().feedback_enabled).toBe(0);
    } finally {
      sqlite.close();
    }
  });

  test("saves the recipient separately and validates later SMTP changes", async () => {
    const { sqlite, environment } = createEnvironment();
    try {
      const app = createTestApp();
      await configureSmtp(sqlite);
      const enabled = await patchSettings(app, environment, {
        feedbackEnabled: true, feedbackRecipientEmail: "FEEDBACK@EXAMPLE.COM", contactEmail: "contact@example.com",
      });
      expect(enabled.status).toBe(200);
      const settings = (await enabled.json()).settings;
      expect(settings).toMatchObject({
        feedbackEnabled: true, feedbackRecipientEmail: "feedback@example.com", contactEmail: "contact@example.com",
      });
      expect(settings).not.toHaveProperty("smtpPassword");
      const invalidated = await patchSettings(app, environment, { smtpHost: null });
      expect(invalidated.status).toBe(400);
      expect(sqlite.query("SELECT smtp_host FROM instance_settings").get().smtp_host).toBe("smtp.example.com");
      const disabled = await patchSettings(app, environment, { feedbackEnabled: false, feedbackRecipientEmail: null, smtpHost: null });
      expect(disabled.status).toBe(200);
      expect((await disabled.json()).settings).toMatchObject({ feedbackEnabled: false, contactEmail: "contact@example.com" });
    } finally {
      sqlite.close();
    }
  });

  test("requires credentials when SMTP authentication is configured", async () => {
    const { sqlite, environment } = createEnvironment();
    try {
      const response = await patchSettings(createTestApp(), environment, {
        feedbackEnabled: true, feedbackRecipientEmail: "feedback@example.com",
        smtpHost: "smtp.example.com", smtpFromAddress: "sender@example.com", smtpUsername: "sender", smtpPassword: null,
      });
      expect(response.status).toBe(400);
    } finally {
      sqlite.close();
    }
  });

  test("rejects malformed emails before saving", async () => {
    const { sqlite, environment } = createEnvironment();
    try {
      for (const field of ["feedbackRecipientEmail", "contactEmail"]) {
        expect((await patchSettings(createTestApp(), environment, { [field]: "not-an-email" })).status).toBe(400);
      }
    } finally {
      sqlite.close();
    }
  });

  test("only the site owner can change feedback delivery or contact details", async () => {
    const { sqlite, environment } = createEnvironment();
    try {
      for (const payload of [{ contactEmail: "contact@example.com" }, { feedbackEnabled: true }, { feedbackRecipientEmail: "feedback@example.com" }]) {
        expect((await patchSettings(createTestApp("admin"), environment, payload)).status).toBe(403);
      }
    } finally {
      sqlite.close();
    }
  });
});

describe("public registration configuration", () => {
  test("reports the invite requirement configured by the administrator", async () => {
    const { sqlite, environment } = createEnvironment();
    const app = createTestApp();
    updateSettings(sqlite, {
      registration_enabled: 1,
      registration_code_required: 1,
      registration_invite_required: 1,
    });

    const response = await app.request("/api/v1/public/registration", {}, environment);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      registration: { enabled: true, codeRequired: true, inviteRequired: true },
    });
    sqlite.close();
  });

  test("closes registration entirely when the administrator disabled it", async () => {
    const { sqlite, environment } = createEnvironment();
    const app = createTestApp();

    const response = await jsonRequest(app, "/api/v1/public/registration/register", registerPayload(), environment);

    expect(response.status).toBe(403);
    sqlite.close();
  });
});

describe("registration invite codes", () => {
  test("rejects a registration without an invite code when one is required", async () => {
    const { sqlite, environment } = createEnvironment();
    const app = createTestApp();
    updateSettings(sqlite, { registration_enabled: 1, registration_invite_required: 1 });

    const response = await jsonRequest(app, "/api/v1/public/registration/register", registerPayload(), environment);

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: { code: "invite_required" } });
    sqlite.close();
  });

  test("rejects an unknown invite code", async () => {
    const { sqlite, environment } = createEnvironment();
    const app = createTestApp();
    updateSettings(sqlite, { registration_enabled: 1, registration_invite_required: 1 });

    const response = await jsonRequest(
      app,
      "/api/v1/public/registration/register",
      registerPayload({ inviteCode: "EE-AAAA-BBBB-CCCC" }),
      environment,
    );

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: { code: "invite_invalid" } });
    sqlite.close();
  });

  test("consumes one use per registration and rejects a used-up invite", async () => {
    const { sqlite, environment } = createEnvironment();
    const app = createTestApp();
    updateSettings(sqlite, { registration_enabled: 1, registration_invite_required: 1 });
    const invite = await createInvite(app, environment, { maxUses: 1, note: "single use" });

    const accepted = await jsonRequest(
      app,
      "/api/v1/public/registration/register",
      registerPayload({ inviteCode: invite.code }),
      environment,
    );
    expect(accepted.status).toBe(201);
    expect(sqlite.query("SELECT use_count FROM registration_invites WHERE id = ?").get(invite.id).use_count).toBe(1);

    const reused = await jsonRequest(
      app,
      "/api/v1/public/registration/register",
      registerPayload({ username: "second", email: "second@example.com", inviteCode: invite.code }),
      environment,
    );
    expect(reused.status).toBe(403);
    expect(await reused.json()).toMatchObject({ error: { code: "invite_invalid" } });
    sqlite.close();
  });

  test("lets an invite with remaining uses register another member", async () => {
    const { sqlite, environment } = createEnvironment();
    const app = createTestApp();
    updateSettings(sqlite, { registration_enabled: 1, registration_invite_required: 1 });
    const invite = await createInvite(app, environment, { maxUses: 2 });

    for (const [username, email] of [["first", "first@example.com"], ["second", "second@example.com"]]) {
      const response = await jsonRequest(
        app,
        "/api/v1/public/registration/register",
        registerPayload({ username, email, inviteCode: invite.code }),
        environment,
      );
      expect(response.status).toBe(201);
    }
    expect(sqlite.query("SELECT use_count FROM registration_invites WHERE id = ?").get(invite.id).use_count).toBe(2);

    const exhausted = await jsonRequest(
      app,
      "/api/v1/public/registration/register",
      registerPayload({ username: "third", email: "third@example.com", inviteCode: invite.code }),
      environment,
    );
    expect(exhausted.status).toBe(403);
    sqlite.close();
  });

  test("rejects a revoked invite", async () => {
    const { sqlite, environment } = createEnvironment();
    const app = createTestApp();
    updateSettings(sqlite, { registration_enabled: 1, registration_invite_required: 1 });
    const invite = await createInvite(app, environment, { maxUses: 5 });

    const revokeResponse = await jsonRequest(
      app,
      `/api/v1/admin/registration/invites/${invite.id}/revoke`,
      {},
      environment,
    );
    expect(revokeResponse.status).toBe(200);

    const rejected = await jsonRequest(
      app,
      "/api/v1/public/registration/register",
      registerPayload({ inviteCode: invite.code }),
      environment,
    );
    expect(rejected.status).toBe(403);
    expect(await rejected.json()).toMatchObject({ error: { code: "invite_invalid" } });
    sqlite.close();
  });

  test("rejects an expired invite", async () => {
    const { sqlite, environment } = createEnvironment();
    const app = createTestApp();
    updateSettings(sqlite, { registration_enabled: 1, registration_invite_required: 1 });
    const invite = await createInvite(app, environment, { maxUses: 1 });
    sqlite
      .query("UPDATE registration_invites SET expires_at = ? WHERE id = ?")
      .run(new Date(Date.now() - 1000).toISOString(), invite.id);

    const response = await jsonRequest(
      app,
      "/api/v1/public/registration/register",
      registerPayload({ inviteCode: invite.code }),
      environment,
    );

    expect(response.status).toBe(403);
    sqlite.close();
  });

  test("lists invites with the code itself so it stays copyable", async () => {
    const { sqlite, environment } = createEnvironment();
    const app = createTestApp();
    const invite = await createInvite(app, environment, { maxUses: 3, note: "for Alex" });

    const response = await app.request("/api/v1/admin/registration/invites", {}, environment);
    expect(response.status).toBe(200);
    const body = await response.json();

    expect(body.invites).toHaveLength(1);
    expect(body.invites[0]).toMatchObject({
      id: invite.id,
      code: invite.code,
      note: "for Alex",
      maxUses: 3,
      useCount: 0,
      source: "admin",
      owner: null,
      usedBy: null,
      usedAt: null,
    });
    sqlite.close();
  });

  test("keeps a legacy invite readable as a hint when its code can no longer be decrypted", async () => {
    const { sqlite, environment } = createEnvironment();
    const app = createTestApp();
    sqlite
      .query(
        `INSERT INTO registration_invites (id, code_hash, code_hint, max_uses, use_count, created_at)
         VALUES ('inv_legacy', ?, 'EE-OLD…1234', 1, 0, ?)`,
      )
      .run(await sha256("invite:EE-OLD-CODE-1234"), new Date().toISOString());

    const body = await (await app.request("/api/v1/admin/registration/invites", {}, environment)).json();
    expect(body.invites[0]).toMatchObject({ id: "inv_legacy", code: null, codeHint: "EE-OLD…1234" });
    sqlite.close();
  });

  test("restores a revoked invite from the revoked list", async () => {
    const { sqlite, environment } = createEnvironment();
    const app = createTestApp();
    const invite = await createInvite(app, environment);

    await app.request(`/api/v1/admin/registration/invites/${invite.id}/revoke`, { method: "POST" }, environment);
    const revoked = await (await app.request("/api/v1/admin/registration/invites", {}, environment)).json();
    expect(revoked.invites[0].revokedAt).not.toBeNull();

    const restored = await app.request(
      `/api/v1/admin/registration/invites/${invite.id}/restore`,
      { method: "POST" },
      environment,
    );
    expect(restored.status).toBe(200);
    const afterRestore = await (await app.request("/api/v1/admin/registration/invites", {}, environment)).json();
    expect(afterRestore.invites[0].revokedAt).toBeNull();
    expect(afterRestore.invites[0].code).toBe(invite.code);
    sqlite.close();
  });

  test("deletes selected invites from either list", async () => {
    const { sqlite, environment } = createEnvironment();
    const app = createTestApp();
    const keep = await createInvite(app, environment, { note: "keep" });
    const active = await createInvite(app, environment, { note: "active" });
    const revoked = await createInvite(app, environment, { note: "revoked" });
    await app.request(`/api/v1/admin/registration/invites/${revoked.id}/revoke`, { method: "POST" }, environment);

    const response = await jsonRequest(
      app,
      "/api/v1/admin/registration/invites/delete",
      { ids: [active.id, revoked.id] },
      environment,
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, deleted: 2 });

    const remaining = await (await app.request("/api/v1/admin/registration/invites", {}, environment)).json();
    expect(remaining.invites.map((invite) => invite.id)).toEqual([keep.id]);
    sqlite.close();
  });

  test("rejects an empty selection for deletion", async () => {
    const { sqlite, environment } = createEnvironment();
    const app = createTestApp();
    const response = await jsonRequest(
      app,
      "/api/v1/admin/registration/invites/delete",
      { ids: [] },
      environment,
    );
    expect(response.status).toBe(400);
    sqlite.close();
  });

  test("records which member an invite brought in", async () => {
    const { sqlite, environment } = createEnvironment();
    const app = createTestApp();
    updateSettings(sqlite, { registration_enabled: 1, registration_invite_required: 1 });
    const invite = await createInvite(app, environment, { maxUses: 1 });

    const accepted = await jsonRequest(
      app,
      "/api/v1/public/registration/register",
      registerPayload({ inviteCode: invite.code }),
      environment,
    );
    expect(accepted.status).toBe(201);

    const body = await (await app.request("/api/v1/admin/registration/invites", {}, environment)).json();
    expect(body.invites[0].usedAt).not.toBeNull();
    expect(body.invites[0].usedBy).toMatchObject({ username: "newcomer" });
    sqlite.close();
  });

  test("keeps invite management owner-only", async () => {
    const { sqlite, environment } = createEnvironment();
    const memberApp = createTestApp("member");

    const list = await memberApp.request("/api/v1/admin/registration/invites", {}, environment);
    const create = await jsonRequest(memberApp, "/api/v1/admin/registration/invites", {}, environment);

    expect(list.status).toBe(403);
    expect(create.status).toBe(403);
    sqlite.close();
  });
});

describe("member invite codes", () => {
  test("refuses to mint a member code while invite codes are disabled", async () => {
    const { sqlite, environment } = createEnvironment();
    const app = createTestApp("member");
    const adminApp = createTestApp();
    updateSettings(sqlite, { registration_enabled: 1, registration_invite_required: 0 });

    const empty = await (await app.request("/api/v1/me/invite-code", {}, environment)).json();
    expect(empty).toMatchObject({ invite: null, canCreate: false, inviteRequired: false });

    const created = await app.request("/api/v1/me/invite-code", { method: "POST" }, environment);
    expect(created.status).toBe(409);
    expect(await created.json()).toMatchObject({ error: { code: "invite_not_required" } });

    const listed = await (await adminApp.request("/api/v1/admin/registration/invites", {}, environment)).json();
    expect(listed.invites).toHaveLength(0);
    sqlite.close();
  });

  test("hands every member one code that stays copyable", async () => {
    const { sqlite, environment } = createEnvironment();
    const app = createTestApp("member");
    updateSettings(sqlite, { registration_enabled: 1, registration_invite_required: 1 });

    const empty = await (await app.request("/api/v1/me/invite-code", {}, environment)).json();
    expect(empty).toMatchObject({ invite: null, canCreate: true, inviteRequired: true });

    const created = await app.request("/api/v1/me/invite-code", { method: "POST" }, environment);
    expect(created.status).toBe(201);
    const createdBody = await created.json();
    expect(createdBody.invite).toMatchObject({ source: "user", maxUses: 1, useCount: 0, expiresAt: null });
    expect(createdBody.invite.code).toMatch(/^EE-/);

    // Asking again returns the same code instead of minting a second one.
    const again = await app.request("/api/v1/me/invite-code", { method: "POST" }, environment);
    expect(again.status).toBe(200);
    expect((await again.json()).invite.code).toBe(createdBody.invite.code);

    const listed = await (await app.request("/api/v1/me/invite-code", {}, environment)).json();
    expect(listed.invite.code).toBe(createdBody.invite.code);
    expect(listed.canCreate).toBe(false);
    sqlite.close();
  });

  test("locks a member code after its single use", async () => {
    const { sqlite, environment } = createEnvironment();
    const memberApp = createTestApp("member");
    updateSettings(sqlite, { registration_enabled: 1, registration_invite_required: 1 });
    const created = await (await memberApp.request("/api/v1/me/invite-code", { method: "POST" }, environment)).json();

    const registered = await jsonRequest(
      memberApp,
      "/api/v1/public/registration/register",
      registerPayload({ inviteCode: created.invite.code }),
      environment,
    );
    expect(registered.status).toBe(201);

    const retry = await memberApp.request("/api/v1/me/invite-code", { method: "POST" }, environment);
    expect(retry.status).toBe(409);
    expect(await retry.json()).toMatchObject({ error: { code: "invite_already_used" } });

    const listed = await (await memberApp.request("/api/v1/me/invite-code", {}, environment)).json();
    expect(listed.invite).toMatchObject({ useCount: 1, maxUses: 1 });
    sqlite.close();
  });

  test("lets the administrator recover a consumed member code by deleting it", async () => {
    const { sqlite, environment } = createEnvironment();
    const memberApp = createTestApp("member");
    const adminApp = createTestApp();
    updateSettings(sqlite, { registration_enabled: 1, registration_invite_required: 1 });
    const created = await (await memberApp.request("/api/v1/me/invite-code", { method: "POST" }, environment)).json();
    await jsonRequest(
      memberApp,
      "/api/v1/public/registration/register",
      registerPayload({ inviteCode: created.invite.code }),
      environment,
    );

    const listed = await (await adminApp.request("/api/v1/admin/registration/invites", {}, environment)).json();
    expect(listed.invites[0]).toMatchObject({ id: created.invite.id, source: "user" });

    await jsonRequest(adminApp, "/api/v1/admin/registration/invites/delete", { ids: [created.invite.id] }, environment);
    const regenerated = await memberApp.request("/api/v1/me/invite-code", { method: "POST" }, environment);
    expect(regenerated.status).toBe(201);
    expect((await regenerated.json()).invite.code).not.toBe(created.invite.code);
    sqlite.close();
  });

  test("refuses to hand back a revoked member code", async () => {
    const { sqlite, environment } = createEnvironment();
    const memberApp = createTestApp("member");
    const adminApp = createTestApp();
    updateSettings(sqlite, { registration_enabled: 1, registration_invite_required: 1 });
    const created = await (await memberApp.request("/api/v1/me/invite-code", { method: "POST" }, environment)).json();
    await adminApp.request(`/api/v1/admin/registration/invites/${created.invite.id}/revoke`, { method: "POST" }, environment);

    const retry = await memberApp.request("/api/v1/me/invite-code", { method: "POST" }, environment);
    expect(retry.status).toBe(409);
    expect(await retry.json()).toMatchObject({ error: { code: "invite_already_used" } });
    sqlite.close();
  });
});

describe("registration email policy", () => {
  test("refuses a blocked domain before any email is delivered", async () => {
    const { sqlite, environment } = createEnvironment();
    const app = createTestApp();
    updateSettings(sqlite, { registration_enabled: 1, registration_code_required: 1, email_blocklist: "gmail.com" });

    const response = await jsonRequest(app, "/api/v1/public/registration/code", { email: "someone@gmail.com" }, environment);

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: { code: "email_domain_blocked" } });
    expect(sqlite.query("SELECT COUNT(*) AS count FROM email_verifications").get().count).toBe(0);
    sqlite.close();
  });

  test("refuses an email outside the allowlist", async () => {
    const { sqlite, environment } = createEnvironment();
    const app = createTestApp();
    updateSettings(sqlite, {
      registration_enabled: 1,
      registration_code_required: 1,
      email_allowlist_enabled: 1,
      email_allowlist: "qq.com",
    });

    const response = await jsonRequest(app, "/api/v1/public/registration/code", { email: "someone@gmail.com" }, environment);

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: { code: "email_domain_not_allowed" } });
    sqlite.close();
  });

  test("lets an allowlisted domain reach email delivery", async () => {
    const { sqlite, environment } = createEnvironment();
    const app = createTestApp();
    updateSettings(sqlite, {
      registration_enabled: 1,
      registration_code_required: 1,
      email_allowlist_enabled: 1,
      email_allowlist: "qq.com",
    });
    await configureSmtp(sqlite);

    const response = await jsonRequest(app, "/api/v1/public/registration/code", { email: "someone@qq.com" }, environment);

    expect(response.status).not.toBe(403);
    expect(sqlite.query("SELECT COUNT(*) AS count FROM email_verifications").get().count).toBe(1);
    sqlite.close();
  });

  test("blocks a disallowed domain at registration time as well", async () => {
    const { sqlite, environment } = createEnvironment();
    const app = createTestApp();
    updateSettings(sqlite, { registration_enabled: 1, registration_code_required: 1, email_blocklist: "gmail.com" });
    await seedCode(sqlite, { email: "someone@gmail.com", code: "777777" });

    const response = await jsonRequest(
      app,
      "/api/v1/public/registration/register",
      registerPayload({ email: "someone@gmail.com", emailCode: "777777" }),
      environment,
    );

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: { code: "email_domain_blocked" } });
    expect(sqlite.query("SELECT COUNT(*) AS count FROM users").get().count).toBe(0);
    sqlite.close();
  });

  test("normalizes the saved allowlist and blocklist entries", async () => {
    const { sqlite, environment } = createEnvironment();
    const app = createTestApp();

    const response = await app.request(
      "/api/v1/admin/instance-settings",
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ emailAllowlist: " QQ.com \n@GMAIL.com, qq.com ", emailBlocklist: " spam.example " }),
      },
      environment,
    );

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.settings.emailAllowlist).toBe("qq.com\ngmail.com");
    expect(body.settings.emailBlocklist).toBe("spam.example");
    sqlite.close();
  });
});

describe("site branding", () => {
  const ICON_DATA_URL = "data:image/png;base64,iVBORw0KGgo=";

  test("stores the browser name, description and icon and exposes them publicly", async () => {
    const { sqlite, environment } = createEnvironment();
    const app = createTestApp();

    const patchResponse = await app.request(
      "/api/v1/admin/instance-settings",
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          siteName: " 我的笔记 ",
          siteDescription: "团队知识库",
          siteIcon: ICON_DATA_URL,
        }),
      },
      environment,
    );

    expect(patchResponse.status).toBe(200);
    const patched = await patchResponse.json();
    expect(patched.settings.siteName).toBe("我的笔记");
    expect(patched.settings.siteDescription).toBe("团队知识库");
    expect(patched.settings.siteIcon).toBe(ICON_DATA_URL);
    expect(typeof patched.settings.siteIconUpdatedAt).toBe("string");

    const publicResponse = await app.request("/api/v1/public/site", undefined, environment);
    expect(publicResponse.status).toBe(200);
    const publicBody = await publicResponse.json();
    expect(publicBody.site.name).toBe("我的笔记");
    expect(publicBody.site.description).toBe("团队知识库");
    expect(publicBody.site.iconUpdatedAt).toBe(patched.settings.siteIconUpdatedAt);

    const iconResponse = await app.request("/api/v1/public/site/icon", undefined, environment);
    expect(iconResponse.status).toBe(200);
    expect(iconResponse.headers.get("content-type")).toBe("image/png");
    expect(new Uint8Array(await iconResponse.arrayBuffer())).toEqual(
      new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    );
    sqlite.close();
  });

  test("clearing the icon removes it from the public endpoints", async () => {
    const { sqlite, environment } = createEnvironment();
    const app = createTestApp();
    updateSettings(sqlite, { site_icon: ICON_DATA_URL, site_icon_updated_at: new Date().toISOString() });

    const patchResponse = await app.request(
      "/api/v1/admin/instance-settings",
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ siteIcon: null }),
      },
      environment,
    );

    expect(patchResponse.status).toBe(200);
    const patched = await patchResponse.json();
    expect(patched.settings.siteIcon).toBeNull();
    expect(patched.settings.siteIconUpdatedAt).toBeNull();

    const publicResponse = await app.request("/api/v1/public/site", undefined, environment);
    expect((await publicResponse.json()).site.iconUpdatedAt).toBeNull();

    const iconResponse = await app.request("/api/v1/public/site/icon", undefined, environment);
    expect(iconResponse.status).toBe(404);
    sqlite.close();
  });

  test("rejects an icon that is not a supported image data URL", async () => {
    const { sqlite, environment } = createEnvironment();
    const app = createTestApp();

    const response = await app.request(
      "/api/v1/admin/instance-settings",
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ siteIcon: "data:text/html;base64,PHNjcmlwdD4=" }),
      },
      environment,
    );

    expect(response.status).toBe(400);
    sqlite.close();
  });

  test("reports the built-in branding when nothing is configured", async () => {
    const { sqlite, environment } = createEnvironment();
    const app = createTestApp();

    const response = await app.request("/api/v1/public/site", undefined, environment);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ site: { name: null, description: null, iconUpdatedAt: null } });
    sqlite.close();
  });
});

describe("administrator role boundaries", () => {
  test("lets an administrator save site branding", async () => {
    const { sqlite, environment } = createEnvironment();
    const app = createTestApp("admin");

    const response = await app.request(
      "/api/v1/admin/instance-settings",
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ siteName: "团队站" }),
      },
      environment,
    );

    expect(response.status).toBe(200);
    expect((await response.json()).settings.siteName).toBe("团队站");
    sqlite.close();
  });

  test("keeps registration and email settings owner-only", async () => {
    const { sqlite, environment } = createEnvironment();
    const app = createTestApp("admin");

    const registrationAttempt = await app.request(
      "/api/v1/admin/instance-settings",
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ registrationEnabled: false }),
      },
      environment,
    );
    expect(registrationAttempt.status).toBe(403);

    const smtpAttempt = await app.request(
      "/api/v1/admin/instance-settings",
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ smtpHost: "smtp.example.com" }),
      },
      environment,
    );
    expect(smtpAttempt.status).toBe(403);
    sqlite.close();
  });

  test("lets an administrator manage invite codes", async () => {
    const { sqlite, environment } = createEnvironment();
    const app = createTestApp("admin");

    const create = await jsonRequest(app, "/api/v1/admin/registration/invites", { maxUses: 1 }, environment);
    expect(create.status).toBe(201);

    const list = await app.request("/api/v1/admin/registration/invites", {}, environment);
    expect(list.status).toBe(200);
    sqlite.close();
  });

  test("still refuses regular members", async () => {
    const { sqlite, environment } = createEnvironment();
    const app = createTestApp("member");

    const settings = await app.request("/api/v1/admin/instance-settings", {}, environment);
    expect(settings.status).toBe(403);

    const invites = await app.request("/api/v1/admin/registration/invites", {}, environment);
    expect(invites.status).toBe(403);
    sqlite.close();
  });
});

describe("email verification code policy", () => {
  test("cleans a failed delivery challenge so retry is immediate and only the new code works", async () => {
    const { sqlite, environment } = createEnvironment();
    try {
      updateSettings(sqlite, { registration_enabled: 1, registration_code_required: 1, code_resend_cooldown_seconds: 120 });
      await configureSmtp(sqlite);
      const codes = [];
      const app = createTestApp("owner", {
        sendRegistrationCodeEmail: async (_smtp, _email, code) => {
          codes.push(code);
          if (codes.length === 1) throw new Error("ambiguous delivery failure");
        },
      });
      const first = await jsonRequest(app, "/api/v1/public/registration/code", { email: "retry-code@example.com" }, environment);
      expect(first.status).toBe(502);
      expect(sqlite.query("SELECT COUNT(*) AS count FROM email_verifications WHERE email = ?").get("retry-code@example.com").count).toBe(0);

      const retry = await jsonRequest(app, "/api/v1/public/registration/code", { email: "retry-code@example.com" }, environment);
      expect(retry.status).toBe(200);
      expect(codes).toHaveLength(2);
      expect(codes[0]).not.toBe(codes[1]);
      expect(sqlite.query("SELECT id, code_hash FROM email_verifications WHERE email = ?").all("retry-code@example.com")).toHaveLength(1);

      const oldCodeRegistration = await jsonRequest(app, "/api/v1/public/registration/register", registerPayload({
        username: "oldcodeuser", email: "retry-code@example.com", emailCode: codes[0],
      }), environment);
      expect(oldCodeRegistration.status).toBe(400);
      const validRegistration = await jsonRequest(app, "/api/v1/public/registration/register", registerPayload({
        username: "newcodeuser", email: "retry-code@example.com", emailCode: codes[1],
      }), environment);
      expect(validRegistration.status).toBe(201);
    } finally {
      sqlite.close();
    }
  });

  test("stores the configured lifetime and reports the resend cooldown", async () => {
    const { sqlite, environment } = createEnvironment();
    const app = createTestApp();
    updateSettings(sqlite, { registration_enabled: 1, registration_code_required: 1, code_ttl_seconds: 120 });
    await configureSmtp(sqlite);

    const startedAt = Date.now();
    await jsonRequest(app, "/api/v1/public/registration/code", { email: "code@example.com" }, environment);

    const row = sqlite.query("SELECT expires_at FROM email_verifications WHERE email = ?").get("code@example.com");
    const lifetimeSeconds = (Date.parse(row.expires_at) - startedAt) / 1000;
    expect(lifetimeSeconds).toBeGreaterThan(110);
    expect(lifetimeSeconds).toBeLessThanOrEqual(121);
    sqlite.close();
  });

  test("defaults the code lifetime to sixty seconds", async () => {
    const { sqlite, environment } = createEnvironment();
    const app = createTestApp();
    updateSettings(sqlite, { registration_enabled: 1, registration_code_required: 1 });
    await configureSmtp(sqlite);

    const startedAt = Date.now();
    await jsonRequest(app, "/api/v1/public/registration/code", { email: "default@example.com" }, environment);

    const row = sqlite.query("SELECT expires_at FROM email_verifications WHERE email = ?").get("default@example.com");
    const lifetimeSeconds = (Date.parse(row.expires_at) - startedAt) / 1000;
    expect(lifetimeSeconds).toBeGreaterThan(50);
    expect(lifetimeSeconds).toBeLessThanOrEqual(61);
    sqlite.close();
  });

  test("blocks a resend inside the configured cooldown", async () => {
    const { sqlite, environment } = createEnvironment();
    const app = createTestApp();
    updateSettings(sqlite, { registration_enabled: 1, registration_code_required: 1, code_resend_cooldown_seconds: 120 });
    await configureSmtp(sqlite);
    await seedCode(sqlite, { email: "cooldown@example.com", code: "111111" });

    const response = await jsonRequest(app, "/api/v1/public/registration/code", { email: "cooldown@example.com" }, environment);

    expect(response.status).toBe(429);
    sqlite.close();
  });

  test("limits code requests per network when the abuse guard is enabled", async () => {
    const { sqlite, environment } = createEnvironment();
    const app = createTestApp();
    updateSettings(sqlite, {
      registration_enabled: 1,
      registration_code_required: 1,
      abuse_guard_enabled: 1,
      code_ip_hourly_limit: 2,
    });
    await configureSmtp(sqlite);
    const headers = { "x-forwarded-for": "203.0.113.9" };

    await jsonRequest(app, "/api/v1/public/registration/code", { email: "ip1@example.com" }, environment, headers);
    await jsonRequest(app, "/api/v1/public/registration/code", { email: "ip2@example.com" }, environment, headers);
    const third = await jsonRequest(app, "/api/v1/public/registration/code", { email: "ip3@example.com" }, environment, headers);

    expect(third.status).toBe(429);
    sqlite.close();
  });

  test("ignores per-network limits while the abuse guard is switched off", async () => {
    const { sqlite, environment } = createEnvironment();
    const app = createTestApp();
    updateSettings(sqlite, {
      registration_enabled: 1,
      registration_code_required: 1,
      abuse_guard_enabled: 0,
      code_ip_hourly_limit: 1,
    });
    await configureSmtp(sqlite);
    const headers = { "x-forwarded-for": "203.0.113.10" };

    await jsonRequest(app, "/api/v1/public/registration/code", { email: "off1@example.com" }, environment, headers);
    const second = await jsonRequest(app, "/api/v1/public/registration/code", { email: "off2@example.com" }, environment, headers);

    expect(second.status).not.toBe(429);
    sqlite.close();
  });

  test("requires a device identifier when device binding is enabled", async () => {
    const { sqlite, environment } = createEnvironment();
    const app = createTestApp();
    updateSettings(sqlite, { registration_enabled: 1, registration_code_required: 1, code_bind_device: 1 });
    await configureSmtp(sqlite);

    const response = await jsonRequest(app, "/api/v1/public/registration/code", { email: "nodevice@example.com" }, environment);

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: "device_id_required" } });
    sqlite.close();
  });
});

describe("verification code binding", () => {
  test("rejects a code sent to an email but verified from another device", async () => {
    const { sqlite, environment } = createEnvironment();
    const app = createTestApp();
    updateSettings(sqlite, { registration_enabled: 1, registration_code_required: 1, code_bind_device: 1 });
    await seedCode(sqlite, { email: "bound@example.com", code: "222222", deviceId: "device-aaaaaaaaaa" });

    const response = await jsonRequest(
      app,
      "/api/v1/public/registration/register",
      registerPayload({ email: "bound@example.com", emailCode: "222222", deviceId: "device-bbbbbbbbbb" }),
      environment,
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: "email_code_invalid" } });
    sqlite.close();
  });

  test("accepts the code from the device that requested it", async () => {
    const { sqlite, environment } = createEnvironment();
    const app = createTestApp();
    updateSettings(sqlite, { registration_enabled: 1, registration_code_required: 1, code_bind_device: 1 });
    await seedCode(sqlite, { email: "same@example.com", code: "333333", deviceId: "device-cccccccccc" });

    const response = await jsonRequest(
      app,
      "/api/v1/public/registration/register",
      registerPayload({ email: "same@example.com", emailCode: "333333", deviceId: "device-cccccccccc" }),
      environment,
    );

    expect(response.status).toBe(201);
    sqlite.close();
  });

  test("rejects a code verified from a different network when IP binding is on", async () => {
    const { sqlite, environment } = createEnvironment();
    const app = createTestApp();
    updateSettings(sqlite, { registration_enabled: 1, registration_code_required: 1, code_bind_ip: 1 });
    await seedCode(sqlite, { email: "ipbound@example.com", code: "444444", ip: "198.51.100.7" });

    const response = await jsonRequest(
      app,
      "/api/v1/public/registration/register",
      registerPayload({ email: "ipbound@example.com", emailCode: "444444" }),
      environment,
      { "x-forwarded-for": "198.51.100.99" },
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: "email_code_invalid" } });
    sqlite.close();
  });

  test("drops an expired code and asks for a new one", async () => {
    const { sqlite, environment } = createEnvironment();
    const app = createTestApp();
    updateSettings(sqlite, { registration_enabled: 1, registration_code_required: 1 });
    await seedCode(sqlite, { email: "expired@example.com", code: "555555", expiresInMs: -1000 });

    const response = await jsonRequest(
      app,
      "/api/v1/public/registration/register",
      registerPayload({ email: "expired@example.com", emailCode: "555555" }),
      environment,
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: "email_code_expired" } });
    expect(sqlite.query("SELECT COUNT(*) AS count FROM email_verifications WHERE email = ?").get("expired@example.com").count).toBe(0);
    sqlite.close();
  });

  test("counts wrong codes and refuses further attempts after the limit", async () => {
    const { sqlite, environment } = createEnvironment();
    const app = createTestApp();
    updateSettings(sqlite, { registration_enabled: 1, registration_code_required: 1 });
    await seedCode(sqlite, { email: "attempts@example.com", code: "666666", attempts: 6 });

    const response = await jsonRequest(
      app,
      "/api/v1/public/registration/register",
      registerPayload({ email: "attempts@example.com", emailCode: "666666" }),
      environment,
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: "email_code_invalid" } });
    sqlite.close();
  });
});

describe("share server settings", () => {
  const patchSettings = (app, body, environment) => app.request(
    "/api/v1/admin/instance-settings",
    {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    },
    environment,
  );

  test("stores multiple share servers with a default endpoint", async () => {
    const { sqlite, environment } = createEnvironment();
    const app = createTestApp();

    const response = await patchSettings(app, {
      shareServers: [
        { url: "https://notes.example.com/", label: "Public" },
        { url: "http://192.168.1.9:9634", label: "" },
      ],
      defaultShareServerUrl: "https://notes.example.com",
    }, environment);

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.settings.shareServers).toEqual([
      { url: "https://notes.example.com", label: "Public" },
      { url: "http://192.168.1.9:9634", label: null },
    ]);
    expect(body.settings.defaultShareServerUrl).toBe("https://notes.example.com");
    expect(await getShareServerConfig(environment.storage.db)).toEqual({
      servers: [
        { url: "https://notes.example.com", label: "Public" },
        { url: "http://192.168.1.9:9634", label: null },
      ],
      defaultUrl: "https://notes.example.com",
    });
    sqlite.close();
  });

  test("falls back to the first server when the default is cleared", async () => {
    const { sqlite, environment } = createEnvironment();
    const app = createTestApp();

    const response = await patchSettings(app, {
      shareServers: [{ url: "https://notes.example.com", label: null }],
      defaultShareServerUrl: null,
    }, environment);

    expect(response.status).toBe(200);
    expect(await getShareServerConfig(environment.storage.db)).toEqual({
      servers: [{ url: "https://notes.example.com", label: null }],
      defaultUrl: "https://notes.example.com",
    });
    sqlite.close();
  });

  test("clears a removed default when no replacement is provided", async () => {
    const { sqlite, environment } = createEnvironment();
    const app = createTestApp();

    await patchSettings(app, {
      shareServers: [
        { url: "https://notes.example.com", label: null },
        { url: "https://backup.example.com", label: null },
      ],
      defaultShareServerUrl: "https://notes.example.com",
    }, environment);

    const response = await patchSettings(app, {
      shareServers: [{ url: "https://backup.example.com", label: null }],
    }, environment);

    expect(response.status).toBe(200);
    expect(await getShareServerConfig(environment.storage.db)).toEqual({
      servers: [{ url: "https://backup.example.com", label: null }],
      defaultUrl: "https://backup.example.com",
    });
    sqlite.close();
  });

  test("rejects a default that is not in the configured list", async () => {
    const { sqlite, environment } = createEnvironment();
    const app = createTestApp();

    const response = await patchSettings(app, {
      shareServers: [{ url: "https://notes.example.com", label: null }],
      defaultShareServerUrl: "https://other.example.com",
    }, environment);

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: "bad_request" } });
    sqlite.close();
  });

  test("rejects duplicate server addresses after normalization", async () => {
    const { sqlite, environment } = createEnvironment();
    const app = createTestApp();

    const response = await patchSettings(app, {
      shareServers: [
        { url: "https://notes.example.com", label: null },
        { url: "https://notes.example.com/", label: null },
      ],
    }, environment);

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: "bad_request" } });
    sqlite.close();
  });
});

describe("desktop client session lifetime", () => {
  const DAY_MS = 24 * 60 * 60 * 1000;
  const patchSettings = (app, environment, payload) => app.request("/api/v1/admin/instance-settings", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  }, environment);

  const seedAccount = (sqlite, { id, username, accountType }) => {
    sqlite.query(
      `INSERT INTO users (id, username, password_hash, display_name, is_disabled, account_type, created_at, updated_at)
       VALUES (?, ?, 'hash', ?, 0, ?, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
    ).run(id, username, username, accountType);
  };

  const seedDesktopSession = (sqlite, { id, userId, expiresAt }) => {
    sqlite.query(
      `INSERT INTO sessions (id, user_id, token_hash, device_id, client_kind, user_agent, ip_address, expires_at, created_at)
       VALUES (?, ?, ?, ?, 'desktop', 'EdgeEver/1.0', '203.0.113.9', ?, '2026-01-01T00:00:00.000Z')`,
    ).run(id, userId, `token-hash-${id}`, `device-${id}`, expiresAt);
  };

  const daysFromNow = (expiresAt) => (Date.parse(expiresAt) - Date.now()) / DAY_MS;

  const createRetentionEnvironment = (runtime) => {
    const fixture = createEnvironment();
    if (runtime === "self-hosted") {
      fixture.environment.storage.db = createSelfHostedStorageAdapter(fixture.sqlite, ".edgeever-unused-resources").db;
    }
    seedAccount(fixture.sqlite, { id: "usr_personal", username: "personal", accountType: "user" });
    seedAccount(fixture.sqlite, { id: "usr_shared", username: "shared_team", accountType: "group" });
    const farFuture = new Date(Date.now() + 300 * DAY_MS).toISOString();
    seedDesktopSession(fixture.sqlite, { id: "sess_personal", userId: "usr_personal", expiresAt: farFuture });
    seedDesktopSession(fixture.sqlite, { id: "sess_second", userId: "usr_personal", expiresAt: farFuture });
    seedDesktopSession(fixture.sqlite, { id: "sess_shared", userId: "usr_shared", expiresAt: farFuture });
    return fixture;
  };

  const retentionSnapshot = (sqlite) => ({
    settings: sqlite.query("SELECT * FROM instance_settings ORDER BY id").all(),
    sessions: sqlite.query("SELECT * FROM sessions ORDER BY id").all(),
    audit: sqlite.query("SELECT * FROM audit_events ORDER BY id").all(),
    totalChanges: sqlite.query("SELECT total_changes() AS count").get().count,
  });

  test.each(["d1-compatible", "self-hosted"].flatMap((runtime) =>
    ["published", "null-revision", "unchanged-content"].map((initial) => [runtime, initial]),
  ))("a stale combined announcement/retention PATCH performs no writes (%s; %s)", async (runtime, initial) => {
    const { sqlite, environment } = createRetentionEnvironment(runtime);
    let resume;
    let stale;
    try {
      const app = createTestApp();
      if (initial !== "null-revision") {
        expect((await patchSettings(app, environment, { announcementContent: "Original", announcementEnabled: true })).status).toBe(200);
      }
      const before = retentionSnapshot(sqlite);
      const originalBatch = environment.storage.db.batch.bind(environment.storage.db);
      let reached;
      let first = true;
      const paused = new Promise((resolve) => { resume = resolve; });
      const atWrite = new Promise((resolve) => { reached = resolve; });
      environment.storage.db.batch = async (statements) => {
        if (first && statements.some((statement) => statement.sql.includes("UPDATE instance_settings"))) {
          first = false;
          reached();
          await paused;
        }
        return originalBatch(statements);
      };
      stale = patchSettings(app, environment, {
        announcementContent: initial === "unchanged-content" ? "Original" : "Stale",
        desktopSessionTtlDays: 30, siteName: "Must not write",
      });
      await atWrite;
      const beforeCas = retentionSnapshot(sqlite);
      expect((await patchSettings(app, environment, { announcementContent: "Winning content" })).status).toBe(200);
      const winner = retentionSnapshot(sqlite);
      resume();
      const response = await stale;
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ error: { code: "announcement_changed" } });
      expect(beforeCas).toEqual(before);
      expect(retentionSnapshot(sqlite)).toEqual(winner);
      expect(winner.sessions).toEqual(before.sessions);
    } finally {
      resume?.();
      await stale?.catch(() => {});
      sqlite.close();
    }
  });

  test.each(["d1-compatible", "self-hosted"])("commits a combined announcement/retention PATCH atomically and retries without extending sessions (%s)", async (runtime) => {
    const { sqlite, environment } = createRetentionEnvironment(runtime);
    try {
      const app = createTestApp("admin");
      const farFuture = new Date(Date.now() + 300 * DAY_MS).toISOString();
      for (const id of ["short", "revoked", "web", "mobile", "legacy", "legacy_mobile"]) {
        seedDesktopSession(sqlite, { id: `sess_${id}`, userId: "usr_personal", expiresAt: farFuture });
      }
      sqlite.query("UPDATE sessions SET expires_at = ? WHERE id = 'sess_short'").run(new Date(Date.now() + 7 * DAY_MS).toISOString());
      sqlite.query("UPDATE sessions SET revoked_at = ? WHERE id = 'sess_revoked'").run(new Date().toISOString());
      sqlite.query("UPDATE sessions SET client_kind = 'web' WHERE id = 'sess_web'").run();
      sqlite.query("UPDATE sessions SET client_kind = 'mobile' WHERE id = 'sess_mobile'").run();
      sqlite.query("UPDATE sessions SET client_kind = NULL WHERE id = 'sess_legacy'").run();
      sqlite.query("UPDATE sessions SET client_kind = NULL, user_agent = 'EdgeEver/1.0 CFNetwork/Darwin' WHERE id = 'sess_legacy_mobile'").run();
      const before = retentionSnapshot(sqlite);
      const originalBatch = environment.storage.db.batch.bind(environment.storage.db);
      let batchCalls = 0;
      environment.storage.db.batch = async (statements) => {
        batchCalls++;
        return originalBatch(statements);
      };
      const payload = { announcementEnabled: true, announcementContent: "New notice", desktopSessionTtlDays: 30 };
      const response = await patchSettings(app, environment, payload);
      expect(response.status).toBe(200);
      expect(batchCalls).toBe(1);
      const { settings } = await response.json();
      expect(settings).toMatchObject(payload);
      expect(settings.announcementRevision).toMatch(/^ann_[0-9a-f]{32}$/);
      const committed = retentionSnapshot(sqlite);
      expect(committed.settings[0]).toMatchObject({
        announcement_content: "New notice", announcement_revision: settings.announcementRevision, desktop_session_ttl_days: 30,
      });
      const cappedIds = ["sess_personal", "sess_second", "sess_legacy"];
      for (const session of committed.sessions) {
        if (cappedIds.includes(session.id)) {
          expect(daysFromNow(session.expires_at)).toBeGreaterThan(29);
          expect(daysFromNow(session.expires_at)).toBeLessThanOrEqual(30);
        } else {
          expect(session).toEqual(before.sessions.find((row) => row.id === session.id));
        }
      }
      expect(committed.audit).toHaveLength(before.audit.length + 1);
      expect(JSON.parse(committed.audit[0].metadata_json)).toMatchObject({ ...payload, cappedDesktopSessions: cappedIds.length, announcementEnabled: 1 });
      const retry = await patchSettings(app, environment, payload);
      expect(retry.status).toBe(200);
      expect((await retry.json()).settings.announcementRevision).toBe(settings.announcementRevision);
      expect(retentionSnapshot(sqlite).sessions).toEqual(committed.sessions);
      const audits = sqlite.query("SELECT metadata_json FROM audit_events").all().map((row) => JSON.parse(row.metadata_json));
      expect(audits.map((row) => row.cappedDesktopSessions).sort()).toEqual([0, cappedIds.length]);
      for (const ttl of [60, null]) {
        const changed = await patchSettings(app, environment, { desktopSessionTtlDays: ttl });
        expect(changed.status).toBe(200);
        expect((await changed.json()).settings).toMatchObject({ desktopSessionTtlDays: ttl, announcementRevision: settings.announcementRevision });
        expect(retentionSnapshot(sqlite).sessions).toEqual(committed.sessions);
      }
      const readback = await app.request("/api/v1/admin/instance-settings", {}, environment);
      expect((await readback.json()).settings).toMatchObject({ announcementContent: "New notice", desktopSessionTtlDays: null });
    } finally { sqlite.close(); }
  });

  test.each(["d1-compatible", "self-hosted"].flatMap((runtime) =>
    ["combined", "retention-only"].flatMap((kind) =>
      ["session", "settings", "audit"].map((stage) => [runtime, kind, stage]),
    ),
  ))("rolls back every write on a SQL failure and permits a complete retry (%s; %s; %s)", async (runtime, kind, stage) => {
    const { sqlite, environment } = createRetentionEnvironment(runtime);
    try {
      const app = createTestApp();
      const failures = [];
      app.onError((error, context) => {
        failures.push(String(error));
        return context.json({ error: "injected SQL failure" }, 500);
      });
      expect((await patchSettings(app, environment, { announcementContent: "Original", announcementEnabled: true })).status).toBe(200);
      const before = retentionSnapshot(sqlite);
      const triggerTarget = {
        session: "BEFORE UPDATE OF expires_at ON sessions WHEN NEW.id = 'sess_second'",
        settings: "BEFORE UPDATE ON instance_settings",
        audit: "BEFORE INSERT ON audit_events",
      }[stage];
      sqlite.exec(`CREATE TRIGGER fail_retention_write ${triggerTarget}
        BEGIN SELECT RAISE(ABORT, 'injected retention SQL failure'); END`);
      const payload = {
        ...(kind === "combined" ? { announcementContent: "Changed notice" } : {}),
        desktopSessionTtlDays: 30, siteName: "Saved together",
      };
      const response = await patchSettings(app, environment, payload);
      expect(response.status).toBe(500);
      expect(failures).toHaveLength(1);
      expect(failures[0]).toContain("injected retention SQL failure");
      const failed = retentionSnapshot(sqlite);
      // total_changes includes rolled-back writes; compare the persisted rows instead.
      expect(failed.settings).toEqual(before.settings);
      expect(failed.sessions).toEqual(before.sessions);
      expect(failed.audit).toEqual(before.audit);
      sqlite.exec("DROP TRIGGER fail_retention_write");
      const retry = await patchSettings(app, environment, payload);
      expect(retry.status).toBe(200);
      expect((await retry.json()).settings).toMatchObject(payload);
      const committed = retentionSnapshot(sqlite);
      expect(committed.audit).toHaveLength(before.audit.length + 1);
      const newAudit = committed.audit.find((row) => !before.audit.some((old) => old.id === row.id));
      expect(JSON.parse(newAudit.metadata_json)).toMatchObject({ cappedDesktopSessions: 2, desktopSessionTtlDays: 30 });
      for (const session of committed.sessions) {
        if (session.id === "sess_shared") expect(session).toEqual(before.sessions.find((row) => row.id === session.id));
        else expect(daysFromNow(session.expires_at)).toBeLessThanOrEqual(30);
      }
    } finally { sqlite.close(); }
  });

  test("stores the admin lifetime and trims existing personal desktop sessions", async () => {
    const { sqlite, environment } = createEnvironment();
    try {
      const farFuture = new Date(Date.now() + 300 * DAY_MS).toISOString();
      seedAccount(sqlite, { id: "usr_personal", username: "personal", accountType: "user" });
      seedAccount(sqlite, { id: "usr_shared", username: "shared_team", accountType: "group" });
      seedDesktopSession(sqlite, { id: "sess_personal", userId: "usr_personal", expiresAt: farFuture });
      seedDesktopSession(sqlite, { id: "sess_shared", userId: "usr_shared", expiresAt: farFuture });

      const response = await patchSettings(createTestApp(), environment, { desktopSessionTtlDays: 30 });
      expect(response.status).toBe(200);
      expect((await response.json()).settings).toMatchObject({ desktopSessionTtlDays: 30 });
      expect(sqlite.query("SELECT desktop_session_ttl_days FROM instance_settings").get().desktop_session_ttl_days).toBe(30);

      const personal = sqlite.query("SELECT expires_at FROM sessions WHERE id = 'sess_personal'").get();
      const shared = sqlite.query("SELECT expires_at FROM sessions WHERE id = 'sess_shared'").get();
      expect(daysFromNow(personal.expires_at)).toBeLessThan(31);
      // Shared accounts keep the group lifetime instead of the admin policy.
      expect(daysFromNow(shared.expires_at)).toBeGreaterThan(299);

      const cleared = await patchSettings(createTestApp(), environment, { desktopSessionTtlDays: null });
      expect(cleared.status).toBe(200);
      expect((await cleared.json()).settings).toMatchObject({ desktopSessionTtlDays: null });
    } finally {
      sqlite.close();
    }
  });

  test("rejects lifetimes outside the supported range", async () => {
    const { sqlite, environment } = createEnvironment();
    try {
      const app = createTestApp();
      expect((await patchSettings(app, environment, { desktopSessionTtlDays: 0 })).status).toBe(400);
      expect((await patchSettings(app, environment, { desktopSessionTtlDays: 4000 })).status).toBe(400);
      expect((await patchSettings(app, environment, { desktopSessionTtlDays: 1.5 })).status).toBe(400);
    } finally {
      sqlite.close();
    }
  });
});
