import {
  createExcerpt,
  DeleteMemosSchema,
  docToMarkdown,
  docToText,
  MemoCreateSchema,
  MergeMemosSchema,
  MEMO_REVISION_RETENTION_LIMIT,
  MemoUpdateSchema,
  MoveMemosSchema,
  type MemoDetail,
  type MemoEditSession,
  type MemoRevision,
  type MemoStatus,
  type MemoUpdateInput,
  type TiptapDoc,
} from "@edgeever/shared";
import { zValidator } from "@hono/zod-validator";
import type { Hono } from "hono";
import { z } from "zod";
import type { AppContext, AppEnv, AuditActor, Bindings } from "./api-context";
import { AppError } from "./app-error";
import { apiError, notFound } from "./http-errors";
import type { ListMemosInput, ListMemosResult } from "./memo-list-service";
import type { reuploadMemoRecord } from "./memo-service";
import { resolveMemoAccess, type SharedAccess } from "./group-service";
import {
  listCollabPeers,
  releaseCollabPresence,
  touchCollabPresence,
} from "./collab-presence-service";
import {
  applyShareDisplayPolicyToDoc,
  isDefaultShareDisplayPolicy,
  parseShareDisplayPolicy,
  type ShareDisplayPolicy,
} from "./share-display-policy";
import type {
  MemoRevisionContentFilter,
  MemoRevisionRestoreCollab,
} from "./memo-revision-service";
import { getActorLabel, getAuditActor, getWorkspaceId, requireScopes } from "./request-auth";
import type { DatabaseAdapter } from "./storage-contract";

const MemoReuploadSchema = MemoCreateSchema.pick({
  notebookId: true, title: true, contentMarkdown: true, tags: true, status: true, createdAt: true, updatedAt: true,
}).extend({
  contentJson: z.object({ type: z.literal("doc"), content: z.array(z.unknown()) }).passthrough().optional(),
  isPinned: MemoUpdateSchema.shape.isPinned,
  isArchived: z.boolean().optional(),
  theme: MemoUpdateSchema.shape.theme,
}).strict().refine((input) => input.contentJson !== undefined || input.contentMarkdown !== undefined);

type MemoRouteDependencies = {
  clampNumber: (value: number, min: number, max: number) => number;
  createMemo: (
    database: DatabaseAdapter,
    workspaceId: string,
    input: {
      creationId?: string;
      notebookId: string;
      status?: MemoStatus | null;
      title?: string;
      contentMarkdown?: string;
      tags?: string[];
      createdAt?: string;
      updatedAt?: string;
    },
    actor: AuditActor,
    actorLabel: string,
  ) => Promise<MemoDetail>;
  reuploadMemo: typeof reuploadMemoRecord;
  createMemoEditSession: (
    context: AppContext,
    memoId: string,
    workspaceId?: string,
  ) => Promise<MemoEditSession | null>;
  deleteMemo: (
    environment: Bindings,
    workspaceId: string,
    memoId: string,
    permanent: boolean,
    actor: AuditActor,
  ) => Promise<void>;
  deleteMemos: (
    environment: Bindings,
    workspaceId: string,
    memoIds: string[],
    permanent: boolean,
    actor: AuditActor,
  ) => Promise<number>;
  emptyTrash: (environment: Bindings, workspaceId: string, actor: AuditActor) => Promise<number>;
  getMemoDetail: (
    database: DatabaseAdapter,
    workspaceId: string,
    memoId: string,
    includeDeleted?: boolean,
  ) => Promise<MemoDetail | null>;
  listMemoRevisions: (
    database: DatabaseAdapter,
    workspaceId: string,
    memoId: string,
    limit: number,
    contentFilter?: MemoRevisionContentFilter,
  ) => Promise<MemoRevision[]>;
  listMemos: (database: DatabaseAdapter, input: ListMemosInput) => Promise<ListMemosResult>;
  mergeMemos: (
    database: DatabaseAdapter,
    workspaceId: string,
    input: { memoIds: string[]; notebookId?: string; title?: string },
    actor: AuditActor,
    actorLabel: string,
  ) => Promise<MemoDetail>;
  moveMemos: (
    database: DatabaseAdapter,
    workspaceId: string,
    memoIds: string[],
    notebookId: string,
    actor: AuditActor,
    actorLabel: string,
  ) => Promise<number>;
  restoreMemo: (
    database: DatabaseAdapter,
    workspaceId: string,
    memoId: string,
    actor: AuditActor,
  ) => Promise<MemoDetail>;
  restoreMemoRevision: (
    database: DatabaseAdapter,
    workspaceId: string,
    memoId: string,
    revisionId: string,
    actor: AuditActor,
    actorLabel: string,
    collabRestore?: MemoRevisionRestoreCollab | null,
  ) => Promise<MemoDetail>;
  updateMemo: (
    database: DatabaseAdapter,
    workspaceId: string,
    memoId: string,
    input: MemoUpdateInput,
    actor: AuditActor,
    actorLabel: string,
    requireEditSession: boolean,
    collabRestore?: MemoRevisionRestoreCollab | null,
  ) => Promise<
    | { memo: MemoDetail; error?: never; message?: never; status?: never; details?: never }
    | { error: string; message: string; status?: number; details?: Record<string, unknown> }
  >;
};

