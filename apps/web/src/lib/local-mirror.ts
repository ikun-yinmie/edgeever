import {
  createExcerpt,
  DEFAULT_MEMO_TITLE,
  docToMarkdown,
  docToText,
  hasSyncCursorRewound,
  hasSyncStateReset,
  markdownToDoc,
  mergeMemoDocs,
  getDiagramSummary,
  isMemoSearchWordCharacter,
  foldMemoSearchCase,
  resolveMemoContentDoc,
  resolveMergedMemoTitle,
  type MemoDetail,
  type MemoRevision,
  type MemoStatus,
  type MemoSummary,
  type MemoTemplate,
  type Notebook,
  type ResourceListItem,
  type TagSummary,
  type TiptapDoc,
} from "@edgeever/shared";
import { liveQuery } from "dexie";
import type { MemoFilterMode, MemoSortMode } from "@/lib/app-helpers";
import { api, type SyncChangesResponse } from "@/lib/api";
import { localDb, selectNewestLocalDraft, type LocalDraft, type LocalMemo, type LocalNotebook, type LocalResource, type LocalRevision } from "@/lib/local-db";
import { cacheLocalResourceBytes, localResourceUrl, removeCachedLocalResourceBytes } from "@/lib/local-resource-cache";
import { isBrowserOffline } from "@/lib/network-status";
import { canPullFromServer } from "@/lib/sync-preferences";
import { parseTagsText } from "@/lib/utils";
import { createClientUuid } from "@/lib/client-id";

export type MemoSearchOptions = {
  searchId: boolean;
  searchTitle: boolean;
  searchContent: boolean;
  searchTags: boolean;
  caseSensitive: boolean;
  wholeWord: boolean;
};

export type LocalMemoListParams = {
  notebookId?: string | null;
  notebookIds?: string[];
  includeDescendants?: boolean;
  q?: string;
  searchId?: boolean;
  searchTitle?: boolean;
  searchContent?: boolean;
  searchTags?: boolean;
  caseSensitive?: boolean;
  wholeWord?: boolean;
  tag?: string;
  trash?: boolean;
  sort?: MemoSortMode;
  filter?: MemoFilterMode;
  limit?: number;
  offset?: number;
  /** Opaque keyset cursor returned by the API when the local mirror is cold. */
  cursor?: string | null;
};

export type LocalMemoListResponse = {
  memos: MemoSummary[];
  totalCount: number;
  nextCursor: string | null;
};

const BOOTSTRAP_PAGE_SIZE = 200;
const CHANGE_PAGE_SIZE = 200;
const SYNC_CURSOR_KEY = "cursor";
const SYNC_IDENTITY_KEY = "identity";
const activeSyncs = new Map<string, Promise<{ bootstrapped: boolean; changed: number }>>();

export const createLocalDataScope = (baseUrl: string, userId?: string | null) =>
  `${baseUrl.trim().toLowerCase()}|${userId ?? "anonymous"}`;

const getMeta = async (scope: string, key: string) =>
  (await localDb.syncMeta.get([scope, key]))?.value ?? null;

export const hasLocalSyncCursorRewound = hasSyncCursorRewound;

export const isLocalMirrorInitialized = async (scope: string) => Boolean(await getMeta(scope, SYNC_IDENTITY_KEY));

/** Cursor the long-poll watcher resumes from; null until the mirror bootstrapped. */
export const getLocalSyncCursor = async (scope: string) => {
  const value = await getMeta(scope, SYNC_CURSOR_KEY);
  const cursor = Number(value);
  return value !== null && Number.isFinite(cursor) ? cursor : null;
};

export const hasLocalMirrorData = async (scope: string) =>
  (await localDb.memos.where("scope").equals(scope).count()) > 0 ||
  (await localDb.notebooks.where("scope").equals(scope).count()) > 0;

const setMeta = async (scope: string, key: string, value: string) => {
  await localDb.syncMeta.put({ scope, key, value, updatedAt: new Date().toISOString() });
};

const toSummary = (memo: MemoDetail): MemoSummary => ({
  id: memo.id,
  notebookId: memo.notebookId,
  title: memo.title,
  excerpt: memo.excerpt,
  ...getDiagramSummary(memo.contentMarkdown),
  tags: memo.tags,
  isPinned: memo.isPinned,
  theme: memo.theme,
  status: memo.status ?? null,
  isArchived: memo.isArchived,
  isDeleted: memo.isDeleted,
  revision: memo.revision,
  createdAt: memo.createdAt,
  updatedAt: memo.updatedAt,
  deletedAt: memo.deletedAt,
});

export type PendingMemoSyncState = {
  deleteIds: Set<string>;
  updateIds: Set<string>;
  restoreIds: Set<string>;
  emptyTrashIds: Set<string>;
  themes: Map<string, string | null>;
  statuses: Map<string, MemoStatus | null>;
};

/**
 * Locally queued memo intents that must not be clobbered by the next server
 * snapshot: a note deleted offline has to stay deleted until the delete is
 * pushed, otherwise a stale "alive" upsert resurrects it.
 */
export const collectPendingMemoSyncState = async (scope: string): Promise<PendingMemoSyncState> => {
  const state: PendingMemoSyncState = {
    deleteIds: new Set(),
    updateIds: new Set(),
    restoreIds: new Set(),
    emptyTrashIds: new Set(),
    themes: new Map(),
    statuses: new Map(),
  };

  for (const item of await localDb.syncQueue.toArray()) {
    if (item.scope && item.scope !== scope) continue;
    const payload = item.payload as Record<string, unknown>;
    const payloadMemoId = typeof payload.memoId === "string" ? payload.memoId : item.memoId;

    if (item.kind === "memo.delete") {
      state.deleteIds.add(payloadMemoId);
    } else if (item.kind === "memo.update") {
      // Legacy unscoped items only count when this account owns the memo.
      if (!item.scope && !(await localDb.memos.get([scope, item.memoId]))) continue;
      state.updateIds.add(item.memoId);
    } else if (item.kind === "memo.restore") {
      state.restoreIds.add(payloadMemoId);
    } else if (item.kind === "memo.setTheme") {
      state.themes.set(payloadMemoId, typeof payload.theme === "string" ? payload.theme : null);
    } else if (item.kind === "memo.status" && payload.status !== undefined) {
      state.statuses.set(payloadMemoId, payload.status as MemoStatus | null);
    } else if (item.kind === "memo.deleteBatch") {
      for (const memoId of Array.isArray(payload.memoIds) ? payload.memoIds : []) {
        if (typeof memoId === "string") state.deleteIds.add(memoId);
      }
    } else if (item.kind === "memo.emptyTrash") {
      for (const memoId of Array.isArray(payload.memoIds) ? payload.memoIds : []) {
        if (typeof memoId === "string") state.emptyTrashIds.add(memoId);
      }
    }
  }

  return state;
};

