import { describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { createInstance } from "i18next";
import { getMemoSortOptions, getPinnedMemoSortOptions, sortMemos } from "./app-helpers.ts";
import { enUS as sharedEnUS } from "../../../../packages/shared/src/i18n/en-US.ts";
import { enUS } from "../i18n/resources/en-US.ts";
import { zhCN as sharedZhCN } from "../../../../packages/shared/src/i18n/zh-CN.ts";
import { ja as sharedJa } from "../../../../packages/shared/src/i18n/ja.ts";
import { zhCN } from "../i18n/resources/zh-CN.ts";
import { ja } from "../i18n/resources/ja.ts";

const sortModes = ["updated-desc", "updated-asc", "created-desc", "created-asc", "title-asc", "title-desc"];

// Check the public TypeScript contract, not a runtime duplicate of the union.
const readSortContract = (relativePath, exportName, property) => {
  const path = fileURLToPath(new URL(relativePath, import.meta.url));
  const program = ts.createProgram([path], { noResolve: true, noLib: true, types: [], strictNullChecks: true });
  const checker = program.getTypeChecker();
  const source = program.getSourceFile(path);
  const declaration = source.statements.find((statement) => statement.name?.text === exportName);
  let type = checker.getTypeAtLocation(declaration);
  if (property) {
    const symbol = type.getProperty(property);
    type = checker.getTypeOfSymbolAtLocation(symbol, declaration);
  }
  return type.types.filter((member) => member.isStringLiteral()).map((member) => member.value);
};

describe("memo sort contracts", () => {
  test("the API client accepts exactly the six memo sort modes", () => {
    expect(readSortContract("../../../../packages/client/src/index.ts", "MemoSortMode")).toEqual(sortModes);
  });

  test("desktop RPC accepts exactly the six memo sort modes", () => {
    expect(readSortContract("../../../../packages/shared/src/desktop-rpc.ts", "DesktopMemoListParams", "sort")).toEqual(sortModes);
  });

  test("the plugin query accepts exactly the six memo sort modes", () => {
    expect(readSortContract("../../../../packages/plugin-api/src/index.ts", "PluginNoteQuery", "sort")).toEqual(sortModes);
  });
});

describe("memo sort options", () => {
  test.each([
    ["zh-CN", zhCN, sharedZhCN, ["最近更新（降序）", "更新时间（升序）", "创建时间（降序）", "创建时间（升序）", "标题 A-Z（升序）", "标题 Z-A（降序）"]],
    ["ja", ja, sharedJa, ["最近の更新（降順）", "更新日時（昇順）", "作成日時（降順）", "作成日時（昇順）", "タイトル A-Z（昇順）", "タイトル Z-A（降順）"]],
  ])("%s localizes all six directions in shared and web resources", async (locale, web, shared, labels) => {
    const i18n = createInstance();
    await i18n.init({ lng: locale, resources: { [locale]: { translation: web } }, fallbackLng: false });
    expect(getMemoSortOptions(i18n.t)).toEqual(sortModes.map((value, index) => ({ value, label: labels[index] })));
    expect(getPinnedMemoSortOptions(i18n.t)).toEqual([
      { value: "drag", label: locale === "zh-CN" ? "拖拽排序" : "ドラッグ順" },
      ...sortModes.map((value, index) => ({ value, label: labels[index] })),
    ]);
    expect(web.options.memoSort).toEqual(shared.options.memoSort);
    expect([shared.options.memoSort.updatedDesc, shared.options.memoSort.createdDesc, shared.options.memoSort.titleAsc]).toEqual(
      locale === "zh-CN" ? ["最近更新", "创建时间", "标题 A-Z"] : ["最近の更新", "作成日時", "タイトル A-Z"],
    );
  });

  test("English exposes six directional choices while preserving legacy labels", async () => {
    const i18n = createInstance();
    await i18n.init({ lng: "en-US", resources: { "en-US": { translation: enUS } } });
    expect(getMemoSortOptions(i18n.t)).toEqual([
      { value: "updated-desc", label: "Recently updated (Descending)" },
      { value: "updated-asc", label: "Updated time (Ascending)" },
      { value: "created-desc", label: "Created time (Descending)" },
      { value: "created-asc", label: "Created time (Ascending)" },
      { value: "title-asc", label: "Title A-Z (Ascending)" },
      { value: "title-desc", label: "Title Z-A (Descending)" },
    ]);
    expect(getPinnedMemoSortOptions(i18n.t)).toEqual([
      { value: "drag", label: "Drag order" },
      { value: "updated-desc", label: "Recently updated (Descending)" },
      { value: "updated-asc", label: "Updated time (Ascending)" },
      { value: "created-desc", label: "Created time (Descending)" },
      { value: "created-asc", label: "Created time (Ascending)" },
      { value: "title-asc", label: "Title A-Z (Ascending)" },
      { value: "title-desc", label: "Title Z-A (Descending)" },
    ]);
    expect(sharedEnUS.options.memoSort).toMatchObject({
      updatedDesc: "Recently updated", createdDesc: "Created time", titleAsc: "Title A-Z", drag: "Drag order",
    });
    expect(enUS.options.memoSort).toEqual(sharedEnUS.options.memoSort);
  });
});

describe("web memo sorting helper", () => {
  const rows = [
    { id: "memo_a", title: "alpha", isPinned: false, createdAt: "2026-08-03", updatedAt: "2026-08-01" },
    { id: "memo_z", title: "Zulu", isPinned: false, createdAt: "2026-08-01", updatedAt: "2026-08-03" },
    { id: "memo_p", title: "Bravo", isPinned: true, createdAt: "2026-08-02", updatedAt: "2026-08-02" },
    { id: "memo_b", title: "ALPHA", isPinned: false, createdAt: "2026-08-03", updatedAt: "2026-08-01" },
  ];
  test.each([
    ["updated-desc", ["memo_p", "memo_z", "memo_b", "memo_a"]],
    ["updated-asc", ["memo_p", "memo_b", "memo_a", "memo_z"]],
    ["created-desc", ["memo_p", "memo_b", "memo_a", "memo_z"]],
    ["created-asc", ["memo_p", "memo_z", "memo_b", "memo_a"]],
    ["title-asc", ["memo_p", "memo_b", "memo_a", "memo_z"]],
    ["title-desc", ["memo_p", "memo_z", "memo_b", "memo_a"]],
  ])("%s preserves pins and descending id ties without mutating input", (sort, expected) => {
    const before = structuredClone(rows);
    expect(sortMemos(rows, sort).map((memo) => memo.id)).toEqual(expected);
    expect(rows).toEqual(before);
  });
});

const openMemoSortFixture = async (mobile = false) => {
  const { build } = await import("esbuild");
  const { chromium } = await import("@playwright/test");
  const { default: postcss } = await import("postcss");
  const { default: tailwindcss } = await import("tailwindcss");
  const { default: tailwindConfig } = await import("../../tailwind.config.ts");
  const source = `
    import React, { useState } from "react";
    import { createRoot } from "react-dom/client";
    import { createInstance } from "i18next";
    import { I18nextProvider } from "react-i18next";
    import { MemoListPane } from "../components/MemoListPane";
    import { TooltipProvider } from "../components/ui/tooltip";
    import { enUS } from "../i18n/resources/en-US";
    import { zhCN } from "../i18n/resources/zh-CN";
    import { ja } from "../i18n/resources/ja";
    import "../styles/globals.css";
    const i18n = createInstance();
    await i18n.init({ lng: "en-US", resources: {
      "en-US": { translation: enUS }, "zh-CN": { translation: zhCN }, ja: { translation: ja },
    } });
    window.sortEvents = [];
    window.pinnedSortEvents = [];
    window.fixtureI18n = i18n;
    const noop = () => {};
    function Fixture() {
      const [sortMode, setSortMode] = useState("updated-desc");
      const [pinnedSortMode, setPinnedSortMode] = useState("drag");
      const [actionsOpen, setActionsOpen] = useState(false);
      const [memos, setMemos] = useState([]);
      window.setFixtureMemos = setMemos;
      return <I18nextProvider i18n={i18n}><TooltipProvider>
        <div style={{ width: "min(360px, 100vw)", height: "100vh" }}>
          <MemoListPane notebooks={[]} memos={memos} totalMemoCount={memos.length} selectedMemoIds={new Set()}
            view="notebook" search="" searchFocusToken={0} filterMode="all" sortMode={sortMode}
            pinnedSortMode={pinnedSortMode}
            onSortModeChange={(value) => { window.sortEvents.push(value); setSortMode(value); }}
            onPinnedSortModeChange={(value) => { window.pinnedSortEvents.push(value); setPinnedSortMode(value); }}
            onReorderPinnedMemo={noop}
            onLoadMoreMemos={noop} onFilterModeChange={noop} onSearch={noop}
            mobileListActionsOpen={actionsOpen} setMobileListActionsOpen={setActionsOpen}
            setMobileMoreOpen={noop} setMobileMoveOpen={noop} onCancelMobileSearch={noop}
            onCreateMemo={noop} onOpenNotebookPicker={noop} onRetry={noop} />
        </div><output id="sort-mode">{sortMode}</output><output id="pinned-sort-mode">{pinnedSortMode}</output>
      </TooltipProvider></I18nextProvider>;
    }
    const root = createRoot(document.getElementById("root"));
    root.render(<Fixture />);
    window.disposeFixture = () => root.unmount();
  `;
  const result = await build({
    stdin: { contents: source, resolveDir: fileURLToPath(new URL(".", import.meta.url)), loader: "tsx" },
    bundle: true, write: false, outdir: "memo-sort-fixture", format: "esm", platform: "browser", logLevel: "silent",
    tsconfig: fileURLToPath(new URL("../../../../tsconfig.json", import.meta.url)),
    define: { "process.env.NODE_ENV": '"test"', "import.meta.env": "{}" },
  });
  const bundle = result.outputFiles.find((file) => file.path.endsWith(".js")).text;
  const css = await postcss([tailwindcss({ ...tailwindConfig, content: [
    { raw: source, extension: "tsx" }, fileURLToPath(new URL("../components/**/*.{ts,tsx}", import.meta.url)),
  ] })]).process(result.outputFiles.find((file) => file.path.endsWith(".css")).text, { from: undefined });
  const unexpectedRequests = [];
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === "/fixture.js") return new Response(bundle, { headers: { "content-type": "text/javascript" } });
    if (path === "/fixture.css") return new Response(css.css, { headers: { "content-type": "text/css" } });
    if (path === "/") return new Response('<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="data:,"><link rel="stylesheet" href="/fixture.css"></head><body><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>', { headers: { "content-type": "text/html" } });
    unexpectedRequests.push(path);
    return new Response("Unexpected fixture request", { status: 404 });
  } });
  let browser;
  try {
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: mobile ? 390 : 1280, height: 900 }, hasTouch: mobile, isMobile: mobile });
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
    page.on("requestfailed", (request) => errors.push(request.url()));
    await page.goto(`http://127.0.0.1:${server.port}/`);
    await page.locator("#sort-mode").waitFor();
    return { page, errors, unexpectedRequests, async close() {
      await page.evaluate(() => window.disposeFixture());
      await browser.close();
      server.stop(true);
    } };
  } catch (error) {
    await browser?.close();
    server.stop(true);
    throw error;
  }
};

