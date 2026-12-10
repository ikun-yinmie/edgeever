import type { DesktopOutboxItem, MemoDetail, MemoSummary } from "@edgeever/shared";
import { localDb, type LocalDraft } from "./local-db";
import { createWebRepository } from "./repository";
import { createDesktopRepository } from "./desktop-repository";
import { mapTiptapResourceUrls, toApiResourceUrl } from "./desktop-resources";
import { getActiveSyncScope } from "./sync-preferences";
import { RefreshBlockedError } from "./safe-refresh";
import { parseTagsText } from "./utils";

const unchanged = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);
const assertDesktopScope = (scope: string, bridge: NonNullable<Window["edgeeverDesktop"]>) => {
  if (window.edgeeverDesktop !== bridge || !bridge.isAvailable || getActiveSyncScope() !== scope) throw new RefreshBlockedError("pending");
};

/** Native ownership comes from this account's sidecar, never another web mirror. */
export const readDesktopRefreshMemoIds = async (scope: string) => {
  const bridge = window.edgeeverDesktop!;
  assertDesktopScope(scope, bridge);
  const ids = new Set<string>();
  for (const trash of [false, true]) {
    let offset = 0;
    const seen = new Set<string>();
    while (true) {
      const page = await bridge.sidecarRequest<{ memos: MemoSummary[]; totalCount: number }>("memo.list", { trash, offset, limit: 200 });
      assertDesktopScope(scope, bridge);
      for (const memo of page.memos) { seen.add(memo.id); ids.add(memo.id); }
      offset += page.memos.length;
      if (seen.size === page.totalCount) break;
      if (page.memos.length === 0 || seen.size !== offset || offset >= page.totalCount) throw new RefreshBlockedError("pending");
    }
  }
  return ids;
};

const readDesktopOutbox = async (scope: string, bridge: NonNullable<Window["edgeeverDesktop"]>) => {
  const before = await bridge.sidecarRequest<{ pending: number; syncing: number; error: number; conflict: number }>("sync.status", {});
  const { items } = await bridge.sidecarRequest<{ items: DesktopOutboxItem[] }>("sync.outbox.list", { limit: 200, includeConflicts: true });
  const after = await bridge.sidecarRequest<typeof before>("sync.status", {});
  assertDesktopScope(scope, bridge);
  // The native list omits syncing rows and caps at 200. Never infer absence
  // from a truncated list or a status changed across these asynchronous reads.
  if (!unchanged(before, after) || after.syncing !== 0 || items.length !== after.pending + after.error + after.conflict) throw new RefreshBlockedError("pending");
  return items;
};

// serde_json sorts native object keys; insertion order is not a content change.
const canonicalJson = (value: unknown) => JSON.stringify(value, (_key, entry) =>
  entry && typeof entry === "object" && !Array.isArray(entry)
    ? Object.fromEntries(Object.keys(entry).sort().map((key) => [key, entry[key]])) : entry);
const draftMatches = (draft: LocalDraft, memo: Pick<MemoDetail, "title" | "contentJson" | "tags">) =>
  draft.title.trim() === (memo.title ?? "") && unchanged(parseTagsText(draft.tagsText), memo.tags)
  && canonicalJson(mapTiptapResourceUrls(draft.contentJson, toApiResourceUrl)) === canonicalJson(mapTiptapResourceUrls(memo.contentJson, toApiResourceUrl));