export const shouldApplyRemoteMemoChange = (memo: MemoDetail, pending: PendingMemoSyncState) => {
  if (pending.emptyTrashIds.has(memo.id)) return false;
  if (pending.deleteIds.has(memo.id) && !memo.isDeleted) return false;
  if (pending.updateIds.has(memo.id) && !memo.isDeleted) return false;
  if (pending.restoreIds.has(memo.id)) return false;
  return true;
};

const applyPendingMemoMetadata = <T extends MemoDetail>(memo: T, pending: PendingMemoSyncState, existing?: MemoDetail | null): T => {
  const theme = pending.themes.get(memo.id);
  // Metadata updates need not advance the content revision. Keep the local
  // timestamp as a fence even after its queue item has been acknowledged.
  const existingIsNewer = Boolean(existing && (
    existing.revision > memo.revision || Date.parse(existing.updatedAt) > Date.parse(memo.updatedAt)
  ));
  const status = pending.statuses.has(memo.id)
    ? pending.statuses.get(memo.id)!
    : existing && (memo.status === undefined || existingIsNewer)
      ? existing.status ?? null
      : memo.status ?? null;
  return {
    ...memo,
    ...(theme === undefined ? {} : { theme }),
    status,
    updatedAt: existing && Date.parse(existing.updatedAt) > Date.parse(memo.updatedAt) ? existing.updatedAt : memo.updatedAt,
  };
};

export const projectLocalMemoMetadata = (scope: string, memo: MemoDetail) =>
  localDb.transaction("r", [localDb.memos, localDb.syncQueue], async () =>
    applyPendingMemoMetadata(memo, await collectPendingMemoSyncState(scope), await getLocalMemo(scope, memo.id))
  );

const replaceScope = async (scope: string, notebooks: Notebook[], memos: MemoDetail[]) => {
  await localDb.transaction("rw", [localDb.notebooks, localDb.memos, localDb.revisions, localDb.resources, localDb.syncQueue], async () => {
    const pending = await collectPendingMemoSyncState(scope);
    const existing = new Map((await localDb.memos.where("scope").equals(scope).toArray()).map((memo) => [memo.id, memo]));
    const now = new Date().toISOString();
    const projectedMemos = memos.map((memo) => {
      const projected = applyPendingMemoMetadata(memo, pending, existing.get(memo.id));
      if ((pending.deleteIds.has(projected.id) || pending.emptyTrashIds.has(projected.id)) && !projected.isDeleted) {
        return { ...projected, isDeleted: true, deletedAt: projected.deletedAt ?? now };
      }
      if (pending.restoreIds.has(projected.id) && projected.isDeleted) {
        return { ...projected, isDeleted: false, deletedAt: null };
      }
      return projected;
    });
    // A snapshot started before an offline create must not discard that note
    // (and its status) before the create acknowledgement can remap it.
    const snapshotIds = new Set(memos.map((memo) => memo.id));
    for (const memo of existing.values()) {
      if (isLocalMemoId(memo.id) && !snapshotIds.has(memo.id)) projectedMemos.push(memo);
    }
    const pendingLocalResources = (await localDb.resources.where("scope").equals(scope).toArray())
      .filter((resource) => resource.id.startsWith("local_resource_"));
    await localDb.notebooks.where("scope").equals(scope).delete();
    await localDb.memos.where("scope").equals(scope).delete();
    await localDb.revisions.where("scope").equals(scope).delete();
    await localDb.resources.where("scope").equals(scope).delete();
    await localDb.notebooks.bulkPut(notebooks.map((notebook) => ({ ...notebook, scope })));
    await localDb.memos.bulkPut(projectedMemos.map((memo) => ({ ...memo, scope })));
    await localDb.resources.bulkPut(pendingLocalResources);
  });
};

const applyChanges = async (scope: string, changes: SyncChangesResponse["changes"]) => {
  await localDb.transaction("rw", [localDb.notebooks, localDb.memos, localDb.syncQueue], async () => {
    const pending = await collectPendingMemoSyncState(scope);
    for (const change of changes) {
      if (change.entityType === "memo") {
        if (change.operation === "delete" || !change.memo) {
          await localDb.memos.delete([scope, change.entityId]);
        } else if (shouldApplyRemoteMemoChange(change.memo, pending)) {
          const existing = await localDb.memos.get([scope, change.memo.id]);
          await localDb.memos.put({ ...applyPendingMemoMetadata(change.memo, pending, existing), scope });
        }
        continue;
      }

      if (change.operation === "delete" || !change.notebook) {
        await localDb.notebooks.delete([scope, change.entityId]);
      } else {
        await localDb.notebooks.put({ ...change.notebook, scope });
      }
    }
  });
};

const bootstrapScope = async (scope: string): Promise<number | null> => {
  let afterId: string | null = null;
  let firstPage = true;
  let snapshotCursor = 0;
  let syncIdentity: string | undefined;
  const notebooks: Notebook[] = [];
  const memos: MemoDetail[] = [];

  do {
    // Stopping between pages leaves the mirror untouched; the next pull after
    // resume starts from a fresh snapshot instead of a half-applied one.
    if (!canPullFromServer(scope)) return null;
    const page = await api.syncBootstrap({ afterId, limit: BOOTSTRAP_PAGE_SIZE });
    if (firstPage) {
      snapshotCursor = page.snapshotCursor;
      syncIdentity = page.syncIdentity;
    }
    notebooks.push(...page.notebooks);
    memos.push(...page.memos);
    afterId = page.nextAfterId;
    firstPage = false;
  } while (afterId);

  await replaceScope(scope, notebooks, memos);
  await setMeta(scope, SYNC_CURSOR_KEY, String(snapshotCursor));
  if (syncIdentity) {
    await setMeta(scope, SYNC_IDENTITY_KEY, syncIdentity);
  }
  return memos.length;
};

