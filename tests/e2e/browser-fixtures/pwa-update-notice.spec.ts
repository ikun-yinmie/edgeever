import { createServer, type Server } from "node:http";
import { build } from "esbuild";
import postcss from "postcss";
import tailwindcss from "tailwindcss";
import { expect, test, type Page } from "@playwright/test";
import webTailwind from "../../../apps/web/tailwind.config";

// Real notice, router, safe-refresh registry and CSS. Only the worker and HTTP
// boundaries are controlled; reload uses the browser's real navigation.
let server: Server;
let url: string;

test.beforeAll(async () => {
  test.setTimeout(90_000);
  const { outputFiles } = await build({
    stdin: {
      resolveDir: process.cwd(), loader: "tsx", contents: `
        import React, { useEffect } from 'react';
        import { createRoot } from 'react-dom/client';
        import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
        import { BrowserRouter, useNavigate, useLocation } from 'react-router';
        import i18next from 'i18next';
        import { I18nextProvider } from 'react-i18next';
        import { zhCN } from './apps/web/src/i18n/resources/zh-CN';
        import { enUS } from './apps/web/src/i18n/resources/en-US';
        import { ja } from './apps/web/src/i18n/resources/ja';
        import { ReleaseUpdateNotice } from './apps/web/src/components/ReleaseUpdateNotice';
        import { emitPwaUpdateNotice, registerServiceWorkerApplication } from './apps/web/src/lib/pwa-update-notice';
        import { safeRefreshRegistry, RefreshBlockedError } from './apps/web/src/lib/safe-refresh';
        import './apps/web/src/styles/globals.css';
        const params = new URLSearchParams(location.search);
        const audit = () => JSON.parse(sessionStorage.getItem('update-audit') || '{"worker":0,"guard":0,"checkpoint":0}');
        const count = key => { const state = audit(); state[key]++; sessionStorage.setItem('update-audit', JSON.stringify(state)); };
        let workerFailure = params.has('worker-failure');
        let releaseWorker;
        const workerGate = params.has('worker-gate') ? new Promise(resolve => { releaseWorker = resolve; }) : null;
        let conflict = params.has('conflict');
        registerServiceWorkerApplication(async () => {
          count('worker');
          if (workerGate) await workerGate;
          if (workerFailure) throw new Error('Fixture worker failure');
        });
        const locale = i18next.createInstance();
        await locale.init({ lng: params.get('locale') || 'zh-CN', resources: {
          'zh-CN': { translation: zhCN }, 'en-US': { translation: enUS }, ja: { translation: ja },
        }, interpolation: { escapeValue: false } });
        const Host = () => {
          const navigate = useNavigate();
          const path = useLocation().pathname;
          useEffect(() => {
            if (path.startsWith('/share/')) return;
            return safeRefreshRegistry.register(async () => {
              count('guard');
              if (conflict) throw new RefreshBlockedError('conflict');
              return () => { count('checkpoint'); };
            });
          }, [path]);
          useEffect(() => {
            window.updateNoticeFixture = {
              announce: () => emitPwaUpdateNotice({ kind: 'reload-required' }),
              audit, navigate, releaseWorker: () => releaseWorker?.(),
              setConflict: value => { conflict = value; },
              setWorkerFailure: value => { workerFailure = value; },
              setLocale: value => locale.changeLanguage(value),
            };
          }, [navigate]);
          if (path === '/login') return <main><h1>Login fixture</h1></main>;
          return <><main><h1>{path.startsWith('/share/') ? 'Read-only share fixture' : 'Workspace fixture'}</h1></main><ReleaseUpdateNotice surface={path.startsWith('/share/') ? 'share' : 'workspace'} /></>;
        };
        const queryClient = new QueryClient({ defaultOptions: { queries: { retry: 0, staleTime: 0 } } });
        createRoot(document.querySelector('#root')).render(<QueryClientProvider client={queryClient}><I18nextProvider i18n={locale}><BrowserRouter><Host /></BrowserRouter></I18nextProvider></QueryClientProvider>);
      `,
    },
    bundle: true, write: false, format: "esm", platform: "browser", outdir: "pwa-notice-fixture", jsx: "automatic",
    define: {
      "process.env.NODE_ENV": '"development"', "import.meta.env": JSON.stringify({ DEV: false, PROD: true, BASE_URL: "/" }),
      __EDGEEVER_APP_VERSION__: '"1.119.0"', __EDGEEVER_BUILD_ID__: '"111111111111"',
      __EDGEEVER_BUILD_LABEL__: '"fixture"', __EDGEEVER_DESKTOP_BUILD__: "false", __EDGEEVER_DEVELOPMENT_PROFILE__: '""',
    },
  });
  const script = outputFiles.find(file => file.path.endsWith(".js"))!.text;
  const rawCss = outputFiles.find(file => file.path.endsWith(".css"))!.text;
  const css = (await postcss([tailwindcss({ ...webTailwind, content: [
    "./apps/web/src/components/ReleaseUpdateNotice.tsx", "./apps/web/src/components/ui/button.tsx",
  ] })]).process(rawCss, { from: undefined })).css;
  server = createServer((request, response) => {
    response.setHeader("Cache-Control", "no-store");
    if (request.method !== "GET") return void response.writeHead(405).end();
    const path = new URL(request.url ?? "/", "http://fixture").pathname;
    if (path === "/fixture.js") { response.setHeader("Content-Type", "text/javascript"); return void response.end(script); }
    if (path === "/fixture.css") { response.setHeader("Content-Type", "text/css"); return void response.end(css); }
    if (path === "/favicon.ico") return void response.writeHead(204).end();
    if (path.startsWith("/api/")) return void response.writeHead(500).end("Unexpected API request");
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    response.end('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/fixture.css"><div id="root"></div><script type="module" src="/fixture.js"></script></html>');
  });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Update notice fixture did not bind");
  url = `http://127.0.0.1:${address.port}`;
});

