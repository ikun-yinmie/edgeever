import { afterAll, expect, test } from "bun:test";
import { chromium, type Browser, type Page } from "@playwright/test";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { build as bundle } from "esbuild";

const require = createRequire(new URL("../../../../package.json", import.meta.url));
const apkUrl = "https://github.com/ikun-yinmie/edgeever/releases/download/v1.7.0/edgeever-android-v1.6.50-arm64-v8a.apk";
let fixtureBundle: Promise<string> | undefined;
let fixtureBrowser: Promise<Browser> | undefined;
afterAll(async () => { await (await fixtureBrowser)?.close(); });

// Only native/environment and HTTP boundaries are replaced. Mount the real
// provider and guard hook, and keep the real queue, draft, receipt and URL code.
const withMountedUpdate = async (check: (page: Page) => Promise<void>) => {
  const native: Record<string, string> = {
    "expo-constants": `export default {expoConfig:{version:"1.6.49"},executionEnvironment:"bare"};`,
    "react-native": `export const Platform={OS:"android"};export const AppState={addEventListener:()=>({remove(){}})};export const Linking={async openURL(url){globalThis.__handoff.opened.push(url);}};`,
    "expo-updates": `export const isEnabled=false;export const runtimeVersion="1.6.49";export async function checkForUpdateAsync(){throw Error("unexpected OTA");}export const fetchUpdateAsync=checkForUpdateAsync;export const reloadAsync=checkForUpdateAsync;`,
    "../components/LocalizedText": `export const Alert={alert(title,message,buttons){globalThis.__handoff.alerts.push({title,message,buttons});}};`,
    "./mobile-locale": `export const useMobileLocale=()=>({resolvedLocale:globalThis.__handoff.locale});`,
    "@react-native-async-storage/async-storage": `const h=globalThis.__handoff;const draftBoundary=async key=>{if(!/^edgeever\\.mobile\\.(?:newMemoDraft|memoDraft):/.test(key))return;if(h.holdDraft){h.draftEntered=true;await new Promise(resolve=>h.resumeDraft=resolve);}if(h.rejectDraft)throw Error("fixture native draft failure");};export default {
      async getItem(key){if(h.holdQueueRead&&key.startsWith("edgeever.mobile.syncQueue.v2:")){h.queueReadEntered=true;await new Promise(resolve=>h.resumeQueueRead=resolve);}return h.storage.get(key)??null;},
      async setItem(key,value){await draftBoundary(key);if(h.holdReceipt&&key==="edgeever.mobile.client-update-receipt.v1"){h.receiptEntered=true;await new Promise(resolve=>h.resumeReceipt=resolve);}h.storage.set(key,value);},
      async removeItem(key){await draftBoundary(key);h.storage.delete(key);},
      async getAllKeys(){h.scans++;return [...h.storage.keys()];}
    };`,
  };
  const entry = `
    import React,{useCallback,useEffect} from "react";
    import {createRoot} from "react-dom/client";
    import {flushSync} from "react-dom";
    import {MobileUpdateProvider,useMobileUpdate} from "actual-provider";
    import {useMobileClientUpdateGuard,useMobileUpdateEditor} from "actual-guard";
    import {mobileClientUpdateSafety as safety} from "actual-safety";
    import * as queue from "actual-queue";
    import * as drafts from "actual-drafts";
    import {createEdgeEverClient} from "actual-client";
    const h=globalThis.__handoff;
    h.queue=queue;h.drafts=drafts;h.safety=safety;
    function Workspace(){
      const scope=h.scope;
      const syncAllPending=useCallback(async()=>{
        h.syncScopes.push(scope);
        const client=createEdgeEverClient({baseUrl:scope,fetch:globalThis.fetch});
        await queue.syncMobileQueuedChanges(client,scope,{force:true});
      },[scope]);
      useMobileClientUpdateGuard({
        hasActiveEditor:()=>h.active||h.taskPending||safety.hasActiveEditor(),
        flushActiveEditor:()=>safety.flushActiveEditors(),
        hasLocalDrafts:()=>drafts.hasMobileLocalDrafts(scope,async id=>id==="fixture-note"),
        verifyOnline:async()=>{h.healthScopes.push(scope);},
        syncAllPending,
        readSummary:()=>queue.loadMobileSyncQueueSummary(scope),
      });
      useMobileUpdateEditor(h.active,async()=>{h.flushes++;});
      h.update=useMobileUpdate();
      useEffect(()=>{h.commits++;});
      return <input id="editor" defaultValue="user-owned content"/>;
    }
    const root=createRoot(document.getElementById("root"));
    h.render=()=>flushSync(()=>root.render(<MobileUpdateProvider><Workspace/></MobileUpdateProvider>));
    h.unmount=()=>root.unmount();h.render();
  `;
  const aliases: Record<string, string> = {
    "actual-provider": "./mobile-update.tsx", "actual-guard": "../hooks/useMobileClientUpdateGuard.ts",
    "actual-safety": "./mobile-update-safety.ts", "actual-queue": "./sync-queue.ts", "actual-drafts": "./mobile-drafts.ts",
    "actual-client": "../../../../packages/client/src/index.ts",
  };
  const contents = await (fixtureBundle ??= bundle({
    entryPoints: ["mounted-update-fixture"], bundle: true, platform: "browser", format: "iife", jsx: "automatic", write: false, define: { __DEV__: "false" },
    plugins: [{ name: "mounted-update-native-boundaries", setup(build) {
      build.onResolve({ filter: /^react(?:-dom)?(?:\/|$)/ }, ({ path }) => ({ path: require.resolve(path) }));
      build.onResolve({ filter: /^mounted-update-fixture$/ }, () => ({ path: "entry", namespace: "fixture" }));
      build.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({ contents: entry, loader: "tsx", resolveDir: fileURLToPath(new URL(".", import.meta.url)) }));
      build.onResolve({ filter: /^actual-/ }, ({ path }) => ({ path: fileURLToPath(new URL(aliases[path]!, import.meta.url)) }));
      build.onResolve({ filter: /^(expo-constants|react-native|expo-updates|\.\.\/components\/LocalizedText|\.\/mobile-locale|@react-native-async-storage\/async-storage)$/ }, ({ path }) => ({ path, namespace: "native" }));
      build.onLoad({ filter: /.*/, namespace: "native" }, ({ path }) => ({ contents: native[path]!, loader: "js" }));
    } }],
  }).then((result) => result.outputFiles![0]!.text));

  const browser = await (fixtureBrowser ??= chromium.launch({ headless: true }));
  const page = await browser.newPage();
  try {
    const errors: string[] = [];
    page.on("pageerror", (error) => { errors.push(error.message); });
    page.setDefaultTimeout(4000);
    await page.setContent('<div id="root"></div>');
    await page.evaluate((url) => {
      const h = (globalThis as any).__handoff = {
        scope: "https://one.invalid", locale: "en-US", active: false, taskPending: false, storage: new Map(),
        opened: [], alerts: [], scans: 0, commits: 0, flushes: 0, syncScopes: [], healthScopes: [], requests: [],
        holdReceipt: false, receiptEntered: false, handoffDone: false,
      };
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        h.requests.push(String(input));
        return Response.json({ draft: false, prerelease: false, tag_name: "v1.7.0", assets: [{
          name: "edgeever-android-v1.6.50-arm64-v8a.apk", browser_download_url: url,
          digest: `sha256:${"a".repeat(64)}`, size: 48_000_000,
        }] });
      }) as typeof fetch;
    }, apkUrl);
    await page.addScriptTag({ content: contents });
    try {
      await page.waitForFunction(() => (globalThis as any).__handoff.commits > 0);
    } catch (error) {
      throw new Error(`Mounted update fixture did not become ready: ${errors.join("; ")}`, { cause: error });
    }
    await check(page);
    await page.evaluate(() => (globalThis as any).__handoff.unmount());
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

