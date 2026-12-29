import { getSchema } from "@tiptap/core";
import { createEdgeEverDocumentExtensions, type MemoDetail, type MemoSummary, type TiptapDoc, type TiptapNode } from "@edgeever/shared";
import { api } from "@/lib/api";
import { getMemoTitle } from "./app-helpers";
import { localDb, type LocalDraft } from "./local-db";
import { createWebRepository } from "./repository";
import { createDesktopRepository } from "./desktop-repository";
import { mapTiptapResourceUrls, toApiResourceUrl } from "./desktop-resources";
import { assertDesktopScope, canonicalJson, readDesktopOutbox } from "./desktop-outbox";
import { contentReferencesStagedResourceUrl } from "./staged-resource-repair";
import { RefreshBlockedError } from "./safe-refresh";
import { parseTagsText } from "./utils";

const unchanged = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);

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

let documentSchema: ReturnType<typeof getSchema> | undefined;

// TipTap fills in omitted defaults when it loads a note. Work on the portable
// copy, preserving marks and unknown attributes that a schema round trip loses.
const comparableDocument = (doc: TiptapDoc) => {
  const portable = mapTiptapResourceUrls(doc, toApiResourceUrl);
  const schema = documentSchema ??= getSchema(createEdgeEverDocumentExtensions({ mathematics: [] }));
  const stripDefaults = (node: TiptapNode) => {
    const specs = schema.nodes[node.type]?.spec?.attrs;
    if (specs && node.attrs) {
      for (const [key, value] of Object.entries(node.attrs)) {
        if (Object.hasOwn(specs, key) && specs[key].default === value) delete node.attrs[key];
      }
      if (!Object.keys(node.attrs).length) delete node.attrs;
    }
    node.content?.forEach(stripDefaults);
  };
  portable.content.forEach(stripDefaults);
  return canonicalJson(portable);
};

const draftMatches = (draft: LocalDraft, memo: Pick<MemoDetail, "title" | "contentJson" | "tags">) =>
  getMemoTitle(draft.title) === getMemoTitle(memo.title) && unchanged(parseTagsText(draft.tagsText), memo.tags)
  && comparableDocument(draft.contentJson) === comparableDocument(memo.contentJson);

const promoteDesktopDrafts = async (scope: string) => {
  const bridge = window.edgeeverDesktop!;
  const ids = await readDesktopRefreshMemoIds(scope);
  const snapshots = (await localDb.drafts.toArray()).filter((draft) => ids.has(draft.memoId));
  // A recovery copy may outlive an earlier save, or have no base revision at
  // all. Only a fresh server read can confirm it without issuing another edit.
  const candidates: Array<{ draft: LocalDraft; uploadedFrom?: number }> = [];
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
        candidates.push({ draft, uploadedFrom: payload.expectedRevision as number });
      }
      continue;
    }
    const { memo, access } = await repository.getMemo(draft.memoId, true);
    assertDesktopScope(scope, bridge);
    if (memo.id !== draft.memoId || memo.isDeleted || memo.snapshot || access?.shared || !memo.contentHash) continue;
    if (draftMatches(draft, memo)) {
      if (!contentReferencesStagedResourceUrl(draft.contentJson)) candidates.push({ draft });
      continue;
    }
    if (!Number.isInteger(draft.expectedRevision) || draft.expectedRevision !== memo.revision) continue;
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
    candidates.push({ draft, uploadedFrom: memo.revision });
  }
  const readSettledMemo = async (draft: LocalDraft) => {
    const outbox = await readDesktopOutbox(scope, bridge);
    if (outbox.some((item) => item.entityId === draft.memoId)) return null;
    const { memo } = await bridge.sidecarRequest<{ memo: MemoDetail }>("memo.get", { memoId: draft.memoId, includeDeleted: true });
    assertDesktopScope(scope, bridge);
    if (memo.id !== draft.memoId || memo.isDeleted || memo.snapshot || !memo.contentHash
      || !Number.isInteger(memo.revision) || !draftMatches(draft, memo)) return null;
    return memo;
  };
  return async () => {
    let confirmed = 0;
    for (const { draft, uploadedFrom } of candidates) {
      const local = await readSettledMemo(draft);
      if (!local || (uploadedFrom !== undefined && local.revision < uploadedFrom)) continue;
      // An unchanged update can succeed without advancing the server revision.
      // For that case and old recovery copies, require an independent readback.
      if (uploadedFrom === undefined || local.revision === uploadedFrom) {
        // The readback is a verification GET: it never applies remote state, so
        // a paused pull direction must not strand a draft the server already
        // holds. Only a staged resource still referenced by the draft does.
        if (contentReferencesStagedResourceUrl(draft.contentJson)) continue;
        const { memo: remote, access } = await api.getMemo(draft.memoId);
        assertDesktopScope(scope, bridge);
        if (access?.shared || remote.id !== draft.memoId || remote.isDeleted || remote.snapshot
          || remote.revision !== local.revision || remote.contentHash !== local.contentHash || !draftMatches(draft, remote)) continue;
        const latest = await readSettledMemo(draft);
        if (!latest || latest.revision !== remote.revision || latest.contentHash !== remote.contentHash) continue;
      }
      const cleared = await localDb.transaction("rw", [localDb.drafts, localDb.syncQueue], async () => {
        if (await localDb.syncQueue.where("memoId").equals(draft.memoId).count()) return false;
        const current = await localDb.drafts.get(draft.memoId);
        assertDesktopScope(scope, bridge);
        if (!unchanged(current, draft)) return false;
        await localDb.drafts.delete(draft.memoId);
        return true;
      });
      if (cleared) confirmed += 1;
    }
    return confirmed;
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
  return async () => 0;
};
