import { createServer, type Server } from "node:http";
import { resolve } from "node:path";
import { build } from "esbuild";
import postcss from "postcss";
import tailwindcss from "tailwindcss";
import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";
import type { JSONContent } from "@tiptap/core";
import webTailwindConfig from "../../../apps/web/tailwind.config";
import type { MixedListFixture, OrdinaryListType } from "./mixed-list.fixture";

declare global {
  interface Window { mixedListFixture: MixedListFixture }
}

let server: Server | undefined;
let url: string;
let browserErrors: string[];
let blockedRequests: string[];
const fixtureRoutes = ["/", "/fixture.js", "/fixture.css", "/favicon.ico"];
test.use({ viewport: { width: 1280, height: 900 } });

// Use this directory's isolated config, never the account/database E2E config.
test.beforeAll(async () => {
  test.setTimeout(90_000);
  const root = process.cwd();
  const [javascript, stylesheet] = await Promise.all([
    build({
      entryPoints: [resolve(root, "tests/e2e/browser-fixtures/mixed-list.fixture.tsx")],
      bundle: true, write: false, outdir: "unused-mixed-list-js-output", format: "iife", platform: "browser", jsx: "automatic",
      define: { "process.env.NODE_ENV": '"development"' },
    }),
    build({
      entryPoints: [resolve(root, "apps/web/src/styles/globals.css")],
      bundle: true, write: false, outdir: "unused-mixed-list-css-output", platform: "browser",
      loader: { ".woff": "dataurl", ".woff2": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" },
    }),
  ]);
  const css = await postcss([tailwindcss({
    ...webTailwindConfig,
    content: [resolve(root, "apps/web/src/**/*.{ts,tsx}")],
  })]).process(stylesheet.outputFiles[0]!.text, { from: undefined });
  const script = javascript.outputFiles[0]!.text;
  server = createServer((request, response) => {
    if (request.method !== "GET" || !fixtureRoutes.includes(request.url ?? "")) {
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
      response.end(`<!doctype html><html lang="en-US"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
        <link rel="stylesheet" href="/fixture.css">
        <style>body{margin:0}#fixture-host{max-width:860px;margin:24px auto;padding:20px}.edgeever-editor{position:relative}.ProseMirror{min-height:280px}</style>
        <main id="fixture-host"><div id="app"></div></main><script src="/fixture.js"></script></html>`);
    }
  });
  await new Promise<void>((resolveListen) => server!.listen(0, "127.0.0.1", resolveListen));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Mixed list fixture failed to bind");
  url = `http://127.0.0.1:${address.port}`;
});

test.afterAll(async () => {
  if (server) await new Promise<void>((resolveClose, reject) => server!.close((error) => error ? reject(error) : resolveClose()));
});

test.beforeEach(async ({ page }) => {
  test.setTimeout(90_000);
  browserErrors = [];
  blockedRequests = [];
  page.on("pageerror", (error) => browserErrors.push(error.message));
  await page.route("**/*", async (route) => {
    const request = route.request();
    const target = new URL(request.url());
    if (target.origin === url && request.method() === "GET" && fixtureRoutes.includes(target.pathname) && !target.search) {
      await route.continue();
    } else {
      blockedRequests.push(`${request.method()} ${request.url()}`);
      await route.abort("blockedbyclient");
    }
  });
  await page.goto(url);
  await expect(page.locator("html")).toHaveAttribute("data-fixture-ready", "true");
  await expect(page.locator(".ProseMirror p").first()).toHaveText("Before mixed lists");
});

test.afterEach(async ({ page }, info) => {
  const state = await page.evaluate(() => window.mixedListFixture ? {
    snapshot: window.mixedListFixture.snapshot(),
    inputEvents: window.mixedListFixture.inputEvents,
    editorKeys: window.mixedListFixture.editorKeys,
  } : null);
  await info.attach("isolated-mixed-list-runtime", {
    contentType: "application/json",
    body: JSON.stringify({ viewport: page.viewportSize(), browserErrors, blockedRequests, state }),
  });
  expect.soft(browserErrors, "production components have no runtime errors").toEqual([]);
  expect.soft(blockedRequests, "fixture makes no API, account, database or external-origin requests").toEqual([]);
});

test("ordinary ordered-list parent with an existing child task exposes a visible collapse button", async ({ page }) => {
  const parent = page.locator(".ProseMirror > ol > li").first();
  await expect(parent.locator(":scope > p")).toHaveText("Ordinary parent");
  await expect(parent.locator("li[data-type=taskItem] p").filter({ hasText: "Existing child task" })).toBeVisible();
  const toggle = parent.locator(".edgeever-list-collapse-toggle");
  await expect(toggle).toBeVisible();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
});

const setCaret = (page: Page, text: string, start?: number, end?: number) =>
  page.evaluate(({ text, start, end }) => window.mixedListFixture.selectText(text, start, end), { text, start, end });
const snapshot = (page: Page) => page.evaluate(() => window.mixedListFixture.snapshot());
const seed = (page: Page, listType: OrdinaryListType, scenario: "fold" | "keyboard") =>
  page.evaluate(({ listType, scenario }) => window.mixedListFixture.seed(listType, scenario), { listType, scenario });
const rootList = (page: Page, listType: OrdinaryListType) =>
  page.locator(listType === "orderedList" ? ".ProseMirror > ol" : ".ProseMirror > ul:not([data-type=taskList])");
const parentItem = (page: Page, listType: OrdinaryListType) => rootList(page, listType).locator(":scope > li").nth(1);
const foldButton = (parent: Locator) => parent.locator(":scope > p > .edgeever-list-collapse-toggle");
const taskParagraph = (parent: Locator, text: string) => parent.locator("li[data-type=taskItem] > div > p").filter({ hasText: text });

const assertNativeList = async (page: Page, listType: OrdinaryListType, labels = ["Previous sibling", "Ordinary parent", "Ordinary sibling"]) => {
  const list = rootList(page, listType);
  await expect(list, "one complete native sibling list, not disconnected numbering segments").toHaveCount(1);
  await expect(list.locator(":scope > li > p:first-child")).toHaveText(labels);
  await expect(list.locator(":scope > li")).toHaveCount(labels.length);
  if (listType === "orderedList") await expect(list).toHaveAttribute("start", "4");
  const native = await list.evaluate(element => ({
    tag: element.tagName,
    markers: getComputedStyle(element).listStyleType,
    items: Array.from(element.children).map(item => ({ tag: item.tagName, first: item.firstElementChild?.tagName })),
  }));
  expect(native.tag).toBe(listType === "orderedList" ? "OL" : "UL");
  expect(native.markers).not.toBe("none");
  expect(native.items).toEqual(labels.map(() => ({ tag: "LI", first: "P" })));
};

const inspectFoldGeometry = async (page: Page, toggle: Locator, width: number, info: TestInfo, label: string) => {
  await toggle.scrollIntoViewIfNeeded();
  await expect(toggle).toBeInViewport();
  const geometry = await toggle.evaluate(button => {
    const bounds = button.getBoundingClientRect();
    const point = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
    const paragraph = button.closest("p")!;
    const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT);
    let text = walker.nextNode();
    while (text && !text.textContent?.trim()) text = walker.nextNode();
    if (!text) throw new Error("The native list title lost its text");
    const range = document.createRange();
    range.setStart(text, 0);
    range.setEnd(text, Math.min(1, text.textContent!.length));
    const editor = button.closest<HTMLElement>(".ProseMirror")!;
    return {
      viewport: { width: innerWidth, height: innerHeight },
      pageWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
      editorWidth: editor.clientWidth,
      editorScrollWidth: editor.scrollWidth,
      button: bounds.toJSON(), text: range.getBoundingClientRect().toJSON(), point,
      hitsToggle: document.elementFromPoint(point.x, point.y)?.closest(".edgeever-list-collapse-toggle") === button,
    };
  });
  await info.attach(label, { contentType: "application/json", body: JSON.stringify(geometry) });
  expect(geometry.viewport.width).toBe(width);
  expect(geometry.pageWidth, "no document horizontal overflow").toBeLessThanOrEqual(geometry.clientWidth + 1);
  expect(geometry.editorScrollWidth, "no rich-editor horizontal overflow").toBeLessThanOrEqual(geometry.editorWidth + 1);
  expect(geometry.button.x).toBeGreaterThanOrEqual(0);
  expect(geometry.button.right).toBeLessThanOrEqual(width);
  expect(geometry.button.right, "fold control must not cover the original editable paragraph text").toBeLessThanOrEqual(geometry.text.left);
  expect(geometry.hitsToggle, "the visible fold control must win real browser hit testing").toBe(true);
  return geometry.point;
};