const pauseAtReceipt = async (page: Page) => {
  await page.evaluate(async () => {
    const h = (globalThis as any).__handoff;
    await h.update.checkForUpdate();
    h.source = h.alerts.at(-1)?.buttons?.find((button: any) => button.icon === "github");
    if (!h.source?.onPress) throw Error("missing real provider download action");
    h.holdReceipt = true;
    void h.source.onPress().then(() => { h.handoffDone = true; });
  });
  await page.waitForFunction(() => (globalThis as any).__handoff.receiptEntered);
};

const finishReceipt = async (page: Page) => {
  await page.evaluate(() => { const h = (globalThis as any).__handoff; h.holdReceipt = false; h.resumeReceipt(); });
  await page.waitForFunction(() => (globalThis as any).__handoff.handoffDone);
};

test("mounted workspace account switch during the receipt gate revokes the previous authorization", async () => {
  await withMountedUpdate(async (page) => {
    await pauseAtReceipt(page);
    await page.evaluate(() => { const h = (globalThis as any).__handoff; h.scope = "https://two.invalid"; h.render(); });
    await finishReceipt(page);
    expect(await page.evaluate(() => (globalThis as any).__handoff.opened)).toEqual([]);
    expect(await page.evaluate(() => (globalThis as any).__handoff.syncScopes)).toEqual(["https://one.invalid", "https://one.invalid"]);
    expect(await page.locator("#editor").inputValue()).toBe("user-owned content");
  });
}, 30_000);

