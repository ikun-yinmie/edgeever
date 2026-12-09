import { createServer, type Server } from "node:http";
import { resolve } from "node:path";
import { build } from "esbuild";
import postcss from "postcss";
import tailwindcss from "tailwindcss";
import { expect, test, type Page } from "@playwright/test";
import type { JSONContent } from "@tiptap/core";
import webTailwindConfig from "../../../apps/web/tailwind.config";
import type { FixtureDocument, FixtureOptions, FixtureSnapshot, ParagraphFixture } from "./paragraph-alignment.fixture";

// Run with the browser-fixtures config, never the account/database E2E config.
// The only HTTP server is this static, loopback-only production-component host.
let server: Server | undefined;
let url: string;
let browserErrors: string[];
let blockedRequests: string[];

test.beforeAll(async () => {
  const root = process.cwd();
  const [javascript, stylesheet] = await Promise.all([
    build({
      entryPoints: [resolve(root, "tests/e2e/browser-fixtures/paragraph-alignment.fixture.tsx")],
      bundle: true, write: false, format: "iife", platform: "browser", jsx: "automatic",
      define: { "process.env.NODE_ENV": '"development"' },
    }),
    build({
      entryPoints: [resolve(root, "apps/web/src/styles/globals.css")],
      bundle: true, write: false, outdir: "unused-paragraph-fixture-output", platform: "browser",
      loader: { ".woff": "dataurl", ".woff2": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" },
    }),
  ]);
  const css = await postcss([tailwindcss({
    ...webTailwindConfig,
    content: [resolve(root, "apps/web/src/**/*.{ts,tsx}")],
  })]).process(stylesheet.outputFiles[0]!.text, { from: undefined });
  const script = javascript.outputFiles[0]!.text;
  server = createServer((request, response) => {
    if (request.method !== "GET" || !["/", "/fixture.js", "/fixture.css", "/fixture-image.svg", "/favicon.ico"].includes(request.url ?? "")) {
      response.writeHead(404).end("Fixture route not found");
      return;
    }
    response.setHeader("Cache-Control", "no-store");
    if (request.url === "/favicon.ico") return void response.writeHead(204).end();
    if (request.url === "/fixture-image.svg") {
      response.setHeader("Content-Type", "image/svg+xml");
      response.end('<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40"><rect width="80" height="40" fill="#16a06e"/></svg>');
    } else if (request.url === "/fixture.js") {
      response.setHeader("Content-Type", "text/javascript; charset=utf-8");
      response.end(script);
    } else if (request.url === "/fixture.css") {
      response.setHeader("Content-Type", "text/css; charset=utf-8");
      response.end(css.css);
    } else {
      response.setHeader("Content-Type", "text/html; charset=utf-8");
      response.end(`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
        <link rel="stylesheet" href="/fixture.css">
        <style>body { margin: 0; } #fixture-host { max-width: 760px; margin: 16px auto; padding: 16px; } #toolbar { display: flex; margin-bottom: 16px; }</style>
        <main id="fixture-host"><div id="toolbar"></div><div class="edgeever-editor" data-editor-theme="default"><div id="editor"></div></div></main>
        <script src="/fixture.js"></script></html>`);
    }
  });
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Paragraph fixture failed to bind");
  url = `http://127.0.0.1:${address.port}`;
});

test.afterAll(async () => {
  if (server) await new Promise<void>((resolve, reject) => server!.close((error) => error ? reject(error) : resolve()));
});

test.beforeEach(async ({ page }) => {
  browserErrors = [];
  blockedRequests = [];
  page.on("pageerror", (error) => browserErrors.push(error.message));
  await page.route("**/*", async (route) => {
    const request = route.request();
    const target = new URL(request.url());
    if (target.origin === url && request.method() === "GET"
      && ["/", "/fixture.js", "/fixture.css", "/fixture-image.svg", "/favicon.ico"].includes(target.pathname)) {
      await route.continue();
    } else {
      blockedRequests.push(`${request.method()} ${request.url()}`);
      await route.abort("blockedbyclient");
    }
  });
  await page.goto(url);
  await expect(page.locator("html")).toHaveAttribute("data-fixture-ready", "true");
  await expect(page.getByRole("button", { name: "段落格式", exact: true })).toBeVisible();
  await expect(page.locator('.ProseMirror img[alt="Alignment media sentinel"]')).toBeVisible();
  await expect.poll(() => page.locator('.ProseMirror img').evaluate((element) =>
    (element as HTMLImageElement).complete && (element as HTMLImageElement).naturalWidth > 0)).toBe(true);
});

test.afterEach(async ({ page }, info) => {
  await info.attach("static-fixture-runtime", {
    contentType: "application/json",
    body: JSON.stringify({ viewport: page.viewportSize(), browserErrors, blockedRequests }),
  });
  expect.soft(browserErrors, "production fixture has no runtime errors").toEqual([]);
  expect.soft(blockedRequests, "no API, database, account or external-origin requests").toEqual([]);
});

test("paragraph format menu exposes left, center, right and label alignment", async ({ page }) => {
  await expect(page.locator(".ProseMirror")).toContainText("发票总额: 565.54");
  await page.getByRole("button", { name: "段落格式", exact: true }).click();
  await expect(page.getByRole("menu")).toBeVisible();
  await expect(page.getByRole("slider")).toBeVisible();
  expect(browserErrors, "fixture must mount before interpreting missing controls as feature RED").toEqual([]);
  await expect(page.getByRole("menuitem", { name: "左对齐", exact: true })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "居中对齐", exact: true })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "右对齐", exact: true })).toBeVisible();
  await expect(page.getByText("标签对齐", { exact: true })).toBeVisible();
  await expect(page.getByRole("textbox", { name: /分隔符/ })).toHaveValue(":");
  await expect(page.getByRole("button", { name: "对齐分隔符前文字", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "清除标签对齐", exact: true })).toBeVisible();
});

