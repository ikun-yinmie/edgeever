import { expect, test } from "bun:test";
import { chromium } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);

// Real hook, IndexedDB, repository and sync worker; only server/native I/O is replaced.
const buildFixture = async () => {
  const web = fileURLToPath(new URL("../", import.meta.url));
  const result = await Bun.build({ entrypoints: ["refresh-draft-fixture"], target: "browser", format: "iife", write: false,
    plugins: [{ name: "refresh-draft-boundaries", setup(build) {
      build.onResolve({ filter: /^react(?:-dom)?(?:\/|$)/ }, ({ path }) => ({ path: require.resolve(path) }));
      build.onResolve({ filter: /^refresh-draft-fixture$/ }, () => ({ path: "entry", namespace: "fixture" }));
      build.onResolve({ filter: /^@\/lib\/api$/ }, ({ path }) => ({ path, namespace: "server" }));
      build.onLoad({ filter: /.*/, namespace: "server" }, () => ({ loader: "js", contents: `
        export class ApiRequestError extends Error { constructor(message,status,code,details){super(message);Object.assign(this,{status,code,details});} }
        export const getConfiguredDesktopApiBaseUrl=()=>"https://fixture.invalid";
        export const api={
          getMemo:async(id)=>{const h=globalThis.__refresh;h.reads.push(id);if(h.onRead)await h.onRead(id);return {memo:structuredClone(h.server[id])};},
          createMemoEditSession:async(id)=>{const m=globalThis.__refresh.server[id];return {editSession:{id:"session",baseRevision:m.revision,baseContentHash:m.contentHash}};},
          updateMemo:async(id,payload)=>{const h=globalThis.__refresh;h.requests.push({id,payload});if(h.onUpdate)await h.onUpdate();const memo={...h.server[id],...payload,revision:h.server[id].revision+1,contentHash:"acknowledged"};h.server[id]=memo;return {memo};}
        };` }));
      build.onResolve({ filter: /^@\// }, ({ path }) => ({ path: `${web}${path.slice(2)}.ts` }));
      build.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({ loader: "tsx", resolveDir: web, contents: `
        import React,{useEffect} from "react";import {createRoot} from "react-dom/client";
        import {useSafeWorkspaceRefresh} from "@/hooks/useSafeWorkspaceRefresh";
        import {useDesktopUpdateInstallGuard} from "@/hooks/useDesktopUpdateInstallGuard";
        import {safeRefreshRegistry} from "@/lib/safe-refresh";
        import {localDb} from "@/lib/local-db";
        import {syncQueuedChanges} from "@/lib/sync-queue";
        import {setActiveSyncScope} from "@/lib/sync-preferences";
        const h=globalThis.__refresh;h.db=localDb;h.server={};h.requests=[];h.reads=[];h.nativeMemos={};h.outbox=[];h.nativeCalls=[];setActiveSyncScope("one");
        if(h.desktop)window.edgeeverDesktop={isAvailable:true,onUpdateInstallPrepare(cb){h.install=cb;return()=>{h.install=null;};},sidecarRequest:async(method,params)=>{
          h.nativeCalls.push({method,params});if(h.onNative)await h.onNative(method,params);
          if(method==="memo.list"){const all=Object.values(h.nativeMemos).filter(x=>Boolean(x.isDeleted)===Boolean(params.trash));return {memos:all.slice(params.offset??0,(params.offset??0)+(params.limit??200)),totalCount:all.length};}
          if(method==="memo.get")return {memo:structuredClone(h.nativeMemos[params.memoId])};
          if(method==="sync.status")return {pending:h.outbox.filter(x=>x.status==="pending").length,syncing:0,conflict:h.outbox.filter(x=>x.status==="conflict").length,error:0};
          if(method==="sync.outbox.list")return {items:structuredClone(h.outbox)};
          if(method==="memo.update"){h.nativeMemos[params.memoId]={...h.nativeMemos[params.memoId],...params,contentHash:"native-local"};h.outbox.push({id:1,kind:"memo.update",entityId:params.memoId,payload:params,status:"pending",version:1});return {memo:structuredClone(h.nativeMemos[params.memoId])};}
          throw new Error("Unexpected RPC: "+method);
        }};
        h.run=async()=>{try{await safeRefreshRegistry.run(()=>{h.reloaded=true;});return {ok:true};}catch(error){return {ok:false,reason:error.reason??error.message};}};
        const sync=async()=>{h.syncCalls=(h.syncCalls??0)+1;if(h.beforeSync)await h.beforeSync();if(!h.desktop){await syncQueuedChanges({scope:"one"});return;}for(const item of [...h.outbox]){if(item.status!=="pending")continue;h.requests.push({id:item.entityId,payload:item.payload});h.nativeMemos[item.entityId]={...h.nativeMemos[item.entityId],revision:h.server[item.entityId].revision+1,contentHash:"native-ack"};h.outbox=h.outbox.filter(x=>x!==item);}};
        function App(){useSafeWorkspaceRefresh("one",sync);useDesktopUpdateInstallGuard(sync,"one");useEffect(()=>{h.ready=true;},[]);return null;}
        const root=createRoot(document.getElementById("root"));h.unmount=()=>root.unmount();root.render(<App/>);` }));
    } }],
  });
  if (!result.success) throw new Error(result.logs.map(String).join("\n"));
  return result.outputs[0].text();
};

const withFixture = async (run, options = {}) => {
  const script = await buildFixture();
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.route("https://fixture.invalid/**", route => route.fulfill({ contentType: "text/html", body: '<div id="root"></div>' }));
    await page.goto("https://fixture.invalid/");
    await page.evaluate((options) => { window.__refresh = options; }, options);
    await page.addScriptTag({ content: script });
    await page.waitForFunction(() => window.__refresh.ready);
    await run(page);
    await page.evaluate(() => window.__refresh.unmount());
  } finally { await browser.close(); }
};