test.each(["create", "update", "replace", "create then edit", "cancel after enqueue"])(
  "mounted receipt gate revokes authorization for queue mutation: %s", async (change: string) => {
    await withMountedUpdate(async (page) => {
      await pauseAtReceipt(page);
      const scans = await page.evaluate(() => (globalThis as any).__handoff.scans);
      await page.evaluate(async (kind) => {
        const h = (globalThis as any).__handoff;
        const payload = { memoId: "fixture-note", title: "New task", contentMarkdown: "- [x] Local task", notebookId: "nb", tags: [] };
        if (kind === "create" || kind === "create then edit") {
          await h.queue.queueMobileMemoCreate(h.scope, { ...payload, createdAt: "2026-01-01T00:00:00.000Z" });
        } else {
          await h.queue.queueMobileMemoUpdate(h.scope, { ...payload, expectedRevision: 7, expectedContentHash: "a".repeat(64) });
        }
        if (kind === "replace" || kind === "create then edit") {
          await h.queue.queueMobileMemoUpdate(h.scope, { ...payload, contentMarkdown: "Newest unuploaded task", expectedRevision: 7, expectedContentHash: "a".repeat(64) });
        }
        if (kind === "cancel after enqueue") await h.queue.cancelMobileMemoQueueItems(h.scope, payload.memoId);
      }, change);
      await finishReceipt(page);
      const result = await page.evaluate(async () => {
        const h = (globalThis as any).__handoff;
        return { opened: h.opened, scans: h.scans, flushes: h.flushes, syncScopes: h.syncScopes, items: await h.queue.listMobileSyncQueueItems(h.scope) };
      });
      expect(result.opened).toEqual([]);
      expect(result.scans).toBe(scans); // No additional awaited scan at handoff.
      expect(result.flushes).toBe(0);
      expect(result.syncScopes).toEqual(["https://one.invalid", "https://one.invalid"]);
      if (change === "cancel after enqueue") expect(result.items).toEqual([]);
      else expect(result.items[0]?.payload.contentMarkdown).toBe(change === "replace" || change === "create then edit" ? "Newest unuploaded task" : "- [x] Local task");
      expect(await page.locator("#editor").inputValue()).toBe("user-owned content");
    });
  }, 30_000
);

