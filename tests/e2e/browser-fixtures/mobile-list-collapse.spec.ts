import { build } from "esbuild";
import postcss from "postcss";
import tailwindcss from "tailwindcss";
import { expect, test, type Locator, type Page } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import type { MemoDetail, TiptapNode } from "@edgeever/shared";
import type {} from "./mobile-list-collapse.fixture";
import webTailwindConfig from "../../../apps/web/tailwind.config";

const paragraph = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
const tasks = (text: string, ...children: TiptapNode[]) => ({
  type: "taskList", content: [{ type: "taskItem", content: [paragraph(text), ...children] }],
});
const list = (type: "orderedList" | "bulletList") => ({
  type, content: [
    { type: "listItem", content: [paragraph(`${type} parent`), tasks(`${type} child`), paragraph(`${type} details`)] },
    { type: "listItem", content: [paragraph(`${type} sibling`)] },
  ],
});
const memo: MemoDetail = {
  id: "local_mobile_list", notebookId: "fixture", title: "List folds", tags: [], excerpt: "",
  isDeleted: false, isPinned: false, isArchived: false, revision: 1, deletedAt: null,
  createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z",
  contentHash: "fixture", sourceMemoIds: [], mergeSourceCount: 0, mergedIntoMemoId: null,
  contentMarkdown: "", contentText: "",
  contentJson: { type: "doc", content: [
    tasks("Parent task", tasks("Child task", tasks("Grandchild task")), paragraph("Details")),
    paragraph("After tasks"),
    list("orderedList"), list("bulletList"),
  ] },
};

const origin = "http://localhost";
let script: Buffer;
let css: string;
let mobileCss: string;

test.use({ viewport: { width: 390, height: 844 }, locale: "en-US", isMobile: true, hasTouch: true, serviceWorkers: "block" });
test.beforeAll(async () => {
  test.setTimeout(90_000);
  const bundle = await build({
    entryPoints: ["tests/e2e/browser-fixtures/mobile-list-collapse.fixture.tsx", "apps/web/src/styles/globals.css", "apps/web/src/styles/mobile-markdown-editor.css"],
    outdir: "unused", bundle: true, write: false, platform: "browser", format: "esm", jsx: "automatic", minify: true,
    define: {
      "process.env.NODE_ENV": '"production"', "import.meta.env": '{"BASE_URL":"/"}',
      __EDGEEVER_RELEASE_SUMMARY__: '{"version":"fixture","changes":{}}',
      __EDGEEVER_APP_VERSION__: '"fixture"', __EDGEEVER_DESKTOP_BUILD__: "false",
    },
    loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" },
    plugins: [{ name: "omit-unrelated-vite-export-assets", setup(build) {
      build.onLoad({ filter: /note-html-export-assets\.ts$/ }, () => ({ contents: 'export const NOTE_HTML_INTERACTION_SCRIPT="", NOTE_HTML_FULL_STYLES="";' }));
      build.onResolve({ filter: /\?url$/ }, () => ({ path: 'data:text/javascript,export default ""', external: true }));
    } }],
  });
  const file = (name: string) => bundle.outputFiles.find(f => f.path.endsWith(`/${name}`))!;
  script = Buffer.from(file("mobile-list-collapse.fixture.js").contents);
  css = (await postcss([tailwindcss({ ...webTailwindConfig, content: ["./apps/web/src/**/*.{ts,tsx}"] })])
    .process(file("globals.css").text, { from: undefined })).css;
  mobileCss = file("mobile-markdown-editor.css").text;
});

