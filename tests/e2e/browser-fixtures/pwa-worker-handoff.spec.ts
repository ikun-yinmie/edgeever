import { createServer, type Server } from "node:http";
import { createRequire } from "node:module";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { expect, test } from "@playwright/test";

// Exercise a real Workbox prompt worker, not a mocked controllerchange event.
let server: Server;
let origin: string;
let directory: string;
let workerBody: string;
let generation = "old";

test.beforeAll(async () => {
  test.setTimeout(90_000);
  directory = await mkdtemp(join(tmpdir(), "edgeever-pwa-worker-"));
  const require = createRequire(import.meta.url);
  const pwaRequire = createRequire(require.resolve("vite-plugin-pwa"));
  const { generateSW } = pwaRequire("workbox-build");
  await generateSW({
    swDest: join(directory, "sw.js"), globDirectory: directory, globPatterns: [],
    inlineWorkboxRuntime: true, skipWaiting: false, clientsClaim: false, cleanupOutdatedCaches: true,
    navigateFallback: null, navigationPreload: true,
    runtimeCaching: [{ urlPattern: ({ request }: { request: Request }) => request.mode === "navigate", handler: "NetworkFirst" }],
  });
  workerBody = await readFile(join(directory, "sw.js"), "utf8");
  const { outputFiles } = await build({
    stdin: { resolveDir: process.cwd(), loader: "ts", contents: `
      import { activateWaitingServiceWorker } from './apps/web/src/lib/pwa-update-notice';
      window.workerFixture = {
        apply: async () => activateWaitingServiceWorker(await navigator.serviceWorker.getRegistration(), navigator.serviceWorker),
        register: async () => navigator.serviceWorker.register('/sw.js'),
      };
    ` },
    bundle: true, write: false, format: "esm", platform: "browser",
  });
  const script = outputFiles[0].text;
  server = createServer((request, response) => {
    response.setHeader("Cache-Control", "no-store");
    if (request.url === "/sw.js") {
      response.setHeader("Content-Type", "text/javascript");
      return void response.end(`// Fixture generation ${generation}\n${workerBody}`);
    }
    if (request.url === "/fixture.js") { response.setHeader("Content-Type", "text/javascript"); return void response.end(script); }
    if (request.url === "/favicon.ico") return void response.writeHead(204).end();
    response.setHeader("Content-Type", "text/html");
    response.end('<!doctype html><html><div id="generation">' + generation + '</div><script type="module" src="/fixture.js"></script></html>');
  });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Worker fixture did not bind");
  origin = `http://127.0.0.1:${address.port}`;
});
test.afterAll(async () => {
  if (server) await new Promise<void>((done, reject) => server.close(error => error ? reject(error) : done()));
  if (directory) await rm(directory, { recursive: true, force: true });
});

test("a waiting production-style worker takes control before the caller reloads", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  generation = "old";
  await page.goto(origin);
  await expect.poll(() => page.evaluate(() => Boolean((window as any).workerFixture))).toBe(true);
  await page.evaluate(async () => {
    await (window as any).workerFixture.register();
    await navigator.serviceWorker.ready;
  });
  await page.reload();
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  generation = "new";
  await page.evaluate(async () => { await (await navigator.serviceWorker.getRegistration())!.update(); });
  await expect.poll(() => page.evaluate(async () => (await navigator.serviceWorker.getRegistration())?.waiting?.state)).toBe("installed");
  const before = await page.evaluate(() => performance.timeOrigin);
  await page.evaluate(async () => { await (window as any).workerFixture.apply(); });
  expect(await page.evaluate(() => performance.timeOrigin)).toBe(before);
  await expect.poll(() => page.evaluate(async () => ({
    waiting: Boolean((await navigator.serviceWorker.getRegistration())?.waiting),
    controller: navigator.serviceWorker.controller?.state,
  }))).toEqual({ waiting: false, controller: "activated" });
  await page.reload();
  await expect(page.locator("#generation")).toHaveText("new");
  expect(errors).toEqual([]);
});
