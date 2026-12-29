import { summarizeSyncQueue } from "@edgeever/shared";
import { assertDesktopScope } from "./desktop-outbox";
import { readEmergencyDraft } from "./emergency-draft";
import { localDb, selectNewestLocalDraft, type LocalDraft } from "./local-db";
import { readDesktopRefreshMemoIds } from "./refresh-drafts";
import { cleanDeletedRecoveryDrafts } from "./recovery-drafts";

export type RefreshDraftSummary = Pick<LocalDraft, "memoId" | "title" | "updatedAt"> & { memoDeleted?: boolean };

type RefreshSummary = { total: number; pending: number; syncing: number; conflict: number; error: number };

export const mergeDesktopSyncSummary = (
  native: RefreshSummary,
  web: { summary: RefreshSummary; unqueuedDrafts: number },
): RefreshSummary => ({
  total: native.total + web.summary.total + web.unqueuedDrafts,
  pending: native.pending + web.summary.pending + web.unqueuedDrafts,
  syncing: native.syncing + web.summary.syncing,
  conflict: native.conflict + web.summary.conflict,
  error: native.error + web.summary.error,
});

export const readLocalRefreshState = (
  scope: string,
  desktopMemoIds: ReadonlySet<string>,
  deletedMemoIds: ReadonlySet<string>,
  desktop: boolean,
) => localDb.transaction(
  "r", [localDb.memos, localDb.drafts, localDb.syncQueue], async () => {
    const keys = await localDb.memos.where("scope").equals(scope).primaryKeys();
    const memoIds = new Set([...desktopMemoIds, ...deletedMemoIds, ...keys.map(([, id]) => id)]);
    const queue = (await localDb.syncQueue.toArray()).filter((item) => item.scope === scope || (!item.scope && memoIds.has(item.memoId)));
    // A draft is not an acknowledgement. Do not silently discard one merely
    // because an older queue row for the same memo has already been uploaded.
    const drafts = (await localDb.drafts.toArray())
      .filter((draft) => memoIds.has(draft.memoId))
      .map((draft): RefreshDraftSummary => {
        const { memoId, title, updatedAt } = desktop
          ? selectNewestLocalDraft(draft, readEmergencyDraft(draft.memoId)) ?? draft : draft;
        return { memoId, title, updatedAt, memoDeleted: deletedMemoIds.has(memoId) };
      });
    return { summary: summarizeSyncQueue(queue), unqueuedDrafts: drafts.length, drafts };
  },
);

/** Read durable state directly; React's badge may lag an in-flight sync. */
export const readWebRefreshState = async (scope: string) => {
  const bridge = typeof window !== "undefined" ? window.edgeeverDesktop : undefined;
  const desktop = bridge?.isAvailable === true;
  const desktopMemoIds = desktop ? await readDesktopRefreshMemoIds(scope) : new Set<string>();
  if (desktop) assertDesktopScope(scope, bridge);
  const deletedMemoIds = desktop ? await cleanDeletedRecoveryDrafts(scope, desktopMemoIds) : new Set<string>();
  const state = await readLocalRefreshState(scope, desktopMemoIds, deletedMemoIds, desktop);
  if (desktop) assertDesktopScope(scope, bridge);
  return { ...state, desktopMemoIds, deletedMemoIds };
};