const mouseToggle = async (page: Page, toggle: Locator, width: number, info: TestInfo, label: string) => {
  const point = await inspectFoldGeometry(page, toggle, width, info, label);
  await page.mouse.move(point.x, point.y, { steps: 12 });
  await page.mouse.click(point.x, point.y);
};

const assertOnlyOwnChildrenHidden = async (page: Page, listType: OrdinaryListType, collapsed: boolean) => {
  const parent = parentItem(page, listType);
  await expect(parent.locator(":scope > p").first()).toBeVisible();
  const children = parent.locator(":scope > ul, :scope > p:not(:first-child)");
  await expect(children).toHaveCount(2);
  for (const child of await children.all()) {
    if (collapsed) {
      await expect(child).toHaveAttribute("data-edgeever-list-hidden", "true");
      await expect(child).toBeHidden();
    } else {
      await expect(child).not.toHaveAttribute("data-edgeever-list-hidden", "true");
      await expect(child).toBeVisible();
    }
  }
  for (const text of ["Existing child task", "Grandchild task", "Second child task"]) {
    if (collapsed) await expect(taskParagraph(parent, text)).toBeHidden();
    else await expect(taskParagraph(parent, text)).toBeVisible();
  }
  await expect(rootList(page, listType).locator(":scope > li").first()).toBeVisible();
  await expect(taskParagraph(rootList(page, listType).locator(":scope > li").nth(2), "Sibling child task")).toBeVisible();
  await expect(page.locator(".ProseMirror > p").last()).toBeVisible();
  await assertNativeList(page, listType);
};