const seedDraft = async (page, { id = "inactive", scope = "one", expectedRevision = 3, revision = 3 } = {}) => page.evaluate(async (input) => {
  const h = window.__refresh;
  const doc = (text) => ({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] });
  const memo = { id: input.id, scope: input.scope, notebookId: "inbox", title: "base", tags: [], contentJson: doc("base"), contentMarkdown: "base", contentText: "base", revision: input.revision, contentHash: "base-hash", isDeleted: false, status: null, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" };
  const draft = { memoId: input.id, expectedRevision: input.expectedRevision, title: "inactive draft", tagsText: "important", contentJson: doc("must survive refresh"), updatedAt: "2026-01-02T00:00:00.000Z" };
  h.server[input.id] = memo;
  if (!h.desktop) await h.db.memos.put(memo);
  else if (input.scope === "one") h.nativeMemos[input.id] = memo;
  await h.db.drafts.put(draft);
  return { memo, draft };
}, { id, scope, expectedRevision, revision });

test("safe refresh promotes an inactive draft into the existing sync worker, leaving another account untouched", async () => withFixture(async (page) => {
  await seedDraft(page);
  const other = await seedDraft(page, { id: "other-account", scope: "two" });
  expect(await page.evaluate(() => window.__refresh.run())).toEqual({ ok: true });
  const result = await page.evaluate(async () => {
    const h = window.__refresh;
    return { reloaded: h.reloaded, requests: h.requests, draft: await h.db.drafts.get("inactive"), queue: await h.db.syncQueue.toArray(), other: await h.db.drafts.get("other-account"), mirror: await h.db.memos.get(["one", "inactive"]) };
  });
  expect(result.reloaded).toBe(true);
  expect(result.requests).toHaveLength(1);
  expect(result.requests[0]).toMatchObject({ id: "inactive", payload: { expectedRevision: 3, expectedContentHash: "base-hash", title: "inactive draft", tags: ["important"] } });
  expect(result.draft).toBeUndefined();
  expect(result.queue).toEqual([]);
  expect(result.other).toEqual(other.draft);
  expect(result.mirror).toMatchObject({ title: "inactive draft", revision: 4 });
}), 30_000);

