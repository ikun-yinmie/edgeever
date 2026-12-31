import { createServer, type Server } from "node:http";
import { resolve } from "node:path";
import { build } from "esbuild";
import postcss from "postcss";
import tailwindcss from "tailwindcss";
import { expect, test, type Page } from "@playwright/test";
import webTailwind from "../../../apps/web/tailwind.config";
import { enUS } from "../../../apps/web/src/i18n/resources/en-US";
import "./memo-sort.fixture-types";

const sortModes = ["updated-desc", "updated-asc", "created-desc", "created-asc", "title-asc", "title-desc"];
const labels = [
  "Recently updated (Descending)", "Updated time (Ascending)",
  "Created time (Descending)", "Created time (Ascending)",
  "Title A-Z (Ascending)", "Title Z-A (Descending)",
];
const pinnedSortModes = ["drag", ...sortModes];
const pinnedLabels = ["Drag order", ...labels];
let server: Server;
let url: string;
let browserErrors: string[];
let blockedRequests: string[];

// Bundle the production list component into an isolated, loopback-only fixture.
test.beforeAll(async () => {
  test.setTimeout(120_000);
  const root = process.cwd();
  const [javascript, stylesheet] = await Promise.all([
    build({
      entryPoints: [resolve(root, "tests/e2e/browser-fixtures/memo-sort.fixture.tsx")],
      bundle: true, write: false, format: "esm", platform: "browser", jsx: "automatic",
      outdir: "memo-sort-fixture-script",
      define: { "process.env.NODE_ENV": '"development"' },
      loader: { ".woff": "dataurl", ".woff2": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" },
      tsconfig: resolve(root, "apps/web/tsconfig.json"),
    }),
    build({
      entryPoints: [resolve(root, "apps/web/src/styles/globals.css")],
      bundle: true, write: false, outdir: "memo-sort-fixture-output", platform: "browser",
      loader: { ".woff": "dataurl", ".woff2": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" },
    }),
  ]);
  const css = await postcss([tailwindcss({
    ...webTailwind,
    content: [resolve(root, "apps/web/src/**/*.{ts,tsx}")],
  })]).process(stylesheet.outputFiles[0]!.text, { from: undefined });
  const script = javascript.outputFiles.find((file) => file.path.endsWith(".js"))!.text;
  server = createServer((request, response) => {
    if (request.method !== "GET" || !["/", "/fixture.js", "/fixture.css", "/favicon.ico"].includes(request.url ?? "")) {
      response.writeHead(404).end("Fixture route not found");
      return;
    }
    response.setHeader("Cache-Control", "no-store");
    if (request.url === "/favicon.ico") return void response.writeHead(204).end();
    if (request.url === "/fixture.js") {
      response.setHeader("Content-Type", "text/javascript; charset=utf-8");
      response.end(script);
    } else if (request.url === "/fixture.css") {
      response.setHeader("Content-Type", "text/css; charset=utf-8");
      response.end(css.css);
    } else {
      response.setHeader("Content-Type", "text/html; charset=utf-8");
      response.end('<!doctype html><html lang="en-US"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/fixture.css"><div id="root"></div><script type="module" src="/fixture.js"></script></html>');
    }
  });
  await new Promise<void>((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Memo sort fixture did not bind");
  url = `http://127.0.0.1:${address.port}`;
});

test.afterAll(async () => {
  if (server) await new Promise<void>((resolveClose, reject) => server.close((error) => error ? reject(error) : resolveClose()));
});

const ready = async (page: Page) => {
  browserErrors = [];
  blockedRequests = [];
  page.on("pageerror", (error) => browserErrors.push(error.message));
  page.on("console", (message) => { if (message.type() === "error") browserErrors.push(message.text()); });
  await page.route("**/*", (route) => {
    const request = route.request();
    if (new URL(request.url()).origin === url && request.method() === "GET") return route.continue();
    blockedRequests.push(`${request.method()} ${request.url()}`);
    return route.abort("blockedbyclient");
  });
  await page.goto(url);
  await expect(page.locator("html")).toHaveAttribute("data-fixture-ready", "true");
  await expect(page.locator("#sort-mode")).toHaveText("updated-desc");
  await expect(page.locator("#pinned-sort-mode")).toHaveText("drag");
};

const expectCleanFixture = () => {
  expect(browserErrors, "production component has no browser errors").toEqual([]);
  expect(blockedRequests, "fixture does not access APIs, databases, accounts, or external origins").toEqual([]);
};

const seedSortFixtureMemos = (page: Page) => page.evaluate(() => window.memoSortFixture.setMemos(
  [
    ["pin-a", "Alpha pin", true, "2026-08-05", "2026-08-01"],
    ["pin-b", "Zulu pin", true, "2026-08-04", "2026-08-04"],
    ["pin-c", "Bravo pin", true, "2026-08-03", "2026-08-05"],
    ["plain-a", "Alpha", false, "2026-08-02", "2026-08-02"],
    ["plain-b", "Bravo", false, "2026-08-01", "2026-08-01"],
  ].map(([id, title, isPinned, createdAt, updatedAt]) => ({
    id: String(id), title: String(title), isPinned: Boolean(isPinned),
    createdAt: `${createdAt}T00:00:00.000Z`, updatedAt: `${updatedAt}T00:00:00.000Z`,
    notebookId: "inbox", excerpt: "Body", tags: [], theme: null, status: null,
    isArchived: false, isDeleted: false, revision: 1, deletedAt: null,
  })),
));

test("desktop toolbar exposes and selects all six localized directions", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await ready(page);
  const trigger = page.getByRole("button", { name: /^Sort:/ });
  expect(await trigger.getAttribute("title")).toBeNull();
  await page.locator("body").click({ position: { x: 1200, y: 850 } });
  let focused = false;
  for (let attempt = 0; attempt < 20 && !focused; attempt += 1) {
    await page.keyboard.press("Tab");
    focused = await trigger.evaluate((element) => document.activeElement === element);
  }
  expect(focused, "keyboard navigation reaches the sort trigger").toBe(true);
  await expect(trigger).toBeFocused();
  await expect(page.getByRole("tooltip", { name: "Sort: Recently updated (Descending)", exact: true })).toBeVisible();
  await trigger.click();
  const menu = page.locator('[role="menu"]:has([data-sort-trigger])');
  await expect(menu).toBeVisible();
  await expect(menu.locator("[data-sort-trigger]")).toHaveCount(2);
  await expect(menu.locator('[role="menuitem"]:not([aria-haspopup])')).toHaveCount(0);
  const pinnedSubmenu = page.locator('[data-sort-section="pinned"]');
  const regularSubmenu = page.locator('[data-sort-section="regular"]');
  await menu.locator('[data-sort-trigger="pinned"]').hover();
  await expect(pinnedSubmenu).toBeVisible();
  await expect(pinnedSubmenu.locator('[role="menuitem"]')).toHaveCount(7);
  expect(await pinnedSubmenu.locator("span").evaluateAll((items) => items.every((item) => item.scrollWidth <= item.clientWidth))).toBe(true);
  await menu.locator('[data-sort-trigger="regular"]').hover();
  await expect(regularSubmenu).toBeVisible();
  await expect(pinnedSubmenu).toHaveCount(0);
  await expect(regularSubmenu.locator('[role="menuitem"]')).toHaveCount(6);
  expect(await regularSubmenu.locator("span").evaluateAll((items) => items.every((item) => item.scrollWidth <= item.clientWidth))).toBe(true);
  for (const [index, mode] of sortModes.entries()) {
    if (index > 0) {
      await trigger.click();
      await page.locator('[data-sort-trigger="regular"]').hover();
      await expect(regularSubmenu).toBeVisible();
    }
    await page.locator('[data-sort-section="regular"] [role="menuitem"]').nth(index).click();
    await expect(page.locator('[role="menu"]')).toHaveCount(0);
    await expect(page.locator("#sort-mode")).toHaveText(mode);
  }
  expect(await page.evaluate(() => window.memoSortFixture.events)).toEqual(sortModes);
  for (const [index, mode] of pinnedSortModes.entries()) {
    await trigger.click();
    await page.locator('[data-sort-trigger="pinned"]').hover();
    await expect(page.locator('[data-sort-section="pinned"]')).toBeVisible();
    await page.locator('[data-sort-section="pinned"] [role="menuitem"]').nth(index).click();
    await expect(page.locator('[role="menu"]')).toHaveCount(0);
    await expect(page.locator("#pinned-sort-mode")).toHaveText(mode);
  }
  await expect(page.locator("#sort-mode")).toHaveText("title-desc");
  expect(await page.evaluate(() => window.memoSortFixture.pinnedEvents)).toEqual(pinnedSortModes);
  expectCleanFixture();
});

test("mobile list-options sheet selects all six directions with trusted taps", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  try {
    await ready(page);
    await page.getByRole("button", { name: enUS.memoList.listOptions, exact: true }).tap();
    const pinnedSection = page.locator('[data-sort-section="pinned"]');
    const regularSection = page.locator('[data-sort-section="regular"]');
    await expect(pinnedSection.getByRole("button")).toHaveCount(7);
    await expect(regularSection.getByRole("button")).toHaveCount(6);
    for (const [index, mode] of sortModes.entries()) {
      const option = regularSection.getByRole("button", { name: labels[index], exact: true });
      await expect(option).toBeVisible();
      expect(await option.locator("span").first().evaluate((label) => label.scrollWidth <= label.clientWidth)).toBe(true);
      await option.tap();
      await expect(page.locator("#sort-mode")).toHaveText(mode);
      await expect(option).toHaveAttribute("aria-pressed", "true");
    }
    expect(await page.evaluate(() => window.memoSortFixture.events)).toEqual(sortModes);
    for (const [index, mode] of pinnedSortModes.entries()) {
      const option = pinnedSection.getByRole("button", { name: pinnedLabels[index], exact: true });
      await expect(option).toBeVisible();
      expect(await option.locator("span").first().evaluate((label) => label.scrollWidth <= label.clientWidth)).toBe(true);
      await option.tap();
      await expect(page.locator("#pinned-sort-mode")).toHaveText(mode);
      await expect(option).toHaveAttribute("aria-pressed", "true");
    }
    await expect(page.locator("#sort-mode")).toHaveText("title-desc");
    expect(await page.evaluate(() => window.memoSortFixture.pinnedEvents)).toEqual(pinnedSortModes);
    expectCleanFixture();
  } finally {
    await context.close();
  }
});

test("memo context-menu sort submenus expose both directions and apply title-desc", async ({ page }) => {
  await ready(page);
  await page.evaluate(() => window.memoSortFixture.setMemos([{
    id: "sort-memo", notebookId: "inbox", title: "Sort fixture", excerpt: "Body", tags: [],
    theme: null, status: null, isPinned: false, isArchived: false, isDeleted: false, revision: 1,
    createdAt: "2026-08-01T00:00:00.000Z", updatedAt: "2026-08-02T00:00:00.000Z", deletedAt: null,
  }]));
  const card = page.locator('[data-memo-id="sort-memo"]');
  await expect(card).toBeVisible();
  const contextMenu = page.locator("[data-memo-actions-menu]");
  await card.locator("button").first().click({ button: "right" });
  await expect(contextMenu).toBeVisible();
  await expect(contextMenu.locator("[data-sort-trigger]")).toHaveCount(2);
  await contextMenu.locator('[data-sort-trigger="regular"]').hover();
  const options = page.locator('[data-sort-section="regular"] [role="menuitem"]');
  const pinnedOptions = page.locator('[data-sort-section="pinned"] [role="menuitem"]');
  await expect(options).toHaveCount(6);
  expect(await options.locator("span").evaluateAll((items) => items.every((item) => item.scrollWidth <= item.clientWidth))).toBe(true);
  await options.nth(5).click();
  await expect(page.locator("#sort-mode")).toHaveText("title-desc");
  expect(await page.evaluate(() => window.memoSortFixture.events)).toEqual(["title-desc"]);

  await card.locator("button").first().click({ button: "right" });
  await contextMenu.locator('[data-sort-trigger="pinned"]').hover();
  await expect(pinnedOptions).toHaveCount(7);
  expect(await pinnedOptions.locator("span").evaluateAll((items) => items.every((item) => item.scrollWidth <= item.clientWidth))).toBe(true);
  await pinnedOptions.nth(5).click();
  await expect(page.locator("#pinned-sort-mode")).toHaveText("title-asc");
  await expect(page.locator("#sort-mode")).toHaveText("title-desc");
  expect(await page.evaluate(() => window.memoSortFixture.pinnedEvents)).toEqual(["title-asc"]);
  expectCleanFixture();
});

test("pinned sort control sorts pins independently and disables dragging outside drag order", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 1000 });
  await ready(page);
  await seedSortFixtureMemos(page);
  const cardOrder = () => page.locator("article[data-memo-id]").evaluateAll((cards) => cards.map((card) => card.getAttribute("data-memo-id")));
  const expectOrder = async (...ids: string[]) => expect.poll(cardOrder).toEqual(ids);
  const selectSort = async (section: "pinned" | "regular", index: number) => {
    await page.getByRole("button", { name: /^Sort:/ }).click();
    await page.locator(`[data-sort-trigger="${section}"]`).hover();
    await page.locator(`[data-sort-section="${section}"] [role="menuitem"]`).nth(index).click();
    await expect(page.locator('[role="menu"]')).toHaveCount(0);
  };
  const dragHeld = async (from: string, to: string) => {
    const source = (await page.locator(`[data-memo-id="${from}"] button`).first().boundingBox())!;
    const target = (await page.locator(`[data-memo-id="${to}"]`).boundingBox())!;
    await page.mouse.move(source.x + 80, source.y + 22);
    await page.mouse.down();
    await page.waitForTimeout(420);
    await page.mouse.move(source.x + 90, source.y + 22);
    await page.mouse.move(target.x + 80, target.y + target.height * 0.25, { steps: 12 });
    await page.mouse.move(target.x + 81, target.y + target.height * 0.25);
    await page.mouse.up();
  };

  await expectOrder("pin-a", "pin-b", "pin-c", "plain-a", "plain-b");
  await expect(page.locator("[data-pinned-memo-row]")).toHaveCount(3);

  await selectSort("pinned", 5);
  await expect(page.locator("#pinned-sort-mode")).toHaveText("title-asc");
  await expect(page.locator("#sort-mode")).toHaveText("updated-desc");
  await expectOrder("pin-a", "pin-c", "pin-b", "plain-a", "plain-b");
  await expect(page.locator("[data-pinned-memo-row]")).toHaveCount(0);
  await dragHeld("pin-c", "pin-a");
  await expectOrder("pin-a", "pin-c", "pin-b", "plain-a", "plain-b");

  await selectSort("regular", 5);
  await expect(page.locator("#sort-mode")).toHaveText("title-desc");
  await expect(page.locator("#pinned-sort-mode")).toHaveText("title-asc");
  await expectOrder("pin-a", "pin-c", "pin-b", "plain-b", "plain-a");

  await selectSort("pinned", 0);
  await expect(page.locator("#pinned-sort-mode")).toHaveText("drag");
  await expectOrder("pin-a", "pin-b", "pin-c", "plain-b", "plain-a");
  await expect(page.locator("[data-pinned-memo-row]")).toHaveCount(3);

  await selectSort("pinned", 4);
  await expect(page.locator("#pinned-sort-mode")).toHaveText("created-asc");
  await expectOrder("pin-c", "pin-b", "pin-a", "plain-b", "plain-a");
  await expect(page.locator('[data-memo-id="pin-a"] time')).toHaveAttribute("datetime", "2026-08-05T00:00:00.000Z");
  expect(await page.evaluate(() => window.memoSortFixture.events)).toEqual(["title-desc"]);
  expect(await page.evaluate(() => window.memoSortFixture.pinnedEvents)).toEqual(["title-asc", "drag", "created-asc"]);

  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-fixture-ready", "true");
  await expect(page.locator("#pinned-sort-mode")).toHaveText("created-asc");
  await expect(page.locator("#sort-mode")).toHaveText("updated-desc");
  await seedSortFixtureMemos(page);
  await expectOrder("pin-c", "pin-b", "pin-a", "plain-a", "plain-b");
  await expect(page.locator('[data-memo-id="pin-a"] time')).toHaveAttribute("datetime", "2026-08-05T00:00:00.000Z");
  expectCleanFixture();
});