const mount = async (page: Page, editing = false, note = structuredClone(memo)) => {
  const errors: string[] = [];
  const path = editing ? "/mobile-edit.html" : "/";
  const url = `${origin}/api/v1/memos/${note.id}`;
  page.on("pageerror", error => errors.push(error.message));
  await page.route("**/*", route => {
    const request = route.request();
    if (request.url() === origin + path) return route.fulfill({ contentType: "text/html", body: `<!doctype html>
      <html lang="en-US"><meta name="viewport" content="width=device-width,initial-scale=1">
      <link rel="stylesheet" href="/fixture.css"><div id="root" style="height:100dvh"></div>
      <script type="module" src="/fixture.js"></script></html>` });
    if (request.url() === `${origin}/fixture.js`) return route.fulfill({ body: script, contentType: "text/javascript" });
    if (request.url() === `${origin}/fixture.css`) return route.fulfill({ body: editing ? css + mobileCss : css, contentType: "text/css" });
    if (editing) {
      if (request.url() === `${origin}/api/v1/notebooks`) return route.fulfill({ json: { notebooks: [] } });
      if (request.url() === `${url}/edit-sessions` && request.method() === "POST") {
        return route.fulfill({ json: { editSession: { id: "fixture", memoId: note.id } } });
      }
      if (request.url() === url && request.method() === "GET") return route.fulfill({ json: { memo: note } });
      if (request.url() === url && request.method() === "PATCH") {
        note = { ...note, contentJson: request.postDataJSON().contentJson, revision: note.revision + 1 };
        return route.fulfill({ json: { memo: note } });
      }
    }
    errors.push(`${request.method()} ${request.url()}`);
    return route.abort();
  });
  await page.goto(origin + path);
  expect(errors).toEqual([]);
  await page.evaluate(note => window.showListMemo(note), note);
  const editor = page.locator(".ProseMirror");
  await expect.poll(async () => errors.length ? errors : editor.getByText("Parent task", { exact: true }).first().isVisible()).toBe(true);
  await expect(editor).toHaveAttribute("contenteditable", String(editing));
  if (editing) {
    await expect(editor).toHaveClass(/edgeever-mobile-tiptap-content/);
    await expect(editor).toBeFocused();
  } else {
    await expect(page.locator(".edgeever-editor")).toHaveAttribute("data-publish-surface", "phone");
    await expect(page.getByRole("button", { name: "Tasks in this note", exact: true })).toBeEnabled();
  }
  await editor.evaluate(el => {
    const editor = (el as HTMLElement & { editor: Editor }).editor;
    editor.on("update", () => el.setAttribute("data-updates", "true"));
    el.addEventListener("pointerdown", event => {
      if (event.isTrusted && (event as PointerEvent).pointerType === "touch") el.setAttribute("data-touch", "true");
    }, true);
  });
  return { editor, errors };
};
const snapshot = (editor: Locator) => editor.evaluate(el => {
  const editor = (el as HTMLElement & { editor: Editor }).editor;
  return { doc: editor.getJSON(), selection: editor.state.selection.toJSON(), updates: (el as HTMLElement).dataset.updates };
});

const checkHit = async (toggle: Locator, reader = false) => {
  await toggle.scrollIntoViewIfNeeded();
  const geometry = await toggle.evaluate(button => {
    const { x, y, width, height, right } = button.getBoundingClientRect();
    const target = document.elementFromPoint(x + width / 2, y + height / 2);
    return { x, right, hit: button.contains(target), viewport: innerWidth, width, height };
  });
  expect(geometry.hit, JSON.stringify(geometry)).toBe(true);
  expect(geometry.x, JSON.stringify(geometry)).toBeGreaterThanOrEqual(0);
  expect(geometry.right).toBeLessThanOrEqual(geometry.viewport);
  if (reader) expect(Math.min(geometry.width, geometry.height)).toBeGreaterThanOrEqual(24);
};

test("the standalone phone editor folds tasks and lists through its existing save path", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 760 });
  const { editor, errors } = await mount(page, true);
  const before = await snapshot(editor);
  const toggles = editor.locator(":scope > ul[data-type=taskList] > li > .edgeever-task-toggle, :scope > :is(ol,ul) > li > p > .edgeever-list-collapse-toggle");
  await expect(toggles).toHaveCount(3);
  const expected = structuredClone(before.doc);
  for (const [index, type] of [[0, "taskList"], [1, "orderedList"], [2, "bulletList"]] as const) {
    const toggle = toggles.nth(index);
    const item = expected.content!.find(n => n.type === type)!.content![0] as TiptapNode;
    item.attrs = { ...item.attrs, collapsed: true };
    await checkHit(toggle);
    const [saving] = await Promise.all([
      page.waitForRequest(r => r.method() === "PATCH" && r.url().endsWith(`/${memo.id}`)),
      toggle.tap(),
    ]);
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(editor).toHaveAttribute("data-touch", "true");
    await expect(editor.locator("p").filter({ hasText: type === "taskList" ? /^Child task$/ : `${type} child` })).toBeHidden();
    expect((await snapshot(editor)).doc).toEqual(expected);
    expect(saving.postDataJSON().contentJson).toEqual(expected);
  }
  for (const toggle of await toggles.all()) {
    await toggle.tap();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
  }
  expect((await snapshot(editor)).doc).toEqual(before.doc);
  expect(errors).toEqual([]);
});

test("phone reader folds a task subtree by touch without editing the note", async ({ page }) => {
  const { editor, errors } = await mount(page);
  const parent = editor.locator(":scope > ul > li").first();
  const toggle = parent.locator(":scope > .edgeever-task-toggle");
  const child = parent.locator(":scope > div > ul");
  await expect(child).toBeVisible();
  const before = await snapshot(editor);
  const box = await toggle.boundingBox();
  expect(box).toBeTruthy();
  await page.touchscreen.tap(box!.x + box!.width / 2, box!.y + box!.height / 2);
  await expect(editor).toHaveAttribute("data-touch", "true");
  await expect(child).toBeHidden();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(parent.locator(":scope > div > p").last()).toBeHidden();
  await expect(editor.getByText("After tasks")).toBeVisible();
  expect(await snapshot(editor)).toEqual(before);
  await toggle.tap();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(child).toBeVisible();
  await checkHit(toggle, true);
  const checkbox = parent.locator(":scope > label > input");
  expect(box!.x + box!.width).toBeLessThanOrEqual((await checkbox.boundingBox())!.x);
  await checkbox.tap();
  await expect(checkbox).not.toBeChecked();
  expect(await snapshot(editor)).toEqual(before);
  expect(errors).toEqual([]);
});