test("safe refresh coalesces an inactive draft over an older pending update with the same known base", async () => withFixture(async (page) => {
  await seedDraft(page);
  await page.evaluate(async () => {
    const h = window.__refresh;
    await h.db.syncQueue.put({ id: "memo.update:inactive", kind: "memo.update", scope: "one", memoId: "inactive", status: "pending", payload: { memoId: "inactive", expectedRevision: 3, expectedContentHash: "base-hash", editSessionId: "older-save", title: "older queued", contentJson: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "older queued" }] }] }, tags: [] }, attemptCount: 0, lastError: null, nextAttemptAt: null, claimId: null, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" });
  });
  expect(await page.evaluate(() => window.__refresh.run())).toEqual({ ok: true });
  const result = await page.evaluate(async () => ({ requests: window.__refresh.requests, draft: await window.__refresh.db.drafts.get("inactive"), queue: await window.__refresh.db.syncQueue.toArray() }));
  expect(result.requests).toHaveLength(1);
  expect(result.requests[0]).toMatchObject({ id: "inactive", payload: { title: "inactive draft", expectedRevision: 3, expectedContentHash: "base-hash" } });
  expect(result.draft).toBeUndefined();
  expect(result.queue).toEqual([]);
}), 30_000);

test("safe refresh acknowledges native inactive drafts after sidecar sync", async () => withFixture(async (page) => {
  await seedDraft(page);
  await seedDraft(page, { id: "other-account", scope: "two" });
  expect(await page.evaluate(() => window.__refresh.run())).toEqual({ ok: true });
  expect(await page.evaluate(async () => ({ nativeUpdates: window.__refresh.nativeCalls.filter(x => x.method === "memo.update").length, webQueue: await window.__refresh.db.syncQueue.count(), draft: await window.__refresh.db.drafts.get("inactive"), other: Boolean(await window.__refresh.db.drafts.get("other-account")) }))).toEqual({ nativeUpdates: 1, webQueue: 0, draft: undefined, other: true });
}, { desktop: true }), 30_000);

test("desktop install saves a native inactive draft before allowing restart", async () => withFixture(async (page) => {
  await seedDraft(page);
  expect(await page.evaluate(() => window.__refresh.install())).toMatchObject({ ok: true });
  expect(await page.evaluate(async () => ({ nativeUpdates: window.__refresh.nativeCalls.filter(x => x.method === "memo.update").length, draft: await window.__refresh.db.drafts.get("inactive") }))).toEqual({ nativeUpdates: 1, draft: undefined });
}, { desktop: true }), 30_000);

test("desktop install does not count five already synced recovery drafts as pending changes", async () => withFixture(async (page) => {
  for (let index = 0; index < 5; index++) {
    const { memo, draft } = await seedDraft(page, { id: `saved-${index}`, expectedRevision: 2, revision: 3 });
    await page.evaluate(async ({ memo, draft, index }) => {
      // EditorPane's hibernation snapshots have no expectedRevision.
      if (index === 0) delete draft.expectedRevision;
      await window.__refresh.db.drafts.put({ ...draft, title: memo.title, tagsText: "", contentJson: memo.contentJson });
    }, { memo, draft, index });
  }
  expect(await page.evaluate(() => window.__refresh.outbox)).toEqual([]);
  expect(await page.evaluate(() => window.__refresh.install())).toMatchObject({ ok: true, pending: 0 });
  expect(await page.evaluate(async () => {
    const h = window.__refresh;
    return { reads: h.reads.sort(), updates: h.nativeCalls.filter(x => x.method === "memo.update"), writes: h.requests, drafts: await h.db.drafts.count() };
  })).toEqual({ reads: ["saved-0", "saved-1", "saved-2", "saved-3", "saved-4"], updates: [], writes: [], drafts: 0 });
}, { desktop: true }), 30_000);

