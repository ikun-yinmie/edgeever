import { expect, test } from "bun:test";
import { chromium } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);

// Mount the production bridge hook; only native storage/network are substituted.
test("desktop install preparation protects durable drafts and edits made while syncing", async () => {
  const web = fileURLToPath(new URL("../", import.meta.url));
  const result = await Bun.build({ entrypoints: ["install-guard-fixture"], target: "browser", format: "iife", write: false,
    plugins: [{ name: "install-boundaries", setup(build) {
      build.onResolve({ filter: /^react(?:-dom)?(?:\/|$)/ }, ({ path }) => ({ path: require.resolve(path) }));
      build.onResolve({ filter: /^install-guard-fixture$/ }, () => ({ path: "entry", namespace: "fixture" }));
      build.onResolve({ filter: /^@\/lib\/(desktop-sync|network-status|refresh-state|refresh-drafts)$/ }, ({ path }) => ({ path, namespace: "native" }));
      build.onLoad({ filter: /.*/, namespace: "native" }, ({ path }) => ({ loader: "js", contents: path.endsWith("desktop-sync")
        ? `export const getDesktopSyncSummary=async()=>globalThis.__install.summary;`
        : path.endsWith("network-status") ? `export const isBrowserOffline=()=>globalThis.__install.offline;`
        : path.endsWith("refresh-drafts") ? `export const promoteRefreshDrafts=async()=>{const h=globalThis.__install;h.promoted=true;return async()=>{if(h.promotable){h.drafts=0;}};};`
        : `export const readWebRefreshState=async()=>({summary:globalThis.__install.summary,unqueuedDrafts:globalThis.__install.drafts});` }));
      build.onResolve({ filter: /^@\// }, ({ path }) => ({ path: `${web}${path.slice(2)}.ts` }));
      build.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({ loader: "tsx", resolveDir: web, contents: `
        import React from "react"; import {createRoot} from "react-dom/client";
        import {useDesktopUpdateInstallGuard} from "@/hooks/useDesktopUpdateInstallGuard";
        import {registerEditorUpdateFlush} from "@/lib/update-install-flush";
        const h=globalThis.__install; let unregister;
        window.edgeeverDesktop={isAvailable:true,onUpdateInstallPrepare(cb){h.prepare=cb;return ()=>{h.prepare=null;};}};
        function App({scope="scope"}){useDesktopUpdateInstallGuard(async()=>{h.started=true;if(h.gate)await h.gate;},scope);return <input id="draft" defaultValue="keep"/>;}
        const root=createRoot(document.getElementById("root"));
        h.register=()=>{unregister?.();unregister=registerEditorUpdateFlush(async()=>{h.flushed++;},()=>document.getElementById("draft").value);};
        h.changeScope=()=>root.render(<App scope="other-scope"/>);
        h.unmount=()=>root.unmount();root.render(<App/>);` }));
    } }],
  });
  if (!result.success) throw new Error(result.logs.map(String).join("\n"));
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent('<div id="root"></div>');
    await page.evaluate(() => { window.__install = { summary: { total: 0, conflict: 0, error: 0 }, drafts: 1, flushed: 0, offline: false }; });
    await page.addScriptTag({ content: await result.outputs[0].text() });
    await page.waitForFunction(() => window.__install.prepare);
    await page.evaluate(() => window.__install.register());
    expect(await page.evaluate(() => window.__install.prepare())).toMatchObject({ ok: false });
    await page.evaluate(() => { window.__install.promotable=true; });
    expect(await page.evaluate(() => window.__install.prepare())).toMatchObject({ ok: true });
    expect(await page.evaluate(() => window.__install.promoted)).toBe(true);
    await page.evaluate(() => { window.__install.promotable=false; });
    await page.evaluate(() => { const h = window.__install; h.drafts=0; h.started=false; h.gate=new Promise(r=>h.release=r); h.result=h.prepare(); });
    await page.waitForFunction(() => window.__install.started);
    await page.locator("#draft").fill("new input during sync");
    await page.evaluate(() => window.__install.release());
    expect(await page.evaluate(() => window.__install.result)).toMatchObject({ ok: false });
    await page.evaluate(() => { window.__install.gate=null; });
    expect(await page.evaluate(() => window.__install.prepare())).toMatchObject({ ok: true });
    expect(await page.locator("#draft").inputValue()).toBe("new input during sync");
    await page.evaluate(() => { const h = window.__install; h.started=false; h.gate=new Promise(r=>h.release=r); h.result=h.prepare(); });
    await page.waitForFunction(() => window.__install.started);
    await page.evaluate(() => { const h=window.__install; h.oldPrepare=h.prepare; h.changeScope(); });
    await page.waitForFunction(() => window.__install.prepare !== window.__install.oldPrepare);
    await page.evaluate(() => window.__install.release());
    expect(await page.evaluate(() => window.__install.result)).toMatchObject({ ok: false });
  } finally { await browser.close(); }
}, 30_000);