test.afterAll(async () => {
  if (server) await new Promise<void>((done, reject) => server.close(error => error ? reject(error) : done()));
});

const defaultStatus = () => ({
  release: {
    version: "1.120.0",
    build: "fixture-new-build",
    releaseKey: "1.120.0:fixture-new-build",
    releasedAt: new Date().toISOString(),
  },
  active: true,
  remainingMs: 60_000,
  windowMs: 3 * 60 * 60 * 1000,
  authenticated: true,
  seen: false,
});

const openFixture = async (
  page: Page,
  path: string,
  options: { status?: ReturnType<typeof defaultStatus> | null } = {},
) => {
  const errors: string[] = [];
  const unexpected: string[] = [];
  const state = {
    status: options.status === undefined ? defaultStatus() : options.status,
    seenPosts: 0,
  };
  page.on("pageerror", error => errors.push(error.message));
  await page.route("**/*", route => {
    const request = route.request(), target = new URL(request.url());
    if (target.origin !== url) {
      unexpected.push(`${request.method()} ${target.origin}`);
      return route.abort("blockedbyclient");
    }
    if (target.pathname === "/api/v1/release-notice" && request.method() === "GET") {
      if (!state.status) return route.fulfill({ status: 503, json: { error: { code: "unavailable" } } });
      return route.fulfill({ json: state.status });
    }
    if (target.pathname === "/api/v1/release-notice/seen" && request.method() === "POST") {
      state.seenPosts++;
      if (state.status) state.status = { ...state.status, seen: true };
      return route.fulfill({ json: { ok: true } });
    }
    if (target.pathname.startsWith("/api/")) {
      unexpected.push(`${request.method()} ${target.pathname}`);
      return route.abort("blockedbyclient");
    }
    return route.continue();
  });
  await page.goto(`${url}${path}`);
  await expect.poll(() => page.evaluate(() => Boolean((window as any).updateNoticeFixture))).toBe(true);
  return { state, errors, unexpected };
};

const openNotice = async (page: Page, path: string) => {
  const fixture = await openFixture(page, path);
  const notice = page.getByRole("status");
  await expect(notice).toContainText("新版本已就绪");
  return { notice, ...fixture };
};
const audit = (page: Page) => page.evaluate(() => JSON.parse(sessionStorage.getItem("update-audit") || "null"));

