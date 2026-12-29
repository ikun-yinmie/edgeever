import { afterEach, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { indexedDB, IDBKeyRange } from "fake-indexeddb";
globalThis.indexedDB = indexedDB; globalThis.IDBKeyRange = IDBKeyRange;
const { localDb } = await import("./local-db.ts");
const { api } = await import("./api.ts");
const { promoteRefreshDrafts } = await import("./refresh-drafts.ts");
const { readWebRefreshState } = await import("./refresh-state.ts");
const { setActiveSyncScope } = await import("./sync-preferences.ts");
const previousWindow = globalThis.window;
afterEach(async () => {
  globalThis.window = previousWindow; setActiveSyncScope(null);
  await localDb.syncQueue.clear(); await localDb.drafts.clear(); await localDb.memos.clear();
});
const doc = text => ({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] });
const memo = { id: "inactive", notebookId: "inbox", title: "base", contentJson: doc("base"), contentMarkdown: "base", contentText: "base", tags: [], revision: 3, contentHash: "base-hash", isDeleted: false, status: null, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" };
const draft = { memoId: memo.id, expectedRevision: 3, title: "inactive draft", contentJson: doc("durable inactive body"), tagsText: "important", updatedAt: "2026-01-02T00:00:00.000Z" };
const desktopFixture = () => {
  const h = { memo: structuredClone(memo), outbox: [], requests: [] };
  setActiveSyncScope("one");
  globalThis.window = Object.assign(new EventTarget(), { edgeeverDesktop: { isAvailable: true, sidecarRequest: async (method, params) => {
    h.requests.push({ method, params });
    if (h.onRequest) await h.onRequest(method, params);
    if (method === "memo.list") return { memos: params.trash ? [] : [h.memo], totalCount: params.trash ? 0 : 1, nextCursor: null };
    if (method === "memo.get") return { memo: structuredClone(h.memo) };
    if (method === "sync.status") return { pending: h.outbox.filter(x => x.status === "pending").length, syncing: h.outbox.filter(x => x.status === "syncing").length, conflict: h.outbox.filter(x => x.status === "conflict").length, error: h.outbox.filter(x => x.status === "error").length };
    if (method === "sync.outbox.list") return { items: structuredClone(h.outbox) };
    if (method === "memo.update") {
      h.memo = { ...h.memo, ...params, contentHash: "local-hash" };
      h.outbox.push({ id: 1, entityId: memo.id, kind: "memo.update", status: "pending", version: 1, payload: params });
      return { memo: structuredClone(h.memo) };
    }
    throw new Error(`Unexpected native RPC: ${method}`);
  } } });
  return h;
};

test("desktop promotes an owned inactive draft through the native repository, then cleans only after acknowledgement", async () => {
  const h = desktopFixture();
  await localDb.drafts.bulkPut([draft, { ...draft, memoId: "other-account" }]);
  const acknowledge = await promoteRefreshDrafts("one");
  expect(h.outbox).toHaveLength(1);
  expect(h.outbox[0]).toMatchObject({ kind: "memo.update", payload: { expectedRevision: 3, expectedContentHash: "base-hash", title: draft.title, tags: ["important"] } });
  expect(await localDb.syncQueue.count()).toBe(0);
  expect(await localDb.drafts.get(memo.id)).toEqual(draft);
  await acknowledge();
  expect(await localDb.drafts.get(memo.id)).toEqual(draft);
  h.outbox = []; h.memo = { ...h.memo, revision: 4, contentHash: "ack-hash" };
  await acknowledge();
  expect(await localDb.drafts.get(memo.id)).toBeUndefined();
  expect(await localDb.drafts.get("other-account")).toBeDefined();
});

test("desktop never resets a conflicted outbox item", async () => {
  const h = desktopFixture();
  h.outbox = [{ id: 1, entityId: memo.id, kind: "memo.update", status: "conflict", version: 7, payload: { expectedRevision: 3, expectedContentHash: "base-hash" }, lastError: "remote changed" }];
  await localDb.drafts.put(draft);
  const before = structuredClone(h.outbox);
  await promoteRefreshDrafts("one");
  expect(h.outbox).toEqual(before);
  expect(await localDb.drafts.get(memo.id)).toEqual(draft);
  expect(h.requests.some(x => x.method === "memo.update")).toBe(false);
});

test("desktop refuses to replace a draft changed during the final asynchronous base read", async () => {
  const h = desktopFixture();
  await localDb.drafts.put(draft);
  const newer = { ...draft, title: "new input", updatedAt: "2026-01-03T00:00:00.000Z" };
  let reads = 0;
  h.onRequest = async method => { if (method === "memo.get" && ++reads === 2) await localDb.drafts.put(newer); };
  await expect(promoteRefreshDrafts("one")).rejects.toMatchObject({ reason: "pending" });
  expect(h.outbox).toEqual([]);
  expect(await localDb.drafts.get(memo.id)).toEqual(newer);
});

test("desktop does not clear a newer draft after an older upload acknowledgement", async () => {
  const h = desktopFixture();
  await localDb.drafts.put(draft);
  const acknowledge = await promoteRefreshDrafts("one");
  const newer = { ...draft, title: "new draft after promotion", updatedAt: "2026-01-03T00:00:00.000Z" };
  await localDb.drafts.put(newer);
  h.outbox = []; h.memo = { ...h.memo, revision: 4, contentHash: "ack-hash" };
  await acknowledge();
  expect(await localDb.drafts.get(memo.id)).toEqual(newer);
});

test("desktop preserves missing and stale bases", async () => {
  const h = desktopFixture();
  for (const expectedRevision of [undefined, 2]) {
    await localDb.drafts.put({ ...draft, expectedRevision });
    await promoteRefreshDrafts("one");
    expect(h.outbox).toEqual([]);
    expect(await localDb.drafts.get(memo.id)).toEqual({ ...draft, expectedRevision });
  }
});

test("desktop checks an identical same-revision draft without creating an edit or trusting a local projection", async () => {
  const h = desktopFixture();
  const copy = { ...draft, title: memo.title, tagsText: "", contentJson: memo.contentJson };
  await localDb.drafts.put(copy);
  const getMemo = api.getMemo;
  try {
    let reads = 0;
    api.getMemo = async () => { reads++; return { memo: { ...memo, contentJson: doc("different on server") } }; };
    const acknowledge = await promoteRefreshDrafts("one");
    expect(h.outbox).toEqual([]);
    await acknowledge();
    expect(reads).toBe(1);
    expect(await localDb.drafts.get(memo.id)).toEqual(copy);
    api.getMemo = async () => ({ memo });
    await (await promoteRefreshDrafts("one"))();
    expect(await localDb.drafts.get(memo.id)).toBeUndefined();
    expect(h.requests.some(x => x.method === "memo.update")).toBe(false);
  } finally { api.getMemo = getMemo; }
});

test("an untitled editor snapshot matches the server default title but not a rename", async () => {
  const h = desktopFixture();
  const { DEFAULT_MEMO_TITLE } = await import("@edgeever/shared");
  h.memo.title = DEFAULT_MEMO_TITLE;
  const copy = { memoId: memo.id, title: "", tagsText: "", contentJson: memo.contentJson, updatedAt: draft.updatedAt };
  await localDb.drafts.put(copy);
  const getMemo = api.getMemo;
  try {
    api.getMemo = async () => ({ memo: { ...h.memo, title: "renamed" } });
    await (await promoteRefreshDrafts("one"))();
    expect(await localDb.drafts.get(memo.id)).toEqual(copy);
    api.getMemo = async () => ({ memo: h.memo });
    await (await promoteRefreshDrafts("one"))();
    expect(await localDb.drafts.get(memo.id)).toBeUndefined();
    expect(h.outbox).toEqual([]);
  } finally { api.getMemo = getMemo; }
});

test("legacy hibernation snapshots allow only default editor attributes, preserving formatting and unknown fields", async () => {
  const h = desktopFixture();
  const { getSchema } = await import("@tiptap/core");
  const { createEdgeEverDocumentExtensions } = await import("@edgeever/shared");
  const schema = getSchema(createEdgeEverDocumentExtensions({ mathematics: [] }));
  const normalized = schema.nodeFromJSON(memo.contentJson).toJSON();
  expect(normalized.content[0].attrs).toMatchObject({ textAlign: null, indentLeft: 0 });
  const copy = { memoId: memo.id, title: memo.title, tagsText: "", contentJson: normalized, updatedAt: draft.updatedAt };
  const getMemo = api.getMemo;
  try {
    api.getMemo = async () => ({ memo });
    for (const diff of [{ textAlign: "center" }, { indentLeft: 1 }, { customFormatting: false }]) {
      const changed = structuredClone(copy);
      Object.assign(changed.contentJson.content[0].attrs, diff);
      await localDb.drafts.put(changed);
      await (await promoteRefreshDrafts("one"))();
      expect(await localDb.drafts.get(memo.id)).toEqual(changed);
    }
    await localDb.drafts.put(copy);
    await (await promoteRefreshDrafts("one"))();
    expect(await localDb.drafts.get(memo.id)).toBeUndefined();
    expect(h.outbox).toEqual([]);
  } finally { api.getMemo = getMemo; }
});

test("a server read cannot clear a recovery copy across an account switch or new queued work", async () => {
  const h = desktopFixture();
  const copy = { memoId: memo.id, title: memo.title, tagsText: "", contentJson: memo.contentJson, updatedAt: draft.updatedAt };
  await localDb.drafts.put(copy);
  const getMemo = api.getMemo;
  try {
    api.getMemo = async () => { setActiveSyncScope("two"); return { memo }; };
    const acknowledge = await promoteRefreshDrafts("one");
    await expect(acknowledge()).rejects.toMatchObject({ reason: "pending" });
    expect(await localDb.drafts.get(memo.id)).toEqual(copy);
    setActiveSyncScope("one");
    api.getMemo = async () => {
      await localDb.syncQueue.put({ id: "legacy", memoId: memo.id, scope: "one", kind: "memo.update", status: "conflict" });
      return { memo };
    };
    await (await promoteRefreshDrafts("one"))();
    expect(await localDb.drafts.get(memo.id)).toEqual(copy);
    expect(await localDb.syncQueue.count()).toBe(1);
    expect(h.outbox).toEqual([]);
  } finally { api.getMemo = getMemo; }
});

test("desktop stops if the account changes during native base discovery", async () => {
  const h = desktopFixture();
  await localDb.drafts.put(draft);
  h.onRequest = async method => { if (method === "memo.get") setActiveSyncScope("two"); };
  await expect(promoteRefreshDrafts("one")).rejects.toMatchObject({ reason: "pending" });
  expect(h.outbox).toEqual([]);
  expect(await localDb.drafts.get(memo.id)).toEqual(draft);
});

test("desktop acknowledges an already covered pending draft without requeueing it", async () => {
  const h = desktopFixture();
  h.memo = { ...h.memo, title: draft.title, contentJson: draft.contentJson, tags: ["important"] };
  h.outbox = [{ id: 1, entityId: memo.id, kind: "memo.update", status: "pending", version: 7, payload: { ...h.memo, expectedRevision: 3, expectedContentHash: "base-hash" } }];
  await localDb.drafts.put(draft);
  const acknowledge = await promoteRefreshDrafts("one");
  expect(h.requests.some(x => x.method === "memo.update")).toBe(false);
  h.outbox = []; h.memo = { ...h.memo, revision: 4, contentHash: "ack-hash" };
  await acknowledge();
  expect(await localDb.drafts.get(memo.id)).toBeUndefined();
});

test("a no-op upload without a revision bump requires matching server readback", async () => {
  const h = desktopFixture();
  h.memo = { ...memo, title: draft.title, contentJson: draft.contentJson, tags: ["important"] };
  h.outbox = [{ id: 1, entityId: memo.id, kind: "memo.update", status: "pending", version: 7,
    payload: { ...h.memo, expectedRevision: memo.revision, expectedContentHash: memo.contentHash } }];
  await localDb.drafts.put(draft);
  const getMemo = api.getMemo;
  try {
    const acknowledge = await promoteRefreshDrafts("one");
    h.outbox = [];
    api.getMemo = async () => ({ memo });
    await acknowledge();
    expect(await localDb.drafts.get(memo.id)).toEqual(draft);
    api.getMemo = async () => ({ memo: h.memo });
    await acknowledge();
    expect(await localDb.drafts.get(memo.id)).toBeUndefined();
    expect(h.requests.some(x => x.method === "memo.update")).toBe(false);
  } finally { api.getMemo = getMemo; }
});

const webPreservationCases = "web keeps conflicted, error, syncing and newer pending operations intact";
// Opt-in native gate uses only a fresh scratch database, never installed data.
(process.env.EDGE_EVER_REFRESH_SIDECAR_TEST === "1" ? test : test.skip)("real sidecar confirms uploaded and permanently deleted recovery drafts", async () => {
  const dataDir = mkdtempSync(join(process.env.TMPDIR, "announcement-refresh-sidecar-"));
  const child = spawn(process.env.EDGE_EVER_SIDECAR_PATH ?? join(process.cwd(), "crates/desktop-sidecar/target/debug/edgeever-sidecar"), ["--data-dir", dataDir, "--migrations-dir", join(process.cwd(), "migrations")], { stdio: ["pipe", "pipe", "pipe"] });
  const pending = new Map(); let nextId=0;let readyResolve;let readyReject;
  const ready = new Promise((resolve,reject)=>{readyResolve=resolve;readyReject=reject;});
  let stderr="";child.stderr.on("data",chunk=>{stderr+=chunk;});
  const exited = new Promise(resolve=>child.once("exit",(code)=>resolve(code)));
  child.once("error",error=>{readyReject(error);for(const p of pending.values())p.reject(error);});
  const lines=createInterface({input:child.stdout});
  lines.on("line",line=>{const message=JSON.parse(line);if(message.event==="ready")readyResolve();const item=pending.get(message.id);if(item){pending.delete(message.id);message.error?item.reject(new Error(message.error.message)):item.resolve(message.result);}});
  const request=(method,params={})=>new Promise((resolve,reject)=>{const id=++nextId;const timer=setTimeout(()=>{pending.delete(id);reject(new Error(`Native RPC timeout: ${method}; ${stderr}`));},10000);pending.set(id,{resolve:value=>{clearTimeout(timer);resolve(value);},reject:error=>{clearTimeout(timer);reject(error);}});child.stdin.write(JSON.stringify({id,method,params})+"\n");});
  const readyTimer=setTimeout(()=>readyReject(new Error(`Native ready timeout: ${stderr}`)),60000);
  try {
    await ready;clearTimeout(readyTimer);
    const inbox=(await request("notebook.list")).notebooks.find(x=>x.slug==="inbox");
    expect(inbox).toBeDefined();
    const base={...memo,notebookId:inbox.id,isPinned:false,isArchived:false,deletedAt:null,excerpt:"base"};
    await request("sync.apply",{changes:[{entityType:"memo",operation:"upsert",entityId:base.id,memo:base,notebook:null}]});
    setActiveSyncScope("one");
    globalThis.window=Object.assign(new EventTarget(),{edgeeverDesktop:{isAvailable:true,sidecarRequest:request}});
    await localDb.drafts.put(draft);
    const acknowledge=await promoteRefreshDrafts("one");
    const item=(await request("sync.outbox.list",{includeConflicts:true,limit:200})).items.find(x=>x.entityId===base.id&&x.kind==="memo.update");
    expect(item).toMatchObject({status:"pending",payload:{expectedRevision:3,expectedContentHash:"base-hash",title:draft.title,tags:["important"]}});
    expect(await localDb.syncQueue.count()).toBe(0);
    expect((await request("memo.get",{memoId:base.id})).memo).toMatchObject({title:draft.title,contentJson:draft.contentJson});
    await acknowledge();expect(await localDb.drafts.get(base.id)).toEqual(draft);
    expect(await request("sync.outbox.claim",{id:item.id,version:item.version})).toMatchObject({claimed:true});
    await request("sync.outbox.ack",{id:item.id,version:item.version,remoteMemo:{...base,title:draft.title,contentJson:draft.contentJson,contentMarkdown:"durable inactive body",contentText:"durable inactive body",tags:["important"],revision:4,contentHash:"ack-hash"}});
    await acknowledge();
    expect((await request("memo.get",{memoId:base.id})).memo).toMatchObject({revision:4,title:draft.title,tags:["important"],contentJson:draft.contentJson});
    expect(await localDb.drafts.get(base.id)).toBeUndefined();
    expect((await request("sync.outbox.list",{includeConflicts:true})).items.filter(x=>x.entityId===base.id)).toEqual([]);

    const ghostId = "memo_local_1793232423805729800";
    const blank = {
      memoId: ghostId, title: "", tagsText: "", updatedAt: "2026-10-29T00:07:04.429Z",
      contentJson: { type: "doc", content: [{ type: "paragraph" }] },
    };
    await request("sync.apply", { changes: [{ entityType: "memo", operation: "upsert", entityId: ghostId, memo: { ...base, id: ghostId } }] });
    await localDb.memos.put({ ...base, id: ghostId, scope: "one" });
    await localDb.drafts.put(blank);
    // The note is still recoverable in the trash.
    await request("memo.delete", { memoId: ghostId, permanent: false });
    expect((await readWebRefreshState("one")).unqueuedDrafts).toBe(1);
    await request("memo.deleteBatch", { memoIds: [ghostId], permanent: true });
    expect((await readWebRefreshState("one")).unqueuedDrafts).toBe(1);
    let operations = (await request("sync.outbox.list", { includeConflicts: true })).items;
    for (const entry of operations) await request("sync.outbox.ack", { id: entry.id, version: entry.version });
    expect((await readWebRefreshState("one")).unqueuedDrafts).toBe(0);
    expect(await localDb.drafts.get(ghostId)).toBeUndefined();
    expect(await localDb.memos.get(["one", ghostId])).toBeDefined();
    expect((await request("sync.outbox.list", { includeConflicts: true })).items).toEqual([]);
  } finally {
    clearTimeout(readyTimer);child.stdin.end();
    const killTimer=setTimeout(()=>child.kill("SIGKILL"),2000);await exited;clearTimeout(killTimer);lines.close();
  }
}, 90_000);

test(webPreservationCases, async () => {
  globalThis.window = new EventTarget();
  await localDb.memos.put({ ...memo, scope: "one" });
  await localDb.drafts.put(draft);
  for (const status of ["conflict", "error", "syncing", "pending"]) {
    const item = { id: "memo.update:inactive", kind: "memo.update", scope: "one", memoId: memo.id, status, payload: { memoId: memo.id, expectedRevision: 3, expectedContentHash: "base-hash", title: "newer queue", contentJson: doc("newer queued content"), tags: [] }, claimId: status === "syncing" ? "claimed" : null, attemptCount: 2, lastError: "keep conflict", createdAt: "2026-01-03T00:00:00.000Z", updatedAt: "2026-01-03T00:00:00.000Z" };
    await localDb.syncQueue.put(item);
    await promoteRefreshDrafts("one");
    expect(await localDb.syncQueue.get(item.id)).toEqual(item);
    expect(await localDb.drafts.get(memo.id)).toEqual(draft);
  }
});

test("web preserves unknown and stale draft bases instead of adopting a newer mirror revision", async () => {
  globalThis.window = new EventTarget();
  for (const expectedRevision of [undefined, 2]) {
    const unsafe = { ...draft, expectedRevision };
    await localDb.memos.put({ ...memo, scope: "one" });
    await localDb.drafts.put(unsafe);
    await promoteRefreshDrafts("one");
    expect(await localDb.syncQueue.count()).toBe(0);
    expect(await localDb.memos.get(["one", memo.id])).toEqual({ ...memo, scope: "one" });
    expect(await localDb.drafts.get(memo.id)).toEqual(unsafe);
  }
});