test("queue write intent waiting at a native read blocks handoff before persistence finishes", async () => {
  await withMountedUpdate(async (page) => {
    await pauseAtReceipt(page);
    await page.evaluate(() => {
      const h = (globalThis as any).__handoff;
      h.holdQueueRead = true;
      h.pendingQueue = h.queue.queueMobileMemoUpdate(h.scope, {
        memoId: "fixture-note", expectedRevision: 7, expectedContentHash: "a".repeat(64),
        title: "Pending native read", contentMarkdown: "Keep this task", notebookId: "nb", tags: [],
      });
    });
    await page.waitForFunction(() => (globalThis as any).__handoff.queueReadEntered);
    await finishReceipt(page);
    expect(await page.evaluate(() => (globalThis as any).__handoff.opened)).toEqual([]);
    await page.evaluate(async () => {
      const h = (globalThis as any).__handoff;
      h.holdQueueRead = false;
      h.resumeQueueRead();
      await h.pendingQueue;
    });
    expect(await page.evaluate(async () => {
      const h = (globalThis as any).__handoff;
      return (await h.queue.listMobileSyncQueueItems(h.scope))[0]?.payload.contentMarkdown;
    })).toBe("Keep this task");
  });
}, 30_000);

test.each(["editor opens", "editor opens then closes", "account switches back", "task starts"])(
  "real mounted changes during receipt persistence block handoff: %s", async (change: string) => {
    await withMountedUpdate(async (page) => {
      await pauseAtReceipt(page);
      await page.evaluate((kind) => {
        const h = (globalThis as any).__handoff;
        if (kind === "account switches back") {
          h.scope = "https://two.invalid"; h.render();
          h.scope = "https://one.invalid"; h.render();
        } else if (kind === "task starts") {
          h.taskPending = true;
        } else {
          h.active = true; h.render();
          if (kind === "editor opens then closes") { h.active = false; h.render(); }
        }
      }, change);
      await finishReceipt(page);
      expect(await page.evaluate(() => (globalThis as any).__handoff.opened)).toEqual([]);
      expect(await page.locator("#editor").inputValue()).toBe("user-owned content");
      expect(await page.evaluate(() => (globalThis as any).__handoff.flushes)).toBe(0);
    });
  }, 30_000
);

test("unchanged receipt gate, presentation rerender and duplicate tap still hand off once", async () => {
  await withMountedUpdate(async (page) => {
    // Pre-existing drafts belonging to another account remain isolated.
    await page.evaluate(async () => {
      const h = (globalThis as any).__handoff;
      await h.drafts.writeMobileNewMemoDraft("https://two.invalid", { title: "Other account", contentMarkdown: "Keep isolated", notebookId: "other-nb", tagsText: "", updatedAt: "now" });
    });
    await pauseAtReceipt(page);
    const scans = await page.evaluate(() => (globalThis as any).__handoff.scans);
    await page.evaluate(async () => {
      const h = (globalThis as any).__handoff;
      h.locale = "zh-CN"; h.render();
      await h.source.onPress();
    });
    await finishReceipt(page);
    expect(await page.evaluate(() => (globalThis as any).__handoff.opened)).toEqual([apkUrl]);
    expect(await page.evaluate(() => (globalThis as any).__handoff.scans)).toBe(scans);
    expect(await page.evaluate(async () => (await (globalThis as any).__handoff.drafts.readMobileNewMemoDraft("https://two.invalid"))?.contentMarkdown)).toBe("Keep isolated");
  });
}, 30_000);