test("shows both the running version and the available instance version", async ({ page }) => {
  const { notice, errors, unexpected, state } = await openNotice(page, "/");
  await expect(notice).toContainText("当前版本");
  await expect(notice).toContainText("1.119.0");
  await expect(notice).toContainText("最新版本");
  await expect(notice).toContainText("1.120.0");
  await expect.poll(() => state.seenPosts).toBe(1);
  expect(errors).toEqual([]);
  expect(unexpected).toEqual([]);
});

test("running the deployed build never shows the notice", async ({ page }) => {
  const { errors, unexpected } = await openFixture(page, "/", {
    status: {
      ...defaultStatus(),
      release: {
        ...defaultStatus().release,
        version: "1.119.0",
        build: "111111111111",
        releaseKey: "1.119.0:111111111111",
      },
    },
  });
  await page.waitForTimeout(300);
  await expect(page.getByRole("status")).toHaveCount(0);
  expect(errors).toEqual([]);
  expect(unexpected).toEqual([]);
});

test("same-version deployments show the build suffix on both versions", async ({ page }) => {
  const { errors, unexpected } = await openFixture(page, "/", {
    status: {
      ...defaultStatus(),
      release: {
        ...defaultStatus().release,
        version: "1.119.0",
        build: "222222222222",
        releaseKey: "1.119.0:222222222222",
      },
    },
  });
  const notice = page.getByRole("status");
  await expect(notice).toContainText("1.119.0 (1111111)");
  await expect(notice).toContainText("1.119.0 (2222222)");
  expect(errors).toEqual([]);
  expect(unexpected).toEqual([]);
});

test("workspace keeps the safe save/sync guard and blocks conflicts before worker activation", async ({ page }) => {
  const { notice, errors, unexpected } = await openNotice(page, "/?conflict=1");
  const before = await page.evaluate(() => performance.timeOrigin);
  await notice.getByRole("button", { name: "同步并刷新", exact: true }).click();
  await expect(notice.getByRole("alert")).toContainText("有笔记同步冲突");
  expect(await page.evaluate(() => performance.timeOrigin)).toBe(before);
  expect(await audit(page)).toEqual({ worker: 0, guard: 1, checkpoint: 0 });
  await page.evaluate(() => (window as any).updateNoticeFixture.setConflict(false));
  await notice.getByRole("button", { name: "处理后继续刷新", exact: true }).click();
  await expect.poll(() => page.evaluate(() => performance.timeOrigin)).not.toBe(before);
  expect(await audit(page)).toEqual({ worker: 1, guard: 2, checkpoint: 2 });
  expect(errors).toEqual([]);
  expect(unexpected).toEqual([]);
});

test("leaving a share while worker activation is pending cannot reload an editor", async ({ page }) => {
  const { notice, errors, unexpected } = await openNotice(page, "/share/fixture-token?worker-gate=1");
  const before = await page.evaluate(() => performance.timeOrigin);
  await notice.getByRole("button", { name: "立即刷新", exact: true }).click();
  await expect.poll(() => audit(page)).toMatchObject({ worker: 1 });
  await page.evaluate(() => (window as any).updateNoticeFixture.navigate("/"));
  await expect(page.getByRole("heading", { name: "Workspace fixture" })).toBeVisible();
  await page.evaluate(() => (window as any).updateNoticeFixture.releaseWorker());
  await expect(notice.getByRole("alert")).toBeVisible();
  expect(await page.evaluate(() => performance.timeOrigin)).toBe(before);
  expect(errors).toEqual([]);
  expect(unexpected).toEqual([]);
});

test("worker activation failure is not reported as a note save/sync failure", async ({ page }) => {
  const { notice, errors, unexpected } = await openNotice(page, "/share/fixture-token?worker-failure=1");
  const before = await page.evaluate(() => performance.timeOrigin);
  await notice.getByRole("button", { name: "立即刷新", exact: true }).click();
  await expect(notice.getByRole("alert")).toContainText("更新未能完成");
  await expect(notice).not.toContainText(/保存|同步/);
  expect(await page.evaluate(() => performance.timeOrigin)).toBe(before);
  await page.evaluate(() => (window as any).updateNoticeFixture.setWorkerFailure(false));
  await notice.getByRole("button", { name: "立即刷新", exact: true }).click();
  await expect.poll(() => page.evaluate(() => performance.timeOrigin)).not.toBe(before);
  expect(await audit(page)).toEqual({ worker: 2, guard: 0, checkpoint: 0 });
  expect(errors).toEqual([]);
  expect(unexpected).toEqual([]);
});

