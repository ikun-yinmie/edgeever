import { collectMemoLinkIds, docToMarkdown, isPdfAttachment, markdownToDoc, MemoShareUpdateSchema, parseDiagramDocument, PublicShareUnlockSchema, resolveMemoContentDoc, resolvePlayableMediaMimeType, serializeDiagramDocument, type MemoShare, type MemoStatus, type PublicMemoShare, type PublicLinkedMemoShare, type TiptapDoc } from "@edgeever/shared";
import { zValidator } from "@hono/zod-validator";
import type { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { getCookie, setCookie } from "hono/cookie";
import type { AppContext, AppEnv } from "./api-context";
import { audit } from "./audit";
import { authenticateRequest } from "./auth-service";
import { hashPassword, randomToken, verifyPassword } from "./auth-crypto";
import { parseByteRange, rangeNotSatisfiable } from "./byte-range";
import { createId, isoNow, parseJsonArray } from "./entity-utils";
import { apiError, forbidden, notFound } from "./http-errors";
import { isGroupMember, listGroupShares, loadNotebookDescendantIds } from "./group-service";
import { getShareLinkedMissingMessage, getShareMissingMessage, getShareServerConfig } from "./instance-settings-service";
import { resolveObjectStorage } from "./object-storage";
import { getAuditActor, getWorkspaceId, requireUser } from "./request-auth";
import { contentDispositionAttachment, contentDispositionInline } from "./resource-service";
import {
  createShareAccessCookieValue,
  isShareUnlockBlocked,
  isValidShareAccessCookieValue,
  nextShareUnlockFailure,
  SHARE_ACCESS_COOKIE,
  SHARE_ACCESS_MAX_AGE_SECONDS,
} from "./share-access";
import { generateSharePassword } from "./share-password";
import { MemoShareDisplayPolicyUpdateSchema } from "@edgeever/shared";
import {
  applyShareDisplayPolicyToDoc,
  isDefaultShareDisplayPolicy,
  parseShareDisplayPolicy,
  type ShareDisplayPolicy,
} from "./share-display-policy";

const SHARE_TOKEN_BYTES = 32;
const SHARE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const MAX_LINKED_MEMO_SHARE_CANDIDATES = 500;

type MemoShareRow = {
  memo_id: string;
  token: string;
  created_at: string;
  updated_at: string;
  password_hash: string | null;
  independent?: number | null;
};
type PublicMemoShareRow = {
  workspace_id: string;
  title: string | null;
  theme: string | null;
  status: MemoStatus | null;
  content_json: string;
  content_markdown: string;
  tags_json: string;
  updated_at: string;
  password_hash: string | null;
  display_policy_json: string | null;
  shared_by_name: string | null;
};
type ShareGateRow = {
  workspace_id: string;
  password_hash: string | null;
  unlock_failed_count: number;
  unlock_window_started_at: string | null;
  unlock_blocked_until: string | null;
};
type ReferencedMemoShareRow = { memo_id: string; token: string };
type PublicLinkedSourceRow = {
  workspace_id: string;
  content_json: string;
  content_markdown: string;
  display_policy_json: string | null;
  password_hash: string | null;
  created_by: string | null;
  author_name: string | null;
  author_email: string | null;
};
type LinkedMemoTargetRow = {
  id: string;
  title: string | null;
  token: string | null;
};
type SharedResourceRow = {
  object_key: string;
  storage_config_id: string;
  kind: "image" | "attachment";
  mime_type: string | null;
  filename: string | null;
  byte_size: number;
  workspace_id: string;
  password_hash: string | null;
};

const mapMemoShare = (row: MemoShareRow, password?: string): MemoShare => ({
  memoId: row.memo_id,
  token: row.token,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  passwordProtected: Boolean(row.password_hash),
  independent: row.independent === 0 ? false : true,
  ...(password ? { password } : {}),
});

const contentDisposition = (kind: SharedResourceRow["kind"], mimeType: string | null, filename: string | null) => {
  const inline = kind === "image" || isPdfAttachment(mimeType, filename) || Boolean(resolvePlayableMediaMimeType(mimeType, filename));
  return inline ? contentDispositionInline(filename) : contentDispositionAttachment(filename);
};

const normalizeShareToken = (value: string) => {
  const token = value.trim();
  return SHARE_TOKEN_PATTERN.test(token) ? token : null;
};

const sharePasswordRequired = (c: AppContext) =>
  apiError(c, "share_password_required", "Password required to view this shared note", 403);

const sharePasswordInvalid = (c: AppContext) =>
  apiError(c, "share_password_invalid", "Incorrect share password", 403);

const shareUnlockRateLimited = (c: AppContext) =>
  apiError(c, "share_unlock_rate_limited", "Too many share password attempts. Try again later.", 429);

const shareAccessCookiePath = (token: string) => `/api/public/shares/${encodeURIComponent(token)}`;

const setShareAccessCookie = async (c: AppContext, token: string, passwordHash: string) => {
  const value = await createShareAccessCookieValue(passwordHash, token);
  setCookie(c, SHARE_ACCESS_COOKIE, value, {
    httpOnly: true,
    secure: new URL(c.req.url).protocol === "https:",
    sameSite: "Lax",
    path: shareAccessCookiePath(token),
    maxAge: SHARE_ACCESS_MAX_AGE_SECONDS,
  });
};

const hasShareAccessCookie = async (c: AppContext, token: string, passwordHash: string) =>
  isValidShareAccessCookieValue(getCookie(c, SHARE_ACCESS_COOKIE), passwordHash, token);

const isShareOwner = async (c: AppContext, workspaceId: string) => {
  const auth = await authenticateRequest(c, false);
  return auth?.workspaceId === workspaceId;
};

const allowPasswordProtectedShare = async (
  c: AppContext,
  token: string,
  workspaceId: string,
  passwordHash: string,
) => hasShareAccessCookie(c, token, passwordHash) || isShareOwner(c, workspaceId);

const loadShareGate = async (c: AppContext, token: string) =>
  c.env.storage.db.prepare(
    `SELECT ms.workspace_id, ms.password_hash, ms.unlock_failed_count, ms.unlock_window_started_at, ms.unlock_blocked_until
     FROM memo_shares ms
     INNER JOIN memos m ON m.id = ms.memo_id AND m.workspace_id = ms.workspace_id
     WHERE ms.token = ? AND m.is_deleted = 0
     LIMIT 1`
  ).bind(token).first<ShareGateRow>();

const selectMemoShareSql = `SELECT memo_id, token, created_at, updated_at, password_hash, independent
  FROM memo_shares WHERE memo_id = ? AND workspace_id = ?`;

const collectVisibleMemoLinkIds = (
  contentJson: string,
  contentMarkdown: string,
  displayPolicyJson: string | null,
) => {
  let doc: TiptapDoc | null = null;
  try {
    doc = JSON.parse(contentJson) as TiptapDoc;
  } catch {
    // The Markdown mirror remains a recoverable source for older or damaged JSON.
  }
  const resolved = resolveMemoContentDoc(doc, contentMarkdown);
  const policy = parseShareDisplayPolicy(displayPolicyJson);
  const visible = isDefaultShareDisplayPolicy(policy)
    ? resolved
    : applyShareDisplayPolicyToDoc(resolved, policy) as TiptapDoc;
  return collectMemoLinkIds(visible);
};

const containsDiagramMarkerInCodeBlock = (markdown: string) => {
  const hasMarkerText = (node: unknown): boolean => {
    if (!node || typeof node !== "object") return false;
    const current = node as { text?: unknown; content?: unknown };
    return (typeof current.text === "string" && /<!--\s*edgeever-diagram-v1:/.test(current.text)) ||
      (Array.isArray(current.content) && current.content.some(hasMarkerText));
  };
  const visit = (node: unknown): boolean => {
    if (!node || typeof node !== "object") return false;
    const current = node as { type?: unknown; content?: unknown };
    if (current.type === "codeBlock" && hasMarkerText(current)) return true;
    return Array.isArray(current.content) && current.content.some(visit);
  };
  return visit(markdownToDoc(markdown));
};

// Owner-customizable message returned when a public share is missing or revoked.
const shareMissing = async (c: AppContext, fallback: string) => {
  const custom = await getShareMissingMessage(c.env.storage.db);
  return notFound(c, custom ?? fallback);
};

export const registerPublicShareRoutes = (app: Hono<AppEnv>) => {
  app.get("/api/public/shares/:token", async (c) => {
    const token = normalizeShareToken(c.req.param("token"));
    if (!token) return shareMissing(c, "Shared note not found");

    const row = await c.env.storage.db.prepare(
      `SELECT ms.workspace_id, m.title, m.theme, m.status, mc.content_json, mc.content_markdown, m.tags_json, m.updated_at, ms.password_hash,
              ms.display_policy_json,
              COALESCE(
                NULLIF(TRIM(sharer.display_name), ''), NULLIF(TRIM(sharer.username), ''),
                NULLIF(TRIM(owner.display_name), ''), NULLIF(TRIM(owner.username), '')
              ) AS shared_by_name
       FROM memo_shares ms
       INNER JOIN memos m ON m.id = ms.memo_id AND m.workspace_id = ms.workspace_id
       INNER JOIN memo_contents mc ON mc.memo_id = m.id
       LEFT JOIN users sharer ON sharer.id = ms.created_by
       LEFT JOIN workspace_members wm ON wm.workspace_id = ms.workspace_id AND wm.role = 'owner'
       LEFT JOIN users owner ON owner.id = wm.user_id
       WHERE ms.token = ? AND m.is_deleted = 0
       LIMIT 1`
    ).bind(token).first<PublicMemoShareRow>();
    if (!row) return shareMissing(c, "Shared note not found");
    if (row.password_hash && !(await allowPasswordProtectedShare(c, token, row.workspace_id, row.password_hash))) {
      return sharePasswordRequired(c);
    }

    // The display policy is the authoritative front for what the audience may
    // see; HTML/Markdown blocks are rewritten before anything is serialized.
    const displayPolicy = parseShareDisplayPolicy(row.display_policy_json);
    const rawContentJson = JSON.parse(row.content_json) as TiptapDoc;
    const unfiltered = isDefaultShareDisplayPolicy(displayPolicy);
    // Resolve legacy Markdown recovery before filtering. Never pair filtered
    // JSON with the original mirror: readers can recover hidden blocks from it.
    const contentJson = unfiltered
      ? rawContentJson
      : (applyShareDisplayPolicyToDoc(resolveMemoContentDoc(rawContentJson, row.content_markdown), displayPolicy) as TiptapDoc);
    const parsedDiagram = unfiltered ? null : parseDiagramDocument(row.content_markdown);
    const diagram = parsedDiagram && !containsDiagramMarkerInCodeBlock(row.content_markdown) ? parsedDiagram : null;
    const contentMarkdown = unfiltered
      ? row.content_markdown
      : diagram ? serializeDiagramDocument(diagram) : docToMarkdown(contentJson);
    const referencedMemoIds = collectMemoLinkIds(resolveMemoContentDoc(contentJson, contentMarkdown));
    const memoShareTokens: Record<string, string> = {};
    for (let offset = 0; offset < referencedMemoIds.length; offset += 80) {
      const batch = referencedMemoIds.slice(offset, offset + 80);
      const placeholders = batch.map(() => "?").join(", ");
      const linkedShares = await c.env.storage.db.prepare(
        `SELECT ms.memo_id, ms.token
         FROM memo_shares ms
         INNER JOIN memos m ON m.id = ms.memo_id AND m.workspace_id = ms.workspace_id
         WHERE ms.workspace_id = ? AND ms.memo_id IN (${placeholders}) AND m.is_deleted = 0`
      ).bind(row.workspace_id, ...batch).all<ReferencedMemoShareRow>();
      for (const linkedShare of linkedShares.results) {
        memoShareTokens[linkedShare.memo_id] = linkedShare.token;
      }
    }

    const share: PublicMemoShare = {
      title: row.title,
      theme: row.theme ?? null,
      status: row.status ?? null,
      contentJson,
      contentMarkdown,
      tags: parseJsonArray(row.tags_json),
      updatedAt: row.updated_at,
      sharedByName: row.shared_by_name,
      memoShareTokens,
    };
    c.header("Cache-Control", "private, no-store");
    c.header("X-Robots-Tag", "noindex, nofollow, noarchive");
    return c.json({ share });
  });

  app.get("/api/public/shares/:token/linked/:memoId", async (c) => {
    c.header("Cache-Control", "private, no-store");
    c.header("X-Robots-Tag", "noindex, nofollow, noarchive");
    const token = normalizeShareToken(c.req.param("token"));
    if (!token) return shareMissing(c, "Shared note not found");

    const gate = await loadShareGate(c, token);
    if (!gate) return shareMissing(c, "Shared note not found");
    if (gate.password_hash && !(await allowPasswordProtectedShare(c, token, gate.workspace_id, gate.password_hash))) {
      return sharePasswordRequired(c);
    }

    const database = c.env.storage.db;
    const source = await database.prepare(
      `SELECT ms.workspace_id, mc.content_json, mc.content_markdown, ms.display_policy_json,
              ms.password_hash, ms.created_by,
              CASE WHEN sharer.id IS NOT NULL
                THEN COALESCE(NULLIF(TRIM(sharer.display_name), ''), NULLIF(TRIM(sharer.username), ''))
                ELSE COALESCE(NULLIF(TRIM(owner.display_name), ''), NULLIF(TRIM(owner.username), ''))
              END AS author_name,
              (SELECT NULLIF(TRIM(contact_email), '') FROM instance_settings WHERE id = 'instance') AS author_email
       FROM memo_shares ms
       INNER JOIN memos m ON m.id = ms.memo_id AND m.workspace_id = ms.workspace_id
       INNER JOIN memo_contents mc ON mc.memo_id = m.id
       LEFT JOIN users sharer ON sharer.id = ms.created_by
       LEFT JOIN workspace_members owner_member ON owner_member.workspace_id = ms.workspace_id AND owner_member.role = 'owner'
       LEFT JOIN users owner ON owner.id = owner_member.user_id
       WHERE ms.token = ? AND m.is_deleted = 0
       LIMIT 1`
    ).bind(token).first<PublicLinkedSourceRow>();
    if (!source) return shareMissing(c, "Shared note not found");

    let visibleLinkedIds: string[];
    try {
      visibleLinkedIds = collectVisibleMemoLinkIds(
        source.content_json,
        source.content_markdown,
        source.display_policy_json,
      );
    } catch {
      return shareMissing(c, "Shared note not found");
    }
    const memoId = c.req.param("memoId");
    if (!visibleLinkedIds.includes(memoId)) return shareMissing(c, "Shared note not found");

    const target = await database.prepare(
      `SELECT m.id, m.title, ms.token
       FROM memos m
       LEFT JOIN memo_shares ms ON ms.memo_id = m.id AND ms.workspace_id = m.workspace_id
       WHERE m.id = ? AND m.workspace_id = ? AND m.is_deleted = 0
       LIMIT 1`
    ).bind(memoId, source.workspace_id).first<LinkedMemoTargetRow>();
    if (!target) return shareMissing(c, "Shared note not found");

    const linkedShare: PublicLinkedMemoShare = target.token
      ? { token: target.token }
      : {
          token: null,
          memoTitle: target.title,
          authorName: source.author_name,
          authorEmail: source.author_email,
          messageTemplate: await getShareLinkedMissingMessage(database),
        };
    return c.json({ linkedShare });
  });

  app.post("/api/public/shares/:token/unlock", zValidator("json", PublicShareUnlockSchema), async (c) => {
    const token = normalizeShareToken(c.req.param("token"));
    if (!token) return shareMissing(c, "Shared note not found");

    const gate = await loadShareGate(c, token);
    if (!gate) return shareMissing(c, "Shared note not found");
    if (!gate.password_hash) {
      return apiError(c, "share_password_not_required", "This shared note does not require a password", 400);
    }
    if (isShareUnlockBlocked(gate.unlock_blocked_until)) {
      return shareUnlockRateLimited(c);
    }

    const password = c.req.valid("json").password;
    if (!(await verifyPassword(password, gate.password_hash))) {
      const failure = nextShareUnlockFailure(gate);
      await c.env.storage.db.prepare(
        `UPDATE memo_shares
         SET unlock_failed_count = ?, unlock_window_started_at = ?, unlock_blocked_until = ?
         WHERE token = ?`
      ).bind(failure.failureCount, failure.windowStartedAt, failure.blockedUntil, token).run();
      return failure.blockedUntil ? shareUnlockRateLimited(c) : sharePasswordInvalid(c);
    }

    await c.env.storage.db.prepare(
      `UPDATE memo_shares
       SET unlock_failed_count = 0, unlock_window_started_at = NULL, unlock_blocked_until = NULL
       WHERE token = ?`
    ).bind(token).run();
    await setShareAccessCookie(c, token, gate.password_hash);
    c.header("Cache-Control", "private, no-store");
    c.header("X-Robots-Tag", "noindex, nofollow, noarchive");
    return c.json({ ok: true });
  });

  app.get("/api/public/shares/:token/resources/:resourceId/blob", async (c) => {
    const token = normalizeShareToken(c.req.param("token"));
    if (!token) return notFound(c, "Shared resource not found");

    const resource = await c.env.storage.db.prepare(
      `SELECT r.object_key, r.storage_config_id, r.kind, r.mime_type, r.filename, r.byte_size,
              ms.workspace_id, ms.password_hash
       FROM memo_shares ms
       INNER JOIN memos m ON m.id = ms.memo_id AND m.workspace_id = ms.workspace_id
       INNER JOIN resources r ON r.memo_id = m.id
       WHERE ms.token = ? AND r.id = ? AND m.is_deleted = 0 AND r.is_deleted = 0
       LIMIT 1`
    ).bind(token, c.req.param("resourceId")).first<SharedResourceRow>();
    if (!resource) return notFound(c, "Shared resource not found");
    if (resource.password_hash && !(await allowPasswordProtectedShare(c, token, resource.workspace_id, resource.password_hash))) {
      return sharePasswordRequired(c);
    }

    const byteRange = parseByteRange(c.req.header("Range"), resource.byte_size);
    if (byteRange.kind === "invalid") {
      const response = rangeNotSatisfiable(resource.byte_size);
      response.headers.set("Cache-Control", "private, no-store");
      response.headers.set("X-Robots-Tag", "noindex, nofollow, noarchive");
      return response;
    }

    const source = await resolveObjectStorage(c.env, resource.storage_config_id);
    const object = await source.store.get(
      resource.object_key,
      byteRange.kind === "range" ? { range: byteRange.range } : undefined,
    );
    if (!object) return notFound(c, "Shared resource not found");

    const headers = new Headers();
    object.writeHttpMetadata(headers);
    const playableMimeType = resolvePlayableMediaMimeType(resource.mime_type, resource.filename);
    headers.set(
      "Content-Type",
      isPdfAttachment(resource.mime_type, resource.filename)
        ? "application/pdf"
        : playableMimeType ?? resource.mime_type ?? headers.get("Content-Type") ?? "application/octet-stream",
    );
    headers.set("Accept-Ranges", "bytes");
    if (byteRange.kind === "range") {
      const length = object.range?.length ?? byteRange.range.length;
      headers.set("Content-Length", String(length));
      headers.set(
        "Content-Range",
        `bytes ${byteRange.range.offset}-${byteRange.range.offset + length - 1}/${resource.byte_size}`,
      );
    } else {
      headers.set("Content-Length", String(resource.byte_size));
    }
    headers.set("Content-Disposition", contentDisposition(resource.kind, resource.mime_type, resource.filename));
    headers.set("Cache-Control", "private, no-store");
    headers.set("X-Content-Type-Options", "nosniff");
    headers.set("X-Robots-Tag", "noindex, nofollow, noarchive");
    return new Response(object.body, { headers, status: byteRange.kind === "range" ? 206 : 200 });
  });
};

export const registerMemoShareRoutes = (app: Hono<AppEnv>) => {
  // Signed-in share pickers need the configured public endpoints; the values
  // are not sensitive but are only useful inside the workspace.
  app.get("/api/v1/share-servers", async (c) => {
    const denied = requireUser(c);
    if (denied) return denied;
    return c.json(await getShareServerConfig(c.env.storage.db));
  });

  // Listing of every active public (link) share in the workspace, used by the
  // "My shares" sidebar section to review and revoke outbound shares.
  app.get("/api/v1/memo-link-shares", async (c) => {
    const denied = requireUser(c);
    if (denied) return denied;

    const rows = await c.env.storage.db.prepare(
      `SELECT ms.memo_id, ms.token, ms.created_at, ms.updated_at, ms.password_hash, ms.independent,
              m.title, m.updated_at AS memo_updated_at, m.is_deleted
       FROM memo_shares ms
       INNER JOIN memos m ON m.id = ms.memo_id AND m.workspace_id = ms.workspace_id
       WHERE ms.workspace_id = ?
       ORDER BY ms.created_at DESC
       LIMIT 500`
    ).bind(getWorkspaceId(c)).all<MemoShareRow & {
      title: string | null;
      memo_updated_at: string;
      is_deleted: number;
    }>();

    const shares = (rows.results ?? []).map((row) => ({
      ...mapMemoShare(row),
      memoTitle: row.title,
      memoUpdatedAt: row.memo_updated_at,
      memoDeleted: row.is_deleted === 1,
    }));
    return c.json({ shares });
  });

  // This is a selection lookup, never a grant. Read/edit access through a group
  // is deliberately insufficient: only the account's own live memos qualify.
  app.get("/api/v1/memos/:id/share-linked-memos", async (c) => {
    const denied = requireUser(c);
    if (denied) return denied;
    const database = c.env.storage.db;
    const workspaceId = getWorkspaceId(c);
    const memoId = c.req.param("id");
    const source = await database.prepare(
      `SELECT mc.content_json, mc.content_markdown
       FROM memos m INNER JOIN memo_contents mc ON mc.memo_id = m.id
       WHERE m.id = ? AND m.workspace_id = ? AND m.is_deleted = 0`,
    ).bind(memoId, workspaceId).first<{ content_json: string; content_markdown: string }>();
    if (!source) return notFound(c, "Memo not found");

    const groupId = c.req.query("groupId");
    const sharedMemoIds = new Set<string>();
    const sharedNotebookIds = new Set<string>();
    if (groupId !== undefined) {
      if (!groupId || !(await isGroupMember(database, groupId, c.get("auth").actorId ?? ""))) {
        return forbidden(c, "You are not a member of this group.");
      }
      for (const share of await listGroupShares(database, groupId)) {
        if (share.targetType === "memo") sharedMemoIds.add(share.targetId);
        else {
          for (const id of await loadNotebookDescendantIds(database, share.targetId)) sharedNotebookIds.add(id);
        }
      }
    }

    let contentJson: TiptapDoc | null = null;
    try {
      contentJson = JSON.parse(source.content_json) as TiptapDoc;
    } catch {
      // The Markdown mirror remains a recoverable source for older or damaged JSON.
    }
    let ids: string[];
    let truncated = false;
    try {
      ids = collectMemoLinkIds(resolveMemoContentDoc(contentJson, source.content_markdown))
        .filter((id) => id !== memoId);
      truncated = ids.length > MAX_LINKED_MEMO_SHARE_CANDIDATES;
      ids = ids.slice(0, MAX_LINKED_MEMO_SHARE_CANDIDATES);
    } catch {
      return apiError(c, "memo_content_invalid", "Memo content could not be read.", 422);
    }
    const candidates: { id: string; title: string | null; alreadyShared: boolean; independent?: boolean }[] = [];
    // Bound SQL parameters for D1 as well as self-hosted SQLite. Never inspect
    // a target's content, so backlinks and links-of-links cannot become grants.
    for (let offset = 0; offset < ids.length; offset += 80) {
      const batch = ids.slice(offset, offset + 80);
      const rows = await database.prepare(
        `SELECT m.id, m.title, m.notebook_id,
                EXISTS(SELECT 1 FROM memo_shares ms WHERE ms.memo_id = m.id AND ms.workspace_id = m.workspace_id) AS public_shared,
                (SELECT ms.independent FROM memo_shares ms WHERE ms.memo_id = m.id AND ms.workspace_id = m.workspace_id LIMIT 1) AS share_independent
         FROM memos m
         WHERE m.workspace_id = ? AND m.is_deleted = 0 AND m.id IN (${batch.map(() => "?").join(", ")})`,
      ).bind(workspaceId, ...batch).all<{
        id: string;
        title: string | null;
        notebook_id: string;
        public_shared: number;
        share_independent: number | null;
      }>();
      const byId = new Map(rows.results.map((row) => [row.id, row]));
      for (const id of batch) {
        const row = byId.get(id);
        if (row) candidates.push({
          id: row.id,
          title: row.title,
          alreadyShared: groupId !== undefined
            ? sharedMemoIds.has(id) || sharedNotebookIds.has(row.notebook_id)
            : Boolean(row.public_shared),
          ...(groupId === undefined && row.public_shared
            ? { independent: row.share_independent !== 0 }
            : {}),
        });
      }
    }
    c.header("Cache-Control", "private, no-store");
    return c.json({ candidates, truncated });
  });

  app.get("/api/v1/memos/:id/share", async (c) => {
    const denied = requireUser(c);
    if (denied) return denied;

    const row = await c.env.storage.db.prepare(
      `SELECT ms.memo_id, ms.token, ms.created_at, ms.updated_at, ms.password_hash, ms.independent
       FROM memo_shares ms
       INNER JOIN memos m ON m.id = ms.memo_id AND m.workspace_id = ms.workspace_id
       WHERE ms.memo_id = ? AND ms.workspace_id = ? AND m.is_deleted = 0
       LIMIT 1`
    ).bind(c.req.param("id"), getWorkspaceId(c)).first<MemoShareRow>();
    return c.json({ share: row ? mapMemoShare(row) : null });
  });

  app.post("/api/v1/memos/:id/share", bodyLimit({ maxSize: 128 * 1024 }), async (c) => {
    const denied = requireUser(c);
    if (denied) return denied;

    const memoId = c.req.param("id");
    const workspaceId = getWorkspaceId(c);
    const database = c.env.storage.db;
    const memo = await database.prepare(
      `SELECT m.id, mc.content_json, mc.content_markdown, ms.display_policy_json FROM memos m
       INNER JOIN memo_contents mc ON mc.memo_id = m.id
       LEFT JOIN memo_shares ms ON ms.memo_id = m.id AND ms.workspace_id = m.workspace_id
       WHERE m.id = ? AND m.workspace_id = ? AND m.is_deleted = 0`
    ).bind(memoId, workspaceId).first<{
      id: string;
      content_json: string;
      content_markdown: string;
      display_policy_json: string | null;
    }>();
    if (!memo) return notFound(c, "Memo not found");

    let linkedMemoIds: string[] | undefined;
    const requestBody = await c.req.raw.clone().text();
    if (requestBody.trim()) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(requestBody);
      } catch {
        return apiError(c, "invalid_linked_memo_selection", "Invalid linked memo selection", 400);
      }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return apiError(c, "invalid_linked_memo_selection", "Invalid linked memo selection", 400);
      }
      const selected = (parsed as { linkedMemoIds?: unknown }).linkedMemoIds;
      if (selected !== undefined) {
        if (!Array.isArray(selected) || selected.some((id) => typeof id !== "string" || !id)) {
          return apiError(c, "invalid_linked_memo_selection", "Invalid linked memo selection", 400);
        }
        if (selected.length > MAX_LINKED_MEMO_SHARE_CANDIDATES) {
          return apiError(c, "too_many_linked_memos", "At most 500 linked notes can be shared at once", 422);
        }
        linkedMemoIds = [...new Set(selected as string[])];
      }
    }

    if (linkedMemoIds) {
      let directIds: Set<string>;
      try {
        directIds = new Set(collectVisibleMemoLinkIds(
          memo.content_json,
          memo.content_markdown,
          memo.display_policy_json,
        ));
      } catch {
        return apiError(c, "memo_content_invalid", "Memo content could not be read.", 422);
      }
      if (linkedMemoIds.some((id) => id === memoId || !directIds.has(id))) {
        return apiError(c, "invalid_linked_memo_selection", "Selected notes must be direct links in this note", 422);
      }

      const validIds = new Set<string>();
      for (let offset = 0; offset < linkedMemoIds.length; offset += 80) {
        const batch = linkedMemoIds.slice(offset, offset + 80);
        if (!batch.length) continue;
        const available = await database.prepare(
          `SELECT id FROM memos
           WHERE workspace_id = ? AND is_deleted = 0 AND id IN (${batch.map(() => "?").join(", ")})`
        ).bind(workspaceId, ...batch).all<{ id: string }>();
        for (const row of available.results) validIds.add(row.id);
      }
      if (validIds.size !== linkedMemoIds.length) {
        return apiError(c, "invalid_linked_memo_selection", "Selected notes are unavailable", 422);
      }
    }

    const now = isoNow();
    const actor = getAuditActor(c);
    const sourceToken = randomToken(SHARE_TOKEN_BYTES);
    const statements = [
      database.prepare(
        `INSERT OR IGNORE INTO memo_shares
           (id, memo_id, workspace_id, token, created_by, created_at, updated_at, independent)
         SELECT ?, m.id, m.workspace_id, ?, ?, ?, ?, 1
         FROM memos m WHERE m.id = ? AND m.workspace_id = ? AND m.is_deleted = 0`
      ).bind(createId("share"), sourceToken, actor.actorId, now, now, memoId, workspaceId),
      database.prepare(
        `UPDATE memo_shares AS existing_share SET independent = 1, updated_at = ?
         WHERE existing_share.memo_id = ? AND existing_share.workspace_id = ?
           AND existing_share.independent = 0
           AND EXISTS (
             SELECT 1 FROM memos m
             WHERE m.id = existing_share.memo_id AND m.workspace_id = existing_share.workspace_id AND m.is_deleted = 0
           )`
      ).bind(now, memoId, workspaceId),
    ];

    const linkedShares = (linkedMemoIds ?? []).map((linkedId) => ({
      memoId: linkedId,
      shareId: createId("share"),
      token: randomToken(SHARE_TOKEN_BYTES),
    }));
    if (linkedShares.length) {
      const selectionJson = JSON.stringify(linkedShares);
      statements.push(database.prepare(
        `INSERT OR IGNORE INTO memo_shares
           (id, memo_id, workspace_id, token, created_by, created_at, updated_at, independent)
         SELECT json_extract(selection.value, '$.shareId'), target.id, target.workspace_id,
                json_extract(selection.value, '$.token'), ?, ?, ?, 0
         FROM json_each(?) AS selection
         INNER JOIN memos target ON target.id = json_extract(selection.value, '$.memoId')
           AND target.workspace_id = ? AND target.is_deleted = 0
         WHERE EXISTS (
           SELECT 1 FROM memo_shares source_share
           INNER JOIN memos source_memo ON source_memo.id = source_share.memo_id
             AND source_memo.workspace_id = source_share.workspace_id AND source_memo.is_deleted = 0
           WHERE source_share.memo_id = ? AND source_share.workspace_id = ?
         )`
      ).bind(actor.actorId, now, now, selectionJson, workspaceId, memoId, workspaceId));
      statements.push(database.prepare(
        `INSERT OR IGNORE INTO memo_share_dependencies (source_share_id, linked_share_id, created_at)
         SELECT source_share.id, linked_share.id, ?
         FROM json_each(?) AS selection
         INNER JOIN memo_shares linked_share ON linked_share.memo_id = json_extract(selection.value, '$.memoId')
           AND linked_share.workspace_id = ?
         INNER JOIN memos linked_memo ON linked_memo.id = linked_share.memo_id
           AND linked_memo.workspace_id = linked_share.workspace_id AND linked_memo.is_deleted = 0
         INNER JOIN memo_shares source_share ON source_share.memo_id = ? AND source_share.workspace_id = ?
         INNER JOIN memos source_memo ON source_memo.id = source_share.memo_id
           AND source_memo.workspace_id = source_share.workspace_id AND source_memo.is_deleted = 0
         WHERE source_share.id <> linked_share.id`
      ).bind(now, selectionJson, workspaceId, memoId, workspaceId));
    }
    await database.batch(statements);

    const created = await database.prepare(
      `SELECT ms.memo_id, ms.token, ms.created_at, ms.updated_at, ms.password_hash, ms.independent
       FROM memo_shares ms
       INNER JOIN memos m ON m.id = ms.memo_id AND m.workspace_id = ms.workspace_id
       WHERE ms.memo_id = ? AND ms.workspace_id = ? AND m.is_deleted = 0
       LIMIT 1`
    ).bind(memoId, workspaceId).first<MemoShareRow>();
    if (!created) return notFound(c, "Memo not found");
    const isNewShare = created.token === sourceToken;
    if (isNewShare) {
      await audit(database, actor.actorType, actor.actorId, "memo.share_create", "memo", memoId, {
        linkedMemoIds: linkedMemoIds ?? [],
      });
    }
    return c.json({ share: mapMemoShare(created) }, isNewShare ? 201 : 200);
  });

  app.patch("/api/v1/memos/:id/share-display-policy", zValidator("json", MemoShareDisplayPolicyUpdateSchema), async (c) => {
    const denied = requireUser(c);
    if (denied) return denied;

    const memoId = c.req.param("id");
    const workspaceId = getWorkspaceId(c);
    const existing = await c.env.storage.db.prepare(
      `SELECT memo_id, token FROM memo_shares WHERE memo_id = ? AND workspace_id = ?`,
    ).bind(memoId, workspaceId).first<{ memo_id: string; token: string }>();
    if (!existing) return notFound(c, "Active share not found");

    const policy = c.req.valid("json").displayPolicy;
    await c.env.storage.db.prepare(
      `UPDATE memo_shares SET display_policy_json = ?, updated_at = ? WHERE memo_id = ? AND workspace_id = ?`,
    ).bind(JSON.stringify(policy), isoNow(), memoId, workspaceId).run();

    const actor = getAuditActor(c);
    await audit(c.env.storage.db, actor.actorType, actor.actorId, "memo.share_display_policy", "memo", memoId, { policy });
    return c.json({ displayPolicy: policy });
  });

  app.get("/api/v1/memos/:id/share-display-policy", async (c) => {
    const denied = requireUser(c);
    if (denied) return denied;

    const row = await c.env.storage.db.prepare(
      `SELECT ms.display_policy_json FROM memo_shares ms WHERE ms.memo_id = ? AND ms.workspace_id = ?`,
    ).bind(c.req.param("id"), getWorkspaceId(c)).first<{ display_policy_json: string | null }>();
    return c.json({
      displayPolicy: parseShareDisplayPolicy(row?.display_policy_json),
    });
  });

  app.patch("/api/v1/memos/:id/share", zValidator("json", MemoShareUpdateSchema), async (c) => {
    const denied = requireUser(c);
    if (denied) return denied;

    const memoId = c.req.param("id");
    const workspaceId = getWorkspaceId(c);
    const existing = await c.env.storage.db.prepare(
      `${selectMemoShareSql} AND EXISTS (
         SELECT 1 FROM memos m WHERE m.id = memo_shares.memo_id AND m.workspace_id = memo_shares.workspace_id AND m.is_deleted = 0
       )`
    ).bind(memoId, workspaceId).first<MemoShareRow>();
    if (!existing) return notFound(c, "Active share not found");

    const now = isoNow();
    const actor = getAuditActor(c);
    if (!c.req.valid("json").passwordProtected) {
      await c.env.storage.db.prepare(
        `UPDATE memo_shares
         SET password_hash = NULL, unlock_failed_count = 0, unlock_window_started_at = NULL,
             unlock_blocked_until = NULL, updated_at = ?
         WHERE memo_id = ? AND workspace_id = ?`
      ).bind(now, memoId, workspaceId).run();
      await audit(c.env.storage.db, actor.actorType, actor.actorId, "memo.share_password_clear", "memo", memoId, {});
      const cleared = await c.env.storage.db.prepare(selectMemoShareSql)
        .bind(memoId, workspaceId).first<MemoShareRow>();
      return c.json({ share: mapMemoShare(cleared ?? { ...existing, password_hash: null, updated_at: now }) });
    }

    const password = generateSharePassword();
    const passwordHash = await hashPassword(password);
    await c.env.storage.db.prepare(
      `UPDATE memo_shares
       SET password_hash = ?, unlock_failed_count = 0, unlock_window_started_at = NULL,
           unlock_blocked_until = NULL, updated_at = ?
       WHERE memo_id = ? AND workspace_id = ?`
    ).bind(passwordHash, now, memoId, workspaceId).run();
    await audit(
      c.env.storage.db,
      actor.actorType,
      actor.actorId,
      existing.password_hash ? "memo.share_password_rotate" : "memo.share_password_set",
      "memo",
      memoId,
      {},
    );
    const updated = await c.env.storage.db.prepare(selectMemoShareSql)
      .bind(memoId, workspaceId).first<MemoShareRow>();
    return c.json({ share: mapMemoShare(updated ?? { ...existing, password_hash: passwordHash, updated_at: now }, password) });
  });

  app.delete("/api/v1/memos/:id/share", async (c) => {
    const denied = requireUser(c);
    if (denied) return denied;

    const memoId = c.req.param("id");
    const workspaceId = getWorkspaceId(c);
    const database = c.env.storage.db;
    const existing = await database.prepare(
      `SELECT id FROM memo_shares WHERE memo_id = ? AND workspace_id = ?`
    ).bind(memoId, workspaceId).first<{ id: string }>();
    if (!existing) return c.json({ ok: true, revokedMemoIds: [] });

    const candidates = await database.prepare(
      `SELECT linked_share.memo_id, linked_share.id AS share_id
       FROM memo_share_dependencies dependency
       INNER JOIN memo_shares linked_share ON linked_share.id = dependency.linked_share_id
       WHERE dependency.source_share_id = ? AND linked_share.workspace_id = ? AND linked_share.independent = 0`
    ).bind(existing.id, workspaceId).all<{ memo_id: string; share_id: string }>();
    const candidateRows = candidates.results ?? [];

    await database.batch([
      database.prepare(
        `DELETE FROM memo_shares
         WHERE workspace_id = ? AND independent = 0
           AND id IN (
             SELECT linked_share.id
             FROM memo_share_dependencies dependency
             INNER JOIN memo_shares source_share ON source_share.id = dependency.source_share_id
             INNER JOIN memo_shares linked_share ON linked_share.id = dependency.linked_share_id
             WHERE source_share.id = ? AND linked_share.workspace_id = ?
           )
           AND NOT EXISTS (
             SELECT 1 FROM memo_share_dependencies other_dependency
             INNER JOIN memo_shares other_source ON other_source.id = other_dependency.source_share_id
             INNER JOIN memos other_source_memo ON other_source_memo.id = other_source.memo_id
               AND other_source_memo.workspace_id = other_source.workspace_id
             WHERE other_dependency.linked_share_id = memo_shares.id
               AND other_dependency.source_share_id <> ?
               AND other_source_memo.is_deleted = 0
           )`
      ).bind(workspaceId, existing.id, workspaceId, existing.id),
      database.prepare("DELETE FROM memo_shares WHERE id = ? AND workspace_id = ?")
        .bind(existing.id, workspaceId),
    ]);

    const revokedMemoIds: string[] = [];
    for (let offset = 0; offset < candidateRows.length; offset += 80) {
      const batch = candidateRows.slice(offset, offset + 80);
      const stillShared = await database.prepare(
        `SELECT memo_id, id AS share_id FROM memo_shares
         WHERE workspace_id = ? AND memo_id IN (${batch.map(() => "?").join(", ")})`
      ).bind(workspaceId, ...batch.map((row) => row.memo_id)).all<{ memo_id: string; share_id: string }>();
      const currentShares = new Map(stillShared.results.map((row) => [row.memo_id, row.share_id]));
      for (const row of batch) {
        if (currentShares.get(row.memo_id) !== row.share_id) revokedMemoIds.push(row.memo_id);
      }
    }

    const actor = getAuditActor(c);
    await audit(database, actor.actorType, actor.actorId, "memo.share_revoke", "memo", memoId, { revokedMemoIds });
    return c.json({ ok: true, revokedMemoIds: [...new Set(revokedMemoIds)] });
  });
};