test("cancel keeps the app and local storage intact without creating a handoff receipt", async () => {
  await withMountedUpdate(async (page) => {
    const result = await page.evaluate(async () => {
      const h = (globalThis as any).__handoff;
      await h.update.checkForUpdate();
      const cancel = h.alerts.at(-1)?.buttons?.find((button: any) => button.text === "Later");
      if (!cancel) throw Error("missing real cancel action");
      await cancel.onPress?.();
      return { opened: h.opened, values: [...h.storage.values()], syncScopes: h.syncScopes };
    });
    expect(result).toEqual({ opened: [], values: ["[]"], syncScopes: ["https://one.invalid"] });
    expect(await page.locator("#editor").inputValue()).toBe("user-owned content");
  });
}, 30_000);

test("a durable draft written during the receipt gate revokes handoff without an editor mount", async () => {
  await withMountedUpdate(async (page) => {
    await pauseAtReceipt(page);
    await page.evaluate(async () => {
      const h = (globalThis as any).__handoff;
      await h.drafts.writeMobileNewMemoDraft(h.scope, { title: "Recovered task", contentMarkdown: "Must stay here", notebookId: "nb", tagsText: "", updatedAt: "now" });
    });
    await finishReceipt(page);
    expect(await page.evaluate(() => (globalThis as any).__handoff.opened)).toEqual([]);
    expect(await page.evaluate(async () => { const h = (globalThis as any).__handoff; return (await h.drafts.readMobileNewMemoDraft(h.scope))?.contentMarkdown; })).toBe("Must stay here");
  });
}, 30_000);

test.each(["memo write", "memo clear", "new clear", "memo write in flight", "new write failure", "memo clear failure"])(
  "draft storage mutation revokes handoff and preserves storage outcome: %s", async (kind: string) => {
    await withMountedUpdate(async (page) => {
      await pauseAtReceipt(page);
      await page.evaluate((action) => {
        const h = (globalThis as any).__handoff;
        const draft = { memoId: "fixture-note", expectedRevision: 7, title: "Latest draft", contentMarkdown: "Retain user input", notebookId: "nb", tagsText: "", updatedAt: "now" };
        const clear = action.includes("clear");
        const key = action.startsWith("new") ? `edgeever.mobile.newMemoDraft:${encodeURIComponent(h.scope)}` : "edgeever.mobile.memoDraft:fixture-note";
        if (clear) h.storage.set(key, JSON.stringify(draft));
        h.draftKey = key;
        h.holdDraft = action.endsWith("in flight");
        h.rejectDraft = action.endsWith("failure");
        const operation = action.startsWith("new")
          ? clear ? h.drafts.clearMobileNewMemoDraft(h.scope) : h.drafts.writeMobileNewMemoDraft(h.scope, draft)
          : clear ? h.drafts.clearMobileMemoDraft("fixture-note") : h.drafts.writeMobileMemoDraft(draft);
        h.draftResult = null;
        h.pendingDraft = operation.then(() => { h.draftResult = "saved"; }, () => { h.draftResult = "rejected"; });
      }, kind);
      if (kind.endsWith("in flight")) await page.waitForFunction(() => (globalThis as any).__handoff.draftEntered);
      else await page.waitForFunction(() => (globalThis as any).__handoff.draftResult !== null);
      await finishReceipt(page);
      expect(await page.evaluate(() => (globalThis as any).__handoff.opened)).toEqual([]);
      if (kind.endsWith("in flight")) await page.evaluate(async () => {
        const h = (globalThis as any).__handoff; h.holdDraft = false; h.resumeDraft(); await h.pendingDraft;
      });
      const result = await page.evaluate(() => {
        const h = (globalThis as any).__handoff; return { result: h.draftResult, value: h.storage.get(h.draftKey) ?? null };
      });
      expect(result.result).toBe(kind.endsWith("failure") ? "rejected" : "saved");
      if (kind === "new write failure" || kind === "memo clear" || kind === "new clear") expect(result.value).toBeNull();
      else expect(JSON.parse(result.value!).contentMarkdown).toBe("Retain user input");
      expect(await page.locator("#editor").inputValue()).toBe("user-owned content");
    });
  }, 30_000
);