const handleAppError = (context: AppContext, error: unknown) => {
  if (error instanceof AppError) {
    return apiError(context, error.code, error.message, error.status);
  }
  throw error;
};

// Notes shared into a group live in the author's workspace, so every memo route
// resolves the workspace the memo really belongs to and checks the share grant
// separately. Owners keep the exact behaviour they had before.
const resolveMemoScope = async (
  context: AppContext,
  memoId: string,
): Promise<{ access: SharedAccess } | { response: Response }> => {
  const auth = context.get("auth");
  const access = await resolveMemoAccess(context.env.storage.db, {
    userId: auth?.actorId ?? "",
    ownWorkspaceId: getWorkspaceId(context),
    memoId,
  });
  if (!access) return { response: notFound(context, "Memo not found") };
  if (!access.canRead) return { response: notFound(context, "Memo not found") };
  return { access };
};

const resolveNonDefaultShareDisplayPolicy = async (
  context: AppContext,
  access: SharedAccess,
): Promise<ShareDisplayPolicy | null> => {
  if (access.isOwner || !access.shareId) return null;
  const shareRow = await context.env.storage.db
    .prepare(`SELECT display_policy_json FROM group_shares WHERE id = ?`)
    .bind(access.shareId)
    .first<{ display_policy_json: string | null }>();
  const policy = parseShareDisplayPolicy(shareRow?.display_policy_json);
  return isDefaultShareDisplayPolicy(policy) ? null : policy;
};

const filterMemoForShare = (
  memo: MemoDetail,
  policy: ShareDisplayPolicy,
): MemoDetail => {
  const contentJson = applyShareDisplayPolicyToDoc(memo.contentJson, policy) as MemoDetail["contentJson"];
  if (contentJson === memo.contentJson) return memo;
  const contentMarkdown = docToMarkdown(contentJson);
  const contentText = docToText(contentJson);
  return {
    ...memo,
    contentJson,
    contentMarkdown,
    contentText,
    excerpt: createExcerpt(contentText),
  };
};

