import { createServer, type Server } from "node:http";
import { build } from "esbuild";
import { createRequire } from "node:module";
import { expect, test, type Page } from "@playwright/test";

const require = createRequire(import.meta.url);
let server: Server;
let origin: string;

test.beforeAll(async () => {
  const { outputFiles } = await build({
    stdin: {
      contents: `
        import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { MobileUpdateProvider, useMobileUpdate } from './apps/mobile/src/lib/mobile-update';
        const harness = globalThis.__edgeeverUpdateHarness;
        const root = createRoot(document.querySelector('#root'));
        const Probe = () => {
          const update = useMobileUpdate();
          harness.probeRenderCount++;
          globalThis.__edgeeverUpdateProbe = {
            check: update.checkForUpdate,
            snapshot: () => ({ status: update.status, hasUpdate: update.hasUpdate }),
          };
          return null;
        };
        const render = () => root.render(React.createElement(MobileUpdateProvider, null, React.createElement(Probe)));
        globalThis.__edgeeverSetLocale = (locale) => { harness.locale = locale; render(); };
        render();
      `,
      resolveDir: process.cwd(), loader: "tsx",
    },
    bundle: true, write: false, format: "esm", platform: "browser", outdir: "mobile-update-locale-fixture",
    jsx: "automatic", define: { "process.env.NODE_ENV": '"development"', __DEV__: "false" },
    plugins: [{ name: "native-update-boundaries", setup(build) {
      const modules: Record<string, string> = {
        "expo-constants": `const h = globalThis.__edgeeverUpdateHarness; export default { expoConfig: { version: '1.6.49' }, executionEnvironment: 'bare' };`,
        "react-native": `export const Platform = { OS: 'android' }; export const AppState = { addEventListener: () => ({ remove() {} }) }; export const Linking = { openURL: async () => undefined };`,
        "expo-updates": `export const isEnabled = false; export const runtimeVersion = '1.6.49'; export async function checkForUpdateAsync() { return { isAvailable: false }; } export async function fetchUpdateAsync() { return { isNew: false }; } export async function reloadAsync() {}`,
        "../components/LocalizedText": `export const Alert = { alert(title, message, buttons) { globalThis.__edgeeverUpdateHarness.alerts.push({ title, message, buttons }); } };`,
        "./mobile-locale": `export const useMobileLocale = () => ({ resolvedLocale: globalThis.__edgeeverUpdateHarness.locale });`,
      };
      build.onResolve({ filter: /.*/ }, (args) => {
        if (args.path === "react" || args.path.startsWith("react/")) return { path: require.resolve(args.path) };
        return Object.hasOwn(modules, args.path) ? { path: args.path, namespace: "native-fixture" } : null;
      });
      build.onLoad({ filter: /.*/, namespace: "native-fixture" }, (args) => ({ contents: modules[args.path]!, loader: "js" }));
    } }],
  });
  const script = outputFiles.find(file => file.path.endsWith(".js"))!.text;
  server = createServer((request, response) => {
    if (request.url === "/fixture.js") { response.setHeader("Content-Type", "text/javascript"); response.end(script); }
    else {
      response.setHeader("Content-Type", "text/html");
      response.end(`<!doctype html><meta charset="utf-8"><div id="root"></div><script>
        window.__edgeeverUpdateHarness = { locale: 'en-US', alerts: [], requests: [], pending: [], autoTimerCount: 0, autoTimerScheduled: 0, autoTimerFired: 0, probeRenderCount: 0 };
        const h = window.__edgeeverUpdateHarness;
        const callbacks = new Map();
        let nextTimer = 1_000_000;
        const nativeSetTimeout = window.setTimeout.bind(window);
        const nativeClearTimeout = window.clearTimeout.bind(window);
        window.setTimeout = (callback, delay, ...args) => {
          if (delay === 1500 && typeof callback === 'function') {
            const id = nextTimer++;
            callbacks.set(id, () => callback(...args));
            h.autoTimerCount++;
            h.autoTimerScheduled++;
            return id;
          }
          return nativeSetTimeout(callback, delay, ...args);
        };
        window.clearTimeout = id => {
          if (callbacks.delete(id)) { h.autoTimerCount--; return; }
          nativeClearTimeout(id);
        };
        h.fireAutoCheck = () => {
          const [id, callback] = callbacks.entries().next().value ?? [];
          if (typeof callback !== 'function') throw new Error('No automatic update timer is scheduled');
          callbacks.delete(id);
          h.autoTimerCount--;
          h.autoTimerFired++;
          callback();
        };
        window.fetch = (url) => { h.requests.push(String(url)); return new Promise((resolve, reject) => h.pending.push({ resolve, reject })); };
      </script><script type="module" src="/fixture.js"></script>`);
    }
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Mobile update locale fixture did not bind");
  origin = `http://127.0.0.1:${address.port}`;
});

test.afterAll(async () => {
  if (server) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
});

const harness = (page: Page) => page.evaluate(() => (window as any).__edgeeverUpdateHarness);
const probe = (page: Page) => page.evaluate(() => (window as any).__edgeeverUpdateProbe.snapshot());

test("locale changes preserve one in-flight check and use current localized feedback", async ({ page }) => {
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  const failedRequests: string[] = [];
  page.on("pageerror", error => pageErrors.push(error.stack ?? error.message));
  page.on("console", message => { if (message.type() === "error") consoleErrors.push(message.text()); });
  page.on("requestfailed", request => failedRequests.push(`${request.url()}: ${request.failure()?.errorText}`));
  await page.goto(origin);
  await expect.poll(async () => page.evaluate(() => Boolean((window as any).__edgeeverUpdateProbe)) || pageErrors.length > 0 || consoleErrors.length > 0 || failedRequests.length > 0).toBe(true);
  const initial = await page.evaluate(() => ({ ready: document.readyState, harness: Boolean((window as any).__edgeeverUpdateHarness), root: document.querySelector("#root")?.innerHTML, scripts: [...document.scripts].map(script => script.src) }));
  expect(pageErrors).toEqual([]);
  expect(consoleErrors).toEqual([]);
  expect(failedRequests).toEqual([]);
  expect(initial).toMatchObject({ ready: "complete", harness: true });
  expect(initial.scripts).toHaveLength(2);
  expect(initial.scripts[1].endsWith("/fixture.js")).toBe(true);
  expect(await page.evaluate(() => Boolean((window as any).__edgeeverUpdateProbe))).toBe(true);
  await expect.poll(async () => (await harness(page)).autoTimerCount).toBe(1);
  expect((await harness(page)).autoTimerScheduled).toBe(1);
  await page.evaluate(() => { void (window as any).__edgeeverUpdateProbe.check(); });
  await expect.poll(async () => (await harness(page)).requests.length).toBe(1);
  await expect.poll(async () => (await probe(page)).status).toBe("checking");
  const renderCountBeforeLocale = (await harness(page)).probeRenderCount;
  await page.evaluate(() => (window as any).__edgeeverSetLocale("zh-CN"));
  await expect.poll(async () => (await harness(page)).probeRenderCount > renderCountBeforeLocale).toBe(true);
  await expect.poll(async () => (await harness(page)).autoTimerCount).toBe(1);
  expect((await harness(page)).autoTimerScheduled).toBe(1);
  await page.evaluate(() => (window as any).__edgeeverUpdateHarness.fireAutoCheck());
  await expect.poll(async () => (await harness(page)).autoTimerFired).toBe(1);
  expect((await harness(page)).requests).toEqual(["https://api.github.com/repos/ikun-yinmie/edgeever/releases/latest"]);
  await page.evaluate(() => {
    const h = (window as any).__edgeeverUpdateHarness;
    h.pending[0].resolve(Response.json({
      draft: false, prerelease: false, tag_name: "v1.7.0",
      assets: [{ name: "edgeever-android-v1.6.50-arm64-v8a.apk", browser_download_url: "https://github.com/ikun-yinmie/edgeever/releases/download/v1.7.0/edgeever-android-v1.6.50-arm64-v8a.apk", digest: `sha256:${"a".repeat(64)}`, size: 48_000_000 }],
    }));
  });
  await expect.poll(async () => (await probe(page)).status).toBe("available");
  await expect.poll(async () => (await probe(page)).hasUpdate).toBe(true);
  await expect.poll(async () => (await harness(page)).alerts.length).toBe(1);
  expect((await harness(page)).alerts.map((alert: { title: string }) => alert.title)).toEqual(["发现新版本"]);
});
