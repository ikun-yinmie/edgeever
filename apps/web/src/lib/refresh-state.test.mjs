import { afterEach, expect, test } from "bun:test";
import { indexedDB, IDBKeyRange } from "fake-indexeddb";
globalThis.indexedDB = indexedDB; globalThis.IDBKeyRange = IDBKeyRange;
const { localDb } = await import("./local-db.ts");
const { setActiveSyncScope } = await import("./sync-preferences.ts");
const { prepareRecoveryDraftDiscard } = await import("./recovery-drafts.ts");
const { readWebRefreshState } = await import("./refresh-state.ts");
const { observeDesktopWebRefreshState } = await import("../hooks/useDesktopSyncPresentation.ts");
const { notifyDesktopMemoAvailabilityChanged } = await import("./sync-events.ts");
const previousWindow = globalThis.window;
afterEach(async () => { globalThis.window = previousWindow; setActiveSyncScope(null); await localDb.syncQueue.clear(); await localDb.drafts.clear(); await localDb.memos.clear(); });
test("refresh summary includes all scoped operations, legacy notes and unqueued drafts without another account", async () => {
  const { readWebRefreshState } = await import("./refresh-state.ts");
  await localDb.memos.bulkPut([{id:"a",scope:"one"},{id:"draft",scope:"one"},{id:"b",scope:"two"}]);
  await localDb.syncQueue.bulkPut([
    {id:"a",memoId:"a",kind:"memo.update",status:"conflict"},
    {id:"tag",memoId:"tag",scope:"one",kind:"tag.rename",status:"pending"},
    {id:"b",memoId:"b",scope:"two",kind:"memo.update",status:"error"},
  ]);
  await localDb.drafts.bulkPut([{memoId:"draft",title:"unsaved"},{memoId:"b",title:"other account"}]);
  expect(await readWebRefreshState("one")).toMatchObject({summary:{total:2,conflict:1,pending:1,error:0},unqueuedDrafts:1,drafts:[{memoId:"draft",title:"unsaved"}]});
  expect(await localDb.drafts.get("draft")).toBeDefined();
});

test("desktop status combines native, web and unqueued recovery work", async () => {
  const { mergeDesktopSyncSummary } = await import("./refresh-state.ts");
  expect(mergeDesktopSyncSummary(
    { total: 2, pending: 1, syncing: 0, conflict: 1, error: 0 },
    { summary: { total: 2, pending: 1, syncing: 0, conflict: 0, error: 1 }, unqueuedDrafts: 5 },
  )).toEqual({ total: 9, pending: 7, syncing: 0, conflict: 1, error: 1 });
});

test("desktop refresh counts sidecar-owned drafts without requiring a web memo mirror", async () => {
  const { readWebRefreshState } = await import("./refresh-state.ts");
  setActiveSyncScope("one");
  globalThis.window = { edgeeverDesktop: { isAvailable: true, sidecarRequest: async (method, params) => {
    expect(method).toBe("memo.list");
    return params.trash ? { memos: [], totalCount: 0 } : { memos: [{ id: "native-only" }], totalCount: 1 };
  } } };
  await localDb.memos.put({id:"other-web-mirror",scope:"two"});
  await localDb.drafts.bulkPut([{memoId:"native-only",title:"must block"},{memoId:"other-web-mirror",title:"other account"}]);
  expect(await readWebRefreshState("one")).toMatchObject({ summary: { total: 0 }, unqueuedDrafts: 1, drafts: [{ memoId: "native-only", title: "must block" }] });
  expect(await localDb.drafts.count()).toBe(2);
});

const blankDraft = (memoId) => ({
  memoId, title: "", tagsText: "", contentJson: { type: "doc", content: [{ type: "paragraph" }] },
  updatedAt: "2026-10-29T00:07:04.429Z",
});

const desktopRecovery = ({ live = [], trash = [], deleted = [], queued = [], onLookup, onList } = {}) => {
  setActiveSyncScope("one");
  const storage = new Map();
  globalThis.window = Object.assign(new EventTarget(), {
    localStorage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: (key) => storage.delete(key),
    },
    edgeeverDesktop: { isAvailable: true, sidecarRequest: async (method, params) => {
      if (method === "memo.list") {
        onList?.();
        const ids = params.trash ? trash : live;
        return { memos: ids.map((id) => ({ id })), totalCount: ids.length };
      }
      expect(method).toBe("memo.deletedForDraftRecovery");
      await onLookup?.(params.memoIds);
      const ids = params.memoIds.filter((id) => deleted.includes(id));
      return { deletedMemoIds: ids, discardableMemoIds: ids.filter((id) => !queued.includes(id)) };
    } },
  });
  return {
    saveEmergency: (draft) => storage.set(`edgeever.emergency-draft.${draft.memoId}`, JSON.stringify(draft)),
    readEmergency: (id) => storage.get(`edgeever.emergency-draft.${id}`),
  };
};