test("nested reader folds survive parent taps and reset on a new note or desktop layout", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 760 });
  const { editor, errors } = await mount(page);
  const root = editor.locator(":scope > ul[data-type=taskList]");
  const folds = root.getByRole("button");
  const grandchild = root.locator("p").filter({ hasText: "Grandchild task" });
  await expect(folds).toHaveCount(2);
  await folds.nth(1).tap();
  await expect(grandchild).toBeHidden();
  await folds.first().tap();
  await expect(folds).toHaveCount(1);
  await folds.first().tap();
  await expect(folds.nth(1)).toHaveAttribute("aria-expanded", "false");
  await expect(grandchild).toBeHidden();

  const next = structuredClone(memo);
  next.id = "local_second_list";
  next.contentJson.content[1] = paragraph("Second note");
  await page.evaluate(note => window.showListMemo(note), next);
  await expect(editor.getByText("Second note")).toBeVisible();
  await expect(grandchild).toBeVisible();
  await folds.first().tap();
  await expect(grandchild).toBeHidden();
  await page.setViewportSize({ width: 1024, height: 812 });
  await expect(editor).toHaveAttribute("contenteditable", "true");
  await expect(grandchild).toBeVisible();
  await expect(editor.locator(".edgeever-list-collapse-toggle")).toHaveCount(2);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(editor).toHaveAttribute("contenteditable", "false");
  await expect(folds).toHaveCount(2);
  await expect(editor.locator(".edgeever-list-collapse-toggle")).toHaveCount(2);
  expect(errors).toEqual([]);
});

for (const text of ["orderedList child", "Child task"]) {
  test(`locating ${text} reveals the path without changing saved or unrelated folds`, async ({ page }) => {
    const note = structuredClone(memo);
    (note.contentJson.content[0].content![0] as TiptapNode).attrs = { collapsed: true };
    const { editor, errors } = await mount(page, false, note);
    const before = await snapshot(editor);
    const task = editor.locator(":scope > ul[data-type=taskList] > li > .edgeever-task-toggle");
    await expect(task).toHaveAttribute("aria-expanded", "false");
    const list = editor.locator(":scope > ol .edgeever-list-collapse-toggle");
    await list.tap();
    await expect(list).toHaveAttribute("aria-expanded", "false");

    await page.getByRole("button", { name: "Tasks in this note", exact: true }).tap();
    const dialog = page.getByRole("dialog");
    if (text === "Child task") await dialog.getByRole("button", { name: "Expand Parent task" }).tap();
    await dialog.getByRole("button", { name: `Go to source · ${text}`, exact: true }).tap();
    await expect(dialog).toBeHidden();
    await expect(editor.locator("p").filter({ hasText: new RegExp(`^${text}$`) })).toBeVisible();
    const after = await snapshot(editor);
    expect(after.doc).toEqual(before.doc);
    expect(after.updates).toBeUndefined();
    await expect(task).toHaveAttribute("aria-expanded", String(text === "Child task"));
    await expect(list).toHaveAttribute("aria-expanded", String(text === "orderedList child"));
    expect(errors).toEqual([]);
  });
}

for (const type of ["orderedList", "bulletList"]) {
  test(`phone reader exposes a tappable fold for ${type}`, async ({ page }) => {
    const { editor, errors } = await mount(page);
    const list = editor.locator(type === "orderedList" ? ":scope > ol" : ":scope > ul:not([data-type])");
    const parent = list.locator(":scope > li").first();
    const toggle = parent.locator(":scope > p > .edgeever-list-collapse-toggle");
    const child = list.locator("p").filter({ hasText: `${type} child` });
    await expect(child).toBeVisible();
    await parent.locator(":scope > p").first().tap();
    await expect(editor).toHaveAttribute("data-touch", "true");
    await expect(toggle).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(await list.evaluate(el => getComputedStyle(el).listStyleType)).not.toBe("none");
    await expect(list.locator(":scope > li").last().getByRole("button")).toHaveCount(0);
    const before = await snapshot(editor);
    await toggle.tap();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(child).toBeHidden();
    await expect(list.getByText(`${type} details`)).toBeHidden();
    await expect(list.getByText(`${type} sibling`)).toBeVisible();
    expect(await snapshot(editor)).toEqual(before);
    await toggle.tap();
    await expect(child).toBeVisible();
    await expect(list.getByText(`${type} details`)).toBeVisible();
    expect(await snapshot(editor)).toEqual(before);
    await checkHit(toggle, true);
    expect(await toggle.evaluate(button => {
      const range = document.createRange();
      range.selectNodeContents(button.parentElement!.lastChild!);
      const rect = button.getBoundingClientRect();
      return Array.from(range.getClientRects()).every(text => text.right <= rect.left || text.left >= rect.right);
    })).toBe(true);
    expect(errors).toEqual([]);
  });
}