const promoteDesktopDrafts = async (scope: string) => {
  const bridge = window.edgeeverDesktop!;
  const ids = await readDesktopRefreshMemoIds(scope);
  const snapshots = (await localDb.drafts.toArray()).filter((draft) => ids.has(draft.memoId));
  const promoted: Array<{ draft: LocalDraft; revision: number }> = [];
  const repository = createDesktopRepository();
  for (const draft of snapshots) {
    const outbox = await readDesktopOutbox(scope, bridge);
    const existing = outbox.filter((item) => item.entityId === draft.memoId);
    if (existing.length > 0) {
      const item = existing.length === 1 ? existing[0] : undefined;
      const payload = item?.payload;
      if (item?.kind === "memo.update" && item.status === "pending" && Number.isInteger(payload?.expectedRevision)
        && typeof payload?.expectedContentHash === "string" && typeof payload.title === "string" && Array.isArray(payload.tags)
        && draftMatches(draft, payload as Pick<MemoDetail, "title" | "contentJson" | "tags">)) {
        promoted.push({ draft, revision: payload.expectedRevision as number });
      }
      continue;
    }
    const { memo } = await repository.getMemo(draft.memoId);
    assertDesktopScope(scope, bridge);
    if (memo.isDeleted || !Number.isInteger(draft.expectedRevision) || draft.expectedRevision !== memo.revision || !memo.contentHash) continue;
    if (!unchanged(await localDb.drafts.get(draft.memoId), draft)) throw new RefreshBlockedError("pending");
    if (!unchanged(outbox, await readDesktopOutbox(scope, bridge))) throw new RefreshBlockedError("pending");
    const { memo: latest } = await repository.getMemo(draft.memoId);
    assertDesktopScope(scope, bridge);
    if (!unchanged(memo, latest) || !unchanged(await localDb.drafts.get(draft.memoId), draft)) throw new RefreshBlockedError("pending");
    await repository.updateMemo(memo, {
      expectedRevision: draft.expectedRevision,
      expectedContentHash: memo.contentHash,
      editSessionId: `refresh-draft:${memo.id}`,
      title: draft.title,
      contentJson: draft.contentJson,
      tags: parseTagsText(draft.tagsText),
    });
    assertDesktopScope(scope, bridge);
    if (!unchanged(await localDb.drafts.get(draft.memoId), draft)) throw new RefreshBlockedError("pending");
    promoted.push({ draft, revision: memo.revision });
  }
  return async () => {
    for (const { draft, revision } of promoted) {
      const outbox = await readDesktopOutbox(scope, bridge);
      if (outbox.some((item) => item.entityId === draft.memoId)) continue;
      const { memo } = await repository.getMemo(draft.memoId);
      assertDesktopScope(scope, bridge);
      if (memo.revision <= revision || !draftMatches(draft, memo)) continue;
      await localDb.transaction("rw", localDb.drafts, async () => {
        if (unchanged(await localDb.drafts.get(draft.memoId), draft)) await localDb.drafts.delete(draft.memoId);
      });
    }
  };
};

/** Promote only a known base, without retrying/resetting any existing operation. */
export const promoteRefreshDrafts = async (scope: string) => {
  if (typeof window !== "undefined" && window.edgeeverDesktop?.isAvailable) return promoteDesktopDrafts(scope);
  const repository = createWebRepository(scope);
  await localDb.transaction("rw", [localDb.memos, localDb.drafts, localDb.syncQueue], async () => {
    const memos = await localDb.memos.toArray();
    const queue = await localDb.syncQueue.toArray();
    for (const draft of await localDb.drafts.toArray()) {
      const owners = memos.filter((memo) => memo.id === draft.memoId);
      const memo = owners.length === 1 && owners[0]?.scope === scope ? owners[0] : null;
      if (!memo || memo.isDeleted || draft.expectedRevision !== memo.revision || !Number.isInteger(draft.expectedRevision) || !memo.contentHash) continue;
      const existing = queue.filter((item) => item.memoId === memo.id);
      const pending = existing.length === 1 ? existing[0] : undefined;
      const payload = pending?.kind === "memo.update" ? pending.payload as import("./local-db").MemoUpdateSyncPayload : null;
      if (existing.length > 0 && !(pending?.status === "pending" && !pending.claimId && (!pending.scope || pending.scope === scope)
        && payload?.expectedRevision === draft.expectedRevision && payload.expectedContentHash === memo.contentHash
        && Date.parse(draft.updatedAt) > Date.parse(pending.updatedAt))) continue;
      await repository.updateMemo(memo, {
        expectedRevision: draft.expectedRevision,
        expectedContentHash: memo.contentHash,
        editSessionId: `refresh-draft:${memo.id}`,
        title: draft.title,
        contentJson: draft.contentJson,
        tags: parseTagsText(draft.tagsText),
      });
      // The existing sync acknowledgement removes only a still-matching draft.
    }
  });
  return async () => {};
};