const viewports = [
  { name: "desktop1280", width: 1280, height: 900 },
  { name: "compact390", width: 390, height: 844 },
] as const;

for (const viewport of viewports) {
  for (const listType of ["orderedList", "bulletList"] as const) {
    test.describe(`${viewport.name} ${listType}`, () => {
      test.use({ viewport: { width: viewport.width, height: viewport.height } });

      test("fold toggle and conversion handle stay independently clickable", async ({ page }, info) => {
        test.skip(viewport.width < 1024, "the production floating handle is desktop-only");
        await seed(page, listType, "fold");
        await setCaret(page, "Ordinary parent");
        const before = await snapshot(page);
        const parent = parentItem(page, listType);
        const title = parent.locator(":scope > p").first();
        const toggle = foldButton(parent);
        const handle = page.locator(".edgeever-block-drag-handle");
        const menu = page.getByRole("button", { name: "Block actions", exact: true });

        for (const expanded of [false, true]) {
          await title.hover({ position: { x: 90, y: 10 } });
          await expect(handle).toBeVisible();
          await expect.poll(() => handle.evaluate(element => getComputedStyle(element).visibility)).toBe("visible");
          const geometry = await toggle.evaluate(button => {
            const fold = button.getBoundingClientRect();
            const drag = document.querySelector(".edgeever-block-drag-handle")!.getBoundingClientRect();
            return { fold: fold.toJSON(), drag: drag.toJSON() };
          });
          await info.attach(`controls-before-${expanded ? "expand" : "collapse"}`, {
            contentType: "application/json", body: JSON.stringify(geometry),
          });
          const point = { x: geometry.fold.x + geometry.fold.width / 2, y: geometry.fold.y + geometry.fold.height / 2 };
          await page.mouse.move(point.x, point.y, { steps: 30 });
          expect(await toggle.evaluate(button => {
            const rect = button.getBoundingClientRect();
            return document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)?.closest(".edgeever-list-collapse-toggle") === button;
          }), "hovering the visible fold arrow must not hand its click to the block handle").toBe(true);
          expect(geometry.drag.right, "the floating conversion handle must have its own gutter, outside the fold button").toBeLessThanOrEqual(geometry.fold.left);
          await page.mouse.click(point.x, point.y);
          await expect(toggle).toHaveAttribute("aria-expanded", String(expanded));
          await assertOnlyOwnChildrenHidden(page, listType, !expanded);
        }
        expect((await snapshot(page)).json).toEqual(before.json);

        await title.hover({ position: { x: 90, y: 10 } });
        await expect(handle).toBeVisible();
        await expect.poll(() => handle.evaluate(element => getComputedStyle(element).visibility)).toBe("visible");
        const menuBox = await menu.boundingBox();
        expect(menuBox).toBeTruthy();
        const point = { x: menuBox!.x + menuBox!.width / 2, y: menuBox!.y + menuBox!.height / 2 };
        await page.mouse.move(point.x, point.y, { steps: 30 });
        await expect.poll(() => menu.evaluate(element => getComputedStyle(element).pointerEvents)).toBe("auto");
        expect(await menu.evaluate(button => {
          const rect = button.getBoundingClientRect();
          return document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)?.closest(".edgeever-block-menu-trigger") === button;
        }), "the conversion menu must remain reachable across the fold gutter").toBe(true);
        await page.mouse.click(point.x, point.y);
        await expect(page.getByRole("menuitem", { name: "Turn into", exact: true })).toBeVisible();
        await page.keyboard.press("Escape");
        expect((await snapshot(page)).json).toEqual(before.json);
        await page.screenshot({ path: info.outputPath("list-controls.png"), fullPage: true });
        const events = await page.evaluate(() => window.mixedListFixture.inputEvents);
        expect(events.filter(event => event.region === "fold" && event.type === "click")).toHaveLength(2);
        expect(events.filter(event => event.region === "handle" && event.type === "click")).toHaveLength(1);
        expect(events.every(event => event.trusted)).toBe(true);
      });

      test("mouse and native button keys fold only the parent's subtree and preserve JSON marks", async ({ page }, info) => {
        await seed(page, listType, "fold");
        await setCaret(page, "Grandchild task");
        const before = await snapshot(page);
        const parent = parentItem(page, listType);
        const toggle = foldButton(parent);
        await expect(toggle).toHaveAccessibleName("Collapse");
        await expect(toggle).toHaveAttribute("aria-expanded", "true");
        await expect(parent.locator(":scope > div"), "ordinary native list items have no task-nodeview wrapper").toHaveCount(0);
        await expect(rootList(page, listType).locator(":scope > li").first().locator(".edgeever-list-collapse-toggle")).toHaveCount(0);
        await assertNativeList(page, listType);

        await mouseToggle(page, toggle, viewport.width, info, "expanded-fold-hit-test");
        await expect(toggle).toHaveAttribute("aria-expanded", "false");
        await expect(toggle).toHaveAccessibleName("Expand");
        await assertOnlyOwnChildrenHidden(page, listType, true);
        const collapsedJSON: JSONContent = structuredClone(before.json);
        const collapsedParent = collapsedJSON.content![1]!.content![1]!;
        collapsedParent.attrs = { ...collapsedParent.attrs, collapsed: true };
        expect((await snapshot(page)).json).toEqual(collapsedJSON);
        expect(await page.evaluate(() => {
          const selection = window.mixedListFixture.editor.state.selection;
          return { text: selection.$from.parent.textContent, offset: selection.$from.parentOffset, empty: selection.empty };
        })).toEqual({ text: "Ordinary parent", offset: "Ordinary parent".length, empty: true });
        await inspectFoldGeometry(page, toggle, viewport.width, info, "collapsed-fold-hit-test");
        await page.screenshot({ path: info.outputPath("fold-collapsed.png"), fullPage: true });

        // Focus is setup only; Space/Enter activation is trusted native input.
        await toggle.focus();
        await expect(toggle).toBeFocused();
        await page.keyboard.press("Space");
        await expect(toggle).toHaveAttribute("aria-expanded", "true");
        await assertOnlyOwnChildrenHidden(page, listType, false);
        expect((await snapshot(page)).json).toEqual(before.json);
        await toggle.focus();
        await page.keyboard.press("Enter");
        await expect(toggle).toHaveAttribute("aria-expanded", "false");
        expect((await snapshot(page)).json).toEqual(collapsedJSON);
        await toggle.focus();
        await page.keyboard.press("Enter");
        await expect(toggle).toHaveAttribute("aria-expanded", "true");
        expect((await snapshot(page)).json).toEqual(before.json);
        const events = await page.evaluate(() => ({ input: window.mixedListFixture.inputEvents, editor: window.mixedListFixture.editorKeys }));
        expect(events.input.filter(event => event.region === "fold" && event.type === "click")).toHaveLength(4);
        expect(events.input.filter(event => event.region === "fold" && event.type === "keydown").map(event => event.key)).toEqual([" ", "Enter", "Enter"]);
        expect(events.input.every(event => event.trusted)).toBe(true);
        expect(events.editor, "fold button keys never enter EditorPane's content-editing helper chain").toEqual([]);
        await page.screenshot({ path: info.outputPath("fold-expanded.png"), fullPage: true });
      });

      test("Backspace into a folded ordinary parent reveals the caret and supports exact undo", async ({ page }) => {
        await seed(page, listType, "fold");
        await page.evaluate(() => {
          const editor = window.mixedListFixture.editor;
          const doc: JSONContent = structuredClone(editor.getJSON());
          const items = doc.content![1]!.content!;
          items[1]!.attrs = { ...items[1]!.attrs, collapsed: true };
          items.splice(2, 0, { type: "listItem", content: [{ type: "paragraph" }] });
          editor.chain().setContent(doc).command(({ tr }) => { tr.setMeta("addToHistory", false); return true; }).run();
        });
        await setCaret(page, "", 0);
        const parent = parentItem(page, listType);
        const toggle = foldButton(parent);
        await expect(toggle).toHaveAttribute("aria-expanded", "false");
        await expect(rootList(page, listType).locator(":scope > li")).toHaveCount(4);
        const before = await snapshot(page);
        await page.keyboard.press("Backspace");
        await expect(toggle).toHaveAttribute("aria-expanded", "true");
        await expect(rootList(page, listType).locator(":scope > li")).toHaveCount(3);
        const continuation = parent.locator(":scope > p").last();
        await expect(continuation).toBeVisible();
        await expect(continuation).toBeInViewport();
        await expect(continuation).toHaveText("");
        const expected: JSONContent = structuredClone(before.json);
        const items = expected.content![1]!.content!;
        const empty = items.splice(2, 1)[0]!;
        items[1]!.attrs = { ...items[1]!.attrs, collapsed: false };
        items[1]!.content!.push(empty.content![0]!);
        const merged = await snapshot(page);
        expect(merged.json, "only parent expansion and empty-paragraph merge may change").toEqual(expected);
        expect(await page.evaluate(() => {
          const selection = window.mixedListFixture.editor.state.selection;
          return { empty: selection.empty, offset: selection.$from.parentOffset, text: selection.$from.parent.textContent,
            parent: selection.$from.node(-1).firstChild?.textContent, collapsed: selection.$from.node(-1).attrs.collapsed };
        })).toEqual({ empty: true, offset: 0, text: "", parent: "Ordinary parent", collapsed: false });
        await page.keyboard.press("Control+z");
        await expect.poll(() => snapshot(page)).toEqual(before);
        await expect(toggle).toHaveAttribute("aria-expanded", "false");
        await page.keyboard.press("Control+Shift+z");
        await expect.poll(() => snapshot(page)).toEqual(merged);
        await expect(continuation).toBeVisible();
        const backspaces = await page.evaluate(() => window.mixedListFixture.editorKeys.filter(event => event.key === "Backspace"));
        expect(backspaces).toHaveLength(1);
        expect(backspaces[0]).toMatchObject({ region: "editor", trusted: true });
      });

      test("toolbar Add subtask expands the ordinary parent, preserves children and supports exact undo", async ({ page }, info) => {
        await seed(page, listType, "fold");
        await setCaret(page, "Ordinary parent");
        const parent = parentItem(page, listType);
        const toggle = foldButton(parent);
        await page.keyboard.press("Control+Alt+t");
        await expect(toggle).toHaveAttribute("aria-expanded", "false");
        await assertOnlyOwnChildrenHidden(page, listType, true);
        await page.getByRole("button", { name: "Show more editing tools", exact: true }).click();
        await setCaret(page, "Ordinary parent");
        const before = await snapshot(page);
        const add = page.getByRole("button", { name: "Add subtask", exact: true });
        await expect(add).toBeEnabled();
        await add.click();
        await expect(toggle).toHaveAttribute("aria-expanded", "true");
        await expect(parent.locator(":scope > ul[data-type=taskList] > li")).toHaveCount(3);
        const after = await snapshot(page);
        const originalParent = before.json.content![1]!.content![1]!;
        const addedParent = after.json.content![1]!.content![1]!;
        const newTask = addedParent.content![1]!.content![0]!;
        expect(newTask.type).toBe("taskItem");
        expect(newTask.attrs).toMatchObject({ checked: false, rejected: false, collapsed: false });
        expect(newTask.content).toHaveLength(1);
        expect(newTask.content![0]!.type).toBe("paragraph");
        expect(newTask.content![0]!.content).toBeUndefined();
        expect(addedParent.content![1]!.attrs?.numbered).toBe(true);
        const expected: JSONContent = structuredClone(before.json);
        const expectedParent = expected.content![1]!.content![1]!;
        expectedParent.attrs = { ...expectedParent.attrs, collapsed: false };
        expectedParent.content![1]!.content = [newTask, ...originalParent.content![1]!.content!];
        expect(after.json, "only the empty task and parent expansion may change; all existing marks and siblings survive").toEqual(expected);
        expect(await page.evaluate(() => {
          const selection = window.mixedListFixture.editor.state.selection;
          return { type: selection.$from.parent.type.name, offset: selection.$from.parentOffset, item: selection.$from.node(-1).type.name, focused: window.mixedListFixture.editor.isFocused };
        })).toEqual({ type: "paragraph", offset: 0, item: "taskItem", focused: true });
        await assertOnlyOwnChildrenHidden(page, listType, false);

        await page.getByRole("button", { name: "Undo", exact: true }).click();
        await expect.poll(() => snapshot(page), "one toolbar undo restores the complete document and caret, including folded state").toEqual(before);
        await expect(toggle).toHaveAttribute("aria-expanded", "false");
        await assertOnlyOwnChildrenHidden(page, listType, true);

        await add.click();
        await expect(toggle).toHaveAttribute("aria-expanded", "true");
        await page.keyboard.type("Toolbar child task");
        await expect(taskParagraph(parent, "Toolbar child task")).toBeVisible();
        const typed = await snapshot(page);
        const typedTask = typed.json.content![1]!.content![1]!.content![1]!.content![0]!;
        expect(typedTask.content![0]!.content, "new task typing starts clean rather than inheriting the bold parent title").toEqual([{ type: "text", text: "Toolbar child task" }]);
        const typedExpected: JSONContent = structuredClone(expected);
        typedExpected.content![1]!.content![1]!.content![1]!.content![0] = typedTask;
        expect(typed.json).toEqual(typedExpected);
        await assertNativeList(page, listType);
        await inspectFoldGeometry(page, toggle, viewport.width, info, "toolbar-added-fold-hit-test");
        const events = await page.evaluate(() => window.mixedListFixture.inputEvents);
        expect(events.some(event => event.region === "toolbar" && event.type === "click" && event.trusted)).toBe(true);
        expect(events.some(event => event.region === "editor" && event.type === "beforeinput" && event.trusted)).toBe(true);
        await page.screenshot({ path: info.outputPath("toolbar-added-task.png"), fullPage: true });
      });

      for (const conversion of ["native shortcut", "toolbar"] as const) {
      test(`native Enter then ${conversion} Unordered checklist then Tab restores the complete sibling numbering and exact undo`, async ({ page }, info) => {
        await seed(page, listType, "keyboard");
        await page.getByRole("button", { name: "Show more editing tools", exact: true }).click();
        await setCaret(page, "Ordinary parent");
        const original = await snapshot(page);
        await assertNativeList(page, listType);
        await page.keyboard.press("Enter");
        await expect(rootList(page, listType).locator(":scope > li")).toHaveCount(4);
        expect(await page.evaluate(() => {
          const selection = window.mixedListFixture.editor.state.selection;
          return { text: selection.$from.parent.textContent, item: selection.$from.node(-1).type.name };
        })).toEqual({ text: "", item: "listItem" });
        if (conversion === "toolbar") {
          const taskListControl = page.getByRole("button", { name: /^Unordered checklist ·/ });
          await info.attach("task-list-toolbar-capability", {
            contentType: "application/json",
            body: JSON.stringify(await page.evaluate(() => {
              const editor = window.mixedListFixture.editor;
              const capability = (check: () => boolean) => { try { return check(); } catch (error) { return String(error); } };
              return {
                snapshot: window.mixedListFixture.snapshot(),
                taskList: capability(() => editor.can().toggleTaskList()),
                focusedTaskList: capability(() => editor.can().chain().focus().toggleTaskList().run()),
                editorReady: { isInitialized: editor.isInitialized, isDestroyed: editor.isDestroyed, editable: editor.isEditable },
                control: Array.from(document.querySelectorAll<HTMLButtonElement>("#toolbar button")).filter(button => button.getAttribute("aria-label")?.startsWith("Unordered checklist ·")).map(button => ({ label: button.getAttribute("aria-label"), disabled: button.disabled })),
              };
            })),
          });
          await expect(taskListControl, "the real production Unordered checklist action must be enabled at the empty sibling after Enter").toBeEnabled();
          await taskListControl.click();
        } else {
          await page.keyboard.press("Control+Shift+9");
        }
        await expect(page.locator(".ProseMirror > ul[data-type=taskList]")).toHaveCount(1);
        await page.keyboard.type("Keyboard child task");
        const beforeIndent = await snapshot(page);
        expect(beforeIndent.json.content!.map(node => node.type)).toEqual(["paragraph", listType, "taskList", listType, "paragraph"]);
        const childList = beforeIndent.json.content![2]!;
        expect(childList.content![0]!.content![0]!.content?.map(node => node.text).join("")).toBe("Keyboard child task");
        const typedMarks = structuredClone(childList.content![0]!.content![0]!.content);

        await page.keyboard.press("Tab");
        await assertNativeList(page, listType);
        await expect(page.locator(".ProseMirror > ul[data-type=taskList]")).toHaveCount(0);
        const parent = parentItem(page, listType);
        await expect(taskParagraph(parent, "Keyboard child task")).toBeVisible();
        const after = await snapshot(page);
        const expected: JSONContent = structuredClone(original.json);
        expected.content![1]!.content![1]!.content = [...expected.content![1]!.content![1]!.content!, childList];
        expect(after.json, "Tab changes only the child-list location; surrounding list start, paragraphs, marks and siblings are exact").toEqual(expected);
        expect(after.json.content![1]!.content![1]!.content![1]!.content![0]!.content![0]!.content).toEqual(typedMarks);
        expect(await page.evaluate(() => {
          const selection = window.mixedListFixture.editor.state.selection;
          return {
            text: selection.$from.parent.textContent, offset: selection.$from.parentOffset,
            item: selection.$from.node(-1).type.name, parentItem: selection.$from.node(-3).type.name,
            parentTitle: selection.$from.node(-3).firstChild?.textContent,
            focused: window.mixedListFixture.editor.isFocused,
          };
        })).toEqual({ text: "Keyboard child task", offset: "Keyboard child task".length, item: "taskItem", parentItem: "listItem", parentTitle: "Ordinary parent", focused: true });
        const toggle = foldButton(parent);
        await expect(toggle).toHaveAttribute("aria-expanded", "true");
        await inspectFoldGeometry(page, toggle, viewport.width, info, "keyboard-nested-fold-hit-test");
        await page.screenshot({ path: info.outputPath("keyboard-nested-task.png"), fullPage: true });

        await page.keyboard.press("Control+z");
        await expect.poll(() => snapshot(page), "one native undo restores the split lists and exact pre-Tab caret").toEqual(beforeIndent);
        await page.keyboard.press("Control+Shift+z");
        await expect.poll(() => snapshot(page), "native redo restores the nested list and caret").toEqual(after);
        await assertNativeList(page, listType);

        await mouseToggle(page, toggle, viewport.width, info, "keyboard-created-fold-hit-test");
        await expect(toggle).toHaveAttribute("aria-expanded", "false");
        await expect(taskParagraph(parent, "Keyboard child task")).toBeHidden();
        await expect(rootList(page, listType).locator(":scope > li").nth(2)).toBeVisible();
        await page.keyboard.press("Control+Alt+t");
        await expect(toggle).toHaveAttribute("aria-expanded", "true");
        await expect(taskParagraph(parent, "Keyboard child task")).toBeVisible();
        expect((await snapshot(page)).json).toEqual(after.json);
        const events = await page.evaluate(() => ({ input: window.mixedListFixture.inputEvents, editor: window.mixedListFixture.editorKeys }));
        expect(events.editor.some(event => event.key === "Enter" && event.region === "editor" && event.trusted)).toBe(true);
        expect(events.editor.some(event => event.key === "Tab" && event.region === "editor" && event.trusted)).toBe(true);
        expect(events.editor.some(event => event.region === "fold")).toBe(false);
        expect(events.input.some(event => event.region === "toolbar" && event.type === "click" && event.trusted)).toBe(true);
        expect(events.input.some(event => event.region === "editor" && event.type === "beforeinput" && event.trusted)).toBe(true);
      });
      }
    });
  }
}