const state = (page: Page): Promise<FixtureSnapshot> => page.evaluate(() => window.paragraphFixture.snapshot());
const mount = (page: Page, options: FixtureOptions = {}): Promise<FixtureSnapshot> =>
  page.evaluate((options) => window.paragraphFixture.mount(options), options);
const select = (page: Page, first: number, last = first, fromOffset = 0, toOffset?: number): Promise<FixtureSnapshot> =>
  page.evaluate(({ first, last, fromOffset, toOffset }) =>
    window.paragraphFixture.selectBlocks(first, last, fromOffset, toOffset), { first, last, fromOffset, toOffset });

const openMenu = async (page: Page) => {
  const menu = page.getByRole("menu");
  if (!await menu.isVisible()) await page.getByRole("button", { name: "段落格式", exact: true }).click();
  await expect(menu).toBeVisible();
  return menu;
};

const closeMenu = async (page: Page) => {
  if (await page.getByRole("menu").isVisible()) await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
};

const setScope = async (page: Page, value: "line" | "selection" | "document") => {
  await openMenu(page);
  await page.getByRole("combobox", { name: "对齐范围", exact: true }).selectOption(value);
};

const clickAction = async (page: Page, name: string, role: "menuitem" | "button", scope?: "line" | "selection" | "document") => {
  await openMenu(page);
  if (scope) await setScope(page, scope);
  const action = page.getByRole(role, { name, exact: true });
  await expect(action).toBeVisible();
  await action.click();
  const clicks: ParagraphFixture["clicks"] = await page.evaluate(() => window.paragraphFixture.clicks);
  expect(clicks.some((click) => click.name === name && click.trusted), `${name} receives a trusted browser click`).toBe(true);
  await closeMenu(page);
};

const undo = async (page: Page) => {
  await closeMenu(page);
  await page.locator(".ProseMirror").focus();
  await page.keyboard.press("ControlOrMeta+z");
};

const textOf = (node: JSONContent): string => node.text ?? node.content?.map(textOf).join("") ?? "";
const isParagraph = (node: JSONContent) => node.type === "paragraph" || node.type === "heading";

// Ignore only the formatting this action is allowed to change. Merge equivalent
// neighboring text nodes so harmless mark-boundary splits don't hide lost text,
// lost inline marks, changed paragraph attrs, or reordered media/blocks.
const withoutAlignment = (node: JSONContent, kind: "labels" | "paragraphs"): JSONContent => {
  const copy = structuredClone(node);
  if (kind === "paragraphs" && copy.attrs) delete copy.attrs.textAlign;
  if (kind === "labels" && copy.marks) {
    copy.marks = copy.marks.filter((mark) => mark.type !== "labelAlignment");
    if (!copy.marks.length) delete copy.marks;
  }
  if (copy.content) {
    copy.content = copy.content.map((child) => withoutAlignment(child, kind)).reduce<JSONContent[]>((result, child) => {
      const previous = result.at(-1);
      if (previous?.type === "text" && child.type === "text" && JSON.stringify(previous.marks) === JSON.stringify(child.marks)) {
        previous.text = (previous.text ?? "") + (child.text ?? "");
      } else result.push(child);
      return result;
    }, []);
  }
  return copy;
};