test("desktop clears the reported blank ghost with a stale mirror and keeps unrelated data", async () => {
  const id = "memo_local_1793232423805729800";
  const { saveEmergency, readEmergency } = desktopRecovery({
    live: ["native"], trash: ["trash"], deleted: [id, "content", "image", "native-queue", "web-queue", "foreign", "emergency"],
    queued: ["native-queue"],
    onLookup: (ids) => expect(ids).not.toContain("foreign"),
  });
  await localDb.memos.bulkPut([{ id, scope: "one" }, { id: "foreign", scope: "two" }]);
  await localDb.syncQueue.put({ id: "web-batch", memoId: "batch", scope: "one", status: "pending", payload: { memoIds: ["web-queue"] } });
  await localDb.drafts.bulkPut([
    blankDraft(id), blankDraft("native"), blankDraft("trash"), blankDraft("foreign"),
    blankDraft("unknown"), blankDraft("native-queue"), blankDraft("web-queue"), blankDraft("emergency"),
    { ...blankDraft("content"), contentJson: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Keep this" }] }] } },
    { ...blankDraft("image"), contentJson: { type: "doc", content: [{ type: "image", attrs: { src: "attachment" } }] } },
  ]);
  saveEmergency({ ...blankDraft(id), updatedAt: "2026-10-29T00:07:04.430Z" });
  saveEmergency({ ...blankDraft("emergency"), title: "Unsaved emergency copy", updatedAt: "2026-10-29T00:07:04.430Z" });
  const state = await readWebRefreshState("one");
  expect(state.unqueuedDrafts).toBe(7);
  expect(state.drafts).toContainEqual(expect.objectContaining({ memoId: "image", memoDeleted: true }));
  expect(state.drafts).toContainEqual(expect.objectContaining({ memoId: "trash", memoDeleted: false }));
  expect(state.drafts).toContainEqual(expect.objectContaining({ memoId: "emergency", title: "Unsaved emergency copy" }));
  expect(await localDb.drafts.get(id)).toBeUndefined();
  expect(readEmergency(id)).toBeUndefined();
  expect(readEmergency("emergency")).toBeDefined();
  expect(await localDb.drafts.count()).toBe(9);
  expect(await localDb.memos.get(["one", id])).toBeDefined();
  expect(await localDb.syncQueue.count()).toBe(1);
  expect((await readWebRefreshState("one")).drafts).toEqual(state.drafts);
});

test("only the unchanged blank snapshot is removed, even without a web mirror", async () => {
  const changed = { ...blankDraft("changed"), title: "New input" };
  desktopRecovery({ deleted: ["changed", "safe"], onLookup: () => localDb.drafts.put(changed) });
  await localDb.drafts.bulkPut([blankDraft("changed"), blankDraft("safe")]);
  expect((await readWebRefreshState("one")).unqueuedDrafts).toBe(1);
  expect(await localDb.drafts.get("safe")).toBeUndefined();
  expect(await localDb.drafts.get("changed")).toEqual(changed);
});

test("automatic cleanup stops if the active account changes during discovery", async () => {
  desktopRecovery({ deleted: ["ghost"], onLookup: () => setActiveSyncScope("two") });
  await localDb.drafts.put(blankDraft("ghost"));
  await expect(readWebRefreshState("one")).rejects.toMatchObject({ reason: "pending" });
  expect(await localDb.drafts.get("ghost")).toBeDefined();
});

test("the sync summary refreshes after native deletion while draft edits only read IndexedDB", async () => {
  const live = ["removed", "editing"];
  const deleted = [];
  let listReads = 0;
  desktopRecovery({ live, deleted, onList: () => { listReads += 1; } });
  await localDb.drafts.bulkPut(live.map(blankDraft));
  const readyStates = [];
  const stop = observeDesktopWebRefreshState("one", (state) => {
    if (state.status === "ready") readyStates.push(state);
  });
  const waitFor = async (condition) => {
    for (let i = 0; i < 100 && !condition(); i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
    expect(condition()).toBe(true);
  };
  try {
    // Wait for the initial read and for the IndexedDB subscription to start.
    await waitFor(() => readyStates.length >= 2);
    expect(listReads).toBe(2);
    await localDb.drafts.update("editing", { title: "Keeping this edit" });
    await waitFor(() => readyStates.at(-1)?.drafts.some((draft) => draft.title === "Keeping this edit"));
    expect(listReads).toBe(2);
    deleted.push(live.shift());
    notifyDesktopMemoAvailabilityChanged();
    await waitFor(() => readyStates.at(-1)?.unqueuedDrafts === 1);
    expect(listReads).toBe(4);
    expect(await localDb.drafts.get("removed")).toBeUndefined();
  } finally {
    stop();
  }
});

test("manual discard works with an older sidecar and keeps the memo and queued changes", async () => {
  const { saveEmergency, readEmergency } = desktopRecovery({ onLookup: () => { throw Error("Unknown method"); } });
  const draft = { ...blankDraft("manual"), title: "Unsaved title" };
  await localDb.memos.put({ id: draft.memoId, scope: "one" });
  await localDb.drafts.put(draft);
  await localDb.syncQueue.put({ id: "queued", memoId: draft.memoId, scope: "one", status: "pending" });
  saveEmergency(draft);
  const state = await readWebRefreshState("one");
  const discard = await prepareRecoveryDraftDiscard("one", state.drafts[0]);
  await discard();
  expect(await localDb.drafts.get(draft.memoId)).toBeUndefined();
  expect(readEmergency(draft.memoId)).toBeUndefined();
  expect(await localDb.memos.count()).toBe(1);
  expect(await localDb.syncQueue.count()).toBe(1);
  expect((await readWebRefreshState("one")).unqueuedDrafts).toBe(0);
});

test("manual confirmation cannot discard changes made while it was open or write across accounts", async () => {
  const { saveEmergency } = desktopRecovery({ deleted: ["manual"] });
  const draft = { ...blankDraft("manual"), title: "Unsaved title" };
  await localDb.drafts.put(draft);
  const discard = await prepareRecoveryDraftDiscard("one", draft);
  saveEmergency({ ...draft, title: "Changed while confirmation was open" });
  await expect(discard()).rejects.toMatchObject({ reason: "pending" });
  const state = await readWebRefreshState("one");
  const discardAfterChange = await prepareRecoveryDraftDiscard("one", state.drafts[0]);
  setActiveSyncScope("two");
  await expect(discardAfterChange()).rejects.toMatchObject({ reason: "pending" });
  expect(await localDb.drafts.get(draft.memoId)).toEqual(draft);
});
