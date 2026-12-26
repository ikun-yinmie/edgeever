import { markdownToDoc, type MemoDetail, type MemoRevision, type MemoStatus, type MemoSummary, type MemoTemplate, type Notebook, type Resource, type ResourceListItem, type ResourceStorageSummary, type TagSummary, type TiptapDoc } from "@edgeever/shared";
import type { ShareDisplayPolicySummary, SharedMemoAccess } from "@edgeever/client";
import { api } from "@/lib/api";
import {
  getLocalMemo,
  isLocalMirrorInitialized,
  listLocalMemos,
  listLocalNotebooks,
  listLocalTemplates,
  putLocalTemplate,
  deleteLocalTemplate,
  listLocalTags,
  applyLocalTagRename,
  applyLocalTagDelete,
  applyLocalMemoMove,
  applyLocalMemoDeleteBatch,
  applyLocalEmptyTrash,
  listLocalTrashedMemoIds,
  applyLocalMemoPin,
  updateLocalNotebook,
  deleteLocalNotebook,
  createLocalNotebook,
  createLocalTemplate,
  updateLocalTemplate,
  mergeLocalMemos,
  listLocalMemoRevisions,
  getLocalMemoRevision,
  putLocalMemoRevisions,
  listLocalResources,
  replaceLocalResources,
  putLocalResource,
  renameLocalResource,
  deleteLocalResource,
  createLocalResource,
  putLocalMemo,
  putLocalMemoIfNotStale,
  projectLocalMemoMetadata,
  applyLocalMemoStatus,
  removeLocalMemo,
  putLocalNotebook,
  putLocalMemoUpdate,
  restoreLocalMemo,
  isLocalMemoId,
  syncLocalMirror,
  type LocalMemoListParams,
  type LocalMemoListResponse,
} from "@/lib/local-mirror";
import { cancelUnsyncedMemoCreates, discardWebMemoConflict, getMemoUpdateQueueId, hasQueuedMemoCreate, putMemoUpdateQueueItem, queueLocalAction, queueMemoCreate, queueMemoDelete, queueMemoRestore, queueMemoUpdate } from "@/lib/sync-queue";
import { localDb, type MemoUpdateSyncPayload } from "@/lib/local-db";
import { runLocalDatabaseOperationWithRecovery } from "@/lib/local-database-recovery";
import { createDesktopRepository } from "@/lib/desktop-repository";
import { isBrowserOffline } from "@/lib/network-status";
import { notifySyncQueueDeferred } from "@/lib/sync-events";
import { isActiveLocalMemoUpdateStatus, shouldAcceptRemoteMemoDetail } from "@/lib/memo-detail-freshness";
import { cacheLocalResourceBytes, getCachedLocalResourceBytes } from "@/lib/local-resource-cache";
import {
  SyncPausedError,
  canPullFromServer,
  canPushToServer,
  requireSyncDirection,
  setActiveSyncScope,
} from "@/lib/sync-preferences";
import { withRepositoryMutationEvents } from "@/lib/repository-events";

