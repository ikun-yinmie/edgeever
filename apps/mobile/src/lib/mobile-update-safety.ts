import type { SyncQueueSummary } from "@edgeever/shared";

export type MobileClientUpdateBlock = "pending" | "conflict" | "offline" | "failed";

let mutationGeneration = 0;
let pendingMutations = 0;

/** Track intent before storage can yield, including writes waiting in a queue. */
export const beginMobileClientUpdateMutation = () => {
  pendingMutations++;
  return {
    changed: () => { mutationGeneration++; },
    finish: () => { pendingMutations--; },
  };
};

export const prepareMobileClientUpdate = async (options: {
  hasActiveEditor: () => boolean;
  flushActiveEditor?: () => Promise<unknown>;
  hasLocalDrafts?: () => Promise<boolean>;
  verifyOnline: () => Promise<unknown>;
  syncAllPending: () => Promise<unknown>;
  readSummary: () => Promise<SyncQueueSummary>;
}): Promise<MobileClientUpdateBlock | null> => {
  try {
    if (options.hasActiveEditor()) {
      // Flush only. Finishing/closing the editor remains the user's action.
      await options.flushActiveEditor?.();
      return "pending";
    }
    if (await options.hasLocalDrafts?.()) return "pending";
  } catch {
    return "failed";
  }
  try {
    await options.verifyOnline();
  } catch {
    return "offline";
  }
  try {
    await options.syncAllPending();
    const summary = await options.readSummary();
    if (summary.conflict > 0) return "conflict";
    if (summary.total > 0 || summary.pending > 0 || summary.syncing > 0 || summary.error > 0) return "pending";
    return options.hasActiveEditor() || await options.hasLocalDrafts?.() ? "pending" : null;
  } catch {
    return "failed";
  }
};

/** One root app; guards belong to a mounted workspace, not a saved closure. */
export const createMobileClientUpdateSafety = () => {
  let guard: (() => Promise<MobileClientUpdateBlock | null>) | null = null;
  let isGuardCurrent = () => true;
  let pending: Promise<MobileClientUpdateBlock | null> | null = null;
  const editors = new Set<() => Promise<unknown>>();
  let generation = 0;
  return {
    registerGuard: (next: () => Promise<MobileClientUpdateBlock | null>, isCurrent = () => true) => {
      guard = next;
      isGuardCurrent = isCurrent;
      generation++;
      return () => { if (guard === next) { guard = null; generation++; } };
    },
    registerEditor: (flush: () => Promise<unknown>) => {
      editors.add(flush);
      generation++;
      return () => { if (editors.delete(flush)) generation++; };
    },
    hasActiveEditor: () => editors.size > 0,
    flushActiveEditors: async () => { await Promise.all([...editors].map((flush) => flush())); },
    /** A successful prepare() is still required; persisted receipts grant nothing. */
    createHandoffCheckpoint: () => {
      const currentGeneration = generation;
      const currentMutationGeneration = mutationGeneration;
      return () => generation === currentGeneration && guard !== null && editors.size === 0
        && isGuardCurrent() && mutationGeneration === currentMutationGeneration && pendingMutations === 0;
    },
    prepare: (): Promise<MobileClientUpdateBlock | null> => {
      if (pending) return pending;
      const currentGuard = guard;
      if (!currentGuard) return Promise.resolve("pending");
      const currentGeneration = generation;
      pending = currentGuard()
        .then((block) => generation === currentGeneration && isGuardCurrent() ? block : "pending" as const)
        .catch(() => "failed" as const)
        .finally(() => { pending = null; });
      return pending;
    },
  };
};

export const mobileClientUpdateSafety = createMobileClientUpdateSafety();