const labelMarks = (node: JSONContent): Array<{ type: string; attrs?: Record<string, any> }> => [
  ...(node.marks?.filter((mark) => mark.type === "labelAlignment") ?? []),
  ...(node.content?.flatMap(labelMarks) ?? []),
];

const assertLabelRanges = (doc: FixtureDocument, indexes: number[], delimiter = ":") => {
  const widths: number[] = [];
  for (const [index, node] of doc.content.entries()) {
    if (!indexes.includes(index)) {
      expect(labelMarks(node), `block ${index} is not a matching target`).toEqual([]);
      continue;
    }
    const value = textOf(node);
    const boundary = delimiter === ":" || delimiter === "：" ? value.search(/[:：]/u) : value.indexOf(delimiter);
    expect(boundary, `block ${index} has the requested delimiter`).toBeGreaterThan(0);
    let offset = 0;
    for (const child of node.content ?? []) {
      expect(child.type).toBe("text");
      const alignment = child.marks?.find((mark) => mark.type === "labelAlignment");
      for (const character of child.text ?? "") {
        if (offset < boundary) {
          expect(alignment, `label character ${character} at ${index}:${offset} is aligned`).toBeDefined();
          expect(typeof alignment!.attrs?.width).toBe("number");
          expect(Number.isFinite(alignment!.attrs!.width)).toBe(true);
          expect(alignment!.attrs!.width).toBeGreaterThan(0);
          widths.push(alignment!.attrs!.width);
        } else {
          expect(alignment, `delimiter/value character ${character} at ${index}:${offset} must not be wrapped`).toBeUndefined();
        }
        offset += character.length;
      }
    }
  }
  expect(widths.length).toBeGreaterThan(0);
  expect(new Set(widths).size, "all labels from one action share one em width").toBe(1);
  return widths[0]!;
};

const labelGeometry = (page: Page) => page.locator(".ProseMirror > p").evaluateAll((paragraphs) =>
  paragraphs.filter((paragraph) => /^(发票总额|补助|税)[:：]/u.test(paragraph.textContent ?? "")).map((paragraph) => {
    const value = paragraph.textContent!;
    const boundary = value.search(/[:：]/u);
    const charRect = (index: number) => {
      const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT);
      let node: Node | null;
      let offset = index;
      while ((node = walker.nextNode())) {
        if (offset < node.textContent!.length) {
          const range = document.createRange();
          range.setStart(node, offset);
          range.setEnd(node, offset + 1);
          const rect = range.getBoundingClientRect();
          return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
        }
        offset -= node.textContent!.length;
      }
      throw new Error(`No character ${index} in ${value}`);
    };
    const spans = Array.from(paragraph.querySelectorAll<HTMLElement>("span[data-label-alignment]"));
    return {
      value, delimiter: charRect(boundary), first: charRect(0), last: charRect(boundary - 1),
      spans: spans.map((span) => ({
        text: span.textContent, width: span.getBoundingClientRect().width,
        fontSize: parseFloat(getComputedStyle(span).fontSize),
      })),
    };
  }));

const canonicalDocument = (page: Page, doc: FixtureDocument) => page.evaluate((doc) => {
  const normalize = (node: JSONContent): JSONContent => {
    if (node.marks) {
      node.marks = node.marks.map((mark) => {
        if (mark.attrs) for (const key of ["color", "backgroundColor"]) if (mark.attrs[key]) {
          const probe = document.createElement("span");
          probe.style.color = mark.attrs[key];
          mark.attrs[key] = probe.style.color;
        }
        if (mark.type === "textStyle" && mark.attrs) {
          for (const key of ["backgroundColor", "fontSize"]) if (mark.attrs[key] === "") mark.attrs[key] = null;
        }
        return mark;
      });
    }
    if (node.content) node.content = node.content.map(normalize);
    return node;
  };
  return normalize(doc);
}, doc);

test("fixture preserves mixed bold/color, protected code and loaded media before alignment", async ({ page }) => {
  const baseline = await state(page);
  expect(baseline.json.content.map((node) => node.type)).toEqual([
    "heading", "paragraph", "paragraph", "paragraph", "paragraph", "codeBlock", "image", "paragraph",
  ]);
  expect(baseline.text).toContain("发票总额: 565.54");
  expect(baseline.text).toContain("补助：");
  const invoice = baseline.json.content[1]!;
  expect(invoice.content![0]!.marks).toEqual(expect.arrayContaining([
    expect.objectContaining({ type: "bold" }),
    expect.objectContaining({ type: "textStyle", attrs: expect.objectContaining({ color: "#b91c1c" }) }),
  ]));
  expect(invoice.attrs).toEqual(expect.objectContaining({ lineHeight: "1.75", lineSpacing: 3 }));
  await expect(page.locator(".ProseMirror > p").first().locator("strong").first()).toHaveCSS("font-weight", "800");
  await expect(page.locator(".ProseMirror > p").first().getByText("发票", { exact: true })).toHaveCSS("color", "rgb(185, 28, 28)");
  await openMenu(page);
  await expect(page.getByRole("slider")).toBeVisible();
});

