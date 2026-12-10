export type RefreshBlockReason = "blocked" | "offline" | "pending" | "conflict" | "failed";

export class RefreshBlockedError extends Error {
  constructor(public readonly reason: RefreshBlockReason) {
    super(reason);
    this.name = "RefreshBlockedError";
  }
}

type RefreshCheckpoint = () => void | Promise<void>;
type RefreshGuard = () => Promise<RefreshCheckpoint>;

/** Fail closed: a mounted workspace must explicitly vouch for this scope. */
export const createSafeRefreshRegistry = () => {
  let guard: RefreshGuard | null = null;
  return {
    register(next: RefreshGuard) {
      guard = next;
      return () => { if (guard === next) guard = null; };
    },
    async run(action: (assertSafe: () => Promise<void>) => void | Promise<void>) {
      const current = guard;
      if (!current) throw new RefreshBlockedError("blocked");
      const checkpoint = await current();
      const assertSafe = async () => {
        if (guard !== current) throw new RefreshBlockedError("blocked");
        await checkpoint();
        if (guard !== current) throw new RefreshBlockedError("blocked");
      };
      await assertSafe();
      await action(assertSafe);
    },
  };
};

type RefreshPreparation = {
  flush: () => Promise<void>;
  captureEditor: () => () => void;
  sync: () => Promise<void>;
  readState: () => Promise<{
    summary: { total: number; conflict: number; error: number };
    unqueuedDrafts: number;
  }>;
  isOffline: () => boolean;
};

export const prepareSafeRefresh = async (options: RefreshPreparation) => {
  await options.flush();
  const assertEditorUnchanged = options.captureEditor();
  if (options.isOffline()) throw new RefreshBlockedError("offline");
  await options.sync();
  const { summary, unqueuedDrafts } = await options.readState();
  if (summary.conflict > 0) throw new RefreshBlockedError("conflict");
  if (summary.error > 0) throw new RefreshBlockedError("failed");
  if (summary.total > 0 || unqueuedDrafts > 0) throw new RefreshBlockedError("pending");
  return async () => {
    const current = await options.readState();
    if (current.summary.conflict > 0) throw new RefreshBlockedError("conflict");
    if (current.summary.error > 0) throw new RefreshBlockedError("failed");
    if (current.summary.total > 0 || current.unqueuedDrafts > 0) throw new RefreshBlockedError("pending");
    if (options.isOffline()) throw new RefreshBlockedError("offline");
    assertEditorUnchanged();
  };
};

export const safeRefreshRegistry = createSafeRefreshRegistry();
