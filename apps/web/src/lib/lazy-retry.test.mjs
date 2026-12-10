import { expect, test } from "bun:test";
import { chromium, expect as browserExpect } from "@playwright/test";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
const require = createRequire(import.meta.url);

test("failed chunks keep the workspace mounted and refresh only after a successful user-requested sync", async () => {
  const web = fileURLToPath(new URL("../", import.meta.url));
  const built = await Bun.build({ entrypoints: ["chunk-fixture"], target: "browser", format: "iife", write: false,
    plugins: [{ name: "chunk-boundaries", setup(build) {
      build.onResolve({ filter: /^react(?:-dom)?(?:\/|$)/ }, ({ path }) => ({ path: require.resolve(path) }));
      build.onResolve({ filter: /^react-i18next$/ }, () => ({ path: "translation", namespace: "fixture" }));
      build.onResolve({ filter: /^chunk-fixture$/ }, () => ({ path: "entry", namespace: "fixture" }));
      build.onResolve({ filter: /^@\// }, ({ path }) => ({ path: `${web}${path.slice(2)}${path.includes("/components/") ? ".tsx" : ".ts"}` }));
      build.onLoad({ filter: /.*/, namespace: "fixture" }, ({ path }) => ({ loader: "tsx", resolveDir: web, contents: path === "translation"
        ? `export const useTranslation=()=>({t:key=>key});`
        : `
          import React,{Suspense,useEffect} from "react";import {createRoot} from "react-dom/client";
          import {lazyWithChunkRetry} from "@/lib/lazy-retry";
          import {safeRefreshRegistry,RefreshBlockedError} from "@/lib/safe-refresh";
          const h=globalThis.__chunk;
          const Pane=lazyWithChunkRetry("fixture",async()=>{throw Error("stale chunk");});
          class Boundary extends React.Component {state={failed:false};static getDerivedStateFromError(){return {failed:true};}render(){return this.state.failed?<p id="fatal">fatal</p>:this.props.children;}}
          function Workspace(){useEffect(()=>safeRefreshRegistry.register(async()=>{h.guardCalls++;if(!h.resolved)throw new RefreshBlockedError("conflict");return ()=>{};}),[]);return <main><input id="draft" defaultValue="preserved input"/><Suspense fallback={<p>loading</p>}><Pane/></Suspense></main>;}
          createRoot(document.getElementById("root")).render(<Boundary><Workspace/></Boundary>);
        ` }));
    } }],
  });
  if (!built.success) throw new Error(built.logs.map(String).join("\n"));
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(4_000);
    await page.route("https://chunk-fixture.invalid/**", route => route.fulfill({ contentType: "text/html", body: '<div id="root"></div>' }));
    await page.goto("https://chunk-fixture.invalid/");
    const before = await page.evaluate(() => { window.__chunk = { guardCalls: 0, resolved: false }; return performance.timeOrigin; });
    await page.addScriptTag({ content: await built.outputs[0].text() });
    await browserExpect(page.locator("#draft")).toHaveValue("preserved input");
    const fallback = page.getByTestId("chunk-load-failure");
    await browserExpect(fallback).toBeVisible();
    await page.locator("#draft").fill("new draft after chunk failure");
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(before);
    expect(await page.evaluate(() => window.__chunk.guardCalls)).toBe(0);
    await fallback.getByRole("button", { name: "announcement.refresh", exact: true }).click();
    await browserExpect(fallback.getByRole("alert")).toHaveText("announcement.conflict");
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(before);
    await browserExpect(page.locator("#draft")).toHaveValue("new draft after chunk failure");
    await page.evaluate(() => { window.__chunk.resolved = true; });
    const navigation = page.waitForNavigation({ waitUntil: "domcontentloaded" });
    await fallback.getByRole("button", { name: "announcement.retry", exact: true }).click();
    await navigation;
    expect(await page.evaluate(() => performance.timeOrigin)).not.toBe(before);
  } finally { await browser.close(); }
}, 30_000);