for (const [name, alignment] of [["左对齐", "left"], ["居中对齐", "center"], ["右对齐", "right"]] as const) {
  test(`${name} with explicit entire-note scope renders real CSS and is one undo`, async ({ page }) => {
    const content = (await state(page)).json;
    for (const node of content.content) if (isParagraph(node)) node.attrs = { ...node.attrs, textAlign: alignment === "left" ? "right" : "left" };
    await mount(page, { content });
    const before = await select(page, 3, 3, 1, 1);
    expect(before.selection.empty).toBe(true);
    await clickAction(page, name, "menuitem", "document");
    const after = await state(page);
    expect(after.text).toBe(before.text);
    expect(after.selection).toEqual(before.selection);
    expect(withoutAlignment(after.json, "paragraphs")).toEqual(withoutAlignment(before.json, "paragraphs"));
    for (const [index, node] of after.json.content.entries()) {
      if (isParagraph(node)) expect(node.attrs?.textAlign, `paragraph ${index}`).toBe(alignment);
      else expect(node).toEqual(before.json.content[index]);
    }
    for (const element of await page.locator(".ProseMirror > p, .ProseMirror h2").all()) {
      await expect(element).toHaveCSS("text-align", alignment);
    }
    await undo(page);
    await expect.poll(async () => (await state(page)).json).toEqual(before.json);
    await page.keyboard.press("ControlOrMeta+Shift+z");
    await expect.poll(async () => (await state(page)).json).toEqual(after.json);
  });
}

test("alignment scope defaults to current logical line and can explicitly target the entire note", async ({ page }) => {
  const content = (await state(page)).json;
  content.content[1] = { type: "paragraph", attrs: { lineHeight: "1.75", indentLeft: 2 }, content: [
    { type: "text", text: "首行: 1", marks: [{ type: "bold" }] }, { type: "hardBreak" },
    { type: "text", text: "中间行: 2", marks: [{ type: "italic" }] }, { type: "hardBreak" },
    { type: "text", text: "尾行: 3" },
  ] };
  await mount(page, { content });
  const before = await select(page, 1, 1, 7, 7);
  await openMenu(page);
  const scope = page.getByRole("combobox", { name: "对齐范围", exact: true });
  await expect(scope).toHaveValue("line");
  await expect(scope.locator('option[value="selection"]')).toHaveJSProperty("disabled", true);
  await expect(page.getByText("左右/居中对齐作用于所涉整段；标签对齐按逻辑行（换行符或段落分隔）处理。", { exact: true })).toBeVisible();
  await clickAction(page, "对齐分隔符前文字", "button");
  const after = await state(page);
  expect(withoutAlignment(after.json, "labels")).toEqual(before.json);
  expect(after.selection).toEqual(before.selection);
  await expect(page.locator("span[data-label-alignment]")).toHaveText(["中间行"]);
  for (const index of [0, 2, 3, 4, 5, 6, 7]) expect(after.json.content[index]).toEqual(before.json.content[index]);
  await undo(page);
  await expect.poll(async () => (await state(page)).json).toEqual(before.json);
  await openMenu(page);
  await scope.selectOption({ label: "整篇笔记" });
  await clickAction(page, "对齐分隔符前文字", "button");
  await expect(page.locator("span[data-label-alignment]")).toHaveText(["首行", "中间行", "尾行", "补助", "税"]);
  expect(withoutAlignment((await state(page)).json, "labels")).toEqual(before.json);
});

