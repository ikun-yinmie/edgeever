import type { MemoResponse } from "@edgeever/client";
import type { MemoEditSession, TiptapDoc } from "@edgeever/shared";

// Never send notebook ownership or personal metadata for a shared edit.
export const buildMobileSharedMemoSave = (session: MemoEditSession, contentJson: TiptapDoc, title: string) => ({
  expectedRevision: session.baseRevision,
  expectedContentHash: session.baseContentHash,
  editSessionId: session.id,
  title: title.trim(),
  contentJson,
});

// A filtered display may omit source blocks. Saving or copying that document
// would unintentionally remove content or bypass a sharer's display policy.
export const getMobileSharedMemoCapabilities = (response: MemoResponse | undefined) => ({
  canEdit: Boolean(response && !response.displayPolicy && (!response.access || response.access.canEdit)),
  canCopy: Boolean(response && !response.displayPolicy && (!response.access || response.access.allowCopy !== false)),
});

export type MobileSharedEditorFlush = { current: ((doc: TiptapDoc) => void) | null };
export const readMobileSharedEditorSnapshot = (
  flushResult: MobileSharedEditorFlush,
  requestFlush: () => void,
  timeoutMs = 4000,
): Promise<TiptapDoc | null> => new Promise((resolve) => {
  const timer = setTimeout(() => { flushResult.current = null; resolve(null); }, timeoutMs);
  flushResult.current = (doc) => { clearTimeout(timer); flushResult.current = null; resolve(doc); };
  requestFlush();
});
