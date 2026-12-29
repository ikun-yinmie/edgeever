import { useEffect, useState } from "react";
import { liveQuery } from "dexie";
import type { SyncQueueSummary } from "@edgeever/shared";
import { mergeDesktopSyncSummary, readLocalRefreshState, readWebRefreshState, type RefreshDraftSummary } from "@/lib/refresh-state";
import { getActiveSyncScope } from "@/lib/sync-preferences";
import { DESKTOP_MEMO_AVAILABILITY_CHANGED_EVENT, MEMO_ID_REMAPPED_EVENT } from "@/lib/sync-events";

export type DesktopWebRefreshState = {
  scope: string;
  status: "loading" | "ready" | "error";
  summary: SyncQueueSummary;
  unqueuedDrafts: number;
  drafts: RefreshDraftSummary[];
};

const emptySummary = (): SyncQueueSummary => ({ total: 0, pending: 0, syncing: 0, conflict: 0, error: 0 });

const loadingState = (scope: string): DesktopWebRefreshState => ({
  scope,
  status: "loading",
  summary: emptySummary(),
  unqueuedDrafts: 0,
  drafts: [],
});

/**
 * Observe only local web state for the sidebar. The first read uses the same
 * scoped reader as the refresh guard; subsequent IndexedDB changes use the
 * native memo ids captured for this scope instead of rescanning the sidecar
 * after every local queue event or draft keystroke. Only changes that affect
 * native note availability trigger another scoped read.
 */
export const observeDesktopWebRefreshState = (
  scope: string,
  onChange: (state: DesktopWebRefreshState) => void,
) => {
  let active = true;
  let generation = 0;
  let subscription: { unsubscribe: () => void } | null = null;

  const publish = (state: DesktopWebRefreshState) => {
    if (active) onChange(state);
  };

  const restart = async () => {
    const currentGeneration = ++generation;
    subscription?.unsubscribe();
    subscription = null;
    publish(loadingState(scope));

    try {
      // Keep this initial read aligned with the update guard. It also fails
      // closed when the account scope or desktop bridge changes mid-read.
      const initial = await readWebRefreshState(scope);
      const { desktopMemoIds, deletedMemoIds, ...initialState } = initial;
      if (!active || currentGeneration !== generation || getActiveSyncScope() !== scope) return;

      publish({ scope, status: "ready", ...initialState });
      const nextSubscription = liveQuery(() => readLocalRefreshState(scope, desktopMemoIds, deletedMemoIds, true)).subscribe({
        next: (state) => {
          if (active && currentGeneration === generation && getActiveSyncScope() === scope) {
            publish({ scope, status: "ready", ...state });
          }
        },
        error: () => {
          if (active && currentGeneration === generation) {
            publish({ scope, status: "error", summary: emptySummary(), unqueuedDrafts: 0, drafts: [] });
          }
        },
      });
      if (!active || currentGeneration !== generation) {
        nextSubscription.unsubscribe();
      } else {
        subscription = nextSubscription;
      }
    } catch {
      if (active && currentGeneration === generation) {
        publish({ scope, status: "error", summary: emptySummary(), unqueuedDrafts: 0, drafts: [] });
      }
    }
  };

  const handleMemoIdsChanged = () => { void restart(); };
  window.addEventListener(MEMO_ID_REMAPPED_EVENT, handleMemoIdsChanged);
  window.addEventListener(DESKTOP_MEMO_AVAILABILITY_CHANGED_EVENT, handleMemoIdsChanged);
  void restart();

  return () => {
    active = false;
    generation += 1;
    subscription?.unsubscribe();
    subscription = null;
    window.removeEventListener(MEMO_ID_REMAPPED_EVENT, handleMemoIdsChanged);
    window.removeEventListener(DESKTOP_MEMO_AVAILABILITY_CHANGED_EVENT, handleMemoIdsChanged);
  };
};

export const useDesktopSyncPresentation = (nativeSummary: SyncQueueSummary, scope: string) => {
  const [webState, setWebState] = useState<DesktopWebRefreshState>(() => loadingState(scope));
  const isDesktop = typeof window !== "undefined" && window.edgeeverDesktop?.isAvailable === true;

  useEffect(() => {
    if (!isDesktop) return;
    return observeDesktopWebRefreshState(scope, setWebState);
  }, [scope, isDesktop]);

  const currentWebState = !isDesktop
    ? { scope, status: "ready" as const, summary: emptySummary(), unqueuedDrafts: 0, drafts: [] }
    : webState.scope === scope ? webState : loadingState(scope);
  const ready = !isDesktop || currentWebState.status === "ready";
  const summary = !isDesktop
    ? nativeSummary
    : ready
    ? mergeDesktopSyncSummary(nativeSummary, currentWebState)
    : {
      ...nativeSummary,
      // An indeterminate web read must never render the green synced state.
      total: Math.max(nativeSummary.total, 1),
      pending: Math.max(nativeSummary.pending, 1),
    };

  return { summary, webState: currentWebState, ready };
};