test("editing a separator retains selected hardBreak lines, with current-line clear anchored at the selection head", async ({ page }) => {
  const content = (await state(page)).json;
  const lines = ["首行= 1", "选择甲= 2", "选择乙= 3", "尾行= 4"];
  content.content[1] = { type: "paragraph", content: lines.flatMap((text, index) => [
    ...(index ? [{ type: "hardBreak" }] : []),
    { type: "text", text, marks: [{ type: "bold" }] },
  ]) };
  await mount(page, { content });
  const from = lines[0]!.length + 1 + 4;
  const to = lines[0]!.length + lines[1]!.length + 2 + 4;
  const before = await select(page, 1, 1, from, to);
  await openMenu(page);
  await expect(page.getByRole("combobox", { name: "对齐范围", exact: true })).toHaveValue("selection");
  await page.getByRole("textbox", { name: /分隔符/ }).fill("=");
  await clickAction(page, "对齐分隔符前文字", "button");
  const aligned = await state(page);
  expect(aligned.selection).toEqual(before.selection);
  expect(withoutAlignment(aligned.json, "labels")).toEqual(before.json);
  await expect(page.locator("span[data-label-alignment]")).toHaveText(["选择甲", "选择乙"]);
  await clickAction(page, "清除标签对齐", "button", "line");
  const cleared = await state(page);
  expect(cleared.selection).toEqual(before.selection);
  await expect(page.locator("span[data-label-alignment]")).toHaveText(["选择甲"]);
  expect(withoutAlignment(cleared.json, "labels")).toEqual(before.json);
  await undo(page);
  await expect.poll(async () => (await state(page)).json).toEqual(aligned.json);
  await undo(page);
  await expect.poll(async () => (await state(page)).json).toEqual(before.json);
});

test("the scope selector is keyboard-operable at 390px and skips the disabled selection option", async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const before = await select(page, 2, 2, 1, 1);
  await openMenu(page);
  const scope = page.getByRole("combobox", { name: "对齐范围", exact: true });
  await expect(scope).toBeInViewport();
  await scope.focus();
  await scope.press("ArrowDown");
  await expect(scope).toHaveValue("document");
  await scope.press("ArrowUp");
  await expect(scope).toHaveValue("line");
  expect((await state(page)).json).toEqual(before.json);
  const bounds = await page.getByRole("menu").boundingBox();
  expect(bounds!.x).toBeGreaterThanOrEqual(0);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(391);
  await page.screenshot({ path: info.outputPath("alignment-scope-menu-390.png") });
  await clickAction(page, "居中对齐", "menuitem");
  const expected = structuredClone(before.json);
  expected.content[2]!.attrs = { ...expected.content[2]!.attrs, textAlign: "center" };
  expect((await state(page)).json).toEqual(expected);
});

test("current-line paragraph alignment changes its whole paragraph, not neighboring blocks", async ({ page }) => {
  const before = await select(page, 2, 2, 1, 1);
  await clickAction(page, "居中对齐", "menuitem");
  const after = await state(page);
  const expected = structuredClone(before.json);
  expected.content[2]!.attrs = { ...expected.content[2]!.attrs, textAlign: "center" };
  expect(after.json).toEqual(expected);
  expect(after.selection).toEqual(before.selection);
  await expect(page.locator(".ProseMirror > p").nth(1)).toHaveCSS("text-align", "center");
  await clickAction(page, "恢复默认对齐", "menuitem");
  expect((await state(page)).json).toEqual(before.json);
});

for (const [action, role] of [["居中对齐", "menuitem"], ["对齐分隔符前文字", "button"]] as const) {
  test(`${action} retains typing marks through the real popup`, async ({ page }) => {
    await select(page, 2, 2, 3, 3);
    await page.keyboard.press("ControlOrMeta+b");
    const before = await state(page);
    expect(before.storedMarks).toEqual(expect.arrayContaining([expect.objectContaining({ type: "bold" })]));
    await clickAction(page, action, role);
    expect((await state(page)).storedMarks).toEqual(before.storedMarks);
    await page.locator(".ProseMirror").focus();
    await page.keyboard.type("X");
    const inserted = (await state(page)).json.content[2]!.content!.at(-1)!;
    expect(inserted.text).toBe("X");
    expect(inserted.marks).toEqual(before.storedMarks);
  });
}

test("alignment scope does not change the existing caret-based whole-note line-spacing default", async ({ page }) => {
  const before = await select(page, 3, 3, 1, 1);
  await setScope(page, "line");
  await clickAction(page, "2 倍行距", "menuitem");
  const after = await state(page);
  const expected = structuredClone(before.json);
  for (const node of expected.content) if (isParagraph(node)) {
    node.attrs = { ...node.attrs, lineHeight: "2", lineSpacing: null };
  }
  expect(after.json).toEqual(expected);
  await undo(page);
  await expect.poll(async () => (await state(page)).json).toEqual(before.json);
});