test("unavailable release status never shows a notice", async ({ page }) => {
  const { errors, unexpected } = await openFixture(page, "/", { status: null });
  await page.waitForTimeout(300);
  await expect(page.getByRole("status")).toHaveCount(0);
  expect(errors).toEqual([]);
  expect(unexpected).toEqual([]);
});

test("login route never renders the update notice", async ({ page }) => {
  const { errors, unexpected } = await openFixture(page, "/login");
  await page.waitForTimeout(200);
  await expect(page.getByRole("status")).toHaveCount(0);
  expect(errors).toEqual([]);
  expect(unexpected).toEqual([]);
});

test("closing the notice hides it and it does not reappear for the same release", async ({ page }) => {
  const { notice, errors, unexpected, state } = await openNotice(page, "/");
  await notice.getByRole("button", { name: "关闭更新通知", exact: true }).click();
  await expect(notice).toHaveCount(0);
  await page.evaluate(() => (window as any).updateNoticeFixture.announce());
  await page.waitForTimeout(200);
  await expect(page.getByRole("status")).toHaveCount(0);
  expect(state.seenPosts).toBe(1);
  expect(errors).toEqual([]);
  expect(unexpected).toEqual([]);
});

for (const width of [1280, 390]) for (const theme of ["light", "dark"]) {
  test(`notice fits ${width}px ${theme} and updates locale without remounting`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    const { notice, errors, unexpected } = await openNotice(page, "/share/fixture-token");
    await page.evaluate(theme => document.documentElement.classList.toggle("dark", theme === "dark"), theme);
    await expect(notice).toContainText("1.120.0");
    const before = await page.evaluate(() => performance.timeOrigin);
    for (const [locale, title, button] of [
      ["en-US", "New version ready", "Refresh now"],
      ["ja", "新しいバージョンの準備ができました", "今すぐ更新"],
      ["zh-CN", "新版本已就绪", "立即刷新"],
    ]) {
      await page.evaluate(locale => (window as any).updateNoticeFixture.setLocale(locale), locale);
      await expect(notice).toContainText(title);
      await expect(notice.getByRole("button", { name: button, exact: true })).toBeEnabled();
      const geometry = await notice.evaluate(element => {
        const r = element.getBoundingClientRect();
        return { left: r.left, right: r.right, bottom: r.bottom, width: innerWidth, height: innerHeight,
          background: getComputedStyle(element).backgroundColor, foreground: getComputedStyle(element).color };
      });
      expect(geometry.left).toBeGreaterThanOrEqual(0);
      expect(geometry.right).toBeLessThanOrEqual(geometry.width);
      expect(geometry.bottom).toBeLessThanOrEqual(geometry.height);
      await test.info().attach(`layout-${locale}`, { body: JSON.stringify(geometry), contentType: "application/json" });
    }
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(before);
    await page.screenshot({ path: test.info().outputPath(`notice-${width}-${theme}.png`) });
    await notice.getByRole("button", { name: "关闭更新通知", exact: true }).click();
    await expect(notice).toHaveCount(0);
    expect(errors).toEqual([]);
    expect(unexpected).toEqual([]);
  });
}

for (const path of ["/share/fixture-token", "/share/fixture-token/linked/fixture-memo"]) {
  test(`read-only ${path} refreshes without a workspace save/sync guard`, async ({ page }) => {
    const { notice, errors, unexpected } = await openNotice(page, path);
    await expect(notice).not.toContainText(/保存|同步/);
    await expect(notice.getByRole("button", { name: "立即刷新", exact: true })).toBeEnabled();
    const before = await page.evaluate(() => performance.timeOrigin);
    await notice.getByRole("button", { name: /刷新/ }).click();
    await expect.poll(() => page.evaluate(() => performance.timeOrigin), { timeout: 5_000 }).not.toBe(before);
    await expect.poll(() => audit(page)).toMatchObject({ worker: 1, guard: 0, checkpoint: 0 });
    expect(errors).toEqual([]);
    expect(unexpected).toEqual([]);
  });
}