test("left-button hold reorders only pins and keeps the order across sorting and reload", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 1000 });
  await ready(page);
  const seedMemos = () => page.evaluate(() => window.memoSortFixture.setMemos(
    [
      ["pin-a", "Alpha pin", true, "2026-08-05", "2026-08-01"],
      ["pin-b", "Zulu pin", true, "2026-08-04", "2026-08-04"],
      ["pin-c", "Bravo pin", true, "2026-08-03", "2026-08-05"],
      ["plain-a", "Alpha", false, "2026-08-02", "2026-08-02"],
      ["plain-b", "Bravo", false, "2026-08-01", "2026-08-01"],
    ].map(([id, title, isPinned, createdAt, updatedAt]) => ({
      id: String(id), title: String(title), isPinned: Boolean(isPinned),
      createdAt: `${createdAt}T00:00:00.000Z`, updatedAt: `${updatedAt}T00:00:00.000Z`,
      notebookId: "inbox", excerpt: "Body", tags: [], theme: null, status: null,
      isArchived: false, isDeleted: false, revision: 1, deletedAt: null,
    })),
  ));
  const card = (id: string) => page.locator(`[data-memo-id="${id}"]`);
  const cardOrder = () => page.locator("article[data-memo-id]").evaluateAll((cards) => cards.map((card) => card.getAttribute("data-memo-id")));
  const expectOrder = async (...ids: string[]) => expect.poll(cardOrder).toEqual(ids);
  const drag = async (from: string, to: string, hold: boolean, dropSide?: "before" | "after") => {
    const source = (await card(from).locator("button").first().boundingBox())!;
    const target = (await card(to).boundingBox())!;
    const x = target.x + 80;
    const y = target.y + target.height * (dropSide === "after" ? 0.75 : 0.25);
    await page.mouse.move(source.x + 80, source.y + 22);
    await page.mouse.down();
    if (hold) await page.waitForTimeout(420);
    await page.mouse.move(source.x + 90, source.y + 22);
    await page.mouse.move(x, y, { steps: 12 });
    // Chromium needs one more move to deliver dragover in the target.
    await page.mouse.move(x + 1, y);
    if (dropSide) await expect(page.locator(`[data-pinned-memo-row="${to}"]`)).toHaveAttribute("data-pinned-drop", dropSide);
    await page.mouse.up();
  };

  await seedMemos();
  await expectOrder("pin-a", "pin-b", "pin-c", "plain-a", "plain-b");
  await card("pin-a").locator("button").first().click();
  expect(await page.evaluate(() => window.memoSortFixture.openedMemos)).toEqual(["pin-a"]);
  await drag("pin-c", "pin-a", false);
  await expectOrder("pin-a", "pin-b", "pin-c", "plain-a", "plain-b");
  await drag("pin-c", "pin-a", true, "before");
  await expectOrder("pin-c", "pin-a", "pin-b", "plain-a", "plain-b");
  await drag("pin-c", "pin-b", true, "after");
  await expectOrder("pin-a", "pin-b", "pin-c", "plain-a", "plain-b");
  await drag("pin-b", "pin-a", true, "before");
  await expectOrder("pin-b", "pin-a", "pin-c", "plain-a", "plain-b");
  await drag("pin-b", "plain-b", true);
  await drag("plain-b", "pin-b", true);
  await expectOrder("pin-b", "pin-a", "pin-c", "plain-a", "plain-b");
  expect(await page.evaluate(() => window.memoSortFixture.openedMemos)).toEqual(["pin-a"]);

  await page.getByRole("button", { name: /^Sort:/ }).click();
  await page.locator('[data-sort-trigger="regular"]').hover();
  await page.locator('[data-sort-section="regular"]').getByRole("menuitem", { name: "Title Z-A (Descending)" }).click();
  await expectOrder("pin-b", "pin-a", "pin-c", "plain-b", "plain-a");
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-fixture-ready", "true");
  await seedMemos();
  await expectOrder("pin-b", "pin-a", "pin-c", "plain-a", "plain-b");
  expectCleanFixture();
});