test("paragraph alignment changes only partially selected paragraphs and keeps the selection", async ({ page }) => {
  const content = (await state(page)).json;
  for (const node of content.content) if (isParagraph(node)) node.attrs = { ...node.attrs, textAlign: "right" };
  await mount(page, { content });
  const before = await select(page, 1, 2, 1, 1);
  expect(before.selection.empty).toBe(false);
  await clickAction(page, "居中对齐", "menuitem");
  const after = await state(page);
  expect(after.text).toBe(before.text);
  expect(after.selection).toEqual(before.selection);
  for (const [index, node] of after.json.content.entries()) {
    if ([1, 2].includes(index)) {
      expect(node.attrs?.textAlign).toBe("center");
      expect(withoutAlignment(node, "paragraphs")).toEqual(withoutAlignment(before.json.content[index]!, "paragraphs"));
    } else expect(node, `outside selected paragraphs: ${index}`).toEqual(before.json.content[index]);
  }
  const paragraphs = page.locator(".ProseMirror > p");
  await expect(paragraphs.nth(0)).toHaveCSS("text-align", "center");
  await expect(paragraphs.nth(1)).toHaveCSS("text-align", "center");
  await expect(paragraphs.nth(2)).toHaveCSS("text-align", "right");
  await undo(page);
  await expect.poll(async () => (await state(page)).json).toEqual(before.json);
});

for (const viewport of [{ width: 1200, height: 900 }, { width: 390, height: 844 }]) {
  test(`label alignment puts ASCII/Chinese colons in one column and spreads the short label at ${viewport.width}px`, async ({ page }, info) => {
    await page.setViewportSize(viewport);
    await mount(page, { dark: viewport.width === 390 });
    expect(await page.evaluate(() => innerWidth)).toBe(viewport.width);
    const before = await select(page, 3, 3, 1, 1);
    const originalGeometry = await labelGeometry(page);
    await openMenu(page);
    await expect(page.getByRole("textbox", { name: /分隔符/ })).toHaveValue(":");
    await clickAction(page, "对齐分隔符前文字", "button", "document");
    const after = await state(page);
    expect(after.text, "alignment must not insert padding characters or alter amounts").toBe(before.text);
    expect(after.selection).toEqual(before.selection);
    expect(withoutAlignment(after.json, "labels")).toEqual(before.json);
    const widthEm = assertLabelRanges(after.json, [1, 2, 3]);
    const geometry = await labelGeometry(page);
    expect(geometry).toHaveLength(3);
    for (const line of geometry) {
      expect(Math.abs(line.delimiter.left - geometry[0]!.delimiter.left), line.value).toBeLessThanOrEqual(1);
      expect(line.spans, "mixed marks must not create several fixed-width label boxes").toHaveLength(1);
      expect(line.spans[0]!.text).toBe(line.value.split(/[:：]/u)[0]);
      expect(line.spans[0]!.width / line.spans[0]!.fontSize).toBeCloseTo(widthEm, 1);
      expect(Math.abs(line.delimiter.top - line.first.top), "delimiter stays on the label's line").toBeLessThanOrEqual(3);
    }
    const supplementBefore = originalGeometry.find((line) => line.value.startsWith("补助"))!;
    const supplement = geometry.find((line) => line.value.startsWith("补助"))!;
    expect(supplement.last.left - supplement.first.left, "short label's final glyph is distributed toward the column end")
      .toBeGreaterThan(supplementBefore.last.left - supplementBefore.first.left + 12);
    await expect(page.locator(".ProseMirror > p").first().getByText("发票", { exact: true })).toHaveCSS("color", "rgb(185, 28, 28)");
    await expect(page.locator(".ProseMirror > p").first().locator("strong").first()).toHaveCSS("font-weight", "800");
    const bounds = await page.locator(".ProseMirror").evaluate((element) => ({
      width: element.clientWidth, scrollWidth: element.scrollWidth,
      pageWidth: document.documentElement.clientWidth, pageScrollWidth: document.documentElement.scrollWidth,
      rectangles: Array.from(element.querySelectorAll("p, span[data-label-alignment], img")).map((child) => {
        const rect = child.getBoundingClientRect();
        return { left: rect.left, right: rect.right };
      }),
    }));
    expect(bounds.scrollWidth).toBeLessThanOrEqual(bounds.width + 1);
    expect(bounds.pageScrollWidth).toBeLessThanOrEqual(bounds.pageWidth + 1);
    for (const rect of bounds.rectangles) {
      expect(rect.left).toBeGreaterThanOrEqual(-1);
      expect(rect.right).toBeLessThanOrEqual(viewport.width + 1);
    }
    await openMenu(page);
    const menuBox = await page.getByRole("menu").boundingBox();
    expect(menuBox!.x).toBeGreaterThanOrEqual(0);
    expect(menuBox!.x + menuBox!.width).toBeLessThanOrEqual(viewport.width + 1);
    await page.getByRole("button", { name: "清除标签对齐", exact: true }).scrollIntoViewIfNeeded();
    await expect(page.getByRole("button", { name: "清除标签对齐", exact: true })).toBeInViewport();
    await closeMenu(page);
    await info.attach(`label-geometry-${viewport.width}`, {
      contentType: "application/json", body: JSON.stringify({ widthEm, originalGeometry, geometry, bounds }),
    });
    await page.screenshot({ path: info.outputPath(`label-alignment-${viewport.width}.png`) });
    await undo(page);
    await expect.poll(async () => (await state(page)).json).toEqual(before.json);
    await expect(page.locator("span[data-label-alignment]")).toHaveCount(0);
  });
}

