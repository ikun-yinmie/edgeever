import { afterEach, expect, test } from "bun:test";
import { indexedDB, IDBKeyRange } from "fake-indexeddb";
globalThis.indexedDB = indexedDB; globalThis.IDBKeyRange = IDBKeyRange;
const { localDb } = await import("./local-db.ts");
const { setActiveSyncScope } = await import("./sync-preferences.ts");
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