export type EdgeEverRepository = {
  listNotebooks(): Promise<{ notebooks: Notebook[] }>;
  createNotebook(input: { name: string; parentId?: string | null }): Promise<{ notebook: Notebook }>;
  updateNotebook(notebookId: string, input: { name?: string; parentId?: string | null; sortOrder?: number }): Promise<{ notebook: Notebook }>;
  deleteNotebook(notebookId: string): Promise<{ ok: true }>;
  restoreNotebook(notebookId: string): Promise<{ notebook: Notebook }>;
  listTemplates(): Promise<{ templates: MemoTemplate[] }>;
  createTemplate(input: { name: string; description?: string | null; memoId?: string; title?: string | null; contentMarkdown?: string; tags?: string[] }): Promise<{ template: MemoTemplate }>;
  updateTemplate(templateId: string, input: { name?: string; description?: string | null; title?: string | null; contentMarkdown?: string; tags?: string[] }): Promise<{ template: MemoTemplate }>;
  deleteTemplate(templateId: string): Promise<{ ok: true }>;
  useTemplate(templateId: string, notebookId: string): Promise<{ memo: MemoDetail }>;
  uploadMemoResource(memoId: string, file: File): Promise<{ resource: Resource }>;
  readResource(resourceId: string): Promise<Blob>;
  updateResource(resourceId: string, file: File, expectedContentHash: string): Promise<{ resource: Resource }>;
  listResources(): Promise<{ resources: ResourceListItem[]; summary: ResourceStorageSummary }>;
  renameResource(resourceId: string, filename: string): Promise<{ resource: Resource }>;
  deleteResource(resourceId: string): Promise<{ ok: true }>;
  listTags(params?: { query?: string; limit?: number; offset?: number }): Promise<{ tags: TagSummary[]; totalCount?: number; nextOffset?: number | null }>;
  renameTag(tag: string, name: string): Promise<{ ok: true; updated: number }>;
  deleteTag(tag: string): Promise<{ ok: true; updated: number }>;
  moveMemos(input: { memoIds: string[]; notebookId: string }): Promise<{ ok: true; moved: number }>;
  deleteMemos(input: { memoIds: string[]; permanent?: boolean }): Promise<{ ok: true; deleted: number }>;
  emptyTrash(): Promise<{ ok: true; deleted: number }>;
  pinMemos(input: { memoIds: string[]; isPinned: boolean }): Promise<{ ok: true; updated: number }>;
  setMemoTheme(memoId: string, theme: string | null): Promise<{ memo: MemoDetail }>;
  setMemoStatus(memoId: string, status: MemoStatus | null): Promise<MemoDetail>;
  mergeMemos(input: { memoIds: string[]; notebookId?: string; title?: string }): Promise<{ memo: MemoDetail }>;
  listMemos(params: LocalMemoListParams): Promise<LocalMemoListResponse>;
  getMemo(memoId: string, includeDeleted?: boolean): Promise<{ memo: MemoDetail; displayPolicy?: ShareDisplayPolicySummary | null; access?: SharedMemoAccess }>;
  createMemo(input: { notebookId: string; title?: string; contentJson?: TiptapDoc; contentMarkdown?: string; tags?: string[]; status?: MemoStatus | null }): Promise<{ memo: MemoDetail }>;
  updateMemo(memo: MemoDetail, input: Omit<MemoUpdateSyncPayload, "memoId">): Promise<{ memo: MemoDetail; queued: true }>;
  /**
   * Drop the local conflicted draft for a note and replace the local copy with
   * the authoritative cloud memo so the editor can rehydrate cleanly.
   */
  adoptCloudMemo(memoId: string): Promise<{ memo: MemoDetail }>;
  deleteMemo(memoId: string, permanent?: boolean): Promise<{ ok: true }>;
  restoreMemo(memoId: string): Promise<{ memo: MemoDetail; queued: true }>;
  listMemoRevisions(memoId: string): Promise<{ revisions: MemoRevision[] }>;
  restoreMemoRevision(memoId: string, revisionId: string, options?: { remote?: boolean }): Promise<{ memo: MemoDetail }>;
  sync(): Promise<{ bootstrapped: boolean; changed: number }>;
};

const LOCAL_MEMO_READ_TIMEOUT_MS = 300;

/**
 * Page params for the memo list. Local mirrors page by numeric offset while a
 * cold web mirror reads the API's opaque keyset cursors; keep both so the
 * remote fallback never re-requests the first page.
 */
export const resolveMemoListPageParams = (pageParam: string | null) => {
  const isNumericOffset = pageParam !== null && /^\d+$/.test(pageParam);
  return {
    offset: isNumericOffset ? Number(pageParam) : 0,
    cursor: pageParam !== null && !isNumericOffset ? pageParam : null,
  };
};

const getLocalMemoWithoutBlocking = (scope: string, memoId: string) =>
  Promise.race([
    getLocalMemo(scope, memoId),
    new Promise<null>((resolve) => {
      globalThis.setTimeout(() => resolve(null), LOCAL_MEMO_READ_TIMEOUT_MS);
    }),
  ]);

const cacheMemoWithoutBlocking = (scope: string, memo: MemoDetail) => {
  // Never let a lagging detail response overwrite a row saved more recently
  // (the standalone mobile editor caches its save before returning here).
  void putLocalMemoIfNotStale(scope, memo).catch(() => {
    // Cache persistence must never prevent a remote detail from rendering.
  });
};

const hasActiveLocalMemoUpdate = async (memoId: string) => {
  const item = await localDb.syncQueue.get(getMemoUpdateQueueId(memoId));
  return isActiveLocalMemoUpdateStatus(item?.status);
};