test("editing the delimiter preserves a partial selection and only formats its paragraphs", async ({ page }) => {
  const content = (await state(page)).json;
  content.content[1] = { type: "paragraph", content: [{ type: "text", text: "发票总额= 565.54", marks: [{ type: "bold" }] }] };
  content.content[2] = { type: "paragraph", content: [{ type: "text", text: "补助=" }] };
  content.content[7] = { type: "paragraph", content: [{ type: "text", text: "未选中标签= 999" }] };
  await mount(page, { content });
  const before = await select(page, 1, 2, 1, 1);
  await openMenu(page);
  const delimiter = page.getByRole("textbox", { name: /分隔符/ });
  await expect(delimiter).toHaveValue(":");
  await delimiter.fill("=");
  await clickAction(page, "对齐分隔符前文字", "button");
  const after = await state(page);
  expect(after.text).toBe(before.text);
  expect(withoutAlignment(after.json, "labels")).toEqual(before.json);
  assertLabelRanges(after.json, [1, 2], "=");
  for (const index of [0, 3, 4, 5, 6, 7]) expect(after.json.content[index]).toEqual(before.json.content[index]);
  await expect(page.locator("span[data-label-alignment]")).toHaveCount(2);
  await undo(page);
  await expect.poll(async () => (await state(page)).json).toEqual(before.json);
});

test("entering a Chinese colon also recognizes the ASCII colon", async ({ page }) => {
  const before = await state(page);
  await openMenu(page);
  await expect(page.getByRole("textbox", { name: /分隔符/ })).toBeVisible();
  await page.getByRole("textbox", { name: /分隔符/ }).fill("：");
  await clickAction(page, "对齐分隔符前文字", "button", "document");
  const after = await state(page);
  expect(withoutAlignment(after.json, "labels")).toEqual(before.json);
  assertLabelRanges(after.json, [1, 2, 3], "：");
});

test("clear label alignment changes only selected paragraphs and is undoable without losing other marks", async ({ page }) => {
  const original = await state(page);
  await clickAction(page, "对齐分隔符前文字", "button", "document");
  const aligned = await state(page);
  assertLabelRanges(aligned.json, [1, 2, 3]);
  await select(page, 1, 1, 1, 2);
  await clickAction(page, "清除标签对齐", "button");
  const cleared = await state(page);
  expect(cleared.text).toBe(original.text);
  expect(cleared.json.content[1]).toEqual(original.json.content[1]);
  for (const [index, node] of cleared.json.content.entries()) if (index !== 1) expect(node).toEqual(aligned.json.content[index]);
  assertLabelRanges(cleared.json, [2, 3]);
  await undo(page);
  await expect.poll(async () => (await state(page)).json).toEqual(aligned.json);
});

test("explicit entire-note clear removes all label alignment without touching paragraph alignment", async ({ page }) => {
  await clickAction(page, "右对齐", "menuitem", "document");
  const original = await state(page);
  await clickAction(page, "对齐分隔符前文字", "button", "document");
  const aligned = await state(page);
  assertLabelRanges(aligned.json, [1, 2, 3]);
  await select(page, 3, 3, 1, 1);
  await clickAction(page, "清除标签对齐", "button", "document");
  expect((await state(page)).json).toEqual(original.json);
  await expect(page.locator("span[data-label-alignment]")).toHaveCount(0);
  await undo(page);
  await expect.poll(async () => (await state(page)).json).toEqual(aligned.json);
});

test("reapplying label alignment is idempotent and does not nest or inflate label boxes", async ({ page }) => {
  const before = await state(page);
  await clickAction(page, "对齐分隔符前文字", "button", "document");
  const first = await state(page);
  const geometry = await labelGeometry(page);
  await clickAction(page, "对齐分隔符前文字", "button", "document");
  expect((await state(page)).json).toEqual(first.json);
  expect(await labelGeometry(page)).toEqual(geometry);
  await expect(page.locator("span[data-label-alignment]")).toHaveCount(3);
  await expect(page.locator("span[data-label-alignment] span[data-label-alignment]")).toHaveCount(0);
  expect(withoutAlignment(first.json, "labels")).toEqual(before.json);
});