test("desktop install retains a recovery draft on failed verification or a concurrent edit", async () => withFixture(async (page) => {
  const { memo } = await seedDraft(page);
  const copy = { memoId: memo.id, title: memo.title, tagsText: "", contentJson: memo.contentJson, updatedAt: memo.updatedAt };
  await page.evaluate(async copy => {
    const h = window.__refresh;
    await h.db.drafts.put(copy);
    h.onRead = () => { throw new Error("server unreachable"); };
  }, copy);
  expect(await page.evaluate(() => window.__refresh.install())).toMatchObject({ ok: false });
  expect(await page.evaluate(() => window.__refresh.db.drafts.get("inactive"))).toEqual(copy);
  const replacement = { ...copy, title: "new input", updatedAt: "2026-01-03T00:00:00.000Z" };
  await page.evaluate(next => {
    const h = window.__refresh;
    h.onRead = () => h.db.drafts.put(next);
  }, replacement);
  expect(await page.evaluate(() => window.__refresh.install())).toMatchObject({ ok: false, pending: 1 });
  expect(await page.evaluate(() => window.__refresh.db.drafts.get("inactive"))).toEqual(replacement);
  expect(await page.evaluate(() => window.__refresh.requests)).toEqual([]);
}, { desktop: true }), 30_000);

test("a newer draft written during web sync survives and blocks refresh", async () => withFixture(async (page) => {
  await seedDraft(page);
  await page.evaluate(() => { const h=window.__refresh;h.onUpdate=async()=>{const current=await h.db.drafts.get("inactive");await h.db.drafts.put({...current,title:"new input during sync",updatedAt:"2026-01-03T00:00:00.000Z"});}; });
  expect(await page.evaluate(() => window.__refresh.run())).toEqual({ ok: false, reason: "pending" });
  expect(await page.evaluate(async () => ({ reloaded: Boolean(window.__refresh.reloaded), draft: await window.__refresh.db.drafts.get("inactive"), queue: await window.__refresh.db.syncQueue.toArray() }))).toMatchObject({ reloaded: false, draft: { title: "new input during sync" }, queue: [] });
}), 30_000);

test("stale base blocks refresh without sending the draft over a newer mirror", async () => withFixture(async (page) => {
  const { draft, memo } = await seedDraft(page, { expectedRevision: 2, revision: 3 });
  expect(await page.evaluate(() => window.__refresh.run())).toEqual({ ok: false, reason: "pending" });
  expect(await page.evaluate(async () => ({ requests: window.__refresh.requests, draft: await window.__refresh.db.drafts.get("inactive"), mirror: await window.__refresh.db.memos.get(["one", "inactive"]) }))).toEqual({ requests: [], draft, mirror: memo });
}), 30_000);

test("an unmounted workspace never starts sync after asynchronous draft promotion", async () => withFixture(async (page) => {
  await seedDraft(page);
  await page.evaluate(() => { const h=window.__refresh;const gate=new Promise(resolve=>h.releasePromotion=resolve);h.onNative=async method=>{if(method==="memo.list"){h.promoting=true;await gate;}};h.result=h.run(); });
  await page.waitForFunction(() => window.__refresh.promoting);
  await page.evaluate(() => { window.__refresh.unmount();window.__refresh.releasePromotion(); });
  expect(await page.evaluate(() => window.__refresh.result)).toMatchObject({ ok: false });
  expect(await page.evaluate(() => window.__refresh.syncCalls ?? 0)).toBe(0);
}, { desktop: true }), 30_000);

test("an unmounted desktop install never starts sync after asynchronous draft promotion", async () => withFixture(async (page) => {
  await seedDraft(page);
  await page.evaluate(() => { const h=window.__refresh;const gate=new Promise(resolve=>h.releasePromotion=resolve);h.onNative=async method=>{if(method==="memo.list"){h.promoting=true;await gate;}};h.result=h.install(); });
  await page.waitForFunction(() => window.__refresh.promoting);
  await page.evaluate(() => { window.__refresh.unmount();window.__refresh.releasePromotion(); });
  expect(await page.evaluate(() => window.__refresh.result)).toMatchObject({ ok: false });
  expect(await page.evaluate(() => window.__refresh.syncCalls ?? 0)).toBe(0);
}, { desktop: true }), 30_000);

test("native refresh also blocks on a scoped conflict left in the web queue", async () => withFixture(async (page) => {
  await page.evaluate(async () => { await window.__refresh.db.syncQueue.put({id:"legacy",memoId:"legacy",scope:"one",kind:"memo.update",status:"conflict"}); });
  expect(await page.evaluate(() => window.__refresh.run())).toEqual({ ok: false, reason: "conflict" });
}, { desktop: true }), 30_000);
