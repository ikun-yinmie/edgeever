import type { DesktopRpcResponses } from "@edgeever/shared";
import { assertDesktopScope, canonicalJson } from "./desktop-outbox";
import { readEmergencyDraft, removeEmergencyDraft } from "./emergency-draft";
import { localDb, selectNewestLocalDraft, type LocalDraft, type SyncQueueItem } from "./local-db";
import { RefreshBlockedError } from "./safe-refresh";

const sameDraft = (left: LocalDraft | null | undefined, right: LocalDraft | null | undefined) =>
  canonicalJson(left ?? null) === canonicalJson(right ?? null);

const emptyParagraphDefaults: Record<string, unknown> = {
  textAlign: null, headingNumbering: null, lineHeight: null, lineSpacing: null,
  indentLeft: 0, indentRight: 0, firstLineIndent: 0,
};

const isBlankDraft = ({ title, tagsText, contentJson: doc }: LocalDraft) => {
  if (typeof title !== "string" || title.trim() || typeof tagsText !== "string" || tagsText.trim()
    || doc?.type !== "doc" || !Array.isArray(doc.content) || doc.content.length > 1
    || Object.keys(doc).some((key) => key !== "type" && key !== "content")) return false;
  if (doc.content.length === 0) return true;
  const paragraph = doc.content[0];
  return paragraph?.type === "paragraph"
    && Object.keys(paragraph).every((key) => ["type", "attrs", "content"].includes(key))
    && (paragraph.content === undefined || (Array.isArray(paragraph.content) && paragraph.content.length === 0))
    && (paragraph.attrs === undefined || (paragraph.attrs && !Array.isArray(paragraph.attrs)
      && typeof paragraph.attrs === "object" && Object.entries(paragraph.attrs)
        .every(([key, value]) => Object.hasOwn(emptyParagraphDefaults, key) && emptyParagraphDefaults[key] === value)));
};

const memoIdsInOtherScopes = async (scope: string) => new Set(
  (await localDb.memos.toCollection().primaryKeys()).filter(([owner]) => owner !== scope).map(([, id]) => id),
);

const queuedMemoIds = (queue: SyncQueueItem[]) => {
  const ids = new Set<string>();
  for (const item of queue) {
    ids.add(item.memoId);
    const payload = item.payload as { memoId?: unknown; memoIds?: unknown } | null;
    if (typeof payload?.memoId === "string") ids.add(payload.memoId);
    if (Array.isArray(payload?.memoIds)) {
      for (const id of payload.memoIds) if (typeof id === "string") ids.add(id);
    }
  }
  return ids;
};

/** SQLite history is positive evidence for a legacy, unscoped recovery row. */
export const cleanDeletedRecoveryDrafts = async (scope: string, desktopMemoIds: ReadonlySet<string>) => {
  const bridge = window.edgeeverDesktop!;
  assertDesktopScope(scope, bridge);
  const missing = (await localDb.drafts.toArray()).filter((draft) => !desktopMemoIds.has(draft.memoId));
  const deletedMemoIds = new Set<string>();
  if (!missing.length) return deletedMemoIds;

  const foreignIds = await memoIdsInOtherScopes(scope);
  const candidates = missing.filter((draft) => !foreignIds.has(draft.memoId));
  for (let start = 0; start < candidates.length; start += 200) {
    const page = candidates.slice(start, start + 200).map((draft) => ({
      draft, emergency: readEmergencyDraft(draft.memoId),
    }));
    const memoIds = page.map(({ draft }) => draft.memoId);
    assertDesktopScope(scope, bridge);
    let result: DesktopRpcResponses["memo.deletedForDraftRecovery"];
    try {
      result = await bridge.sidecarRequest("memo.deletedForDraftRecovery", { memoIds });
    } catch {
      // Older sidecars (or an unreadable history) cannot confirm deletion.
      assertDesktopScope(scope, bridge);
      return deletedMemoIds;
    }
    assertDesktopScope(scope, bridge);
    if (!Array.isArray(result?.deletedMemoIds) || !Array.isArray(result?.discardableMemoIds)) return deletedMemoIds;

    const deleted = new Set(result.deletedMemoIds);
    const discardable = new Set(result.discardableMemoIds);
    for (const id of memoIds) if (deleted.has(id)) deletedMemoIds.add(id);
    const blank = page.filter(({ draft, emergency }) => deleted.has(draft.memoId) && discardable.has(draft.memoId)
      && isBlankDraft(draft) && (!emergency || isBlankDraft(emergency)));
    if (!blank.length) continue;

    const cleared = await localDb.transaction("rw", [localDb.drafts, localDb.memos, localDb.syncQueue], async () => {
      const queuedIds = queuedMemoIds(await localDb.syncQueue.toArray());
      const otherOwners = await memoIdsInOtherScopes(scope);
      const removed: LocalDraft[] = [];
      for (const { draft, emergency } of blank) {
        const { memoId } = draft;
        if (queuedIds.has(memoId) || otherOwners.has(memoId)) continue;
        const current = await localDb.drafts.get(memoId);
        assertDesktopScope(scope, bridge);
        if (!sameDraft(current, draft) || !sameDraft(readEmergencyDraft(memoId), emergency)) continue;
        await localDb.drafts.delete(memoId);
        if (emergency) removed.push(emergency);
      }
      assertDesktopScope(scope, bridge);
      return removed;
    });
    assertDesktopScope(scope, bridge);
    for (const snapshot of cleared) {
      if (sameDraft(readEmergencyDraft(snapshot.memoId), snapshot)) removeEmergencyDraft(snapshot.memoId);
    }
  }
  return deletedMemoIds;
};

/** Capture both copies before asking the user. Confirmation can take arbitrarily long. */
export const prepareRecoveryDraftDiscard = async (scope: string, summary: Pick<LocalDraft, "memoId" | "title" | "updatedAt">) => {
  const bridge = window.edgeeverDesktop!;
  assertDesktopScope(scope, bridge);
  const { memoId } = summary;
  const snapshot = await localDb.drafts.get(memoId);
  const emergencySnapshot = readEmergencyDraft(memoId);
  const newest = selectNewestLocalDraft(snapshot, emergencySnapshot);
  assertDesktopScope(scope, bridge);
  if (!snapshot || newest?.updatedAt !== summary.updatedAt || newest?.title !== summary.title) {
    throw new RefreshBlockedError("pending");
  }

  return async () => {
    await localDb.transaction("rw", [localDb.drafts, localDb.memos], async () => {
      const otherOwners = await memoIdsInOtherScopes(scope);
      const current = await localDb.drafts.get(memoId);
      assertDesktopScope(scope, bridge);
      if (otherOwners.has(memoId) || !sameDraft(current, snapshot)
        || !sameDraft(readEmergencyDraft(memoId), emergencySnapshot)) {
        throw new RefreshBlockedError("pending");
      }
      await localDb.drafts.delete(memoId);
      assertDesktopScope(scope, bridge);
    });
    assertDesktopScope(scope, bridge);
    if (emergencySnapshot && sameDraft(readEmergencyDraft(memoId), emergencySnapshot)) removeEmergencyDraft(memoId);
  };
};
