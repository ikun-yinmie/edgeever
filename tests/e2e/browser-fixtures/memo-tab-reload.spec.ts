import { createServer, type Server } from "node:http";
import { build } from "esbuild";
import postcss from "postcss";
import tailwindcss from "tailwindcss";
import webTailwind from "../../../apps/web/tailwind.config";
import { expect, test, type Page } from "@playwright/test";

// Real production tabs, Radix menu, i18n and asynchronous reload handling.
// Only the repository boundary is in memory: no app, accounts, API or database.
let server: Server;
let url: string;

test.beforeAll(async () => {
  test.setTimeout(120_000); // Cold bundling only; interaction assertions keep the normal deadline.
  const { outputFiles } = await build({
    stdin: {
      contents: `
        import React, { StrictMode, useState } from 'react';
        import { createRoot } from 'react-dom/client';
        import i18next from 'i18next';
        import { I18nextProvider } from 'react-i18next';
        import { MemoTabsBar } from './apps/web/src/components/MemoTabsBar';
        import { TooltipProvider } from './apps/web/src/components/ui/tooltip';
        import { zhCN } from './packages/shared/src/i18n/zh-CN';
        import { enUS } from './packages/shared/src/i18n/en-US';
        import { ja } from './packages/shared/src/i18n/ja';
        import './apps/web/src/styles/globals.css';
        const locale = i18next.createInstance();
        await locale.init({ lng: 'zh-CN', resources: {
          'zh-CN': { translation: zhCN }, 'en-US': { translation: enUS }, ja: { translation: ja }
        }, interpolation: { escapeValue: false } });
        const waiting = new Map();
        window.reloadFixture = {
          calls: [], errors: [], settle: (id, fail = false) => {
            const request = waiting.get(id);
            if (!request) throw new Error('No pending request: ' + id);
            waiting.delete(id);
            fail ? request.reject(new Error('fixture read failed')) : request.resolve();
          }, locale: lang => locale.changeLanguage(lang)
        };
        window.addEventListener('error', event => window.reloadFixture.errors.push(event.message));
        window.addEventListener('unhandledrejection', event => window.reloadFixture.errors.push(String(event.reason)));
        const logError = console.error;
        console.error = (...args) => { window.reloadFixture.errors.push(args.map(String).join(' ')); logError(...args); };
        const root = createRoot(document.querySelector('#root'));
        function Fixture() {
          const [active, setActive] = useState('a');
          const [mounted, setMounted] = useState(true);
          window.reloadFixture.unmount = () => setMounted(false);
          const reload = id => {
            window.reloadFixture.calls.push(id);
            return new Promise((resolve, reject) => waiting.set(id, { resolve, reject }));
          };
          return <>
            {mounted && <MemoTabsBar tabs={[{ id: 'a', title: 'Alpha' }, { id: 'b', title: 'Beta' }]}
              activeMemoId={active} onSelect={setActive} onReload={reload}
              onClose={() => {}} onCloseAll={() => {}} onCloseOthers={() => {}}
              onOpenInNewWindow={() => {}} onReorder={() => {}} />}
            <textarea aria-label="Editor" defaultValue="Editable draft" />
          </>;
        }
        root.render(<StrictMode><I18nextProvider i18n={locale}><TooltipProvider><Fixture /></TooltipProvider></I18nextProvider></StrictMode>);
      `,
      resolveDir: process.cwd(), loader: "tsx",
    },
    bundle: true, write: false, format: "esm", platform: "browser", outdir: "memo-tab-reload",
    jsx: "automatic", define: { "process.env.NODE_ENV": '"development"' },
    tsconfig: "apps/web/tsconfig.json",
  });
  const script = outputFiles.find(file => file.path.endsWith(".js"))!.text;
  const rawCss = outputFiles.find(file => file.path.endsWith(".css"))!.text;
  const css = (await postcss([tailwindcss({
    ...webTailwind,
    content: ["./apps/web/src/components/MemoTabsBar.tsx", "./apps/web/src/components/ui/{context-menu,tooltip}.tsx"],
  })]).process(rawCss, { from: undefined })).css;
  server = createServer((request, response) => {
    if (request.url === "/fixture.js") {
      response.setHeader("Content-Type", "text/javascript"); response.end(script);
    } else if (request.url === "/fixture.css") {
      response.setHeader("Content-Type", "text/css"); response.end(css);
    } else {
      response.setHeader("Content-Type", "text/html");
      response.end('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><link rel="stylesheet" href="/fixture.css"><div id="root"></div><script type="module" src="/fixture.js"></script></html>');
    }
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Reload fixture did not bind");
  url = `http://127.0.0.1:${address.port}`;
});

test.afterAll(async () => {
  if (server) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
});

const ready = async (page: Page) => {
  await page.route("**/*", route => new URL(route.request().url()).origin === url ? route.continue() : route.abort());
  await page.goto(url);
  await expect(page.getByRole("tab", { name: "Beta", exact: true })).toBeVisible();
};
const state = (page: Page) => page.evaluate(() => ({ calls: (window as any).reloadFixture.calls, errors: (window as any).reloadFixture.errors }));
const settle = (page: Page, id: string, fail = false) => page.evaluate(({ id, fail }) => (window as any).reloadFixture.settle(id, fail), { id, fail });
const reload = async (page: Page, title: string) => {
  await page.getByRole("tab", { name: title, exact: true }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "重新加载笔记", exact: true }).click();
};

test("failed reads clear busy state, announce failure without a modal and allow repeated retries", async ({ page }) => {
  await ready(page);
  for (let attempt = 0; attempt < 2; attempt++) {
    await reload(page, "Beta");
    await expect(page.getByRole("status")).not.toContainText("未能重新读取");
    await settle(page, "b", true);
    await expect(page.getByRole("status")).toContainText("Beta：未能重新读取笔记，请从标签菜单重试。");
    if (attempt === 0) await page.screenshot({ path: test.info().outputPath("reload-failure.png") });
    await expect(page.getByRole("tab", { name: "Beta", exact: true })).not.toHaveAttribute("aria-busy", "true");
    await expect(page.getByRole("dialog")).toHaveCount(0);
  }
  await reload(page, "Beta");
  await settle(page, "b");
  await expect(page.getByRole("status")).toContainText("已重新读取笔记");
  await expect(page.getByRole("status")).not.toContainText("未能重新读取");
  expect((await state(page)).calls).toEqual(["b", "b", "b"]);
  expect((await state(page)).errors).toEqual([]);
});

test("unchanged successful reads give transient accessible feedback without blocking the editor", async ({ page }) => {
  await ready(page);
  await reload(page, "Beta");
  await settle(page, "b");
  const status = page.getByRole("status");
  await expect(status).toContainText("Beta：已重新读取笔记");
  await expect(status).toHaveAttribute("aria-live", "polite");
  await page.screenshot({ path: test.info().outputPath("reload-success.png") });
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("textbox", { name: "Editor" }).fill("Still editable");
  await reload(page, "Beta");
  await expect(status).not.toContainText("已重新读取笔记");
  await settle(page, "b");
  await expect(status).toContainText("Beta：已重新读取笔记");
  await expect(status).toBeEmpty({ timeout: 6000 });
  await expect(page.getByRole("tab", { name: "Alpha", exact: true })).toHaveAttribute("aria-selected", "true");
  expect((await state(page)).calls).toEqual(["b", "b"]);
  expect((await state(page)).errors).toEqual([]);
});

test("background reload animates only its tab, disables repeats and never changes selection", async ({ page }) => {
  await ready(page);
  await reload(page, "Beta");
  const beta = page.getByRole("tab", { name: "Beta", exact: true });
  const alpha = page.getByRole("tab", { name: "Alpha", exact: true });
  await expect(beta).toHaveAttribute("aria-busy", "true");
  await expect(beta.locator("svg.animate-spin")).toHaveCSS("animation-name", "spin");
  await expect(alpha).toHaveAttribute("aria-selected", "true");
  await expect(alpha).not.toHaveAttribute("aria-busy", "true");
  await beta.click({ button: "right" });
  const pendingItem = page.getByRole("menuitem", { name: /重新读取/ });
  await expect(pendingItem).toHaveAttribute("aria-disabled", "true");
  await expect(pendingItem).toHaveAttribute("aria-busy", "true");
  await expect(pendingItem.locator("svg.animate-spin")).toHaveCSS("animation-name", "spin");
  await page.screenshot({ path: test.info().outputPath("reload-pending.png") });
  await page.keyboard.press("Enter");
  expect((await state(page)).calls).toEqual(["b"]);
  await page.keyboard.press("Escape");
  await settle(page, "b");
  await expect(beta).not.toHaveAttribute("aria-busy", "true");
  await expect(beta.locator("svg.animate-spin")).toHaveCount(0);
  await expect(alpha).toHaveAttribute("aria-selected", "true");
  expect((await state(page)).errors).toEqual([]);
});

test("overflow entries retain the pending state when a reloading background tab becomes hidden", async ({ page }) => {
  await ready(page);
  await reload(page, "Beta");
  await page.setViewportSize({ width: 180, height: 720 });
  await page.getByRole("button", { name: "更多页签", exact: true }).click();
  const entry = page.locator('[data-overflow-memo-tab-id="b"]');
  await expect(entry).toHaveAttribute("aria-busy", "true");
  await expect(entry.locator("svg.animate-spin")).toHaveCSS("animation-name", "spin");
  await page.keyboard.press("Escape");
  await settle(page, "b");
  await expect(page.getByRole("status")).toContainText("Beta：已重新读取笔记");
  expect((await state(page)).calls).toEqual(["b"]);
  expect((await state(page)).errors).toEqual([]);
});

test("locale rerenders preserve single-flight work and use the current language on completion", async ({ page }) => {
  await ready(page);
  await reload(page, "Beta");
  await page.evaluate(() => (window as any).reloadFixture.locale("en-US"));
  const beta = page.getByRole("tab", { name: "Beta", exact: true });
  await beta.click({ button: "right" });
  const item = page.getByRole("menuitem", { name: "Rereading…", exact: true });
  await expect(item).toHaveAttribute("aria-disabled", "true");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Escape");
  expect((await state(page)).calls).toEqual(["b"]);
  await settle(page, "b");
  await expect(page.getByRole("status")).toHaveText("Beta: Note reread.");
  await page.evaluate(() => (window as any).reloadFixture.locale("ja"));
  await beta.click({ button: "right" });
  await page.getByRole("menuitem", { name: "ノートを再読み込み", exact: true }).click();
  await settle(page, "b", true);
  await expect(page.getByRole("status")).toHaveText("Beta：再読み込みできませんでした。タブメニューから再試行してください。");
  expect((await state(page)).calls).toEqual(["b", "b"]);
  expect((await state(page)).errors).toEqual([]);
});

test("different notes can finish out of order without clearing another note's busy state", async ({ page }) => {
  await ready(page);
  await reload(page, "Alpha");
  await reload(page, "Beta");
  await settle(page, "b", true);
  await expect(page.getByRole("tab", { name: "Beta", exact: true })).toHaveAttribute("aria-busy", "false");
  await expect(page.getByRole("tab", { name: "Alpha", exact: true })).toHaveAttribute("aria-busy", "true");
  await settle(page, "a");
  await expect(page.getByRole("status")).toContainText("Alpha：已重新读取笔记");
  await expect(page.getByRole("status")).toContainText("Beta：未能重新读取笔记");
  await expect(page.getByRole("tab", { name: "Alpha", exact: true })).toHaveAttribute("aria-selected", "true");
  expect((await state(page)).calls).toEqual(["a", "b"]);
  expect((await state(page)).errors).toEqual([]);
});

for (const fail of [false, true]) {
  test(`unmount removes visible feedback and safely ignores late ${fail ? "failure" : "success"}`, async ({ page }) => {
    await ready(page);
    await reload(page, "Alpha");
    await settle(page, "a");
    await expect(page.getByRole("status")).toContainText("Alpha：已重新读取笔记");
    await reload(page, "Beta");
    await page.evaluate(() => (window as any).reloadFixture.unmount());
    await expect(page.getByRole("tablist")).toHaveCount(0);
    await expect(page.getByRole("status")).toHaveCount(0);
    await settle(page, "b", fail);
    await page.getByRole("textbox", { name: "Editor" }).fill("Still editable after unmount");
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await expect(page.getByRole("status")).toHaveCount(0);
    expect((await state(page)).errors).toEqual([]);
  });
}