const reconcileLocalTemplates = async (
  scope: string,
  remoteTemplates: MemoTemplate[],
): Promise<MemoTemplate[]> => {
  const [local, queuedItems] = await Promise.all([
    listLocalTemplates(scope),
    localDb.syncQueue.filter((item) => item.scope === scope && item.kind.startsWith("template.")).toArray(),
  ]);
  const localById = new Map(local.templates.map((template) => [template.id, template]));
  const pendingUpsertIds = new Set(
    queuedItems
      .filter((item) => item.kind === "template.create" || item.kind === "template.update")
      .map((item) => item.memoId),
  );
  const pendingDeleteIds = new Set(
    queuedItems.filter((item) => item.kind === "template.delete").map((item) => item.memoId),
  );
  const reconciled = new Map<string, MemoTemplate>();

  for (const remote of remoteTemplates) {
    if (pendingDeleteIds.has(remote.id)) continue;
    reconciled.set(remote.id, pendingUpsertIds.has(remote.id) ? localById.get(remote.id) ?? remote : remote);
  }
  for (const templateId of pendingUpsertIds) {
    const localTemplate = localById.get(templateId);
    if (localTemplate) reconciled.set(templateId, localTemplate);
  }

  const templates = [...reconciled.values()].sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  await localDb.transaction("rw", localDb.templates, async () => {
    await localDb.templates.where("scope").equals(scope).delete();
    if (templates.length > 0) {
      await localDb.templates.bulkPut(templates.map((template) => ({ ...template, scope })));
    }
  });
  return templates;
};

/**
 * Persist and surface a remote detail only when it is strictly fresher than the
 * local mirror (and no memo.update is still waiting to push). Returns the
 * accepted snapshot with current metadata, or false when it was rejected.
 */
const acceptRemoteMemoDetail = async (
  scope: string,
  remote: MemoDetail,
  local: MemoDetail | null | undefined,
  options: { emitRefreshEvent?: boolean } = {},
) => {
  // Re-read local + queue at decision time: a save may land during the network RTT.
  // Use the non-blocking local read so a stuck IndexedDB never freezes getMemo.
  const [latestLocal, pendingLocalUpdate] = await Promise.all([
    getLocalMemoWithoutBlocking(scope, remote.id),
    hasActiveLocalMemoUpdate(remote.id),
  ]);
  const baseline = latestLocal ?? local ?? null;
  if (!shouldAcceptRemoteMemoDetail(baseline, remote, { hasPendingLocalUpdate: pendingLocalUpdate })) {
    return false;
  }

  const projected = await projectLocalMemoMetadata(scope, remote);
  cacheMemoWithoutBlocking(scope, projected);
  if (options.emitRefreshEvent) {
    window.dispatchEvent(new CustomEvent("edgeever:memo-detail-refreshed", { detail: projected }));
  }
  return projected;
};

/**
 * A note shared through a group lives in its author's workspace. Its copy in
 * the local mirror would surface inside the viewer's own notebooks (usually
 * the inbox), so group-shared notes are never written into the mirror — the
 * editor renders them straight from the API response.
 */
const isOwnWorkspaceMemo = async (scope: string, memo: MemoDetail) => {
  const local = await getLocalMemoWithoutBlocking(scope, memo.id);
  if (local) return true;
  const notebooks = await localDb.notebooks.where("scope").equals(scope).toArray();
  return notebooks.some((notebook) => notebook.id === memo.notebookId);
};

