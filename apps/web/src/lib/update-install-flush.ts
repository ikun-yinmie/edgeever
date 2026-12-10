import { RefreshBlockedError } from "./safe-refresh";

// Both native installs and Web reloads must flush the currently visible editor.
type EditorUpdateFlush = () => Promise<void>;
let activeFlush: EditorUpdateFlush | null = null;
let activeSnapshot: (() => string | null) | null = null;
let editorLifecycleGeneration = 0;

export const registerEditorUpdateFlush = (flush: EditorUpdateFlush, snapshot?: () => string | null) => {
  const generation = ++editorLifecycleGeneration;
  activeFlush = flush;
  activeSnapshot = snapshot ?? null;
  return () => {
    if (editorLifecycleGeneration === generation) {
      editorLifecycleGeneration++;
      activeFlush = null;
      activeSnapshot = null;
    }
  };
};

export const flushEditorBeforeUpdateInstall = async () => {
  const assertUnchanged = captureEditorUpdateCheckpoint();
  await activeFlush?.();
  assertUnchanged();
};

export const flushEditorForSafeUpdate = async (options: {
  isSaving: () => boolean; isConflict: () => boolean; hasChanges: () => boolean;
  isRealtime: () => boolean; save: () => Promise<unknown>;
}) => {
  const deadline = Date.now() + 10_000;
  while (options.isSaving() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
  if (options.isSaving()) throw new RefreshBlockedError("pending");
  if (options.isConflict()) throw new RefreshBlockedError("conflict");
  // The collaboration socket exposes connection state, not durable server
  // acknowledgement. Never mistake "live" for a persisted document.
  if (options.isRealtime()) throw new RefreshBlockedError("pending");
  if (options.hasChanges()) await options.save();
  if (options.hasChanges()) throw new RefreshBlockedError("pending");
};

/** Check the live snapshot, not a React render captured before awaiting sync. */
export const captureEditorUpdateCheckpoint = () => {
  const generation = editorLifecycleGeneration;
  const flush = activeFlush;
  const snapshot = activeSnapshot;
  const before = snapshot?.();
  return () => {
    if (editorLifecycleGeneration !== generation || activeFlush !== flush || activeSnapshot !== snapshot || snapshot?.() !== before) {
      throw new RefreshBlockedError("pending");
    }
  };
};