const performSyncLocalMirror = async (scope: string) => {
  if (isBrowserOffline() || !canPullFromServer(scope)) {
    return { bootstrapped: false, changed: 0 };
  }

  const storedCursor = Number(await getMeta(scope, SYNC_CURSOR_KEY));
  const cursor = Number.isFinite(storedCursor) ? storedCursor : null;
  const storedIdentity = await getMeta(scope, SYNC_IDENTITY_KEY);
  let changed = 0;

  if (cursor === null || !storedIdentity) {
    const bootstrapped = await bootstrapScope(scope);
    return bootstrapped === null
      ? { bootstrapped: false, changed: 0 }
      : { bootstrapped: true, changed: bootstrapped };
  }

  let currentCursor = cursor;
  let response = await api.syncChanges({ cursor: currentCursor, limit: CHANGE_PAGE_SIZE });

  if (hasSyncStateReset(
    { cursor: currentCursor, syncIdentity: storedIdentity },
    response,
  )) {
    // Restoring or clearing a server database can restart the change-log
    // sequence without replacing the workspace row. In that case the saved
    // browser cursor is ahead of the server and an incremental request looks
    // empty even though the IndexedDB mirror is stale. Rebuild from the
    // authoritative snapshot just as we do for a changed sync identity.
    const bootstrapped = await bootstrapScope(scope);
    return bootstrapped === null
      ? { bootstrapped: false, changed: 0 }
      : { bootstrapped: true, changed: bootstrapped };
  }

  while (response.changes.length > 0) {
    await applyChanges(scope, response.changes);
    changed += response.changes.length;
    currentCursor = response.cursor;
    await setMeta(scope, SYNC_CURSOR_KEY, String(currentCursor));
    if (!response.hasMore || !canPullFromServer(scope)) break;
    response = await api.syncChanges({ cursor: currentCursor, limit: CHANGE_PAGE_SIZE });
  }

  if (response.syncIdentity) {
    await setMeta(scope, SYNC_IDENTITY_KEY, response.syncIdentity);
  }
  if (
    typeof response.serverCursor === "number"
    && response.serverCursor > currentCursor
    && response.changes.length === 0
  ) {
    await setMeta(scope, SYNC_CURSOR_KEY, String(response.cursor));
  }
  return { bootstrapped: false, changed };
};

export const syncLocalMirror = (scope: string) => {
  const active = activeSyncs.get(scope);
  if (active) return active;

  const operation = performSyncLocalMirror(scope).finally(() => {
    activeSyncs.delete(scope);
  });
  activeSyncs.set(scope, operation);
  return operation;
};

export const listLocalNotebooks = async (scope: string): Promise<{ notebooks: Notebook[] }> => {
  const notebooks = await localDb.notebooks.where("scope").equals(scope).toArray();
  const memos = await localDb.memos.where("scope").equals(scope).toArray();
  const ownNotebookIds = new Set(notebooks.map((notebook) => notebook.id));
  // Notes cached from a group share live in the author's workspace; their
  // counts belong to the group share, not to the viewer's notebooks.
  const activeMemos = memos.filter((memo) => !memo.isDeleted && ownNotebookIds.has(memo.notebookId));
  const counts = new Map<string, { count: number; last: string | null }>();

  for (const memo of activeMemos) {
    const current = counts.get(memo.notebookId) ?? { count: 0, last: null };
    current.count += 1;
    if (!current.last || memo.updatedAt > current.last) current.last = memo.updatedAt;
    counts.set(memo.notebookId, current);
  }

  return {
    notebooks: notebooks
      .sort((left, right) => left.sortOrder - right.sortOrder || left.name.localeCompare(right.name))
      .map(({ scope: _scope, ...notebook }) => ({
        ...notebook,
        memoCount: counts.get(notebook.id)?.count ?? 0,
        lastMemoUpdatedAt: counts.get(notebook.id)?.last ?? null,
      })),
  };
};

// SQLite's default BINARY collation compares UTF-8/code points, not locale or
// UTF-16 order. In particular, supplementary characters follow BMP characters.
const compareMemoSortText = (left: string, right: string): number => {
  let leftIndex = 0;
  let rightIndex = 0;
  while (leftIndex < left.length && rightIndex < right.length) {
    const leftPoint = left.codePointAt(leftIndex)!;
    const rightPoint = right.codePointAt(rightIndex)!;
    if (leftPoint !== rightPoint) return leftPoint - rightPoint;
    leftIndex += leftPoint > 0xffff ? 2 : 1;
    rightIndex += rightPoint > 0xffff ? 2 : 1;
  }
  return left.length - right.length;
};

// Match LOWER(COALESCE(NULLIF(title, ''), DEFAULT_MEMO_TITLE)): SQLite folds
// ASCII only and retains whitespace; an excerpt is never the title sort key.
const getMemoSortTitle = (memo: LocalMemo) =>
  (memo.title || DEFAULT_MEMO_TITLE).replace(/[A-Z]/g, (character) => character.toLowerCase());

const getSearchCharacterBefore = (value: string, index: number) => {
  if (index <= 0) return undefined;
  const last = value.charCodeAt(index - 1);
  const previous = value.charCodeAt(index - 2);
  return last >= 0xdc00 && last <= 0xdfff && previous >= 0xd800 && previous <= 0xdbff
    ? value.slice(index - 2, index)
    : value.slice(index - 1, index);
};

const getSearchCharacterAt = (value: string, index: number) => {
  if (index >= value.length) return undefined;
  const first = value.charCodeAt(index);
  const next = value.charCodeAt(index + 1);
  return first >= 0xd800 && first <= 0xdbff && next >= 0xdc00 && next <= 0xdfff
    ? value.slice(index, index + 2)
    : value.slice(index, index + 1);
};

const matchesSearchField = (
  value: string | null | undefined,
  query: string,
  options: { caseSensitive: boolean; wholeWord: boolean },
) => {
  if (!value) return false;
  const candidate = options.caseSensitive ? value : foldMemoSearchCase(value);
  const needle = options.caseSensitive ? query : foldMemoSearchCase(query);
  if (!options.wholeWord) return candidate.includes(needle);

  let index = candidate.indexOf(needle);
  while (index !== -1) {
    const previous = getSearchCharacterBefore(value, index);
    const next = getSearchCharacterAt(value, index + needle.length);
    if (!isMemoSearchWordCharacter(previous) && !isMemoSearchWordCharacter(next)) return true;
    index = candidate.indexOf(needle, index + 1);
  }
  return false;
};