describe("memo sort menu in Chromium", () => {
  // Browser binaries are optional in the normal unit gate. Execute explicitly:
  // EDGE_EVER_MEMO_SORT_BROWSER_TEST=1 bun test apps/web/src/lib/app-helpers.memo-sort.test.mjs
  const browserTest = process.env.EDGE_EVER_MEMO_SORT_BROWSER_TEST === "1" ? test : test.skip;
  browserTest("desktop menu nests pinned and other sorts in hover submenus without truncating labels", async () => {
    const fixture = await openMemoSortFixture();
    try {
      const { page } = fixture;
      const trigger = page.getByRole("button", { name: /^Sort:/ });
      expect(await trigger.getAttribute("title")).toBeNull();
      await trigger.focus();
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("Tab");
      expect(await trigger.evaluate((element) => document.activeElement === element)).toBe(true);
      await page.getByRole("tooltip", { name: "Sort: Recently updated (Descending)", exact: true }).waitFor({ timeout: 15000 });
      await trigger.click();
      const menu = page.locator('[role="menu"]:has([data-sort-trigger])');
      await menu.waitFor();
      expect(await menu.locator("[data-sort-trigger]").count()).toBe(2);
      expect(await menu.locator('[role="menuitem"]:not([aria-haspopup])').count()).toBe(0);
      const pinnedSubmenu = page.locator('[data-sort-section="pinned"]');
      const regularSubmenu = page.locator('[data-sort-section="regular"]');
      await menu.locator('[data-sort-trigger="pinned"]').hover();
      await pinnedSubmenu.waitFor();
      expect(await pinnedSubmenu.locator('[role="menuitem"]').count()).toBe(7);
      expect(await pinnedSubmenu.locator("svg.text-emerald-600").count()).toBe(1);
      expect(await pinnedSubmenu.locator("span").evaluateAll((labels) => labels.every((label) => label.scrollWidth <= label.clientWidth))).toBe(true);
      await menu.locator('[data-sort-trigger="regular"]').hover();
      await regularSubmenu.waitFor();
      await page.waitForFunction(() => !document.querySelector('[data-sort-section="pinned"]'));
      expect(await regularSubmenu.locator('[role="menuitem"]').count()).toBe(6);
      expect(await regularSubmenu.locator("svg.text-emerald-600").count()).toBe(1);
      expect(await regularSubmenu.locator("span").evaluateAll((labels) => labels.every((label) => label.scrollWidth <= label.clientWidth))).toBe(true);
      for (const mode of sortModes) {
        const index = sortModes.indexOf(mode);
        if (index > 0) {
          await trigger.click();
          await page.locator('[data-sort-trigger="regular"]').waitFor();
          await page.locator('[data-sort-trigger="regular"]').hover();
          await regularSubmenu.waitFor();
        }
        await regularSubmenu.locator('[role="menuitem"]').nth(index).click();
        await page.waitForFunction(() => !document.querySelector('[role="menu"]'));
        await page.waitForFunction((value) => document.querySelector("#sort-mode").textContent === value, mode);
      }
      expect(await page.evaluate(() => window.sortEvents)).toEqual(sortModes);
      expect(await page.evaluate(() => document.querySelector("#pinned-sort-mode").textContent)).toBe("drag");
      await trigger.click();
      await page.locator('[data-sort-trigger="pinned"]').hover();
      await pinnedSubmenu.waitFor();
      await pinnedSubmenu.locator('[role="menuitem"]').nth(1).click();
      await page.waitForFunction(() => document.querySelector("#pinned-sort-mode").textContent === "updated-desc");
      expect(await page.evaluate(() => window.pinnedSortEvents)).toEqual(["updated-desc"]);
      expect(fixture.errors).toEqual([]);
      expect(fixture.unexpectedRequests).toEqual([]);
    } finally {
      await fixture.close();
    }
  }, 60000);

  browserTest("mobile web sheet exposes and selects all six directions with trusted taps", async () => {
    const fixture = await openMemoSortFixture(true);
    try {
      const { page } = fixture;
      expect(await page.evaluate(() => window.innerWidth)).toBe(390);
      await page.getByRole("button", { name: enUS.memoList.listOptions, exact: true }).tap();
      const i18n = createInstance();
      await i18n.init({ lng: "en-US", resources: { "en-US": { translation: enUS } } });
      const options = getMemoSortOptions(i18n.t);
      await page.locator('[data-sort-section="pinned"]').getByRole("button").first().waitFor();
      expect(await page.locator('[data-sort-section="pinned"]').getByRole("button").count()).toBe(7);
      const regularSection = page.locator('[data-sort-section="regular"]');
      expect(await regularSection.getByRole("button").count()).toBe(6);
      for (const option of options) {
        const button = regularSection.getByRole("button", { name: option.label, exact: true });
        await button.waitFor();
        expect(await button.locator("span").first().evaluate((label) => label.scrollWidth <= label.clientWidth)).toBe(true);
        await button.tap();
        await page.waitForFunction((value) => document.querySelector("#sort-mode").textContent === value, option.value);
        expect(await button.getAttribute("aria-pressed")).toBe("true");
      }
      expect(await page.evaluate(() => window.sortEvents)).toEqual(sortModes);
      expect(fixture.errors).toEqual([]);
      expect(fixture.unexpectedRequests).toEqual([]);
    } finally {
      await fixture.close();
    }
  }, 60000);

  browserTest("context sort submenus expose both sections and select the requested mode", async () => {
    const fixture = await openMemoSortFixture();
    try {
      const { page } = fixture;
      await page.evaluate(() => window.setFixtureMemos([{
        id: "sort-memo", notebookId: "inbox", title: "Sort fixture", excerpt: "Body", tags: [],
        theme: null, status: null, isPinned: false, isArchived: false, isDeleted: false, revision: 1,
        createdAt: "2026-08-01T00:00:00.000Z", updatedAt: "2026-08-02T00:00:00.000Z", deletedAt: null,
      }]));
      const contextMenu = page.locator("[data-memo-actions-menu]");
      await page.locator('[data-memo-id="sort-memo"] button').first().click({ button: "right" });
      await contextMenu.waitFor();
      expect(await contextMenu.locator("[data-sort-trigger]").count()).toBe(2);
      await contextMenu.locator('[data-sort-trigger="regular"]').hover();
      const options = page.locator('[data-sort-section="regular"] [role="menuitem"]');
      await options.nth(5).waitFor();
      expect(await options.count()).toBe(6);
      expect(await options.locator("span").evaluateAll((labels) => labels.every((label) => label.scrollWidth <= label.clientWidth))).toBe(true);
      await options.nth(5).click();
      await page.waitForFunction(() => document.querySelector("#sort-mode").textContent === "title-desc");
      expect(await page.evaluate(() => window.sortEvents)).toEqual(["title-desc"]);

      await page.locator('[data-memo-id="sort-memo"] button').first().click({ button: "right" });
      await contextMenu.locator('[data-sort-trigger="pinned"]').hover();
      const pinnedOptions = page.locator('[data-sort-section="pinned"] [role="menuitem"]');
      await pinnedOptions.nth(5).waitFor();
      expect(await pinnedOptions.count()).toBe(7);
      expect(await pinnedOptions.locator("span").evaluateAll((labels) => labels.every((label) => label.scrollWidth <= label.clientWidth))).toBe(true);
      await pinnedOptions.nth(5).click();
      await page.waitForFunction(() => document.querySelector("#pinned-sort-mode").textContent === "title-asc");
      expect(await page.evaluate(() => window.pinnedSortEvents)).toEqual(["title-asc"]);
      expect(fixture.errors).toEqual([]);
    } finally {
      await fixture.close();
    }
  }, 60000);
});
