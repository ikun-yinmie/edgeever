// bun scripts/test-desktop-memo-upload.mjs — real native outbox + local API, isolated from installed data.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { globSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { Database } from "bun:sqlite";
import { fetchEdgeEverApp } from "../apps/api/src/index.ts";
import { createSelfHostedStorageAdapter } from "../apps/api/src/self-hosted-storage-adapter.ts";
import { api } from "../apps/web/src/lib/api.ts";
import { prepareDesktopMemoUpload, syncOutboxItem } from "../apps/web/src/lib/desktop-sync.ts";
import { setActiveSyncScope } from "../apps/web/src/lib/sync-preferences.ts";

const db = new Database(":memory:");
for (const file of globSync("migrations/*.sql").sort()) db.exec(readFileSync(file, "utf8"));
db.exec("PRAGMA foreign_keys=ON");
const dataDir = mkdtempSync(join(tmpdir(), "single-memo-"));
const env = { storage: createSelfHostedStorageAdapter(db, dataDir), EDGE_EVER_RUNTIME: "self-hosted-bun", EDGE_EVER_ALLOW_UNAUTHENTICATED: "true" };
const requests = [];
let beforeReply;
const server = Bun.serve({ port: 0, hostname: "127.0.0.1", async fetch(req) {
  const path = new URL(req.url).pathname;
  const response = await fetchEdgeEverApp(req, env, { waitUntil() {}, passThroughOnException() {} });
  requests.push([req.method, path, response.status]);
  if (beforeReply && path.endsWith("/reupload")) await beforeReply();
  return response;
} });
const executable = process.env.EDGE_EVER_SIDECAR_PATH || join(process.cwd(), "crates/desktop-sidecar/target/debug/edgeever-sidecar");
const child = spawn(executable, ["--data-dir", dataDir, "--migrations-dir", join(process.cwd(), "migrations")], { stdio: ["pipe", "pipe", "inherit"] });
const lines = createInterface({ input: child.stdout });
const exited = new Promise(resolve => child.once("close", resolve));
const pending = new Map();
let sequence = 0;
const receive = (id, label, timeout = 10000) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error(`Sidecar timed out: ${label}`)), timeout);
  pending.set(id, message => {
    clearTimeout(timer);
    pending.delete(id);
    if (message.error) reject(new Error(message.error.message));
    else resolve(message.result);
  });
});
const ready = receive(0, "startup", 60000);
child.on("error", error => pending.get(0)?.({ error }));
lines.on("line", line => {
  const message = JSON.parse(line);
  pending.get(message.event === "ready" ? 0 : message.id)?.(message);
});
const rpc = (method, params = {}) => {
  const id = ++sequence;
  const response = receive(id, method);
  child.stdin.write(JSON.stringify({ id, method, params }) + "\n");
  return response;
};
const scope = "isolated/desktop";
const content = text => ({ contentJson: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] }, contentMarkdown: text });
const outbox = async () => (await rpc("sync.outbox.list", { limit: 200, includeConflicts: true })).items;
const read = async memoId => (await rpc("memo.get", { memoId })).memo;
const edit = async (memoId, text) => {
  const current = await read(memoId);
  await rpc("memo.update", { memoId, title: current.title, tags: current.tags, expectedRevision: current.revision,
    expectedContentHash: current.contentHash, ...content(text), contentText: text });
};
const previousWindow = globalThis.window;
try {
  await ready;
  globalThis.window = Object.assign(new EventTarget(), { edgeeverDesktop: {
    apiBaseUrl: server.url.origin, isAvailable: true, getSessionToken: () => "", sidecarRequest: rpc,
  } });
  setActiveSyncScope(scope);
  const notebookId = (await rpc("notebook.list")).notebooks.find(n => n.slug === "inbox").id;
  const seed = async (title, revisions = 0) => {
    let { memo } = await api.createMemo({ notebookId, title, ...content("initial"), tags: ["recovery"] });
    for (let revision = 1; revision <= revisions; revision++) {
      const { editSession } = await api.createMemoEditSession(memo.id);
      ({ memo } = await api.updateMemo(memo.id, { ...content(`version ${revision}`),
        expectedRevision: editSession.baseRevision, expectedContentHash: editSession.baseContentHash, editSessionId: editSession.id }));
    }
    await rpc("sync.apply", { changes: [{ entityType: "memo", operation: "upsert", entityId: memo.id, memo }] });
    return memo.id;
  };
  const other = await seed("Other");
  const target = await seed("Target");
  await edit(other, "keep queued");
  const untouched = await outbox();
  await rpc("sync.cursor.set", { cursor: 73, syncIdentity: scope });
  const before = await rpc("sync.status");
  assert.equal(untouched.length, 1);
  const remove = () => db.query("DELETE FROM memos WHERE id = ?").run(target);
  const upload = async () => (await prepareDesktopMemoUpload(target, scope)).upload();
  remove();
  requests.length = 0;
  await upload();
  const path = `/api/v1/memos/${target}`;
  assert.deepEqual(requests, [["GET", path, 404], ["POST", `${path}/reupload`, 201]]);
  assert.equal((await api.getMemo(target)).memo.contentMarkdown, "initial");
  assert.deepEqual(await outbox(), untouched);
  console.log("PASS: clean memo rebuilt under original ID; no account sync");
  remove();
  await edit(target, "recover this version");
  const item = (await outbox()).find(x => x.entityId === target);
  await rpc("sync.outbox.fail", { id: item.id, version: item.version, errorCode: "memo_not_found", error: "Memo not found", retryable: false });
  beforeReply = async () => { await edit(target, "input during upload"); };
  await upload();
  beforeReply = null;
  const rebuilt = (await api.getMemo(target)).memo;
  assert.equal(rebuilt.contentMarkdown, "recover this version");
  assert.equal((await read(target)).contentMarkdown, "input during upload");
  const successor = (await outbox()).find(x => x.entityId === target);
  assert.equal(successor.status, "pending");
  assert.equal(successor.payload.contentMarkdown, "input during upload");
  assert.equal(successor.payload.expectedContentHash, rebuilt.contentHash);
  console.log("PASS: saved the missing-note edit and preserved its newer queued successor");
  const stale = await prepareDesktopMemoUpload(target, scope);
  const { editSession } = await api.createMemoEditSession(target);
  await api.updateMemo(target, { ...content("other device"), expectedContentHash: editSession.baseContentHash,
    expectedRevision: editSession.baseRevision, editSessionId: editSession.id });
  await assert.rejects(stale.upload(), { reason: "changed" });
  assert.equal((await api.getMemo(target)).memo.contentMarkdown, "other device");
  await upload();
  const saved = (await api.getMemo(target)).memo;
  assert.equal(saved.contentMarkdown, "input during upload");
  assert.equal((await read(target)).contentHash, saved.contentHash);
  assert.deepEqual(await outbox(), untouched);
  assert.equal((await rpc("sync.status")).cursor, before.cursor);
  assert.ok(requests.every(([, url]) => url === path || url.startsWith(`${path}/`)));
  assert.equal((await api.getMemo(other)).memo.contentMarkdown, "initial");
  console.log("PASS: intervening remote edit rejected, new consent uploaded only the target, unrelated queue and cursor unchanged");

  for (const queued of [false, true]) {
    // A recreated note starts at 0, below both the old base (2) and the other
    // device's later edit (1). A stale base of 2 would trigger legacy recovery
    // and silently overwrite that device instead of reporting a conflict.
    const raceId = await seed(queued ? "Queued reupload race" : "Clean reupload race", 2);
    const old = await read(raceId);
    assert.equal(old.revision, 2);
    db.query("DELETE FROM memos WHERE id = ?").run(raceId);
    if (queued) await edit(raceId, "queued before reupload");
    const unrelated = (await outbox()).filter(item => item.entityId !== raceId);
    const cursor = await rpc("sync.status");
    const plan = await prepareDesktopMemoUpload(raceId, scope);
    let newer, queuedBeforeAck;
    beforeReply = async () => {
      await edit(raceId, "new input during reupload");
      newer = await read(raceId);
      queuedBeforeAck = (await outbox()).find(item => item.entityId === raceId);
    };
    requests.length = 0;
    const rebuilt = await plan.upload();
    beforeReply = null;
    const racePath = `/api/v1/memos/${raceId}`;
    assert.deepEqual(requests, [["POST", `${racePath}/reupload`, 201]]);
    assert.equal(rebuilt.revision, 0);
    assert.equal((await api.getMemo(raceId)).memo.contentMarkdown, queued ? "queued before reupload" : "version 2");
    const local = await read(raceId);
    assert.deepEqual(local, { ...newer, revision: rebuilt.revision });
    const successor = (await outbox()).find(item => item.entityId === raceId);
    assert.equal(successor.status, "pending");
    assert.equal(successor.id, queuedBeforeAck.id);
    assert.equal(successor.version, queuedBeforeAck.version);
    assert.deepEqual(successor.payload, { ...queuedBeforeAck.payload,
      expectedRevision: rebuilt.revision, expectedContentHash: rebuilt.contentHash });
    assert.deepEqual((await outbox()).filter(item => item.entityId !== raceId), unrelated);
    assert.equal((await rpc("sync.status")).cursor, cursor.cursor);
    assert.equal((await rpc("sync.status")).syncIdentity, cursor.syncIdentity);

    const { editSession: otherSession } = await api.createMemoEditSession(raceId);
    const { memo: thirdParty } = await api.updateMemo(raceId, { ...content("other device after reupload"),
      expectedRevision: otherSession.baseRevision, expectedContentHash: otherSession.baseContentHash, editSessionId: otherSession.id });
    assert.equal(thirdParty.revision, 1);
    requests.length = 0;
    await assert.rejects(syncOutboxItem(successor, []), { status: 409, code: "revision_conflict" });
    assert.ok(requests.every(([method, url]) => method === "GET" || method === "POST" && url === `${racePath}/edit-sessions`));
    assert.deepEqual((await api.getMemo(raceId)).memo, thirdParty);
    assert.deepEqual(await read(raceId), local);
    assert.deepEqual((await outbox()).find(item => item.entityId === raceId), successor);
    assert.deepEqual((await outbox()).filter(item => item.entityId !== raceId), unrelated);
    assert.equal((await rpc("sync.status")).cursor, cursor.cursor);
    assert.equal((await rpc("sync.status")).syncIdentity, cursor.syncIdentity);
    console.log(`PASS: ${queued ? "queued" : "clean"} reupload acknowledged revision 0; successor input preserved; later remote revision 1 rejected with 409; unrelated queue and cursor unchanged`);
  }
} finally {
  beforeReply = null;
  setActiveSyncScope(null);
  globalThis.window = previousWindow;
  await server.stop(true);
  db.close();
  child.stdin.end();
  const kill = setTimeout(() => child.kill("SIGKILL"), 2000);
  await exited;
  clearTimeout(kill);
  lines.close();
  rmSync(dataDir, { recursive: true, force: true });
}
