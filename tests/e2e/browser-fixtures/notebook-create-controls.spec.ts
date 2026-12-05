import { createServer, type Server } from "node:http";
import { readFileSync, writeFileSync } from "node:fs";
import { build } from "esbuild";
import postcss from "postcss";
import tailwindcss from "tailwindcss";
import webTailwind from "../../../apps/web/tailwind.config";
import { expect, test, type Page } from "@playwright/test";

// Compile the actual split-control JSX rather than maintaining a copied toolbar.
// Real Radix wrappers, locale and CSS; callbacks stay in memory, with no API/DB.
let server: Server;
let url: string;

test.beforeAll(async () => {
  const source = readFileSync("apps/web/src/components/NotebookPane.tsx", "utf8");
  const start = source.indexOf('<div className="hidden shrink-0 px-3 pb-2 pt-2 lg:block">');
  const end = source.indexOf("      <div\n        ref={notebookScrollRef}", start);
  const itemsStart = source.indexOf("const CreateMemoTypeItems =");
  const itemsEnd = source.indexOf("const getSyncStatusLabel =", itemsStart);
  if (start < 0 || end <= start || itemsStart < 0 || itemsEnd <= itemsStart) {
    throw new Error("NotebookPane fixture could not locate the production controls");
  }
  const control = source.slice(start, end);
  const items = source.slice(itemsStart, itemsEnd);
  const { outputFiles } = await build({
    stdin: {
      contents: `
        import React from 'react';
        import { createRoot } from 'react-dom/client';
        import i18next from 'i18next';
        import { I18nextProvider, useTranslation } from 'react-i18next';
        import { Plus, ChevronDown, Search, FileText, PenLine, Network, Workflow, Boxes } from 'lucide-react';
        import { zhCN } from './apps/web/src/i18n/resources/zh-CN';
        import { Tooltip, TooltipTrigger, TooltipProvider, TooltipContent } from './apps/web/src/components/ui/tooltip';
        import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } from './apps/web/src/components/ui/dropdown-menu';
        import './apps/web/src/styles/globals.css';
        const locale = i18next.createInstance();
        locale.init({ lng: 'zh-CN', resources: { 'zh-CN': { translation: zhCN } }, interpolation: { escapeValue: false } });
        window.controlState = { created: [], searches: 0, selections: [], events: [], presses: 0, errors: [] };
        document.addEventListener('pointerdown', () => { window.controlState.presses++; }, true);
        document.addEventListener('selectionchange', () => {
          const text = window.getSelection()?.toString();
          if (text) window.controlState.selections.push(text);
        });
        document.addEventListener('mousedown', event => {
          window.controlState.events.push({ detail: event.detail, target: event.target.tagName, prevented: event.defaultPrevented });
        }, true);
        window.addEventListener('error', event => window.controlState.errors.push(event.message));
        ${items}
        function Fixture() {
          const { t } = useTranslation();
          const canCreateMemo = !new URLSearchParams(location.search).has('disabled');
          const isCreatingMemo = false;
          const onCreateMemo = kind => window.controlState.created.push(kind || 'normal');
          const onSearchMemos = () => window.controlState.searches++;
          return <>
            <aside style={{ width: Number(new URLSearchParams(location.search).get('width') || 280), margin: 24 }}>
              ${control}
            </aside>
            <p style={{ margin: 24, marginTop: 140 }}><span data-testid="copyable-content">CopyableContent</span></p>
            <textarea aria-label="笔记正文" defaultValue="Selectable editor text" />
          </>;
        }
        createRoot(document.querySelector('#root')).render(<I18nextProvider i18n={locale}><Fixture /></I18nextProvider>);
      `,
      resolveDir: process.cwd(), loader: "tsx",
    },
    bundle: true, write: false, format: "iife", platform: "browser", outdir: "notebook-controls",
    jsx: "automatic", define: { "process.env.NODE_ENV": '"development"' },
  });
  const script = outputFiles.find(file => file.path.endsWith(".js"))!.text;
  const rawCss = outputFiles.find(file => file.path.endsWith(".css"))!.text;
  const css = (await postcss([tailwindcss({
    ...webTailwind,
    content: [
      "./apps/web/src/components/NotebookPane.tsx",
      "./apps/web/src/components/ui/dropdown-menu.tsx",
      "./apps/web/src/components/ui/tooltip.tsx",
    ],
  })]).process(rawCss, { from: undefined })).css;
  server = createServer((request, response) => {
    if (request.url === "/fixture.js") {
      response.setHeader("Content-Type", "text/javascript"); response.end(script);
    } else if (request.url === "/fixture.css") {
      response.setHeader("Content-Type", "text/css"); response.end(css);
    } else {
      response.setHeader("Content-Type", "text/html");
      response.end('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><link rel="stylesheet" href="/fixture.css"><div id="root"></div><script src="/fixture.js"></script></html>');
    }
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Notebook controls fixture did not bind");
  url = `http://127.0.0.1:${address.port}`;
});

test.afterAll(async () => {
  if (server) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
});

const ready = async (page: Page, query = "") => {
  await page.route("**/*", route => {
    if (new URL(route.request().url()).origin === url) return route.continue();
    return route.abort();
  });
  await page.goto(`${url}/${query}`);
  await expect(page.getByRole("button", { name: "选择笔记类型", exact: true })).toBeVisible();
};
const state = (page: Page) => page.evaluate(() => (window as any).controlState);

for (const theme of ["light", "dark"]) {
  for (const width of [180, 280, 420]) {
    test(`rapid arrow multi-clicks do not select search or portaled tooltip text (${theme}, sidebar ${width})`, async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 800 });
      await ready(page, `?width=${width}`);
      await page.evaluate(dark => document.documentElement.classList.toggle("dark", dark), theme === "dark");
      const arrow = page.getByRole("button", { name: "选择笔记类型", exact: true });
      const search = page.getByRole("button", { name: "搜索笔记", exact: true });
      const box = (await arrow.boundingBox())!;
      const searchBox = (await search.boundingBox())!;
      expect(searchBox.x).toBeGreaterThan(box.x + box.width);
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      await page.mouse.move(x, y);
      await expect(page.getByRole("tooltip")).toContainText("更多类型");
      await page.mouse.dblclick(x, y, { delay: 30 });
      expect((await state(page)).presses).toBe(2);
      await expect.poll(async () => (await state(page)).events.some((event: { detail: number }) => event.detail === 2)).toBe(true);
      expect((await state(page)).selections).toEqual([]);
      expect(await page.evaluate(() => window.getSelection()?.toString())).toBe("");
      for (let count = 0; count < 4; count++) {
        await page.mouse.click(x, y, { clickCount: 3, delay: 30 });
        expect((await state(page)).selections).toEqual([]);
      }
      const result = await state(page);
      expect(result.searches).toBe(0);
      expect(result.created).toEqual([]);
      expect(result.errors).toEqual([]);
      const reportPath = test.info().outputPath("native-click-selection-report.json");
      writeFileSync(reportPath, JSON.stringify({ theme, width, arrow: box, search: searchBox, ...result }));
      await test.info().attach("native-click-selection-report", { path: reportPath, contentType: "application/json" });
      if (theme === "light" && width === 280) {
        const screenshotPath = test.info().outputPath("split-controls.png");
        await page.screenshot({ path: screenshotPath });
        await test.info().attach("split-controls", { path: screenshotPath, contentType: "image/png" });
      }
    });
  }
}