export const createWebRepository = (scope: string): EdgeEverRepository => {
  const isOffline = isBrowserOffline;

  return ({
  async listNotebooks() {
    const local = await listLocalNotebooks(scope);
    const pullAllowed = canPullFromServer(scope);
    if (local.notebooks.length > 0 || isOffline() || !pullAllowed) {
      if (!isOffline() && pullAllowed) void api.listNotebooks().then((remote) => Promise.all(remote.notebooks.map((notebook) => putLocalNotebook(scope, notebook)))).catch(() => {});
      return local;
    }

    const remote = await api.listNotebooks();
    await Promise.all(remote.notebooks.map((notebook) => putLocalNotebook(scope, notebook)));
    return remote;
  },

  async createNotebook(input) {
    const notebook = await createLocalNotebook(scope, input);
    await queueLocalAction(scope, "notebook.create", notebook.id, { ...input, temporaryId: notebook.id });
    window.dispatchEvent(new CustomEvent("edgeever:sync-queue-changed"));
    return { notebook };
  },

  async updateNotebook(notebookId, input) {
    const local = await updateLocalNotebook(scope, notebookId, input);
    if (!local) {
      if (isOffline()) throw new Error("Notebook is not available in the local mirror");
      const result = await api.updateNotebook(notebookId, input);
      await putLocalNotebook(scope, result.notebook);
      return result;
    }
    await queueLocalAction(scope, "notebook.update", notebookId, { notebookId, ...input });
    window.dispatchEvent(new CustomEvent("edgeever:sync-queue-changed"));
    return { notebook: local };
  },

  async deleteNotebook(notebookId) {
    await deleteLocalNotebook(scope, notebookId);
    await queueLocalAction(scope, "notebook.delete", notebookId, { notebookId });
    window.dispatchEvent(new CustomEvent("edgeever:sync-queue-changed"));
    return { ok: true as const };
  },

  restoreNotebook: async (notebookId) => {
    requireSyncDirection("push", scope);
    if (isOffline()) throw new Error("Notebook restore requires a connection");
    const result = await api.restoreNotebook(notebookId);
    await putLocalNotebook(scope, result.notebook);
    return result;
  },

  async listTemplates() {
    const local = await listLocalTemplates(scope);
    if (isOffline() || !canPullFromServer(scope)) return local;
    try {
      const remote = await api.listTemplates();
      return { templates: await reconcileLocalTemplates(scope, remote.templates) };
    } catch {
      return local;
    }
  },
  createTemplate: async (input) => {
    const template = await createLocalTemplate(scope, input);
    await queueLocalAction(scope, "template.create", template.id, { ...input, temporaryId: template.id });
    window.dispatchEvent(new CustomEvent("edgeever:sync-queue-changed"));
    return { template };
  },
  updateTemplate: async (templateId, input) => {
    const template = await updateLocalTemplate(scope, templateId, input);
    if (!template) {
      requireSyncDirection("push", scope);
      if (isOffline()) throw new Error("Template is not available in the local mirror");
      const result = await api.updateTemplate(templateId, input);
      await putLocalTemplate(scope, result.template);
      return result;
    }
    await queueLocalAction(scope, "template.update", templateId, { templateId, ...input });
    window.dispatchEvent(new CustomEvent("edgeever:sync-queue-changed"));
    return { template };
  },
  deleteTemplate: async (templateId) => {
    await deleteLocalTemplate(scope, templateId);
    await queueLocalAction(scope, "template.delete", templateId, { templateId });
    window.dispatchEvent(new CustomEvent("edgeever:sync-queue-changed"));
    return { ok: true as const };
  },
  useTemplate: async (templateId, notebookId) => {
    const template = (await listLocalTemplates(scope)).templates.find((candidate) => candidate.id === templateId);
    if (!template) {
      requireSyncDirection("pull", scope);
      requireSyncDirection("push", scope);
      if (isOffline()) throw new Error("Template is not available offline");
      const result = await api.useTemplate(templateId, notebookId);
      await putLocalMemo(scope, result.memo);
      return result;
    }
    const { createLocalMemo } = await import("@/lib/local-mirror");
    const memo = await createLocalMemo(scope, {
      notebookId,
      title: template.title ?? "",
      contentMarkdown: template.contentMarkdown,
      tags: template.tags,
    });
    await queueMemoCreate(scope, {
      temporaryId: memo.id,
      notebookId,
      title: template.title ?? "",
      contentMarkdown: template.contentMarkdown,
      tags: template.tags,
      createdAt: memo.createdAt,
      updatedAt: memo.updatedAt,
    });
    window.dispatchEvent(new CustomEvent("edgeever:sync-queue-changed"));
    return { memo };
  },
  uploadMemoResource: async (memoId, file) => {
    if (isOffline() || !canPushToServer(scope)) {
      const resource = await createLocalResource(scope, memoId, file);
      await queueLocalAction(scope, "resource.create", resource.id, {
        resourceId: resource.id,
        memoId,
        filename: resource.filename,
        mimeType: resource.mimeType,
        url: resource.url,
      }, memoId);
      window.dispatchEvent(new CustomEvent("edgeever:sync-queue-changed"));
      return { resource };
    }
    const result = await api.uploadMemoResource(memoId, file);
    await putLocalResource(scope, { ...result.resource, memoTitle: null, memoExcerpt: null, memoDeleted: false });
    return result;
  },
  async readResource(resourceId) {
    const local = (await listLocalResources(scope)).resources.find((resource) => resource.id === resourceId);
    const pullPaused = !canPullFromServer(scope);
    if (isOffline() || pullPaused) {
      if (local?.url) {
        const cached = await getCachedLocalResourceBytes(local.url);
        if (cached) return cached;
      }
      if (pullPaused) throw new SyncPausedError("pull");
      throw new Error("The resource is not available offline.");
    }
    const url = local?.url ?? `/api/v1/resources/${encodeURIComponent(resourceId)}/blob`;
    const blob = await (await api.getResourceResponse(url, { cache: "no-store" })).blob();
    await cacheLocalResourceBytes(url, blob).catch(() => undefined);
    return blob;
  },
  async updateResource(resourceId, file, expectedContentHash) {
    requireSyncDirection("push", scope);
    if (isOffline() || resourceId.startsWith("local_resource_")) {
      throw new Error("Attachments can only be updated after they are synced.");
    }
    const existing = (await listLocalResources(scope)).resources.find((resource) => resource.id === resourceId);
    const result = await api.updateResourceContent(resourceId, file, expectedContentHash);
    await putLocalResource(scope, {
      ...result.resource,
      memoTitle: existing?.memoTitle ?? null,
      memoExcerpt: existing?.memoExcerpt ?? null,
      memoDeleted: existing?.memoDeleted ?? false,
    });
    await cacheLocalResourceBytes(result.resource.url, file);
    return result;
  },
  async listResources() {
    const local = await listLocalResources(scope);
    const pullAllowed = canPullFromServer(scope);
    if (local.resources.length > 0 || isOffline() || !pullAllowed) {
      if (!isOffline() && pullAllowed) void api.listResources().then((remote) => replaceLocalResources(scope, remote.resources)).catch(() => {});
      return local;
    }
    const remote = await api.listResources();
    await replaceLocalResources(scope, remote.resources);
    return remote;
  },
  async renameResource(resourceId, filename) {
    requireSyncDirection("push", scope);
    if (isOffline() || resourceId.startsWith("local_resource_")) {
      throw new Error("Attachments can only be renamed after they are synced.");
    }
    const result = await api.renameResource(resourceId, filename);
    await renameLocalResource(scope, resourceId, result.resource.filename || filename);
    return result;
  },
  async deleteResource(resourceId) {
    requireSyncDirection("push", scope);
    if (isOffline() || resourceId.startsWith("local_resource_")) {
      throw new Error("Attachments can only be deleted after they are synced.");
    }
    const result = await api.deleteResource(resourceId);
    await deleteLocalResource(scope, resourceId);
    return result;
  },
  async listTags(params) {
    const local = await listLocalTags(scope, params);
    if (params) {
      if (isOffline() || !canPullFromServer(scope) || await isLocalMirrorInitialized(scope)) return local;
      return api.listTags(params);
    }
    if (local.tags.length > 0 || isOffline() || !canPullFromServer(scope)) return local;
    return api.listTags();
  },
  renameTag: async (tag, name) => {
    const updated = await applyLocalTagRename(scope, tag, name);
    await queueLocalAction(scope, "tag.rename", tag, { tag, name });
    window.dispatchEvent(new CustomEvent("edgeever:sync-queue-changed"));
    return { ok: true as const, updated };
  },
  deleteTag: async (tag) => {
    const updated = await applyLocalTagDelete(scope, tag);
    await queueLocalAction(scope, "tag.delete", tag, { tag });
    window.dispatchEvent(new CustomEvent("edgeever:sync-queue-changed"));
    return { ok: true as const, updated };
  },
  moveMemos: async (input) => {
    const moved = await applyLocalMemoMove(scope, input.memoIds, input.notebookId);
    await queueLocalAction(scope, "memo.moveBatch", input.memoIds.join(","), input);
    window.dispatchEvent(new CustomEvent("edgeever:sync-queue-changed"));
    return { ok: true as const, moved };
  },
  deleteMemos: async (input) => {
    const canceledCreateIds = await cancelUnsyncedMemoCreates(scope, input.memoIds);
    const remoteMemoIds = input.memoIds.filter((memoId) => !canceledCreateIds.has(memoId));
    const deleted = await applyLocalMemoDeleteBatch(scope, input.memoIds, input.permanent);
    const batchMemoIds: string[] = [];
    for (const memoId of remoteMemoIds) {
      if (await hasQueuedMemoCreate(scope, memoId)) {
        // The note's create is already in flight; a single delete lets its
        // acknowledgement remap this row to the durable id before sending.
        await queueMemoDelete(scope, { memoId, permanent: input.permanent ?? false });
      } else {
        batchMemoIds.push(memoId);
      }
    }
    if (batchMemoIds.length > 0) {
      await queueLocalAction(scope, "memo.deleteBatch", batchMemoIds.join(","), { ...input, memoIds: batchMemoIds });
    }
    window.dispatchEvent(new CustomEvent("edgeever:sync-queue-changed"));
    return { ok: true as const, deleted };
  },
  emptyTrash: async () => {
    const trashedMemoIds = await listLocalTrashedMemoIds(scope);
    const canceledCreateIds = await cancelUnsyncedMemoCreates(scope, trashedMemoIds);
    const remoteMemoIds = trashedMemoIds.filter((memoId) => !canceledCreateIds.has(memoId));
    const deleted = await applyLocalEmptyTrash(scope);
    const batchMemoIds: string[] = [];
    for (const memoId of remoteMemoIds) {
      if (await hasQueuedMemoCreate(scope, memoId)) {
        await queueMemoDelete(scope, { memoId, permanent: true });
      } else {
        batchMemoIds.push(memoId);
      }
    }
    await queueLocalAction(scope, "memo.emptyTrash", "trash", { memoIds: batchMemoIds });
    window.dispatchEvent(new CustomEvent("edgeever:sync-queue-changed"));
    return { ok: true as const, deleted };
  },
  pinMemos: async ({ memoIds, isPinned }) => {
    const updated = await applyLocalMemoPin(scope, memoIds, isPinned);
    await queueLocalAction(scope, "memo.pinBatch", memoIds.join(","), { memoIds, isPinned });
    window.dispatchEvent(new CustomEvent("edgeever:sync-queue-changed"));
    return { ok: true as const, updated };
  },
  setMemoTheme: async (memoId, theme) => {
    const { applyLocalMemoTheme } = await import("@/lib/local-mirror");
    const memo = await applyLocalMemoTheme(scope, memoId, theme);
    if (!memo) throw new Error("Memo is not available in the local mirror");
    await queueLocalAction(scope, "memo.setTheme", memoId, { memoId, theme });
    notifySyncQueueDeferred();
    return { memo };
  },
  setMemoStatus: async (memoId, status) => {
    const memo = await runLocalDatabaseOperationWithRecovery(() =>
      localDb.transaction("rw", [localDb.memos, localDb.syncQueue, localDb.idMappings], async () => {
        const mapping = isLocalMemoId(memoId) ? await localDb.idMappings.get([scope, memoId]) : undefined;
        const resolvedId = mapping?.remoteId ?? memoId;
        const updated = await applyLocalMemoStatus(scope, resolvedId, status);
        if (!updated) throw new Error("Memo is not available in the local mirror");
        await queueLocalAction(scope, "memo.status", resolvedId, { memoId: resolvedId, status });
        return updated;
      })
    );
    notifySyncQueueDeferred();
    return memo;
  },
  mergeMemos: async (input) => {
    const memo = await mergeLocalMemos(scope, input);
    if (!memo) {
      requireSyncDirection("push", scope);
      if (isOffline()) throw new Error("Memos are not available in the local mirror");
      return api.mergeMemos(input);
    }
    await queueLocalAction(scope, "memo.merge", memo.id, { ...input, temporaryId: memo.id });
    window.dispatchEvent(new CustomEvent("edgeever:sync-queue-changed"));
    return { memo };
  },

  async listMemos(params) {
    if (!canPullFromServer(scope)) {
      return listLocalMemos(scope, params);
    }
    const hasOpaqueRemoteCursor = Boolean(params.cursor && !/^\d+$/.test(params.cursor));
    if (!hasOpaqueRemoteCursor && await isLocalMirrorInitialized(scope)) {
      return listLocalMemos(scope, params);
    }

    const remoteParams = {
      notebookId: params.notebookId,
      includeDescendants: params.includeDescendants !== undefined
        ? params.includeDescendants
        : Boolean(params.notebookIds?.length),
      q: params.q,
      searchId: params.searchId,
      searchTitle: params.searchTitle,
      searchContent: params.searchContent,
      searchTags: params.searchTags,
      caseSensitive: params.caseSensitive,
      wholeWord: params.wholeWord,
      tag: params.tag,
      trash: params.trash,
      filter: params.filter,
      sort: params.sort,
      limit: params.limit,
    };
    const cursor = params.cursor && !/^\d+$/.test(params.cursor) ? params.cursor : null;
    let remainingOffset = cursor
      ? 0
      : params.cursor && /^\d+$/.test(params.cursor)
        ? Number(params.cursor)
        : Math.max(0, params.offset ?? 0);
    let remoteCursor = cursor;
    while (remainingOffset > 0) {
      const skipped = await api.listMemos({
        ...remoteParams,
        cursor: remoteCursor,
        limit: Math.min(remainingOffset, 200),
      });
      remainingOffset -= skipped.memos.length;
      remoteCursor = skipped.nextCursor;
      if (!skipped.memos.length || !remoteCursor) {
        return { memos: [], totalCount: skipped.totalCount, nextCursor: null };
      }
    }
    const remote = await api.listMemos({
      ...remoteParams,
      cursor: remoteCursor,
    });
    return { ...remote, memos: remote.memos.map((memo) => ({ ...memo, status: memo.status ?? null })) };
  },

  async getMemo(memoId, includeDeleted = false) {
    if (memoId.startsWith("local_")) {
      const mapping = await localDb.idMappings.get([scope, memoId]);
      memoId = mapping?.remoteId ?? memoId;
    }
    const localPromise = getLocalMemoWithoutBlocking(scope, memoId);

    // While pulls are paused the mirrored copy is the only source; an
    // unbuffered shared note must wait for the resume instead of silently
    // pulling from the server.
    if (!canPullFromServer(scope)) {
      const local = await localPromise;
      const usableLocal = local && (includeDeleted || !local.isDeleted) ? local : null;
      if (usableLocal) return { memo: usableLocal };
      throw new SyncPausedError("pull");
    }

    const remotePromise = api.getMemo(memoId, { includeDeleted });
    const firstResult = await Promise.race([
      localPromise.then((local) => ({ source: "local" as const, local })),
      remotePromise.then(
        (remote) => ({ source: "remote" as const, remote }),
        (error: unknown) => ({ source: "remote-error" as const, error }),
      ),
    ]);

    if (firstResult.source === "remote") {
      const local = await localPromise;
      const usableLocal = local && (includeDeleted || !local.isDeleted) ? local : null;
      // Group-shared notes stay out of the local mirror entirely.
      if (!(await isOwnWorkspaceMemo(scope, firstResult.remote.memo))) {
        if (usableLocal) {
          await removeLocalMemo(scope, memoId);
        }
        return firstResult.remote;
      }
      const accepted = await acceptRemoteMemoDetail(scope, firstResult.remote.memo, usableLocal);
      if (accepted) {
        return { ...firstResult.remote, memo: accepted };
      }
      if (usableLocal) {
        return { memo: usableLocal };
      }
      // No usable local snapshot — surface remote even if queue checks rejected it.
      cacheMemoWithoutBlocking(scope, firstResult.remote.memo);
      return firstResult.remote;
    }

    const local = firstResult.source === "local" ? firstResult.local : await localPromise;
    const usableLocal = local && (includeDeleted || !local.isDeleted) ? local : null;

    if (usableLocal) {
      if (firstResult.source === "local") {
        void remotePromise
          .then(async (remote) => {
            if (!(await isOwnWorkspaceMemo(scope, remote.memo))) {
              await removeLocalMemo(scope, memoId);
              window.dispatchEvent(new CustomEvent("edgeever:memo-detail-refreshed", { detail: remote.memo }));
              return;
            }
            await acceptRemoteMemoDetail(scope, remote.memo, usableLocal, { emitRefreshEvent: true });
          })
          .catch(() => {
            // The local detail remains usable when the background refresh fails.
          });
      }
      return { memo: usableLocal };
    }

    if (firstResult.source === "remote-error") {
      throw firstResult.error;
    }

    const remote = await remotePromise;
    if (await isOwnWorkspaceMemo(scope, remote.memo)) {
      cacheMemoWithoutBlocking(scope, remote.memo);
    }
    return remote;
  },

  async createMemo(input) {
    const { createLocalMemo } = await import("@/lib/local-mirror");
    const memo = await createLocalMemo(scope, input);
    await queueMemoCreate(scope, {
      temporaryId: memo.id,
      notebookId: input.notebookId,
      title: input.title ?? "",
      contentJson: input.contentJson,
      contentMarkdown: input.contentMarkdown,
      tags: input.tags ?? [],
      ...(input.status !== undefined ? { status: input.status } : {}),
      createdAt: memo.createdAt,
      updatedAt: memo.updatedAt,
    });
    // Let the mutation success handler commit the new memo's selection before
    // the queue worker starts remapping its temporary ID. Otherwise the sync
    // callback can win the race and the list effect falls back to the first
    // memo (the demo welcome note).
    window.setTimeout(() => window.dispatchEvent(new CustomEvent("edgeever:sync-queue-changed")), 0);
    return { memo };
  },

  async updateMemo(memo, input) {
    const payload: MemoUpdateSyncPayload = { ...input, memoId: memo.id };
    const updated = await runLocalDatabaseOperationWithRecovery(() =>
      localDb.transaction("rw", [localDb.memos, localDb.syncQueue], async () => {
        const nextMemo = await putLocalMemoUpdate(scope, memo, payload);
        await putMemoUpdateQueueItem(payload, scope);
        return nextMemo;
      })
    );
    notifySyncQueueDeferred();
    return { memo: updated, queued: true };
  },

  async adoptCloudMemo(memoId) {
    const memo = await discardWebMemoConflict(scope, memoId);
    return { memo };
  },

  async deleteMemo(memoId, permanent = false) {
    const { deleteLocalMemo } = await import("@/lib/local-mirror");
    await deleteLocalMemo(scope, memoId, permanent);
    await queueMemoDelete(scope, { memoId, permanent });
    window.dispatchEvent(new CustomEvent("edgeever:sync-queue-changed"));
    return { ok: true as const };
  },

  async restoreMemo(memoId) {
    await restoreLocalMemo(scope, memoId);
    const memo = await getLocalMemo(scope, memoId);
    if (!memo) throw new Error("Memo is not available in the local mirror");
    if (isLocalMemoId(memoId) && !(await hasQueuedMemoCreate(scope, memoId))) {
      // The note's create was canceled together with an earlier delete, so the
      // server never saw it; restoring must upload the snapshot again instead
      // of sending a restore for an unknown id.
      await queueMemoCreate(scope, {
        temporaryId: memoId,
        notebookId: memo.notebookId,
        title: memo.title ?? "",
        contentJson: memo.contentJson,
        contentMarkdown: memo.contentMarkdown,
        tags: memo.tags,
        createdAt: memo.createdAt,
        updatedAt: memo.updatedAt,
      });
      if (memo.status != null) {
        await queueLocalAction(scope, "memo.status", memoId, { memoId, status: memo.status });
      }
    } else {
      await queueMemoRestore(scope, { memoId });
    }
    window.dispatchEvent(new CustomEvent("edgeever:sync-queue-changed"));
    return { memo, queued: true };
  },

  async listMemoRevisions(memoId) {
    const local = await listLocalMemoRevisions(scope, memoId);
    if (isOffline() || !canPullFromServer(scope)) return local;

    try {
      const remote = await api.listMemoRevisions(memoId);
      await putLocalMemoRevisions(scope, memoId, remote.revisions);
      return remote;
    } catch (error) {
      if (local.revisions.length > 0) return local;
      throw error;
    }
  },
  async restoreMemoRevision(memoId, revisionId, options) {
    if (options?.remote) {
      requireSyncDirection("pull", scope);
      requireSyncDirection("push", scope);
      const { memo } = await api.restoreMemoRevision(memoId, revisionId);
      if (await getLocalMemo(scope, memoId)) await putLocalMemo(scope, memo);
      // A queued edit would otherwise overwrite the restored body on its next
      // push. The confirmation already replaces local content.
      await localDb.syncQueue.delete(getMemoUpdateQueueId(memoId));
      await localDb.drafts.delete(memoId);
      return { memo };
    }
    const [memo, revision] = await Promise.all([getLocalMemo(scope, memoId), getLocalMemoRevision(scope, memoId, revisionId)]);
    if (!memo || !revision) {
      if (!canPullFromServer(scope)) throw new SyncPausedError("pull");
      requireSyncDirection("push", scope);
      if (isOffline()) throw new Error("Revision is not available offline");
      return api.restoreMemoRevision(memoId, revisionId);
    }
    const contentJson = markdownToDoc(revision.contentMarkdown);
    const updated = await putLocalMemoUpdate(scope, memo, {
      title: revision.title ?? "",
      contentJson,
      contentMarkdown: revision.contentMarkdown,
      tags: revision.tags,
    });
    await queueMemoUpdate({
      memoId,
      expectedRevision: memo.revision,
      expectedContentHash: memo.contentHash,
      editSessionId: `offline-revision:${revisionId}`,
      title: revision.title ?? "",
      contentJson,
      contentMarkdown: revision.contentMarkdown,
      tags: revision.tags,
    }, scope);
    window.dispatchEvent(new CustomEvent("edgeever:sync-queue-changed"));
    return { memo: updated };
  },

  sync: () => canPullFromServer(scope)
    ? syncLocalMirror(scope)
    : Promise.resolve({ bootstrapped: false, changed: 0 }),
  });
};

export const createRepository = (scope: string): EdgeEverRepository => {
  setActiveSyncScope(scope);
  if (typeof window !== "undefined" && window.edgeeverDesktop?.isAvailable) {
    return withRepositoryMutationEvents(createDesktopRepository(), scope);
  }
  return withRepositoryMutationEvents(createWebRepository(scope), scope);
};
