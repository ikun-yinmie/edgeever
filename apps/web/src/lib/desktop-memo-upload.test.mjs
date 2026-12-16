import { afterEach, beforeEach, expect, test } from "bun:test";
import { api, ApiRequestError } from "./api.ts";
import * as sync from "./desktop-sync.ts";
import { getActiveSyncScope, setActiveSyncScope, setSyncPause } from "./sync-preferences.ts";
import { registerEditorUpdateFlush } from "./update-install-flush.ts";

const id = "memo_0123456789abcdef0123456789abcdef";
const scope = "test/memo-upload";
const body = { notebookId: "inbox", title: "恢复", tags: ["work"], isPinned: true, isArchived: false, theme: "forest", status: "completed",
  contentJson: { type: "doc", content: [{ type: "image", attrs: { src: "/api/v1/resources/photo/blob" } }] },
  contentMarkdown: "![photo](/api/v1/resources/photo/blob)", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-03T00:00:00.000Z" };
const memo = { ...body, id, revision: 4, contentHash: "a".repeat(64), isDeleted: false };
const other = { id: 2, kind: "memo.update", entityId: "other", payload: { memoId: "other" }, status: "pending", version: 1 };
const original = { getMemo: api.getMemo, createMemoEditSession: api.createMemoEditSession, updateMemo: api.updateMemo, reuploadMissingMemo: api.reuploadMissingMemo };
let previousWindow, previousScope, h;
const prepare = () => sync.prepareDesktopMemoUpload(id, scope);
beforeEach(() => {
  previousWindow = globalThis.window;
  previousScope = getActiveSyncScope();
  setActiveSyncScope(scope);
  h = { local: structuredClone(memo), remote: null, items: [other], calls: [], rpc: [], applications: [], changes: [], acknowledgements: [], events: [] };
  globalThis.window = Object.assign(new EventTarget(), { edgeeverDesktop: { isAvailable: true, sidecarRequest: async (method, params) => {
    h.rpc.push(method);
    if (method === "sync.status") return Object.fromEntries(["pending", "syncing", "error", "conflict"].map(key => [key, h.items.filter(x => x.status === key).length]));
    if (method === "sync.outbox.list") return { items: structuredClone(h.items.slice(0, params.limit)) };
    if (method === "memo.get" && params.memoId === id) return { memo: structuredClone(h.local) };
    if (method === "sync.apply") { h.applications.push(params); h.changes.push(...params.changes); h.local = params.changes[0].memo; return { applied: 1 }; }
    if (method === "sync.outbox.ack") { h.acknowledgements.push(params); return { ok: true, memo: params.remoteMemo }; }
    throw new Error(`Unexpected ${method}`);
  } } });
  for (const name of ["sync-queue-changed", "memo-sync-acknowledged"]) window.addEventListener(`edgeever:${name}`, e => h.events.push([name, e.detail?.id]));
  api.getMemo = async (target, options) => {
    h.calls.push(["get", target, options]);
    if (!h.remote) throw new ApiRequestError("Memo not found", 404, "not_found");
    return { memo: structuredClone(h.remote), access: h.access };
  };
  api.reuploadMissingMemo = async (target, input) => {
    h.calls.push(["reupload", target, input]);
    h.remote = { ...memo, revision: 0, contentHash: "b".repeat(64) };
    return { memo: h.remote };
  };
  api.createMemoEditSession = api.updateMemo = async () => { throw new Error("Unexpected edit"); };
});
afterEach(() => {
  Object.assign(api, original);
  setSyncPause("all", false, scope);
  setActiveSyncScope(previousScope);
  globalThis.window = previousWindow;
});

test("a clean local note missing on the server is reuploaded only after consent, with its original ID and portable media", async () => {
  expect(typeof sync.prepareDesktopMemoUpload).toBe("function");
  h.local.contentJson.content[0].attrs.src = "edgeever-resource://resource/photo";
  h.local.contentMarkdown = "![photo](edgeever-resource://resource/photo)";
  const plan = await prepare();
  expect(plan).toMatchObject({ memoId: id, title: memo.title, remote: null });
  expect(h.calls).toEqual([["get", id, { includeDeleted: true }]]);
  const result = await plan.upload();
  expect(result).toEqual(h.remote);
  expect(h.calls.filter(call => call[0] !== "get")).toEqual([["reupload", id, body]]);
  expect(h.changes).toMatchObject([{ entityId: id, operation: "upsert", entityType: "memo", memo: h.remote }]);
  expect(h.acknowledgements).toEqual([]);
  expect(h.events).toEqual([["memo-sync-acknowledged", id]]);
});

const edit = { id: 9, kind: "memo.update", entityId: id, version: 7, status: "error", lastErrorCode: "memo_not_found",
  payload: { memoId: id, title: body.title, contentJson: body.contentJson, contentMarkdown: body.contentMarkdown, tags: body.tags } };

test("a clean upload atomically acknowledges its target without an outbox read after the HTTP write", async () => {
  const save = api.reuploadMissingMemo;
  let responseBoundary;
  api.reuploadMissingMemo = async (...args) => {
    const result = await save(...args);
    // Native edits can arrive after the last readiness check and before apply.
    h.items.push({ ...edit, status: "pending", payload: { ...edit.payload, contentMarkdown: "newer input" } });
    responseBoundary = h.rpc.length;
    return result;
  };
  await (await prepare()).upload();
  expect(h.rpc.slice(responseBoundary)).toEqual(["sync.apply"]);
  expect(h.applications).toEqual([{
    acknowledgedMemoId: id,
    changes: [{ entityType: "memo", operation: "upsert", entityId: id, memo: h.remote }],
  }]);
  expect(h.acknowledgements).toEqual([]);
  expect(h.items.find(item => item.id === edit.id).payload.contentMarkdown).toBe("newer input");
});

test("flushes the open editor before inspection and acknowledges only the exact missing-note update", async () => {
  h.local.title = "unsaved";
  const stop = registerEditorUpdateFlush(async () => { h.local.title = body.title; h.items.push(edit); });
  try {
    const plan = await prepare();
    expect(plan.title).toBe(body.title);
    expect(h.acknowledgements).toEqual([]);
    await plan.upload();
    expect(h.acknowledgements).toEqual([{ id: edit.id, version: edit.version, remoteMemo: h.remote }]);
    expect(h.changes).toEqual([]);
    expect(h.events).toEqual([["memo-sync-acknowledged", id]]);
  } finally { stop(); }
});

test("blocked, truncated or mismatched local work cannot be acknowledged", async () => {
  for (const items of [
    [{ ...edit, status: "syncing" }], [{ ...edit, kind: "memo.create" }],
    [{ ...edit, kind: "memo.move", entityId: "inbox", payload: { memoIds: ["other", id] } }],
    [{ ...edit, payload: { ...edit.payload, title: "newer draft" } }],
    Array.from({ length: 201 }, (_, i) => ({ ...other, id: i + 1 })),
  ]) {
    h.items = items;
    await expect(prepare()).rejects.toMatchObject({ reason: "busy" });
  }
  expect(h.calls).toEqual([]);
});

test("confirmation expires when the snapshot, account, editor, upload preference or queued version changes", async () => {
  h.items.push(edit);
  const localPlan = await prepare();
  h.local.title = "new local draft";
  await expect(localPlan.upload()).rejects.toMatchObject({ reason: "changed" });
  h.local.title = memo.title;
  const versionPlan = await prepare();
  h.items[1] = { ...edit, version: 8 };
  await expect(versionPlan.upload()).rejects.toMatchObject({ reason: "changed" });
  const editorPlan = await prepare();
  const stop = registerEditorUpdateFlush(async () => {});
  try { await expect(editorPlan.upload()).rejects.toMatchObject({ reason: "changed" }); } finally { stop(); }
  const pausePlan = await prepare();
  setSyncPause("push", true, scope);
  await expect(pausePlan.upload()).rejects.toMatchObject({ code: "sync_paused" });
  setSyncPause("push", false, scope);
  const scopePlan = await prepare();
  setActiveSyncScope("other");
  await expect(scopePlan.upload()).rejects.toMatchObject({ reason: "changed" });
  expect(h.calls.every(call => call[0] === "get")).toBe(true);
  expect(h.acknowledgements).toEqual([]);
});

test("does not send staged attachments or recreate trashed, shared or temporary notes", async () => {
  h.local.contentMarkdown = "![img](edgeever-staged://pending)";
  await expect(prepare()).rejects.toMatchObject({ reason: "staged" });
  h.local = { ...memo, snapshot: { groupName: "private" } };
  await expect(prepare()).rejects.toMatchObject({ reason: "unavailable" });
  h.local = { ...memo, isDeleted: true };
  await expect(prepare()).rejects.toMatchObject({ reason: "trash" });
  await expect(sync.prepareDesktopMemoUpload("memo_local_1", scope)).rejects.toMatchObject({ reason: "unavailable" });
  expect(h.calls).toEqual([]);
  h.local = structuredClone(memo);
  h.remote = { ...memo, isDeleted: true };
  await expect(prepare()).rejects.toMatchObject({ reason: "trash" });
  h.remote = memo;
  h.access = { shared: true };
  await expect(prepare()).rejects.toMatchObject({ reason: "unavailable" });
  expect(h.changes).toEqual([]);
});

const existing = { ...memo, title: "Cloud copy", contentHash: "e".repeat(64), revision: 8 };
const session = { id: "edit1", memoId: id, baseRevision: existing.revision, baseContentHash: existing.contentHash };

test("a confirmed overwrite uses the displayed remote base, even if it differs from local", async () => {
  h.remote = existing;
  api.createMemoEditSession = async target => { h.calls.push(["session", target]); return { editSession: session }; };
  api.updateMemo = async (target, input) => { h.calls.push(["update", target, input]); return { memo: { ...memo, revision: 9 } }; };
  const plan = await prepare();
  expect(plan.remote).toMatchObject({ title: existing.title, updatedAt: existing.updatedAt });
  expect(h.calls).toHaveLength(1);
  await plan.upload();
  expect(h.calls.map(call => call[0])).toEqual(["get", "get", "session", "update"]);
  expect(h.calls.at(-1)).toMatchObject(["update", id, { title: memo.title, contentJson: memo.contentJson, contentMarkdown: memo.contentMarkdown, expectedRevision: 8, expectedContentHash: existing.contentHash, editSessionId: session.id, allowDestructiveOverwrite: true }]);
  expect(h.local.revision).toBe(9);
});

test("changing cloud data or session after confirmation requires new consent", async () => {
  for (const next of [null, { ...existing, revision: 9 }, { ...existing, contentHash: memo.contentHash }, { ...existing, updatedAt: "2026-02-03T00:00:00Z" }]) {
    h.remote = existing;
    const plan = await prepare();
    h.remote = next;
    await expect(plan.upload()).rejects.toMatchObject({ reason: "changed" });
  }
  h.remote = existing;
  let sessions = 0;
  api.createMemoEditSession = async () => { sessions++; return { editSession: { ...session, baseRevision: 9 } }; };
  await expect((await prepare()).upload()).rejects.toMatchObject({ reason: "changed" });
  expect(sessions).toBe(1);
  expect(h.changes).toEqual([]);
});

test("an old server, a racing insert and a missing notebook each leave the pending update intact", async () => {
  h.items.push(edit);
  for (const [error, expected] of [
    [new ApiRequestError("Route not found", 404, "not_found"), { reason: "unsupported" }],
    [new ApiRequestError("Already exists", 409, "memo_reupload_conflict"), { reason: "changed" }],
    [new ApiRequestError("Destination notebook not found.", 404, "not_found"), { message: "Destination notebook not found." }],
  ]) {
    api.reuploadMissingMemo = async () => { throw error; };
    await expect((await prepare()).upload()).rejects.toMatchObject(expected);
  }
  expect(h.acknowledgements).toEqual([]);
  expect(h.events).toEqual([]);
});

test("an independently scheduled workspace sync waits for a single-note write to settle", async () => {
  const entered = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const save = api.reuploadMissingMemo;
  api.reuploadMissingMemo = async (...args) => {
    entered.resolve();
    await resume.promise;
    return save(...args);
  };
  const upload = (await prepare()).upload();
  await entered.promise;
  // A paused cycle will finish immediately if it enters before the write settles.
  setSyncPause("all", true, scope);
  const order = [];
  const background = sync.syncDesktopData(scope).then(() => order.push("background"));
  const manual = upload.then(() => order.push("manual"));
  try { await new Promise(resolve => setImmediate(resolve)); } finally { resume.resolve(); }
  await Promise.all([manual, background]);
  expect(order).toEqual(["manual", "background"]);
  expect(h.calls.map(call => call[0])).toEqual(["get", "reupload"]);
});

test("single-note writes are exclusive and stale confirmations cannot be reused", async () => {
  const plan = await prepare();
  const first = plan.upload();
  await expect(plan.upload()).rejects.toMatchObject({ reason: "busy" });
  await first;
  await expect(plan.upload()).rejects.toMatchObject({ reason: "changed" });
  expect(h.calls.filter(call => call[0] === "reupload")).toHaveLength(1);
});