test("single clicks, menu actions, keyboard dismissal and adjacent search still work", async ({ page }) => {
  await ready(page);
  const arrow = page.getByRole("button", { name: "选择笔记类型", exact: true });
  await arrow.click();
  await expect(page.getByRole("menu")).toBeVisible();
  await expect(page.locator("body")).not.toHaveCSS("pointer-events", "none");
  await arrow.click();
  await expect(page.getByRole("menu")).toHaveCount(0);
  await arrow.click();
  await expect(page.getByRole("menu")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(arrow).toBeFocused();
  await arrow.press("ArrowDown");
  await expect(page.getByRole("menuitem", { name: "普通笔记", exact: true })).toBeFocused();
  await page.keyboard.press("Enter");
  expect((await state(page)).created).toEqual(["normal"]);
  await expect(page.getByRole("menu")).toHaveCount(0);
  await arrow.click();
  await page.getByRole("menuitem", { name: "思维导图", exact: true }).click();
  expect((await state(page)).created).toEqual(["normal", "mind-map"]);
  await expect(page.getByRole("menu")).toHaveCount(0);
  await arrow.click();
  await expect(page.getByRole("menu")).toBeVisible();
  await page.getByRole("button", { name: "搜索笔记", exact: true }).click();
  await expect(page.getByRole("menu")).toHaveCount(0);
  expect((await state(page)).searches).toBe(1);
  await page.getByTestId("copyable-content").dblclick();
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe("CopyableContent");
  const editor = page.getByRole("textbox", { name: "笔记正文", exact: true });
  await editor.selectText();
  expect(await editor.evaluate((element: HTMLTextAreaElement) => element.selectionEnd - element.selectionStart)).toBe(22);
});

test("disabled creation controls do not open or create, while search stays available", async ({ page }) => {
  await ready(page, "?disabled");
  await expect(page.getByRole("button", { name: "新建笔记", exact: true })).toBeDisabled();
  await expect(page.getByRole("button", { name: "选择笔记类型", exact: true })).toBeDisabled();
  await page.getByRole("button", { name: "搜索笔记", exact: true }).click();
  expect((await state(page)).searches).toBe(1);
  expect((await state(page)).created).toEqual([]);
  await expect(page.getByRole("menu")).toHaveCount(0);
});