export const listLocalMemos = async (scope: string, params: LocalMemoListParams): Promise<LocalMemoListResponse> => {
  let memos = await localDb.memos.where("scope").equals(scope).toArray();
  const q = params.q?.trim() ?? "";
  const hasAdvancedSearch = params.searchId !== undefined || params.searchTitle !== undefined ||
    params.searchContent !== undefined || params.searchTags !== undefined || params.caseSensitive !== undefined || params.wholeWord !== undefined;
  const hasSearchFieldSelection = params.searchId !== undefined || params.searchTitle !== undefined ||
    params.searchContent !== undefined || params.searchTags !== undefined;
  const searchOptions = {
    caseSensitive: params.caseSensitive === true,
    wholeWord: params.wholeWord === true,
  };
  const tag = params.tag?.trim().toLocaleLowerCase();

  // Notes cached from a group share carry their author's notebook id, which is
  // unknown to this workspace's notebook tree. They belong to the group share,
  // not to the viewer's notebooks, so they never appear in the personal lists.
  const notebookRows = await localDb.notebooks.where("scope").equals(scope).toArray();
  const ownNotebookIds = new Set(notebookRows.map((notebook) => notebook.id));
  let notebookIds = params.notebookIds ?? (params.notebookId ? [params.notebookId] : null);
  if (params.includeDescendants && params.notebookId && params.notebookIds === undefined) {
    const descendantIds = new Set([params.notebookId]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const notebook of notebookRows) {
        if (notebook.parentId && descendantIds.has(notebook.parentId) && !descendantIds.has(notebook.id)) {
          descendantIds.add(notebook.id);
          changed = true;
        }
      }
    }
    notebookIds = [...descendantIds];
  }
  memos = memos.filter((memo) => {
    if (!memo.isDeleted && !ownNotebookIds.has(memo.notebookId)) return false;
    if (memo.isDeleted !== Boolean(params.trash)) return false;
    if (notebookIds?.length && !notebookIds.includes(memo.notebookId)) return false;
    if (tag && !memo.tags.some((memoTag) => memoTag.toLocaleLowerCase() === tag)) return false;
    if (params.filter === "tagged" && memo.tags.length === 0) return false;
    if (params.filter === "untagged" && memo.tags.length > 0) return false;
    if (params.filter === "pinned" && !memo.isPinned) return false;
    if (params.filter === "no-status" && memo.status != null) return false;
    if ((params.filter === "in_progress" || params.filter === "completed" || params.filter === "cancelled") && memo.status !== params.filter) return false;
    if (q) {
      if (hasAdvancedSearch) {
        const searchableFields = [
          params.searchId ? memo.id : null,
          (params.searchTitle ?? !hasSearchFieldSelection) ? memo.title : null,
          (params.searchContent ?? !hasSearchFieldSelection) ? memo.contentText : null,
          ...(params.searchTags ? memo.tags : []),
        ];
        if (!searchableFields.some((value) => matchesSearchField(value, q, searchOptions))) return false;
      } else {
        const legacyQuery = q.toLocaleLowerCase();
        if (![memo.title, memo.excerpt, memo.contentText, memo.tags.join(" ")].some((value) => value?.toLocaleLowerCase().includes(legacyQuery))) return false;
      }
    }
    return true;
  });

  memos.sort((left, right) => {
    if (params.trash) return compareMemoSortText(right.deletedAt ?? "", left.deletedAt ?? "") || compareMemoSortText(right.id, left.id);
    if (params.sort === "updated-asc") return Number(right.isPinned) - Number(left.isPinned) || compareMemoSortText(left.updatedAt, right.updatedAt) || compareMemoSortText(right.id, left.id);
    if (params.sort === "created-desc" || params.sort === "created-asc") {
      const createdOrder = params.sort === "created-asc"
        ? compareMemoSortText(left.createdAt, right.createdAt)
        : compareMemoSortText(right.createdAt, left.createdAt);
      return Number(right.isPinned) - Number(left.isPinned) || createdOrder || compareMemoSortText(right.id, left.id);
    }
    if (params.sort === "title-asc" || params.sort === "title-desc") {
      const titleOrder = compareMemoSortText(getMemoSortTitle(left), getMemoSortTitle(right));
      return Number(right.isPinned) - Number(left.isPinned) || titleOrder * (params.sort === "title-desc" ? -1 : 1) || compareMemoSortText(right.updatedAt, left.updatedAt) || compareMemoSortText(right.id, left.id);
    }
    return Number(right.isPinned) - Number(left.isPinned) || compareMemoSortText(right.updatedAt, left.updatedAt) || compareMemoSortText(right.id, left.id);
  });

  const totalCount = memos.length;
  const offset = Math.max(0, params.offset ?? 0);
  const requestedLimit = params.limit ?? 100;
  const limit = Number.isNaN(requestedLimit) ? 1 : Math.min(Math.max(requestedLimit, 1), 200);
  const page = memos.slice(offset, offset + limit);
  return {
    memos: page.map(toSummary),
    totalCount,
    nextCursor: offset + page.length < totalCount ? String(offset + page.length) : null,
  };
};

export const getLocalMemo = async (scope: string, memoId: string): Promise<MemoDetail | null> => {
  const memo = await localDb.memos.get([scope, memoId]);
  if (!memo) return null;
  const { scope: _scope, ...detail } = memo;
  return { ...detail, status: detail.status ?? null };
};

export const putLocalMemo = async (scope: string, memo: MemoDetail) => {
  await localDb.transaction("rw", [localDb.memos, localDb.syncQueue], async () => {
    const pending = await collectPendingMemoSyncState(scope);
    const existing = await localDb.memos.get([scope, memo.id]);
    await localDb.memos.put({ ...applyPendingMemoMetadata(memo, pending, existing), scope });
  });
};

/**
 * Persist a memo this client just saved straight to the API (the standalone
 * mobile editor owns its own save loop and never passes through the
 * repository). The workspace preview reads the mirror first, so without this
 * a return from the editor would render the note's pre-edit snapshot until
 * the next pull reaches it.
 */
export const cacheSavedLocalMemo = async (scope: string, memo: MemoDetail) =>
  localDb.transaction("rw", [localDb.memos, localDb.syncQueue], async () => {
    const pending = await collectPendingMemoSyncState(scope);
    if (!shouldApplyRemoteMemoChange(memo, pending)) return false;
    return putLocalMemoIfNotStale(scope, memo);
  });

