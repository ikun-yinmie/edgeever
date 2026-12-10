import { summarizeSyncQueue } from "@edgeever/shared";
import { localDb } from "./local-db";
import { readDesktopRefreshMemoIds } from "./refresh-drafts";

/** Read durable state directly; React's badge may lag an in-flight sync. */
export const readWebRefreshState = async (scope: string) => {
  const desktopMemoIds = typeof window !== "undefined" && window.edgeeverDesktop?.isAvailable
    ? await readDesktopRefreshMemoIds(scope) : new Set<string>();
  return localDb.transaction(
  "r", [localDb.memos, localDb.drafts, localDb.syncQueue], async () => {
    const memoIds = new Set([...desktopMemoIds, ...await localDb.memos.where("scope").equals(scope).primaryKeys().then((keys) => keys.map((key) => key[1]))]);
    const queue = (await localDb.syncQueue.toArray()).filter((item) => item.scope === scope || (!item.scope && memoIds.has(item.memoId)));
    // A draft is not an acknowledgement. Do not silently discard one merely
    // because an older queue row for the same memo has already been uploaded.
    const drafts = (await localDb.drafts.toArray()).filter((draft) => memoIds.has(draft.memoId));
    return { summary: summarizeSyncQueue(queue), unqueuedDrafts: drafts.length };
  },
  );
};