for (const format of ["markdown", "html"] as const) {
  test(`${format} roundtrip retains paragraph alignment, numeric em labels, mixed bold/color and original text`, async ({ page }) => {
    // Keep this codec contract independent from pre-existing line-spacing/media
    // serialization behavior; those protected nodes are checked by action tests.
    const content: FixtureDocument = {
      type: "doc", content: (await state(page)).json.content.filter((node) => node.type === "paragraph").slice(0, 3)
        .map((node) => ({ ...node, attrs: {} })),
    };
    await mount(page, { content });
    await clickAction(page, "居中对齐", "menuitem", "document");
    await clickAction(page, "对齐分隔符前文字", "button", "document");
    const before = await state(page);
    const widthEm = assertLabelRanges(before.json, [0, 1, 2]);
    const result = await page.evaluate((format) => window.paragraphFixture.roundTrip(format), format);
    expect(result.source).toContain("565.54");
    expect(result.source).toContain("data-label-alignment");
    expect(result.snapshot.text).toBe(before.text);
    expect(await canonicalDocument(page, result.snapshot.json)).toEqual(await canonicalDocument(page, before.json));
    expect(assertLabelRanges(result.snapshot.json, [0, 1, 2])).toBe(widthEm);
    await expect(page.locator("span[data-label-alignment]")).toHaveCount(3);
    for (const paragraph of await page.locator(".ProseMirror > p").all()) await expect(paragraph).toHaveCSS("text-align", "center");
    await expect(page.locator(".ProseMirror > p").first().getByText("发票", { exact: true })).toHaveCSS("color", "rgb(185, 28, 28)");
  });
}

test("readOnly disables the real menu and typing cannot change the document", async ({ page }) => {
  const before = await mount(page, { readOnly: true });
  const trigger = page.getByRole("button", { name: "段落格式", exact: true });
  await expect(trigger).toBeDisabled();
  await expect(page.locator(".ProseMirror")).toHaveAttribute("contenteditable", "false");
  await page.locator(".ProseMirror").click();
  await page.keyboard.type("不应写入");
  expect((await state(page)).json).toEqual(before.json);
  await expect(page.getByRole("menu")).toHaveCount(0);
});

test("a non-editable editor rejects alignment even if its host has not yet set readOnly", async ({ page }) => {
  const before = await mount(page, { editable: false, readOnly: false });
  const trigger = page.getByRole("button", { name: "段落格式", exact: true });
  if (await trigger.isEnabled()) {
    for (const [name, role] of [["居中对齐", "menuitem"], ["对齐分隔符前文字", "button"], ["清除标签对齐", "button"]] as const) {
      await openMenu(page);
      const control = page.getByRole(role, { name, exact: true });
      await expect(control).toBeVisible();
      const disabled = !await control.isEnabled() || await control.getAttribute("aria-disabled") === "true" || await control.getAttribute("data-disabled") !== null;
      if (!disabled) await control.click();
      await closeMenu(page);
      expect((await state(page)).json, `${name} must honor editor.isEditable`).toEqual(before.json);
    }
  }
  expect((await state(page)).json).toEqual(before.json);
});

test("switching to readOnly while the menu is open prevents stale controls from mutating the note", async ({ page }) => {
  const before = await state(page);
  await openMenu(page);
  await expect(page.getByRole("menuitem", { name: "居中对齐", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "对齐分隔符前文字", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "清除标签对齐", exact: true })).toBeVisible();
  await page.evaluate(() => window.paragraphFixture.setMode({ readOnly: true }));
  await expect(page.locator('button[aria-label="段落格式"]')).toBeDisabled();
  await expect(page.getByRole("combobox", { name: "对齐范围", exact: true })).toBeDisabled();
  for (const [name, role] of [["居中对齐", "menuitem"], ["对齐分隔符前文字", "button"], ["清除标签对齐", "button"]] as const) {
    const control = page.getByRole(role, { name, exact: true });
    if (await control.isVisible() && await control.isEnabled()
      && await control.getAttribute("aria-disabled") !== "true" && await control.getAttribute("data-disabled") === null) {
      await control.click();
    }
    expect((await state(page)).json, `${name} must honor the current readOnly prop`).toEqual(before.json);
  }
});