/**
 * Write a confirmed snapshot without ever regressing the mirror row.
 *
 * The repository falls back to the network after a short local-read timeout,
 * so an in-flight detail response can arrive while the local row is actually
 * newer (for example a save made by the standalone editor moments ago). The
 * check runs inside the same transaction as the write so no read can slip
 * between them.
 */
export const putLocalMemoIfNotStale = async (scope: string, memo: MemoDetail) => {
  return localDb.transaction("rw", [localDb.memos, localDb.syncQueue], async () => {
    const existing = await localDb.memos.get([scope, memo.id]);
    if (existing && existing.revision > memo.revision) return false;
    const pending = await collectPendingMemoSyncState(scope);
    await localDb.memos.put({ ...applyPendingMemoMetadata(memo, pending, existing), scope });
    return true;
  });
};

export const isLocalMemoId = (memoId: string) => memoId.startsWith("local_");

export const createLocalMemo = async (
  scope: string,
  input: {
    notebookId: string;
    title?: string;
    contentMarkdown?: string;
    contentJson?: TiptapDoc;
    tags?: string[];
    status?: MemoStatus | null;
    createdAt?: string;
    updatedAt?: string;
  },
) => {
  const now = new Date().toISOString();
  const contentJson = input.contentJson ?? markdownToDoc(input.contentMarkdown ?? "");
  const contentMarkdown = input.contentMarkdown ?? docToMarkdown(contentJson);
  const contentText = docToText(contentJson);
  const memo: MemoDetail = {
    id: `local_${createClientUuid()}`,
    notebookId: input.notebookId,
    title: input.title?.trim() || null,
    excerpt: createExcerpt(contentText),
    tags: input.tags ?? [],
    isPinned: false,
    status: input.status ?? null,
    isArchived: false,
    isDeleted: false,
    revision: 0,
    createdAt: input.createdAt ?? now,
    updatedAt: input.updatedAt ?? now,
    deletedAt: null,
    contentJson,
    contentMarkdown,
    contentText,
    contentHash: "0".repeat(64),
    sourceMemoIds: [],
    mergeSourceCount: 0,
    mergedIntoMemoId: null,
  };
  await putLocalMemo(scope, memo);
  return memo;
};

const draftTimestamp = (draft: LocalDraft | null | undefined) => {
  const timestamp = draft ? Date.parse(draft.updatedAt) : Number.NaN;
  return Number.isFinite(timestamp) ? timestamp : 0;
};

export const remapLocalDraftMemoId = async (temporaryId: string, remoteId: string) => {
  if (temporaryId === remoteId) return;
  await localDb.transaction("rw", localDb.drafts, async () => {
    const temporaryDraft = await localDb.drafts.get(temporaryId);
    if (!temporaryDraft) return;
    const remoteDraft = await localDb.drafts.get(remoteId);
    const newestDraft = selectNewestLocalDraft(temporaryDraft, remoteDraft);
    if (newestDraft) {
      await localDb.drafts.put({ ...newestDraft, memoId: remoteId });
    }
    await localDb.drafts.delete(temporaryId);
  });
};

export const listLocalMemoIdMappings = async (scope: string) => new Map(
  (await localDb.idMappings.where("scope").equals(scope).toArray())
    .map(({ temporaryId, remoteId }) => [temporaryId, remoteId] as const),
);

export const observeLocalMemoIdMappings = (
  scope: string,
  onChange: (mappings: ReadonlyMap<string, string>) => void,
) => {
  const subscription = liveQuery(() => listLocalMemoIdMappings(scope)).subscribe({
    next: onChange,
    error: () => onChange(new Map()),
  });

  return () => subscription.unsubscribe();
};

export const replaceLocalMemoId = async (scope: string, temporaryId: string, memo: MemoDetail) => {
  return localDb.transaction("rw", [localDb.memos, localDb.idMappings, localDb.drafts, localDb.syncQueue], async () => {
    const [temporaryMemo, temporaryDraft, remoteDraft, existingRemote, pending] = await Promise.all([
      localDb.memos.get([scope, temporaryId]),
      localDb.drafts.get(temporaryId),
      localDb.drafts.get(memo.id),
      localDb.memos.get([scope, memo.id]),
      collectPendingMemoSyncState(scope),
    ]);
    const draft = selectNewestLocalDraft(temporaryDraft, remoteDraft);
    const localIsNewer = Boolean(temporaryMemo && Date.parse(temporaryMemo.updatedAt) > Date.parse(memo.updatedAt));
    const draftIsNewer = Boolean(draft && draftTimestamp(draft) >= Date.parse(memo.updatedAt));
    const contentSource = draftIsNewer && draft
      ? {
          title: draft.title.trim() || null,
          tags: parseTagsText(draft.tagsText),
          contentJson: draft.contentJson,
          contentMarkdown: docToMarkdown(draft.contentJson),
          contentText: docToText(draft.contentJson),
          updatedAt: draft.updatedAt,
        }
      : localIsNewer && temporaryMemo
        ? {
            title: temporaryMemo.title,
            tags: temporaryMemo.tags,
            contentJson: temporaryMemo.contentJson,
            contentMarkdown: temporaryMemo.contentMarkdown,
            contentText: temporaryMemo.contentText,
            updatedAt: temporaryMemo.updatedAt,
          }
        : null;
    const remappedMemo: MemoDetail = {
      ...(contentSource
        ? {
            ...memo,
            ...contentSource,
            excerpt: createExcerpt(contentSource.contentText),
          }
        : memo),
      // A create acknowledgement returns the server's fresh (unthemed) row, but
      // the note may already carry a locally chosen theme whose setTheme action
      // is still queued. Keep that choice until its own acknowledgement lands.
      theme: memo.theme ?? temporaryMemo?.theme ?? null,
      // A temporary note may have been cleared explicitly; never use ?? to
      // choose between that local null and the create response's old status.
      status: pending.statuses.has(temporaryId)
        ? pending.statuses.get(temporaryId)!
        : existingRemote ? existingRemote.status ?? null : temporaryMemo ? temporaryMemo.status ?? null : memo.status ?? null,
    };
    const projected = applyPendingMemoMetadata(remappedMemo, pending, existingRemote);

    await localDb.memos.put({ ...projected, scope });
    await localDb.memos.delete([scope, temporaryId]);
    if (draft) {
      await localDb.drafts.put({ ...draft, memoId: memo.id });
    }
    await localDb.drafts.delete(temporaryId);
    await localDb.idMappings.put({
      scope,
      temporaryId,
      remoteId: memo.id,
      createdAt: new Date().toISOString(),
    });
    return projected;
  });
};