export const registerMemoRoutes = (
  app: Hono<AppEnv>,
  dependencies: MemoRouteDependencies,
) => {
  app.get("/api/v1/memos", async (context) => {
    const denied = requireScopes(context, "read:memos");
    if (denied) return denied;

    return context.json(await dependencies.listMemos(context.env.storage.db, {
      workspaceId: getWorkspaceId(context),
      notebookId: context.req.query("notebookId"),
      includeNotebookDescendants: context.req.query("includeDescendants") === "1",
      query: context.req.query("q"),
      searchId: context.req.query("searchId") === undefined ? undefined : context.req.query("searchId") === "1",
      searchTitle: context.req.query("searchTitle") === undefined ? undefined : context.req.query("searchTitle") === "1",
      searchContent: context.req.query("searchContent") === undefined ? undefined : context.req.query("searchContent") === "1",
      searchTags: context.req.query("searchTags") === undefined ? undefined : context.req.query("searchTags") === "1",
      caseSensitive: context.req.query("caseSensitive") === undefined ? undefined : context.req.query("caseSensitive") === "1",
      wholeWord: context.req.query("wholeWord") === undefined ? undefined : context.req.query("wholeWord") === "1",
      tag: context.req.query("tag"),
      includeTrash: context.req.query("trash") === "1",
      sort: context.req.query("sort"),
      filter: context.req.query("filter"),
      limit: Number(context.req.query("limit") ?? 100),
      cursor: context.req.query("cursor"),
    }));
  });

  app.post("/api/v1/memos", zValidator("json", MemoCreateSchema), async (context) => {
    const denied = requireScopes(context, "write:memos");
    if (denied) return denied;

    try {
      const memo = await dependencies.createMemo(
        context.env.storage.db,
        getWorkspaceId(context),
        context.req.valid("json"),
        getAuditActor(context),
        getActorLabel(context),
      );
      return context.json({ memo }, 201);
    } catch (error) {
      return handleAppError(context, error);
    }
  });

  app.post("/api/v1/memos/:id/reupload", async (context) => {
    const denied = requireScopes(context, "write:memos");
    if (denied) return denied;

    const type = context.req.header("Content-Type")?.split(";")[0]?.trim().toLowerCase();
    const body = type === "application/json" ? await context.req.json().catch(() => null) : null;
    const snapshot = MemoReuploadSchema.safeParse(body);
    if (!snapshot.success) return apiError(context, "invalid_memo_snapshot", "Invalid memo snapshot.", 400);

    try {
      const memo = await dependencies.reuploadMemo(
        context.env.storage.db,
        getWorkspaceId(context),
        context.req.param("id"),
        snapshot.data,
        getAuditActor(context),
        getActorLabel(context),
      );
      return context.json({ memo }, 201);
    } catch (error) {
      return handleAppError(context, error);
    }
  });

  app.get("/api/v1/memos/:id", async (context) => {
    const denied = requireScopes(context, "read:memos");
    if (denied) return denied;

    const scope = await resolveMemoScope(context, context.req.param("id"));
    if ("response" in scope) return scope.response;

    let memo = await dependencies.getMemoDetail(
      context.env.storage.db,
      scope.access.workspaceId,
      context.req.param("id"),
      context.req.query("includeDeleted") === "1" && scope.access.isOwner,
    );
    if (!memo) return notFound(context, "Memo not found");

    // Group shares honour the share's display policy: the audience-visible
    // document is filtered server-side, exactly like public link shares.
    // Owners and personal reads never pass through this branch.
    let displayPolicy: ShareDisplayPolicy | null = null;
    const policy = await resolveNonDefaultShareDisplayPolicy(context, scope.access);
    if (policy) {
      memo = { ...memo, contentJson: applyShareDisplayPolicyToDoc(memo.contentJson, policy) as typeof memo.contentJson };
      displayPolicy = policy;
    }

    // Group-shared notes live in the author's workspace. Tell the client so it
    // keeps them out of the viewer's own notebooks until they save a copy.
    return context.json({
      memo,
      ...(scope.access.isOwner ? {} : {
        access: {
          shared: true,
          canEdit: scope.access.canEdit,
          groupId: scope.access.groupId,
          groupName: scope.access.groupName,
          allowCopy: scope.access.allowCopy,
          authorUsername: scope.access.authorUsername,
          authorDisplayName: scope.access.authorDisplayName,
        },
        ...(displayPolicy ? { displayPolicy } : {}),
      }),
    });
  });

  app.post("/api/v1/memos/:id/edit-sessions", async (context) => {
    const denied = requireScopes(context, "write:memos");
    if (denied) return denied;

    const scope = await resolveMemoScope(context, context.req.param("id"));
    if ("response" in scope) return scope.response;
    if (!scope.access.canEdit) {
      return apiError(context, "shared_read_only", "This note is shared with you for reading only.", 403);
    }

    const editSession = await dependencies.createMemoEditSession(
      context,
      context.req.param("id"),
      scope.access.workspaceId,
    );
    return editSession
      ? context.json({ editSession })
      : notFound(context, "Memo not found");
  });

  app.post("/api/v1/memos/batch/move", zValidator("json", MoveMemosSchema), async (context) => {
    const denied = requireScopes(context, "write:memos");
    if (denied) return denied;

    const input = context.req.valid("json");
    try {
      const moved = await dependencies.moveMemos(
        context.env.storage.db,
        getWorkspaceId(context),
        input.memoIds,
        input.notebookId,
        getAuditActor(context),
        getActorLabel(context),
      );
      return context.json({ ok: true, moved });
    } catch (error) {
      return handleAppError(context, error);
    }
  });

  app.post("/api/v1/memos/batch/delete", zValidator("json", DeleteMemosSchema), async (context) => {
    const denied = requireScopes(context, "write:memos");
    if (denied) return denied;

    const input = context.req.valid("json");
    try {
      const deleted = await dependencies.deleteMemos(
        context.env,
        getWorkspaceId(context),
        input.memoIds,
        Boolean(input.permanent),
        getAuditActor(context),
      );
      return context.json({ ok: true, deleted });
    } catch (error) {
      return handleAppError(context, error);
    }
  });

  app.delete("/api/v1/memos/trash/empty", async (context) => {
    const denied = requireScopes(context, "write:memos");
    if (denied) return denied;

    const deleted = await dependencies.emptyTrash(
      context.env,
      getWorkspaceId(context),
      getAuditActor(context),
    );
    return context.json({ ok: true, deleted });
  });

  app.get("/api/v1/memos/:id/revisions", async (context) => {
    const denied = requireScopes(context, "read:memos");
    if (denied) return denied;

    try {
      const scope = await resolveMemoScope(context, context.req.param("id"));
      if ("response" in scope) return scope.response;

      // Old versions must not leak blocks the author hid from this audience.
      const policy = await resolveNonDefaultShareDisplayPolicy(context, scope.access);
      const contentFilter: MemoRevisionContentFilter | undefined = policy
        ? (contentJson) => applyShareDisplayPolicyToDoc(contentJson, policy) as TiptapDoc
        : undefined;

      const revisions = await dependencies.listMemoRevisions(
        context.env.storage.db,
        scope.access.workspaceId,
        context.req.param("id"),
        dependencies.clampNumber(
          Number(context.req.query("limit") ?? MEMO_REVISION_RETENTION_LIMIT),
          1,
          MEMO_REVISION_RETENTION_LIMIT,
        ),
        contentFilter,
      );
      return context.json({ revisions });
    } catch (error) {
      return handleAppError(context, error);
    }
  });

  app.post("/api/v1/memos/:id/revisions/:revisionId/restore", async (context) => {
    const denied = requireScopes(context, "write:memos");
    if (denied) return denied;

    try {
      const scope = await resolveMemoScope(context, context.req.param("id"));
      if ("response" in scope) return scope.response;
      if (!scope.access.canEdit) {
        return apiError(context, "shared_read_only", "This note is shared with you for reading only.", 403);
      }

      let memo = await dependencies.restoreMemoRevision(
        context.env.storage.db,
        scope.access.workspaceId,
        context.req.param("id"),
        context.req.param("revisionId"),
        getAuditActor(context),
        getActorLabel(context),
        context.env.collabRestore ?? null,
      );
      // The restored body is the raw note; a non-owner must not receive blocks
      // the share policy hides just because they restored a version.
      const policy = await resolveNonDefaultShareDisplayPolicy(context, scope.access);
      if (policy) memo = filterMemoForShare(memo, policy);
      return context.json({ memo });
    } catch (error) {
      return handleAppError(context, error);
    }
  });

  const updateMemo = async (context: AppContext, memoId: string, input: MemoUpdateInput) => {
    const scope = await resolveMemoScope(context, memoId);
    if ("response" in scope) return scope.response;
    if (!scope.access.canEdit) {
      return apiError(context, "shared_read_only", "This note is shared with you for reading only.", 403);
    }

    // A shared editor writes the note body; moving someone else's note into
    // another notebook stays with the author.
    const effectiveInput = scope.access.isOwner ? input : { ...input, notebookId: undefined };

    const result = await dependencies.updateMemo(
      context.env.storage.db,
      scope.access.workspaceId,
      memoId,
      effectiveInput,
      getAuditActor(context),
      getActorLabel(context),
      true,
      context.env.collabRestore ?? null,
    );
    if ("error" in result) {
      return context.json(
        {
          error: {
            code: result.error,
            message: result.message,
            ...(result.details ? { details: result.details } : {}),
          },
        },
        (result.status ?? (result.error === "not_found" ? 404 : 409)) as 400,
      );
    }
    return context.json({ memo: result.memo });
  };

  app.patch("/api/v1/memos/:id", zValidator("json", MemoUpdateSchema), async (context) => {
    const denied = requireScopes(context, "write:memos");
    if (denied) return denied;
    return updateMemo(context, context.req.param("id"), context.req.valid("json"));
  });

  app.post("/api/v1/memos/:id/save", zValidator("json", MemoUpdateSchema), async (context) => {
    const denied = requireScopes(context, "write:memos");
    if (denied) return denied;
    return updateMemo(context, context.req.param("id"), context.req.valid("json"));
  });

  app.delete("/api/v1/memos/:id", async (context) => {
    const denied = requireScopes(context, "write:memos");
    if (denied) return denied;

    try {
      await dependencies.deleteMemo(
        context.env,
        getWorkspaceId(context),
        context.req.param("id"),
        context.req.query("permanent") === "1",
        getAuditActor(context),
      );
      return context.json({ ok: true });
    } catch (error) {
      return handleAppError(context, error);
    }
  });

  app.post("/api/v1/memos/:id/restore", async (context) => {
    const denied = requireScopes(context, "write:memos");
    if (denied) return denied;

    try {
      const memo = await dependencies.restoreMemo(
        context.env.storage.db,
        getWorkspaceId(context),
        context.req.param("id"),
        getAuditActor(context),
      );
      return context.json({ memo });
    } catch (error) {
      return handleAppError(context, error);
    }
  });

  app.post("/api/v1/memos/merge", zValidator("json", MergeMemosSchema), async (context) => {
    const denied = requireScopes(context, "write:memos");
    if (denied) return denied;

    try {
      const memo = await dependencies.mergeMemos(
        context.env.storage.db,
        getWorkspaceId(context),
        context.req.valid("json"),
        getAuditActor(context),
        getActorLabel(context),
      );
      return context.json({ memo }, 201);
    } catch (error) {
      return handleAppError(context, error);
    }
  });

  // --- Yuque-style collaboration presence ---
  // Advisory only: the optimistic-lock save path stays authoritative. The
  // heartbeat lets every open editor show who else is writing right now.

  const collabScope = async (context: AppContext, memoId: string, write: boolean) => {
    const denied = requireScopes(context, write ? "write:memos" : "read:memos");
    if (denied) return denied;
    const scope = await resolveMemoScope(context, memoId);
    if ("response" in scope) return scope.response;
    if (write && !scope.access.canEdit) {
      return apiError(context, "shared_read_only", "This note is shared with you for reading only.", 403);
    }
    return null;
  };

  app.post("/api/v1/memos/:id/collab-heartbeat", async (context) => {
    const denied = await collabScope(context, context.req.param("id"), true);
    if (denied) return denied;

    const memoId = context.req.param("id");
    const auth = context.get("auth");
    await touchCollabPresence(context.env.storage.db, {
      memoId,
      actorId: auth?.actorId ?? "",
      actorType: auth?.actorType === "agent" ? "agent" : "user",
      displayName: auth?.displayName ?? auth?.username ?? null,
    });
    const peers = await listCollabPeers(context.env.storage.db, memoId, auth?.actorId ?? "");
    return context.json({ peers });
  });

  app.get("/api/v1/memos/:id/collab-state", async (context) => {
    const denied = await collabScope(context, context.req.param("id"), false);
    if (denied) return denied;

    const memoId = context.req.param("id");
    const auth = context.get("auth");
    const peers = await listCollabPeers(context.env.storage.db, memoId, auth?.actorId ?? "");
    return context.json({ peers });
  });

  app.post("/api/v1/memos/:id/collab-release", async (context) => {
    const denied = await collabScope(context, context.req.param("id"), false);
    if (denied) return denied;

    const memoId = context.req.param("id");
    const auth = context.get("auth");
    await releaseCollabPresence(context.env.storage.db, memoId, auth?.actorId ?? "");
    return context.json({ ok: true });
  });

  // --- Realtime collaboration socket handshake ---
  // A browser cannot set custom headers on a websocket upgrade, and the socket
  // runtime must not re-implement authentication or share permissions. So the
  // socket replays its upgrade request against this endpoint with the same
  // cookie and only joins the note's CRDT room once this answers.
  app.get("/api/v1/memos/:id/collab-session", async (context) => {
    const denied = requireScopes(context, "read:memos");
    if (denied) return denied;

    const scope = await resolveMemoScope(context, context.req.param("id"));
    if ("response" in scope) return scope.response;

    const auth = context.get("auth");
    return context.json({
      memoId: context.req.param("id"),
      canEdit: scope.access.canEdit,
      workspaceId: scope.access.workspaceId,
      groupId: scope.access.groupId,
      groupName: scope.access.groupName,
      actorId: auth?.actorId ?? null,
      actorType: auth?.actorType ?? "user",
      displayName: auth?.displayName ?? auth?.username ?? null,
      accountType: auth?.accountType ?? "user",
    });
  });
};