export const putLocalMemoUpdate = async (
  scope: string,
  memo: MemoDetail,
  input: { title: string; contentJson: TiptapDoc; contentMarkdown?: string; tags: string[] },
) => {
  const contentText = docToText(input.contentJson);
  const current = await getLocalMemo(scope, memo.id);
  const updatedMemo: MemoDetail = {
    ...memo,
    status: current ? current.status : memo.status ?? null,
    title: input.title.trim() || null,
    excerpt: createExcerpt(contentText),
    tags: input.tags,
    contentJson: input.contentJson,
    contentMarkdown: input.contentMarkdown ?? docToMarkdown(input.contentJson),
    contentText,
    updatedAt: new Date().toISOString(),
  };
  await putLocalMemo(scope, updatedMemo);
  return updatedMemo;
};

export const putLocalNotebook = async (scope: string, notebook: Notebook) => {
  await localDb.notebooks.put({ ...notebook, scope });
};

export const listLocalMemoRevisions = async (scope: string, memoId: string): Promise<{ revisions: MemoRevision[] }> => {
  const revisions = await localDb.revisions.where("scope").equals(scope).toArray();
  return {
    revisions: revisions
      .filter((revision) => revision.memoId === memoId)
      .sort((left, right) => right.revision - left.revision || right.createdAt.localeCompare(left.createdAt))
      .map(({ scope: _scope, ...revision }) => revision),
  };
};

export const getLocalMemoRevision = async (scope: string, memoId: string, revisionId: string) => {
  const revision = await localDb.revisions.get([scope, revisionId]);
  if (!revision || revision.memoId !== memoId) return null;
  const { scope: _scope, ...result } = revision;
  return result;
};

export const putLocalMemoRevisions = async (scope: string, memoId: string, revisions: MemoRevision[]) => {
  const keepIds = new Set(revisions.filter((revision) => revision.memoId === memoId).map((revision) => revision.id));
  await localDb.transaction("rw", localDb.revisions, async () => {
    const existing = await localDb.revisions.where("scope").equals(scope).toArray();
    const staleKeys = existing
      .filter((revision) => revision.memoId === memoId && !keepIds.has(revision.id))
      .map((revision): [string, string] => [scope, revision.id]);
    if (staleKeys.length > 0) await localDb.revisions.bulkDelete(staleKeys);
    await localDb.revisions.bulkPut(revisions.map((revision): LocalRevision => ({ ...revision, scope })));
  });
};

const getResourceSummary = (resources: ResourceListItem[]) => ({
  totalCount: resources.length,
  totalBytes: resources.reduce((total, resource) => total + resource.byteSize, 0),
  imageCount: resources.filter((resource) => resource.kind === "image").length,
  attachmentCount: resources.filter((resource) => resource.kind === "attachment").length,
});

export const listLocalResources = async (scope: string): Promise<{ resources: ResourceListItem[]; summary: ReturnType<typeof getResourceSummary> }> => {
  const stored = await localDb.resources.where("scope").equals(scope).sortBy("updatedAt");
  const resources = stored.reverse().map(({ scope: _scope, ...resource }) => resource);
  return { resources, summary: getResourceSummary(resources) };
};

export const replaceLocalResources = async (scope: string, resources: ResourceListItem[]) => {
  await localDb.transaction("rw", localDb.resources, async () => {
    const pendingLocalResources = (await localDb.resources.where("scope").equals(scope).toArray())
      .filter((resource) => resource.id.startsWith("local_resource_"));
    await localDb.resources.where("scope").equals(scope).delete();
    await localDb.resources.bulkPut([
      ...resources.map((resource): LocalResource => ({ ...resource, scope })),
      ...pendingLocalResources,
    ]);
  });
};

export const putLocalResource = async (scope: string, resource: ResourceListItem) => {
  await localDb.resources.put({ ...resource, scope });
};

export const renameLocalResource = async (scope: string, resourceId: string, filename: string) => {
  const resource = await localDb.resources.get([scope, resourceId]);
  if (!resource) return;
  await localDb.resources.put({ ...resource, filename, updatedAt: new Date().toISOString() });
};

export const deleteLocalResource = async (scope: string, resourceId: string) => {
  const resource = await localDb.resources.get([scope, resourceId]);
  if (!resource) return;
  await localDb.resources.delete([scope, resourceId]);
  await removeCachedLocalResourceBytes(resource.url);
};

export const createLocalResource = async (scope: string, memoId: string, file: File) => {
  const now = new Date().toISOString();
  const id = `local_resource_${createClientUuid()}`;
  const url = localResourceUrl(id);
  await cacheLocalResourceBytes(url, file);
  const resource: ResourceListItem = {
    id,
    memoId,
    originalMemoId: null,
    kind: file.type.startsWith("image/") ? "image" : "attachment",
    mimeType: file.type || null,
    filename: file.name,
    byteSize: file.size,
    sha256: null,
    width: null,
    height: null,
    createdAt: now,
    updatedAt: now,
    url,
    memoTitle: null,
    memoExcerpt: null,
    memoDeleted: false,
  };
  await putLocalResource(scope, resource);
  return resource;
};

export const replaceLocalResource = async (scope: string, localResourceId: string, resource: ResourceListItem) => {
  const current = await localDb.resources.get([scope, localResourceId]);
  if (current) await localDb.resources.delete([scope, localResourceId]);
  await putLocalResource(scope, resource);
  if (current) await removeCachedLocalResourceBytes(current.url);
};

export const getLocalNotebook = async (scope: string, notebookId: string) => {
  const notebook = await localDb.notebooks.get([scope, notebookId]);
  if (!notebook) return null;
  const { scope: _scope, ...result } = notebook;
  return result;
};

export const updateLocalNotebook = async (scope: string, notebookId: string, input: Partial<Pick<Notebook, "name" | "parentId" | "sortOrder">>) => {
  const notebook = await getLocalNotebook(scope, notebookId);
  if (!notebook) return null;
  const updated = { ...notebook, ...input, updatedAt: new Date().toISOString() };
  await putLocalNotebook(scope, updated);
  return updated;
};

export const deleteLocalNotebook = async (scope: string, notebookId: string) => {
  const notebook = await getLocalNotebook(scope, notebookId);
  if (!notebook) return false;
  await localDb.notebooks.delete([scope, notebookId]);
  // The server cascades the delete to descendant notebooks and their memos;
  // mirror the same cascade locally so the list does not show orphaned rows.
  const descendants = await localDb.notebooks.where("scope").equals(scope).toArray();
  const childIds = new Set<string>();
  let frontier = new Set([notebookId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const candidate of descendants) {
      if (childIds.has(candidate.id)) continue;
      if (candidate.parentId && (frontier.has(candidate.parentId) || childIds.has(candidate.parentId))) {
        childIds.add(candidate.id);
        frontier.add(candidate.id);
        changed = true;
      }
    }
  }
  const affectedNotebookIds = [notebookId, ...childIds];
  const memos = await localDb.memos.where("scope").equals(scope).toArray();
  for (const memo of memos) {
    if (memo.isDeleted || !affectedNotebookIds.includes(memo.notebookId)) continue;
    await putLocalMemo(scope, {
      ...memo,
      isDeleted: true,
      deletedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
  }
  return true;
};

export const createLocalNotebook = async (scope: string, input: { name: string; parentId?: string | null }) => {
  const now = new Date().toISOString();
  const notebook: Notebook = {
    id: `local_${createClientUuid()}`,
    parentId: input.parentId ?? null,
    name: input.name.trim(),
    slug: null,
    icon: null,
    color: null,
    sortOrder: 0,
    memoCount: 0,
    lastMemoUpdatedAt: null,
    createdAt: now,
    updatedAt: now,
  };
  await putLocalNotebook(scope, notebook);
  return notebook;
};

export const createLocalTemplate = async (scope: string, input: { name: string; description?: string | null; title?: string | null; contentMarkdown?: string; tags?: string[] }) => {
  const now = new Date().toISOString();
  const contentMarkdown = input.contentMarkdown ?? "";
  const template: MemoTemplate = {
    id: `local_${createClientUuid()}`,
    name: input.name.trim(),
    description: input.description ?? null,
    title: input.title ?? null,
    contentJson: markdownToDoc(contentMarkdown),
    contentMarkdown,
    tags: input.tags ?? [],
    createdAt: now,
    updatedAt: now,
  };
  await putLocalTemplate(scope, template);
  return template;
};

export const updateLocalTemplate = async (scope: string, templateId: string, input: Partial<Omit<MemoTemplate, "id" | "createdAt" | "updatedAt" | "contentJson">> & { contentMarkdown?: string }) => {
  const current = (await localDb.templates.get([scope, templateId]));
  if (!current) return null;
  const contentMarkdown = input.contentMarkdown ?? current.contentMarkdown;
  const { scope: _scope, ...template } = current;
  const updated: MemoTemplate = {
    ...template,
    ...input,
    contentMarkdown,
    contentJson: input.contentMarkdown === undefined ? current.contentJson : markdownToDoc(contentMarkdown),
    updatedAt: new Date().toISOString(),
  };
  await putLocalTemplate(scope, updated);
  return updated;
};

export const listLocalTemplates = async (scope: string): Promise<{ templates: MemoTemplate[] }> => {
  const templates = await localDb.templates.where("scope").equals(scope).sortBy("updatedAt");
  return { templates: templates.reverse().map(({ scope: _scope, ...template }) => template) };
};

export const putLocalTemplate = async (scope: string, template: MemoTemplate) => {
  await localDb.templates.put({ ...template, scope });
};

export const deleteLocalTemplate = async (scope: string, templateId: string) => {
  await localDb.templates.delete([scope, templateId]);
};

export const listLocalTags = async (
  scope: string,
  params?: { query?: string; limit?: number; offset?: number },
): Promise<{ tags: TagSummary[]; totalCount?: number; nextOffset?: number | null }> => {
  const memos = await localDb.memos.where("scope").equals(scope).toArray();
  const tags = new Map<string, { memoCount: number; updatedAt: string | null }>();
  for (const memo of memos) {
    if (memo.isDeleted) continue;
    for (const name of new Set(memo.tags.map((tag) => tag.trim()))) {
      if (!name) continue;
      const current = tags.get(name) ?? { memoCount: 0, updatedAt: null };
      current.memoCount += 1;
      if (!current.updatedAt || memo.updatedAt > current.updatedAt) current.updatedAt = memo.updatedAt;
      tags.set(name, current);
    }
  }
  const allTags = [...tags.entries()]
    .sort(([left], [right]) => left.localeCompare(right, undefined, { sensitivity: "base" }))
    .map(([name, value]) => ({ name, memoCount: value.memoCount, updatedAt: value.updatedAt }));
  if (!params) return { tags: allTags };
  const query = params.query?.trim().toLocaleLowerCase() ?? "";
  const filtered = query ? allTags.filter((tag) => tag.name.toLocaleLowerCase().includes(query)) : allTags;
  const limit = Math.min(Math.max(Number.isFinite(params.limit) ? Number(params.limit) : 50, 1), 100);
  const offset = Math.max(Number.isFinite(params.offset) ? Number(params.offset) : 0, 0);
  const page = filtered.slice(offset, offset + limit);
  return {
    tags: page,
    totalCount: filtered.length,
    nextOffset: offset + page.length < filtered.length ? offset + page.length : null,
  };
};

const updateLocalMemos = async (scope: string, memoIds: string[], update: (memo: MemoDetail) => MemoDetail | null) => {
  const wanted = new Set(memoIds);
  if (wanted.size === 0) return 0;

  let updated = 0;
  await localDb.transaction("rw", localDb.memos, async () => {
    const memos = await localDb.memos.where("scope").equals(scope).toArray();
    for (const stored of memos) {
      if (!wanted.has(stored.id)) continue;
      const { scope: _scope, ...memo } = stored;
      const next = update(memo);
      if (!next) {
        await localDb.memos.delete([scope, memo.id]);
      } else {
        await localDb.memos.put({ ...next, scope });
      }
      updated += 1;
    }
  });
  return updated;
};

export const applyLocalTagRename = async (scope: string, tag: string, name: string) => {
  const normalizedTag = tag.trim();
  const normalizedName = name.trim();
  const memoIds = (await localDb.memos.where("scope").equals(scope).toArray())
    .filter((memo) => memo.tags.includes(normalizedTag))
    .map((memo) => memo.id);
  return updateLocalMemos(scope, memoIds, (memo) => ({
    ...memo,
    tags: memo.tags.map((current) => current === normalizedTag ? normalizedName : current).filter((current, index, all) => current && all.indexOf(current) === index),
    updatedAt: new Date().toISOString(),
  }));
};

export const applyLocalTagDelete = async (scope: string, tag: string) =>
  applyLocalTagRename(scope, tag, "");

export const applyLocalMemoMove = (scope: string, memoIds: string[], notebookId: string) =>
  updateLocalMemos(scope, memoIds, (memo) => ({ ...memo, notebookId, updatedAt: new Date().toISOString() }));

export const applyLocalMemoPin = (scope: string, memoIds: string[], isPinned: boolean) =>
  updateLocalMemos(scope, memoIds, (memo) => ({ ...memo, isPinned, updatedAt: new Date().toISOString() }));

export const applyLocalMemoTheme = async (scope: string, memoId: string, theme: string | null) => {
  await updateLocalMemos(scope, [memoId], (memo) => ({ ...memo, theme, updatedAt: new Date().toISOString() }));
  return getLocalMemo(scope, memoId);
};

export const applyLocalMemoStatus = async (scope: string, memoId: string, status: MemoStatus | null) => {
  await updateLocalMemos(scope, [memoId], (memo) => ({
    ...memo,
    status,
    // Distinct choices made in one millisecond still need a freshness fence.
    updatedAt: new Date(Math.max(Date.now(), Date.parse(memo.updatedAt) + 1)).toISOString(),
  }));
  return getLocalMemo(scope, memoId);
};

export const applyLocalMemoDeleteBatch = async (scope: string, memoIds: string[], permanent = false) => {
  if (permanent) return updateLocalMemos(scope, memoIds, () => null);
  return updateLocalMemos(scope, memoIds, (memo) => ({ ...memo, isDeleted: true, deletedAt: new Date().toISOString(), updatedAt: new Date().toISOString() }));
};

export const listLocalTrashedMemoIds = async (scope: string) =>
  (await localDb.memos.where("scope").equals(scope).toArray())
    .filter((memo) => memo.isDeleted)
    .map((memo) => memo.id);

export const applyLocalEmptyTrash = async (scope: string) => {
  const deletedIds = (await localDb.memos.where("scope").equals(scope).toArray()).filter((memo) => memo.isDeleted).map((memo) => memo.id);
  return updateLocalMemos(scope, deletedIds, () => null);
};

export const mergeLocalMemos = async (scope: string, input: { memoIds: string[]; notebookId?: string; title?: string }) => {
  const sources = (await Promise.all(input.memoIds.map((memoId) => getLocalMemo(scope, memoId)))).filter((memo): memo is MemoDetail => Boolean(memo));
  if (sources.length < 2) return null;
  const sourceDocs = sources.map((memo) => {
    const doc = resolveMemoContentDoc(memo.contentJson, memo.contentMarkdown);
    if (!docToText(doc).trim() && memo.contentText.trim()) {
      throw new Error("Source note content could not be recovered safely. Merge was cancelled.");
    }
    return doc;
  });
  const contentJson = mergeMemoDocs(sourceDocs);
  const contentMarkdown = docToMarkdown(contentJson);
  const memo = await createLocalMemo(scope, {
    notebookId: input.notebookId ?? sources[0]!.notebookId,
    title: resolveMergedMemoTitle(input.title, sources),
    contentMarkdown,
    contentJson,
    tags: [...new Set(sources.flatMap((source) => source.tags))],
  });
  const merged = {
    ...memo,
    sourceMemoIds: sources.map((source) => source.id),
    mergeSourceCount: sources.length,
  };
  await putLocalMemo(scope, merged);
  await updateLocalMemos(scope, sources.map((source) => source.id), (source) => ({
    ...source,
    isDeleted: true,
    deletedAt: new Date().toISOString(),
    mergedIntoMemoId: memo.id,
    updatedAt: new Date().toISOString(),
  }));
  return merged;
};

export const deleteLocalMemo = async (scope: string, memoId: string, permanent = false) => {
  if (permanent) {
    await localDb.memos.delete([scope, memoId]);
    return;
  }

  const memo = await getLocalMemo(scope, memoId);
  if (!memo) return;
  await putLocalMemo(scope, {
    ...memo,
    isDeleted: true,
    deletedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });
};

/** Drop a mirrored row without touching the trash — used to evict group-shared notes. */
export const removeLocalMemo = async (scope: string, memoId: string) => {
  await localDb.memos.delete([scope, memoId]);
};

export const restoreLocalMemo = async (scope: string, memoId: string) => {
  const memo = await getLocalMemo(scope, memoId);
  if (!memo) return;
  await putLocalMemo(scope, {
    ...memo,
    isDeleted: false,
    deletedAt: null,
    updatedAt: new Date().toISOString(),
  });
};

export const clearLocalScope = async (scope: string) => {
  const scopedResources = await localDb.resources.where("scope").equals(scope).toArray();
  await localDb.transaction("rw", [localDb.drafts, localDb.notebooks, localDb.memos, localDb.templates, localDb.revisions, localDb.resources, localDb.syncQueue, localDb.syncMeta, localDb.idMappings], async () => {
    const scopedMemos = await localDb.memos.where("scope").equals(scope).toArray();
    const scopedMemoIds = new Set(scopedMemos.map((memo) => memo.id));
    const queuedItems = await localDb.syncQueue.toArray();
    await localDb.drafts.bulkDelete([...scopedMemoIds]);
    await localDb.notebooks.where("scope").equals(scope).delete();
    await localDb.memos.where("scope").equals(scope).delete();
    await localDb.templates.where("scope").equals(scope).delete();
    await localDb.revisions.where("scope").equals(scope).delete();
    await localDb.resources.where("scope").equals(scope).delete();
    await localDb.syncQueue.bulkDelete(queuedItems.filter((item) => item.scope === scope || scopedMemoIds.has(item.memoId)).map((item) => item.id));
    await localDb.syncMeta.where("scope").equals(scope).delete();
    await localDb.idMappings.where("scope").equals(scope).delete();
  });
  await Promise.all(scopedResources
    .filter((resource) => resource.id.startsWith("local_resource_"))
    .map((resource) => removeCachedLocalResourceBytes(resource.url)));
};

export type { LocalMemo, LocalNotebook };
