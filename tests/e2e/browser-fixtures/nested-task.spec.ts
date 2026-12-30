import { createServer, type Server } from "node:http";
import { resolve } from "node:path";
import { build } from "esbuild";
import postcss from "postcss";
import tailwindcss from "tailwindcss";
import { expect, test, type Page } from "@playwright/test";
import type { JSONContent } from "@tiptap/core";
import webTailwindConfig from "../../../apps/web/tailwind.config";
import type { NestedTaskFixture } from "./nested-task.fixture";

declare global {
  interface Window {
    nestedTaskFixture: NestedTaskFixture;
    nestedTaskInputEvents: Array<{ type: "move" | "click"; region: "code" | "handle"; trusted: boolean }>;
    paragraphTrustedClicks: Array<{ trusted: boolean }>;
    headingHandleEvents: Array<{ type: string; region: "heading" | "handle" | "toggle"; trusted: boolean }>;
    codeTrustedClicks: Array<{ trusted: boolean }>;
    nestedCodeDragEvents: Array<{ type: string; trusted: boolean; target?: string; nodeType?: string | null }>;
  }
}

let server: Server | undefined;
let url: string;
let browserErrors: string[];
let blockedRequests: string[];

test.beforeAll(async () => {
  const root = process.cwd();
  const [javascript, stylesheet] = await Promise.all([
    build({
      entryPoints: [resolve(root, "tests/e2e/browser-fixtures/nested-task.fixture.tsx")],
      bundle: true, write: false, outdir: "unused-nested-task-js-output", format: "iife", platform: "browser", jsx: "automatic",
      define: { "process.env.NODE_ENV": '"development"' },
    }),
    build({
      entryPoints: [resolve(root, "apps/web/src/styles/globals.css")],
      bundle: true, write: false, outdir: "unused-nested-task-fixture-output", platform: "browser",
      loader: { ".woff": "dataurl", ".woff2": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" },
    }),
  ]);
  const css = await postcss([tailwindcss({
    ...webTailwindConfig,
    content: [resolve(root, "apps/web/src/**/*.{ts,tsx}")],
  })]).process(stylesheet.outputFiles[0]!.text, { from: undefined });
  const script = javascript.outputFiles[0]!.text;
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
      response.end(`<!doctype html><html lang="en-US"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
        <link rel="stylesheet" href="/fixture.css">
        <style>body{margin:0}#fixture-host{max-width:860px;margin:24px auto;padding:20px}.edgeever-editor{position:relative}.ProseMirror{min-height:280px}</style>
        <main id="fixture-host"><div id="app"></div></main>
        <script src="/fixture.js"></script></html>`);
    }
  });
  await new Promise<void>((resolveListen) => server!.listen(0, "127.0.0.1", resolveListen));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Nested task fixture failed to bind");
  url = `http://127.0.0.1:${address.port}`;
});

test.afterAll(async () => {
  if (server) await new Promise<void>((resolveClose, reject) => server!.close((error) => error ? reject(error) : resolveClose()));
});

test.beforeEach(async ({ page }) => {
  browserErrors = [];
  blockedRequests = [];
  page.on("pageerror", (error) => browserErrors.push(error.message));
  await page.route("**/*", async (route) => {
    const request = route.request();
    const target = new URL(request.url());
    if (target.origin === url && request.method() === "GET"
      && ["/", "/fixture.js", "/fixture.css", "/favicon.ico"].includes(target.pathname)) {
      await route.continue();
    } else {
      blockedRequests.push(`${request.method()} ${request.url()}`);
      await route.abort("blockedbyclient");
    }
  });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(url);
  await expect(page.locator("html")).toHaveAttribute("data-fixture-ready", "true");
  await expect(page.locator(".ProseMirror p").first()).toContainText("Paragraph start is clickable");
  await expect.poll(() => page.evaluate(() => Boolean(window.nestedTaskFixture?.editor))).toBe(true);
  await page.getByRole("button", { name: "Show more editing tools", exact: true }).click();
});

test.afterEach(async ({ page }, info) => {
  await info.attach("isolated-fixture-runtime", {
    contentType: "application/json",
    body: JSON.stringify({ viewport: page.viewportSize(), browserErrors, blockedRequests }),
  });
  expect.soft(browserErrors, "production components have no runtime errors").toEqual([]);
  expect.soft(blockedRequests, "fixture makes no API, account, database or external-origin requests").toEqual([]);
});

const setCaret = (page: Page, text: string, start?: number, end?: number) =>
  page.evaluate(({ text, start, end }) => window.nestedTaskFixture.selectText(text, start, end), { text, start, end });

const handleButton = (page: Page) => page.getByRole("button", { name: "Block actions", exact: true });

const twoAnimationFrames = (page: Page) => page.evaluate(() => new Promise<void>((resolveFrame) => {
  requestAnimationFrame(() => requestAnimationFrame(() => resolveFrame()));
}));

const seedCollapsibleHeading = async (page: Page) => {
  await page.evaluate(() => {
    const paragraph = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
    const heading = (text: string) => ({ type: "heading", attrs: { level: 2 }, content: [{ type: "text", text }] });
    window.nestedTaskFixture.editor.commands.setContent({
      type: "doc",
      content: [paragraph("Before"), heading("Foldable heading"), paragraph("Heading body"), heading("Next heading"), paragraph("Next body")],
    });
    window.headingHandleEvents = [];
    for (const type of ["mousemove", "click"]) {
      document.addEventListener(type, (event) => {
        const target = event.target instanceof Element ? event.target : null;
        const region = target?.closest(".edgeever-heading-collapse-toggle") ? "toggle"
          : target?.closest(".ProseMirror h2") ? "heading"
          : target?.closest(".edgeever-block-drag-handle") ? "handle" : null;
        if (region) window.headingHandleEvents.push({ type, region, trusted: event.isTrusted });
      }, true);
    }
  });
  const heading = page.locator(".ProseMirror h2").filter({ hasText: "Foldable heading" });
  await expect(heading).toHaveClass(/edgeever-heading-collapsible/);
  await expect(heading.locator(".edgeever-heading-collapse-toggle")).toHaveCount(1);
  return heading;
};

const hoverCodeThenApproachHandle = async (page: Page) => {
  const code = await page.locator(".edgeever-code-block .edgeever-code-source").first().boundingBox();
  expect(code).toBeTruthy();
  await page.mouse.move(code!.x + Math.min(100, code!.width / 2), code!.y + Math.min(14, code!.height / 2));
  await expect.poll(() => page.locator(".edgeever-block-drag-handle").evaluate((element) =>
    getComputedStyle(element).visibility)).toBe("visible");
  const button = await handleButton(page).boundingBox();
  expect(button, "the real TipTap drag handle and its production block menu are mounted").toBeTruthy();
  await page.mouse.move(button!.x + button!.width / 2, button!.y + button!.height / 2, { steps: 18 });
};

test("trusted clicks at the start of a paragraph reach its caret, not the drag-handle bridge", async ({ page }) => {
  const paragraph = page.locator(".ProseMirror p").first();
  const rect = await paragraph.boundingBox();
  expect(rect).toBeTruthy();
  await setCaret(page, "Paragraph start is clickable");
  await page.evaluate(() => {
    window.paragraphTrustedClicks = [];
    document.addEventListener("click", (event) => {
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest(".ProseMirror p")) window.paragraphTrustedClicks.push({ trusted: event.isTrusted });
    });
  });

  for (const offset of [2, 8, 11]) {
    await page.mouse.move(rect!.x + 80, rect!.y + rect!.height / 2);
    await page.mouse.move(rect!.x + offset, rect!.y + rect!.height / 2, { steps: 8 });
    const hit = await page.evaluate(({ x, y }) => {
      const element = document.elementFromPoint(x, y);
      return { className: (element as HTMLElement | null)?.className ?? "", paragraph: Boolean(element?.closest(".ProseMirror p")) };
    }, { x: rect!.x + offset, y: rect!.y + rect!.height / 2 });
    await page.mouse.click(rect!.x + offset, rect!.y + rect!.height / 2);
    const selection = await page.evaluate(() => {
      const current = window.nestedTaskFixture.editor.state.selection;
      return { parent: current.$from.parent.type.name, offset: current.$from.parentOffset };
    });
    expect(hit.paragraph, `x=${offset}px from paragraph start must hit editable text, got ${JSON.stringify(hit)}`).toBe(true);
    expect(selection.parent).toBe("paragraph");
    expect(selection.offset).toBeLessThan(4);
  }
  const trustedClicks = await page.evaluate(() => window.paragraphTrustedClicks);
  expect(trustedClicks).toHaveLength(3);
  expect(trustedClicks.every(({ trusted }) => trusted)).toBe(true);
});

test("the shifted heading block actions stay reachable across the fold-toggle gutter", async ({ page }, info) => {
  const heading = await seedCollapsibleHeading(page);
  const beforeDocument = await page.evaluate(() => window.nestedTaskFixture.editor.getJSON());
  await heading.hover({ position: { x: 100, y: 10 } });
  await twoAnimationFrames(page);
  const handle = page.locator(".edgeever-block-drag-handle");
  await expect(handle).toBeVisible();
  await expect(handle).toHaveClass(/edgeever-block-drag-handle-shift/);
  const before = await handle.evaluate((element) => ({
    visibility: getComputedStyle(element).visibility,
    shifted: element.classList.contains("edgeever-block-drag-handle-shift"),
    box: element.getBoundingClientRect().toJSON(),
  }));
  const button = await handleButton(page).boundingBox();
  expect(button).toBeTruthy();
  const destination = { x: button!.x + button!.width / 2, y: button!.y + button!.height / 2 };
  await page.mouse.move(destination.x, destination.y, { steps: 30 });
  await twoAnimationFrames(page);
  const after = await handle.evaluate((element) => ({
    visibility: getComputedStyle(element).visibility,
    shifted: element.classList.contains("edgeever-block-drag-handle-shift"),
  }));
  await info.attach("heading-hover-bridge", {
    contentType: "application/json",
    body: JSON.stringify({ before, after, destination, events: await page.evaluate(() => window.headingHandleEvents) }),
  });
  expect(after, "the real handle must survive the trusted 30-step heading-to-button path").toEqual({ visibility: "visible", shifted: true });
  expect(await page.evaluate(({ x, y }) => Boolean(document.elementFromPoint(x, y)?.closest(".edgeever-block-menu-trigger")), destination)).toBe(true);
  await page.mouse.click(destination.x, destination.y);
  await expect(page.getByRole("menuitem", { name: "Turn into", exact: true })).toBeVisible();
  const events = await page.evaluate(() => window.headingHandleEvents);
  expect(events.some((event) => event.type === "mousemove" && event.region === "heading" && event.trusted)).toBe(true);
  expect(events.some((event) => event.type === "mousemove" && event.region === "handle" && event.trusted)).toBe(true);
  expect(events.some((event) => event.type === "click" && event.region === "handle" && event.trusted)).toBe(true);
  expect(await page.evaluate(() => window.nestedTaskFixture.editor.getJSON())).toEqual(beforeDocument);
});

test("trusted clicks at the start of a shifted heading reach its caret, not the hover bridge", async ({ page }) => {
  const heading = await seedCollapsibleHeading(page);
  const beforeDocument = await page.evaluate(() => window.nestedTaskFixture.editor.getJSON());
  const rect = await heading.boundingBox();
  expect(rect).toBeTruthy();
  for (const offset of [2, 8, 11]) {
    await setCaret(page, "Foldable heading");
    await heading.hover({ position: { x: 100, y: 10 } });
    await twoAnimationFrames(page);
    await expect(page.locator(".edgeever-block-drag-handle")).toHaveClass(/edgeever-block-drag-handle-shift/);
    const point = { x: rect!.x + offset, y: rect!.y + 10 };
    await page.mouse.move(point.x, point.y, { steps: 8 });
    expect(await page.evaluate(({ x, y }) => {
      const hit = document.elementFromPoint(x, y);
      return Boolean(hit?.closest(".ProseMirror h2")) && !hit?.closest(".edgeever-heading-collapse-toggle");
    }, point)).toBe(true);
    await page.mouse.click(point.x, point.y);
    await expect.poll(() => page.evaluate(() => {
      const current = window.nestedTaskFixture.editor.state.selection;
      return { parent: current.$from.parent.type.name, atStart: current.$from.parentOffset < 4 };
    }), { message: "a trusted click at the heading's visual start eventually updates ProseMirror's caret" })
      .toEqual({ parent: "heading", atStart: true });
    const selection = await page.evaluate(() => {
      const current = window.nestedTaskFixture.editor.state.selection;
      return { parent: current.$from.parent.type.name, offset: current.$from.parentOffset };
    });
    expect(selection.parent).toBe("heading");
    expect(selection.offset).toBeLessThan(4);
  }
  const clicks = await page.evaluate(() => window.headingHandleEvents.filter((event) => event.type === "click" && event.region === "heading"));
  expect(clicks).toHaveLength(3);
  expect(clicks.every(({ trusted }) => trusted)).toBe(true);
  expect(await page.evaluate(() => window.nestedTaskFixture.editor.getJSON())).toEqual(beforeDocument);
});

test("the heading fold toggle stays clickable beside the shifted block handle", async ({ page }) => {
  const heading = await seedCollapsibleHeading(page);
  await heading.hover({ position: { x: 100, y: 10 } });
  await twoAnimationFrames(page);
  await expect(page.locator(".edgeever-block-drag-handle")).toHaveClass(/edgeever-block-drag-handle-shift/);
  const body = page.locator(".ProseMirror p").filter({ hasText: "Heading body" });
  await expect(body).toBeVisible();
  for (const expanded of [false, true]) {
    const toggle = heading.locator(".edgeever-heading-collapse-toggle");
    const box = await toggle.boundingBox();
    expect(box).toBeTruthy();
    const point = { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 };
    await page.mouse.move(point.x, point.y, { steps: 30 });
    expect(await page.evaluate(({ x, y }) => Boolean(document.elementFromPoint(x, y)?.closest(".edgeever-heading-collapse-toggle")), point)).toBe(true);
    await page.mouse.click(point.x, point.y);
    await expect(toggle).toHaveAttribute("aria-expanded", String(expanded));
    if (expanded) await expect(body).toBeVisible();
    else await expect(body).toBeHidden();
    await expect(page.locator(".ProseMirror h2").filter({ hasText: "Next heading" })).toBeVisible();
    await expect(page.locator(".ProseMirror p").filter({ hasText: "Next body" })).toBeVisible();
  }
  const toggleClicks = await page.evaluate(() => window.headingHandleEvents.filter((event) => event.type === "click" && event.region === "toggle"));
  expect(toggleClicks).toHaveLength(2);
  expect(toggleClicks.every(({ trusted }) => trusted)).toBe(true);
});

test("trusted clicks at the start of code reach its caret, not the drag-handle bridge", async ({ page }, info) => {
  const source = page.locator(".edgeever-code-block .edgeever-code-source").first();
  const firstCharacterBox = () => source.evaluate((element) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let text = walker.nextNode();
    while (text && !text.textContent?.startsWith("const front")) text = walker.nextNode();
    if (!text) throw new Error("The production code node view has no first code character");
    const range = document.createRange();
    range.setStart(text, 0);
    range.setEnd(text, 1);
    return range.getBoundingClientRect().toJSON();
  });
  await page.evaluate(() => {
    window.codeTrustedClicks = [];
    document.addEventListener("click", (event) => {
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest(".edgeever-code-source")) window.codeTrustedClicks.push({ trusted: event.isTrusted });
    });
  });
  for (const offset of [2, 8, 11]) {
    await setCaret(page, "const front = true;\nconsole.log(front);");
    await twoAnimationFrames(page);
    const rect = await firstCharacterBox();
    const point = { x: rect.x + offset, y: rect.y + rect.height / 2 };
    await page.mouse.move(rect.x + 80, point.y);
    await page.mouse.move(point.x, point.y, { steps: 8 });
    const hit = await page.evaluate(({ x, y }) => {
      const element = document.elementFromPoint(x, y);
      return { source: Boolean(element?.closest(".edgeever-code-source")), html: element?.outerHTML.slice(0, 500) };
    }, point);
    await info.attach(`code-start-hit-${offset}`, { contentType: "application/json", body: JSON.stringify({ rect, point, hit }) });
    expect(hit.source, JSON.stringify({ rect, point, hit })).toBe(true);
    await page.mouse.click(point.x, point.y);
    await expect.poll(() => page.evaluate(() => {
      const current = window.nestedTaskFixture.editor.state.selection;
      return { parent: current.$from.parent.type.name, atStart: current.$from.parentOffset < 4 };
    }), { message: "a trusted click at the code block's visual start eventually updates ProseMirror's caret" })
      .toEqual({ parent: "codeBlock", atStart: true });
    const selection = await page.evaluate(() => {
      const current = window.nestedTaskFixture.editor.state.selection;
      return { parent: current.$from.parent.type.name, offset: current.$from.parentOffset };
    });
    expect(selection.parent).toBe("codeBlock");
    expect(selection.offset).toBeLessThan(4);
  }
  const trustedClicks = await page.evaluate(() => window.codeTrustedClicks);
  expect(trustedClicks).toHaveLength(3);
  expect(trustedClicks.every(({ trusted }) => trusted)).toBe(true);
});

test("the code-block front conversion stays reachable while moving the mouse from code text to its handle", async ({ page }) => {
  await page.evaluate(() => {
    window.nestedTaskInputEvents = [];
    document.addEventListener("mousemove", (event) => {
      const target = event.target instanceof Element ? event.target : null;
      const region = target?.closest(".edgeever-code-source") ? "code" : target?.closest(".edgeever-block-drag-handle") ? "handle" : null;
      if (region) window.nestedTaskInputEvents.push({ type: "move", region, trusted: event.isTrusted });
    });
    document.addEventListener("click", (event) => {
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest(".edgeever-block-menu-trigger")) {
        window.nestedTaskInputEvents.push({ type: "click", region: "handle", trusted: event.isTrusted });
      }
    });
  });
  await hoverCodeThenApproachHandle(page);
  const trigger = handleButton(page);
  await expect(trigger).toBeVisible();
  const triggerBox = await trigger.boundingBox();
  expect(triggerBox).toBeTruthy();
  await page.mouse.click(triggerBox!.x + triggerBox!.width / 2, triggerBox!.y + triggerBox!.height / 2);
  await expect(page.getByRole("menuitem", { name: "Turn into", exact: true })).toBeVisible();
  await page.getByRole("menuitem", { name: "Turn into", exact: true }).hover();
  await expect(page.getByRole("menuitem", { name: "Body", exact: true })).toBeVisible();
  await page.getByRole("menuitem", { name: "Body", exact: true }).click();
  const converted = await page.evaluate(() => {
    const node = (window.nestedTaskFixture.editor.getJSON() as JSONContent).content?.[1];
    return { type: node?.type, text: node?.content?.map((child) => child.text ?? "").join("") };
  });
  expect(converted).toEqual({ type: "paragraph", text: "const front = true;console.log(front);" });
  const inputEvents = await page.evaluate(() => window.nestedTaskInputEvents);
  expect(inputEvents.some((event) => event.type === "move" && event.region === "code" && event.trusted)).toBe(true);
  expect(inputEvents.some((event) => event.type === "move" && event.region === "handle" && event.trusted)).toBe(true);
  expect(inputEvents.some((event) => event.type === "click" && event.region === "handle" && event.trusted)).toBe(true);
});

const seedNestedCode = async (page: Page, options: { listType: "taskList" | "bulletList" | "orderedList"; depth: number; text: string }) => {
  await page.evaluate(({ listType, depth, text }) => {
    const p = (value: string): JSONContent => ({ type: "paragraph", content: [{ type: "text", text: value }] });
    const item = (value: string, children: JSONContent[] = []): JSONContent => ({
      type: listType === "taskList" ? "taskItem" : "listItem",
      attrs: listType === "taskList" ? { checked: true, collapsed: false } : { collapsed: false },
      content: [p(value), ...children],
    });
    const list = (items: JSONContent[]): JSONContent => ({ type: listType, attrs: listType === "orderedList" ? { start: 7 } : {}, content: items });
    let nested = list([item("Child task", [
      { type: "codeBlock", attrs: { language: "text" }, ...(text ? { content: [{ type: "text", text }] } : {}) },
      p("After nested code"),
    ]), item("Sibling child")]);
    for (let level = 1; level < depth; level += 1) nested = list([item(`Parent task ${level}`, [nested]), item(`Sibling parent ${level}`)]);
    window.nestedTaskFixture.editor.commands.setContent({
      type: "doc", content: [p("Before nested code"), nested, p("After tasks")],
    });
    window.nestedTaskInputEvents = [];
    for (const type of ["mousemove", "click"]) {
      document.addEventListener(type, (event) => {
        const target = event.target instanceof Element ? event.target : null;
        const region = target?.closest(".edgeever-code-source") ? "code"
          : target?.closest(".edgeever-block-drag-handle") ? "handle" : null;
        if (region) window.nestedTaskInputEvents.push({ type: type === "mousemove" ? "move" : "click", region, trusted: event.isTrusted });
      }, true);
    }
  }, options);
  await setCaret(page, "Before nested code");
  await twoAnimationFrames(page);
  return page.evaluate(() => window.nestedTaskFixture.editor.getJSON());
};

const approachNestedCodeHandle = async (page: Page, target: "menu" | "grip") => {
  const code = await page.locator(".edgeever-code-block").boundingBox();
  const source = await page.locator(".edgeever-code-source").boundingBox();
  expect(code).toBeTruthy();
  expect(source).toBeTruthy();
  const start = { x: source!.x + 100, y: source!.y + Math.min(14, source!.height / 2) };
  await page.mouse.move(start.x, start.y);
  await twoAnimationFrames(page);
  const locator = target === "menu" ? handleButton(page) : page.locator(".edgeever-block-drag-handle > svg");
  const button = await locator.boundingBox();
  expect(button).toBeTruthy();
  const destination = { x: button!.x + button!.width / 2, y: button!.y + button!.height / 2 };
  // Wait for the plugin's RAF at every crossing point, including its 12px edge band.
  for (let step = 1; step <= 18; step += 1) {
    await page.mouse.move(start.x + (destination.x - start.x) * step / 18, start.y + (destination.y - start.y) * step / 18);
    await twoAnimationFrames(page);
  }
  await expect(locator, "the nested-code handle must stay reachable through the left-edge band").toBeVisible();
  const finalBox = await locator.boundingBox();
  expect(finalBox!.y, "actions must not jump to the enclosing list title").toBeGreaterThanOrEqual(code!.y - 2);
  expect(await page.evaluate(({ x, y }) => Boolean(document.elementFromPoint(x, y)?.closest(".edgeever-block-drag-handle")), destination)).toBe(true);
  return destination;
};

for (const options of [
  { listType: "taskList", depth: 2, text: "" },
  { listType: "taskList", depth: 3, text: "console.log('deep task');" },
  { listType: "bulletList", depth: 2, text: "console.log('nested bullet');" },
  { listType: "orderedList", depth: 2, text: "" },
] as const) {
  test(`nested code conversion keeps its own target (${options.listType}, depth ${options.depth}, ${options.text ? "filled" : "empty"})`, async ({ page }, info) => {
    const before = await seedNestedCode(page, options);
    const point = await approachNestedCodeHandle(page, "menu");
    await page.mouse.click(point.x, point.y);
    await page.getByRole("menuitem", { name: "Turn into", exact: true }).hover();
    if (options.listType === "taskList" && !options.text) await page.screenshot({ path: info.outputPath("nested-empty-code-actions.png"), fullPage: true });
    await page.getByRole("menuitem", { name: "Body", exact: true }).click();
    const expected = structuredClone(before);
    const replaceCode = (node: JSONContent) => {
      node.content = node.content?.map(child => {
        if (child.type === "codeBlock") return { type: "paragraph", ...(options.text ? { content: [{ type: "text", text: options.text }] } : {}) };
        replaceCode(child);
        return child;
      });
    };
    replaceCode(expected);
    const normalized = await page.evaluate(doc => window.nestedTaskFixture.editor.schema.nodeFromJSON(doc).toJSON(), expected);
    expect(await page.evaluate(() => window.nestedTaskFixture.editor.getJSON())).toEqual(normalized);
    const events = await page.evaluate(() => window.nestedTaskInputEvents);
    expect(events.some(event => event.type === "move" && event.region === "code" && event.trusted)).toBe(true);
    expect(events.some(event => event.type === "click" && event.region === "handle" && event.trusted)).toBe(true);
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expect.poll(() => page.evaluate(() => window.nestedTaskFixture.editor.getJSON())).toEqual(before);
  });
}

test("the nested code grip starts a drag for the code block, not its enclosing task", async ({ page }, info) => {
  const before = await seedNestedCode(page, { listType: "taskList", depth: 2, text: "console.log('drag target');" });
  const point = await approachNestedCodeHandle(page, "grip");
  await page.evaluate(() => {
    window.nestedCodeDragEvents = [];
    document.addEventListener("dragstart", event => {
      const target = event.target instanceof Element ? event.target : null;
      window.nestedCodeDragEvents.push({
        type: "dragstart", trusted: event.isTrusted,
        target: target?.className?.toString() ?? target?.tagName ?? "",
        nodeType: window.nestedTaskFixture.editor.view.dragging?.slice.content.firstChild?.type.name ?? null,
      });
    }, true);
    document.addEventListener("dragend", event => window.nestedCodeDragEvents.push({ type: "dragend", trusted: event.isTrusted }), true);
  });
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send("Input.setInterceptDrags", { enabled: true });
    await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: point.x, y: point.y, button: "left", buttons: 1, clickCount: 1 });
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: point.x + 10, y: point.y + 10, button: "left", buttons: 1 });
    await expect.poll(() => page.evaluate(() => window.nestedCodeDragEvents.some(event => event.type === "dragstart")), { timeout: 5000 }).toBe(true);
    expect(await page.evaluate(() => window.nestedCodeDragEvents[0])).toMatchObject({
      type: "dragstart", trusted: true, target: "edgeever-block-drag-handle",
    });
    await expect.poll(() => page.evaluate(() => window.nestedTaskFixture.editor.view.dragging?.slice.content.firstChild?.type.name ?? null), { timeout: 5000 })
      .toBe("codeBlock");
  } finally {
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: point.x + 10, y: point.y + 10, button: "left", buttons: 0, clickCount: 1 });
    await cdp.send("Input.setInterceptDrags", { enabled: false });
    await cdp.detach();
  }
  await expect.poll(() => page.evaluate(() => window.nestedTaskFixture.editor.getJSON())).toEqual(before);
  await info.attach("nested-code-drag-start", { contentType: "application/json", body: JSON.stringify(await page.evaluate(() => window.nestedCodeDragEvents)) });
});

test("the subtask toolbar action is disabled for a non-empty task selection", async ({ page }) => {
  await setCaret(page, "Numbered parent", 0, 5);
  await expect(page.getByRole("button", { name: "Add subtask", exact: true })).toBeDisabled();
});

test("the subtask toolbar action is disabled for a code caret inside a task", async ({ page }) => {
  await setCaret(page, "nested code", 3, 3);
  await expect(page.getByRole("button", { name: "Add subtask", exact: true })).toBeDisabled();
});

test("the production list toolbar places the five list actions in the requested order", async ({ page }) => {
  const labels = await page.locator('[role="toolbar"] button').evaluateAll((buttons) =>
    buttons.map((button) => button.getAttribute("aria-label") ?? ""));
  const requested = ["Bulleted list", "Numbered list", "Unordered checklist", "Add subtask", "Mark / clear crossed-out task"];
  const positions = requested.map((label) => labels.findIndex((name) => name.startsWith(label)));
  expect(positions.every((position) => position >= 0)).toBe(true);
  expect(positions).toEqual([...positions].sort((left, right) => left - right));
});

test("the toolbar adds a child task without disturbing siblings and its undo restores the exact selection", async ({ page }) => {
  await setCaret(page, "Numbered parent");
  const before = await page.evaluate(() => window.nestedTaskFixture.snapshot());
  const addSubtask = page.getByRole("button", { name: "Add subtask", exact: true });
  await expect(addSubtask).toBeEnabled();
  await addSubtask.click();
  await expect.poll(() => page.evaluate(() => {
    const parent = (window.nestedTaskFixture.editor.getJSON() as JSONContent).content?.[4]?.content?.[0];
    return parent?.content?.[1]?.content?.length;
  })).toBe(2);
  const after = await page.evaluate(() => window.nestedTaskFixture.snapshot());
  const beforeParent = before.json.content![4]!.content![0]!;
  const afterParent = after.json.content![4]!.content![0]!;
  expect(after.json.content!.slice(0, 4)).toEqual(before.json.content!.slice(0, 4));
  expect(afterParent.content![0]).toEqual(beforeParent.content![0]);
  expect(afterParent.content![1]!.content!.slice(1)).toEqual(beforeParent.content![1]!.content);
  expect(after.json.content![4]!.content![1]).toEqual(before.json.content![4]!.content![1]);
  expect(afterParent.content![1]!.attrs?.numbered).toBe(true);
  expect(afterParent.content![1]!.content![0]!.type).toBe("taskItem");
  expect(afterParent.content![1]!.content![0]!.content?.[0]?.type).toBe("paragraph");
  expect(afterParent.content![1]!.content![0]!.content?.[0]?.content).toBeUndefined();
  expect(after.selection.type).toBe("text");
  expect(after.selection.anchor).toBe(after.selection.head);
  const caret = await page.evaluate(() => {
    const selection = window.nestedTaskFixture.editor.state.selection;
    return { parent: selection.$from.parent.type.name, offset: selection.$from.parentOffset, item: selection.$from.node(-1).type.name };
  });
  expect(caret).toEqual({ parent: "paragraph", offset: 0, item: "taskItem" });

  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.nestedTaskFixture.snapshot())).toEqual(before);
});

for (const viewport of [{ name: "desktop1280", width: 1280, height: 900 }, { name: "compact390", width: 390, height: 844 }]) {
  test(`numbered tasks keep the checkbox next to the number (${viewport.name})`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.evaluate(() => {
      const editor = window.nestedTaskFixture.editor;
      const doc = editor.getJSON();
      const list = doc.content![4]!;
      for (let index = 3; index <= 10; index += 1) {
        list.content!.push({
          type: "taskItem",
          content: [{ type: "paragraph", content: [{ type: "text", text: `Task ${index}` }] }],
        });
      }
      editor.commands.setContent(doc);
    });

    const rows = page.locator('.ProseMirror > ul[data-task-numbered="true"] > li');
    await expect(rows).toHaveCount(10);
    const layout = await rows.evaluateAll((items) => items.map((row) => {
      const toggle = row.querySelector(":scope > .edgeever-task-toggle")!.getBoundingClientRect();
      const checkbox = row.querySelector(":scope > label > input")!.getBoundingClientRect();
      const numberWidth = parseFloat(getComputedStyle(row, "::before").width);
      const gap = parseFloat(getComputedStyle(row).columnGap);
      return { checkboxLeft: checkbox.left, numberGap: checkbox.left - toggle.right - gap - numberWidth };
    }));
    for (const row of layout) {
      expect(row.checkboxLeft).toBeCloseTo(layout[0]!.checkboxLeft, 1);
      expect(row.numberGap).toBeGreaterThan(0);
      expect(row.numberGap).toBeLessThanOrEqual(10);
    }

    const toggle = rows.first().locator(":scope > .edgeever-task-toggle");
    const child = page.getByText("Numbered child", { exact: true });
    await toggle.click();
    await expect(child).toBeHidden();
    await toggle.click();
    await expect(child).toBeVisible();
  });

  test(`plain child task inside a numbered parent stays independent (${viewport.name})`, async ({ page }, info) => {
    await page.setViewportSize(viewport);
    await setCaret(page, "Numbered parent");
    const numbered = page.getByRole("button", { name: /^Ordered checklist/ });
    const plain = page.getByRole("button", { name: /^Unordered checklist/ });
    const before = await page.evaluate(() => window.nestedTaskFixture.snapshot());
    await page.getByRole("button", { name: "Add subtask", exact: true }).click();
    await page.keyboard.type("Plain child task");
    const numberedChild = await page.evaluate(() => window.nestedTaskFixture.snapshot());
    const root = page.locator('.ProseMirror > ul[data-type="taskList"]');
    const children = root.locator(':scope > li').first().locator(':scope > div > ul[data-type="taskList"]');
    await expect(root).toHaveAttribute("data-task-numbered", "true");
    await expect(children).toHaveAttribute("data-task-numbered", "true");
    await plain.click();

    await expect(children, "the plain-todo action changes only the new child's list instead of lifting it out").toHaveCount(1);
    await expect(children).not.toHaveAttribute("data-task-numbered", "true");
    await expect(root, "the ordered parent keeps its own numbering").toHaveAttribute("data-task-numbered", "true");
    const expected: JSONContent = structuredClone(numberedChild.json);
    const childList = expected.content![4]!.content![0]!.content![1]!;
    childList.attrs = { ...childList.attrs, numbered: false };
    expect((await page.evaluate(() => window.nestedTaskFixture.snapshot())).json).toEqual(expected);
    await expect(plain).toHaveAttribute("aria-pressed", "true");
    await expect(numbered).not.toHaveAttribute("aria-pressed", "true");

    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expect.poll(() => page.evaluate(() => window.nestedTaskFixture.snapshot())).toEqual(numberedChild);
    await plain.click();
    await numbered.click();
    expect((await page.evaluate(() => window.nestedTaskFixture.snapshot())).json).toEqual(numberedChild.json);
    await numbered.click();
    expect((await page.evaluate(() => window.nestedTaskFixture.snapshot())).json).toEqual(expected);
    await expect(plain).toHaveAttribute("aria-pressed", "true");
    await expect(numbered).not.toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await page.keyboard.type("Another plain child");
    await expect(children).not.toHaveAttribute("data-task-numbered", "true");
    await expect(root).toHaveAttribute("data-task-numbered", "true");
    await expect(children.locator(':scope > li > div > p')).toContainText(["Plain child task", "Another plain child", "Numbered child"]);
    await page.screenshot({ path: info.outputPath("mixed-task-styles.png"), fullPage: true });
    expect(before.json.content![4]!.content![1]!, "the unrelated code task remains unchanged").toEqual(
      (await page.evaluate(() => window.nestedTaskFixture.snapshot())).json.content![4]!.content![1]!,
    );
  });
}

for (const [listType, parentNumbered, numbered] of [
  ["bulletList", true, false], ["orderedList", false, true],
] as const) {
  test(`convert an ordinary ${listType} inside a task without changing the parent`, async ({ page }) => {
    await page.evaluate(({ listType, parentNumbered }) => {
      const editor = window.nestedTaskFixture.editor;
      const doc: JSONContent = structuredClone(editor.getJSON());
      const root = doc.content![4]!;
      root.attrs = { ...root.attrs, numbered: parentNumbered };
      root.content![0]!.content!.push({ type: listType, content: [{ type: "listItem", content: [
        { type: "paragraph", content: [{ type: "text", text: "Ordinary child", marks: [{ type: "bold" }] }] },
      ] }] });
      editor.chain().setContent(doc).command(({ tr }) => { tr.setMeta("addToHistory", false); return true; }).run();
    }, { listType, parentNumbered });
    const before = await setCaret(page, "Ordinary child");
    const plain = page.getByRole("button", { name: /^Unordered checklist/ });
    const ordered = page.getByRole("button", { name: /^Ordered checklist/ });
    await (numbered ? ordered : plain).click();
    const after = await page.evaluate(() => window.nestedTaskFixture.snapshot());
    expect(after.json.content![4]!.attrs?.numbered, "the enclosing task list keeps its numbering").toBe(parentNumbered);
    const expected = structuredClone(before.json);
    const children = expected.content![4]!.content![0]!.content!;
    const original = children.pop()!;
    children.push({ type: "taskList", attrs: { numbered }, content: [
      { type: "taskItem", content: original.content![0]!.content },
    ] });
    expect(after.json).toEqual(await page.evaluate(doc => window.nestedTaskFixture.editor.schema.nodeFromJSON(doc).toJSON(), expected));
    await expect(numbered ? ordered : plain).toHaveAttribute("aria-pressed", "true");
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expect.poll(() => page.evaluate(() => window.nestedTaskFixture.snapshot())).toEqual(before);
  });
}

test("toggle numbering on a selected task list node without changing descendants", async ({ page }) => {
  const before = await page.evaluate(() => {
    const { editor, snapshot } = window.nestedTaskFixture;
    let listPos = -1;
    editor.state.doc.forEach((node, offset) => { if (node.type.name === "taskList") listPos = offset; });
    editor.commands.setNodeSelection(listPos);
    editor.view.focus();
    return snapshot();
  });
  expect(before.selection.type).toBe("node");
  const numbered = page.getByRole("button", { name: /^Ordered checklist/ });
  await numbered.click();
  const expected = structuredClone(before);
  expected.json.content![4]!.attrs!.numbered = false;
  expect(await page.evaluate(() => window.nestedTaskFixture.snapshot())).toEqual(expected);
  await numbered.click();
  await expect.poll(() => page.evaluate(() => window.nestedTaskFixture.snapshot())).toEqual(before);
});

for (const [boundary, range] of [
  ["trailing", ["Middle", 2, "Later", 0]],
  ["leading", ["Earlier", 7, "Middle", 2]],
  ["both", ["Earlier", 7, "Later", 0]],
] as const) {
  test(`leave boundary-only nested rows untouched (${boundary})`, async ({ page }) => {
    const before = await page.evaluate(([fromText, fromOffset, toText, toOffset]) => {
      const { editor, selectText, snapshot } = window.nestedTaskFixture;
      const doc: JSONContent = editor.getJSON();
      doc.content![4]!.content![0]!.content!.push({
        type: "orderedList", attrs: { start: 6 },
        content: ["Earlier", "Middle", "Later"].map(text => ({
          type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text }] }],
        })),
      });
      editor.chain().setContent(doc).command(({ tr }) => { tr.setMeta("addToHistory", false); return true; }).run();
      selectText(fromText, fromOffset);
      const from = editor.state.selection.from;
      selectText(toText, toOffset);
      editor.commands.setTextSelection({ from, to: editor.state.selection.from });
      return snapshot();
    }, range);
    await page.getByRole("button", { name: /^Unordered checklist/ }).click();
    expect(await page.evaluate(() => {
      const { doc, selection: { $anchor, $head } } = window.nestedTaskFixture.editor.state;
      const task = doc.child(4).firstChild!;
      return {
        rows: task.content.content.slice(-3).map(row => [row.type.name, row.attrs.start ?? null, row.textContent]),
        range: [$anchor.parent.textContent, $anchor.parentOffset, $head.parent.textContent, $head.parentOffset],
      };
    })).toEqual({
      rows: [["orderedList", 6, "Earlier"], ["taskList", null, "Middle"], ["orderedList", 8, "Later"]],
      range,
    });
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expect.poll(() => page.evaluate(() => window.nestedTaskFixture.snapshot())).toEqual(before);
  });
}

test("convert only the middle nested row and retain the neighboring numbers and selection", async ({ page }) => {
  await page.evaluate(() => {
    const editor = window.nestedTaskFixture.editor;
    const doc: JSONContent = structuredClone(editor.getJSON());
    doc.content![4]!.content![0]!.content!.push({
      type: "orderedList", attrs: { start: 6 },
      content: ["Earlier", "Middle", "Later"].map(text => ({
        type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text }] }],
      })),
    });
    editor.chain().setContent(doc).command(({ tr }) => { tr.setMeta("addToHistory", false); return true; }).run();
  });
  const before = await setCaret(page, "Middle", 2);
  const plain = page.getByRole("button", { name: /^Unordered checklist/ });
  await expect(page.getByRole("button", { name: /^Ordered checklist/ })).not.toHaveAttribute("aria-pressed", "true");
  await plain.click();
  const expected = structuredClone(before.json);
  const children = expected.content![4]!.content![0]!.content!;
  const original = children.pop()!;
  const [first, middle, last] = original.content!;
  children.push(
    { ...original, content: [first!] },
    { type: "taskList", attrs: { numbered: false }, content: [{ type: "taskItem", content: middle!.content }] },
    { ...original, attrs: { ...original.attrs, start: 8 }, content: [last!] },
  );
  expect((await page.evaluate(() => window.nestedTaskFixture.snapshot())).json)
    .toEqual(await page.evaluate(doc => window.nestedTaskFixture.editor.schema.nodeFromJSON(doc).toJSON(), expected));
  expect(await page.evaluate(() => {
    const { $from } = window.nestedTaskFixture.editor.state.selection;
    return [$from.parent.textContent, $from.parentOffset];
  })).toEqual(["Middle", 2]);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.nestedTaskFixture.snapshot())).toEqual(before);
});

for (const numbered of [false, true]) {
  test(`direct task body creates an explicitly ${numbered ? "numbered" : "plain"} child list`, async ({ page }) => {
    await page.evaluate(() => {
      const editor = window.nestedTaskFixture.editor;
      const doc: JSONContent = structuredClone(editor.getJSON());
      doc.content![4]!.content![0]!.content!.push({
        type: "paragraph", content: [{ type: "text", text: "Convert this body", marks: [{ type: "italic" }] }],
      });
      editor.chain().setContent(doc).command(({ tr }) => { tr.setMeta("addToHistory", false); return true; }).run();
    });
    const before = await setCaret(page, "Convert this body");
    await page.getByRole("button", { name: numbered ? /^Ordered checklist/ : /^Unordered checklist/ }).click();
    const expected: JSONContent = structuredClone(before.json);
    const parent = expected.content![4]!.content![0]!;
    const body = parent.content!.pop()!;
    parent.content!.push({
      type: "taskList", attrs: { numbered },
      content: [{ type: "taskItem", attrs: { checked: false, rejected: false, collapsed: false, statusSource: null }, content: [body] }],
    });
    const normalizedExpected = await page.evaluate(doc => window.nestedTaskFixture.editor.schema.nodeFromJSON(doc).toJSON(), expected);
    expect((await page.evaluate(() => window.nestedTaskFixture.snapshot())).json,
      "explicit child-list action keeps parent numbering, existing child list and formatted body in place").toEqual(normalizedExpected);
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expect.poll(() => page.evaluate(() => window.nestedTaskFixture.snapshot())).toEqual(before);
  });
}

test("nested todo rows keep the same zero-margin and measured paragraph-to-child gap", async ({ page }) => {
  const measurements = await page.evaluate(() => {
    const nestedLists = Array.from(document.querySelectorAll<HTMLElement>(".ProseMirror ul[data-type=taskList] ul[data-type=taskList]"));
    return nestedLists.map((list) => {
      const parentItem = list.closest("li")!;
      const paragraph = parentItem.querySelector<HTMLElement>(":scope > div > p")!;
      return {
        marginTop: getComputedStyle(list).marginTop,
        gap: list.getBoundingClientRect().top - paragraph.getBoundingClientRect().bottom,
      };
    });
  });
  expect(measurements).toHaveLength(2);
  expect(measurements.map(({ marginTop }) => marginTop)).toEqual(["0px", "0px"]);
  expect(Math.abs(measurements[0]!.gap - measurements[1]!.gap)).toBeLessThanOrEqual(1);
});

const seedTaskImages = async (page: Page, depth = 2) => {
  await page.evaluate((depth) => {
    const paragraph = (text: string): JSONContent => ({ type: "paragraph", content: [{ type: "text", text }] });
    const image = (alt: string): JSONContent => ({
      type: "image", attrs: { alt, src: `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200"><rect width="320" height="200" fill="#16a06e"/></svg>')}` },
    });
    const task = (text: string, children: JSONContent[] = []): JSONContent => ({
      type: "taskItem", attrs: { checked: true, collapsed: false, statusSource: "manual" },
      content: [paragraph(text), ...children],
    });
    let list: JSONContent = { type: "taskList", content: [
      task("Image child", [image("First task image"), image("Second task image"), paragraph("After task images")]),
      task("Image sibling"),
    ] };
    for (let level = 1; level < depth; level += 1) {
      list = { type: "taskList", content: [task(`Image parent ${level}`, [list]), task(`Parent sibling ${level}`)] };
    }
    window.nestedTaskFixture.editor.commands.setContent({
      type: "doc", content: [paragraph("Before task images"), list, paragraph("After image tasks")],
    });
  }, depth);
  const images = page.locator(".edgeever-image-node img");
  await expect(images).toHaveCount(2);
  await expect.poll(() => images.evaluateAll(elements => elements.every(element =>
    element instanceof HTMLImageElement && element.complete && element.naturalWidth > 0))).toBe(true);
  await setCaret(page, "Before task images");
  await twoAnimationFrames(page);
  return page.evaluate(() => window.nestedTaskFixture.editor.getJSON());
};

test("nested task images can be selected individually with a trusted click", async ({ page }) => {
  const before = await seedTaskImages(page);
  for (const alt of ["First task image", "Second task image"]) {
    await page.getByAltText(alt, { exact: true }).click();
    await expect.poll(() => page.evaluate(() => {
      const selection = window.nestedTaskFixture.editor.state.selection;
      return { type: selection.toJSON().type, alt: window.nestedTaskFixture.editor.state.doc.nodeAt(selection.from)?.attrs.alt };
    })).toEqual({ type: "node", alt });
    await expect(page.locator(".edgeever-image-node.is-selected")).toHaveCount(1);
    await expect(page.locator(".edgeever-image-node.is-selected .edgeever-image-controls")).toBeVisible();
  }
  expect(await page.evaluate(() => window.nestedTaskFixture.editor.getJSON())).toEqual(before);
});

test("nested task image block actions target only the hovered image", async ({ page }, info) => {
  const before = await seedTaskImages(page);
  const image = page.getByAltText("Second task image", { exact: true });
  const rect = await image.boundingBox();
  expect(rect).toBeTruthy();
  await page.mouse.move(rect!.x + rect!.width / 2, rect!.y + rect!.height / 2);
  await twoAnimationFrames(page);
  const handle = page.locator(".edgeever-block-drag-handle");
  await expect(handle).toBeVisible();
  const box = await handle.boundingBox();
  const nodeView = await image.locator("xpath=../..").boundingBox();
  expect(nodeView).toBeTruthy();
  await info.attach("nested-image-target", { contentType: "application/json", body: JSON.stringify(await page.evaluate(({ x, y }) => {
    const editor = window.nestedTaskFixture.editor;
    const pos = editor.view.posAtCoords({ left: x, top: y });
    const resolved = pos ? editor.state.doc.resolve(pos.pos) : null;
    return { pos, before: resolved?.nodeBefore?.type.name ?? null, after: resolved?.nodeAfter?.type.name ?? null,
      hit: document.elementFromPoint(x, y)?.outerHTML.slice(0, 500) };
  }, { x: rect!.x + rect!.width / 2, y: rect!.y + rect!.height / 2 })) });
  expect(Math.abs(box!.y - nodeView!.y), "image actions align with the image's outer node view, not its bitmap margin").toBeLessThanOrEqual(2);
  expect(box!.x).toBeLessThan(rect!.x + rect!.width / 2);
  expect(box!.x).toBeGreaterThan(rect!.x - 100);
  const button = await handleButton(page).boundingBox();
  expect(button).toBeTruthy();
  const point = { x: button!.x + button!.width / 2, y: button!.y + button!.height / 2 };
  await page.mouse.move(point.x, point.y, { steps: 20 });
  await twoAnimationFrames(page);
  expect(await page.evaluate(({ x, y }) => Boolean(document.elementFromPoint(x, y)?.closest(".edgeever-block-menu-trigger")), point)).toBe(true);
  await page.mouse.click(point.x, point.y);
  await expect(page.getByRole("menuitem", { name: "Turn into", exact: true })).toBeVisible();
  await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
  const expected = structuredClone(before);
  const removeSecondImage = (node: JSONContent) => {
    node.content = node.content?.filter(child => child.type !== "image" || child.attrs?.alt !== "Second task image");
    node.content?.forEach(removeSecondImage);
  };
  removeSecondImage(expected);
  expect(await page.evaluate(() => window.nestedTaskFixture.editor.getJSON())).toEqual(expected);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.nestedTaskFixture.editor.getJSON())).toEqual(before);
});

test("the nested task image grip starts a drag for that image, not its task item", async ({ page }, info) => {
  const before = await seedTaskImages(page);
  const image = page.getByAltText("Second task image", { exact: true });
  const imageBox = await image.boundingBox();
  expect(imageBox).toBeTruthy();
  const start = { x: imageBox!.x + imageBox!.width / 2, y: imageBox!.y + imageBox!.height / 2 };
  await page.mouse.move(start.x, start.y);
  await twoAnimationFrames(page);
  const grip = page.locator(".edgeever-block-drag-handle > svg");
  await expect(grip).toBeVisible();
  const gripBox = await grip.boundingBox();
  expect(gripBox).toBeTruthy();
  const destination = { x: gripBox!.x + gripBox!.width / 2, y: gripBox!.y + gripBox!.height / 2 };
  for (let step = 1; step <= 18; step += 1) {
    await page.mouse.move(start.x + (destination.x - start.x) * step / 18,
      start.y + (destination.y - start.y) * step / 18);
    await twoAnimationFrames(page);
  }
  await expect(grip).toBeVisible();
  await page.evaluate(() => {
    window.nestedCodeDragEvents = [];
    document.addEventListener("dragstart", event => {
      const target = event.target instanceof Element ? event.target : null;
      window.nestedCodeDragEvents.push({
        type: "dragstart", trusted: event.isTrusted,
        target: target?.className?.toString() ?? target?.tagName ?? "",
      });
    }, true);
  });
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send("Input.setInterceptDrags", { enabled: true });
    await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: destination.x, y: destination.y, button: "left", buttons: 1, clickCount: 1 });
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: destination.x + 10, y: destination.y + 10, button: "left", buttons: 1 });
    await expect.poll(() => page.evaluate(() => window.nestedCodeDragEvents.some(event => event.type === "dragstart")), { timeout: 5000 }).toBe(true);
    expect(await page.evaluate(() => window.nestedCodeDragEvents[0])).toMatchObject({
      type: "dragstart", trusted: true, target: "edgeever-block-drag-handle",
    });
    await expect.poll(() => page.evaluate(() => window.nestedTaskFixture.editor.view.dragging?.slice.content.firstChild?.type.name ?? null), { timeout: 5000 })
      .toBe("image");
    expect(await page.evaluate(() => window.nestedTaskFixture.editor.getJSON())).toEqual(before);
  } finally {
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: destination.x + 10, y: destination.y + 10, button: "left", buttons: 0, clickCount: 1 });
    await cdp.send("Input.setInterceptDrags", { enabled: false });
    await cdp.detach();
  }
  await info.attach("nested-task-image-drag-start", { contentType: "application/json", body: JSON.stringify(await page.evaluate(() => window.nestedCodeDragEvents)) });
});

test("heading task master and note-wide collapse controls fold tasks and headings", async ({ page }, info) => {
  await page.evaluate(() => {
    const paragraph = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
    const heading = (text: string) => ({ type: "heading", attrs: { level: 2 }, content: [{ type: "text", text }] });
    const task = (text: string, children: unknown[] = []) => ({
      type: "taskItem",
      attrs: { checked: false, rejected: false, collapsed: false },
      content: [paragraph(text), ...children],
    });
    const list = (items: unknown[]) => ({ type: "taskList", attrs: { numbered: false }, content: items });
    window.nestedTaskFixture.editor.commands.setContent({
      type: "doc",
      content: [
        heading("Task section"),
        list([task("First parent", [list([task("First child")])]), task("First leaf")]),
        heading("Other section"),
        list([task("Second parent", [list([task("Second child")])])]),
      ],
    });
  });

  const editor = page.locator(".ProseMirror");
  const items = editor.locator('li[data-type="taskItem"]');
  await expect(items).toHaveCount(5);
  const taskSection = editor.locator("h2").filter({ hasText: "Task section" });
  const otherSection = editor.locator("h2").filter({ hasText: "Other section" });
  const sectionToggle = taskSection.locator(".edgeever-heading-task-toggle");
  await expect(sectionToggle).toHaveCount(1);
  await expect(otherSection.locator(".edgeever-heading-task-toggle")).toHaveCount(1);
  await expect(sectionToggle).toHaveAttribute("aria-label", "Collapse tasks in this heading");
  await expect(sectionToggle).toHaveAttribute("data-state", "expanded");
  const sectionIconBefore = await sectionToggle.locator("svg").evaluate((element) => element.outerHTML);

  await taskSection.hover();
  await sectionToggle.click();
  await expect(items.nth(0)).toHaveAttribute("data-collapsed", "true");
  await expect(items.nth(1)).toBeHidden();
  await expect(items.nth(2)).toHaveAttribute("data-collapsed", "false");
  await expect(items.nth(3)).toHaveAttribute("data-collapsed", "false");
  await expect(sectionToggle).toHaveAttribute("aria-label", "Expand tasks in this heading");
  await expect(sectionToggle).toHaveAttribute("data-state", "collapsed");
  const sectionIconAfter = await sectionToggle.locator("svg").evaluate((element) => element.outerHTML);
  expect(sectionIconAfter).not.toBe(sectionIconBefore);
  await sectionToggle.click();
  await expect(items.nth(0)).toHaveAttribute("data-collapsed", "false");
  await expect(items.nth(1)).toBeVisible();

  const collapseTasks = page.getByRole("button", { name: "Collapse all tasks", exact: true });
  await expect(collapseTasks).toBeEnabled();
  const taskToolbarIconBefore = await collapseTasks.locator("svg").evaluate((element) => element.outerHTML);
  await expect(collapseTasks).not.toHaveAttribute("aria-pressed");
  await collapseTasks.click();
  await expect(items.nth(0)).toHaveAttribute("data-collapsed", "true");
  await expect(items.nth(3)).toHaveAttribute("data-collapsed", "true");
  await expect(items.nth(1)).toBeHidden();
  await expect(items.nth(4)).toBeHidden();
  const expandTasks = page.getByRole("button", { name: "Expand all tasks", exact: true });
  await expect(expandTasks).toBeVisible();
  await expect(expandTasks).toHaveAttribute("aria-pressed", "true");
  const taskToolbarIconAfter = await expandTasks.locator("svg").evaluate((element) => element.outerHTML);
  expect(taskToolbarIconAfter).not.toBe(taskToolbarIconBefore);
  await expandTasks.click();
  await expect(items.nth(0)).toHaveAttribute("data-collapsed", "false");
  await expect(items.nth(3)).toHaveAttribute("data-collapsed", "false");

  const collapseHeadings = page.getByRole("button", { name: "Collapse all headings", exact: true });
  await expect(collapseHeadings).toBeEnabled();
  const headingToolbarIconBefore = await collapseHeadings.locator("svg").evaluate((element) => element.outerHTML);
  await collapseHeadings.click();
  const hiddenBlocks = editor.locator('[data-edgeever-heading-hidden="true"]');
  await expect(hiddenBlocks.filter({ hasText: "First parent" })).toHaveCount(1);
  await expect(hiddenBlocks.filter({ hasText: "Second parent" })).toHaveCount(1);
  await expect(otherSection).toBeVisible();
  const expandHeadings = page.getByRole("button", { name: "Expand all headings", exact: true });
  await expect(expandHeadings).toBeVisible();
  await expect(expandHeadings).toHaveAttribute("aria-pressed", "true");
  const headingToolbarIconAfter = await expandHeadings.locator("svg").evaluate((element) => element.outerHTML);
  expect(headingToolbarIconAfter).not.toBe(headingToolbarIconBefore);
  await expandHeadings.click();
  await expect(editor.locator('[data-edgeever-heading-hidden="true"]')).toHaveCount(0);
  await expect(otherSection).toBeVisible();

  // The inline heading control must sit inside the heading row, right of its text.
  await taskSection.hover();
  const layout = await page.evaluate(() => {
    const heading = Array.from(document.querySelectorAll(".ProseMirror h2"))
      .find((element) => element.textContent?.includes("Task section"))!;
    const toggle = heading.querySelector(".edgeever-heading-task-toggle") as HTMLElement;
    const range = document.createRange();
    range.selectNodeContents(heading);
    const textBox = range.getBoundingClientRect();
    const toggleBox = toggle.getBoundingClientRect();
    return {
      insideHeading: heading.contains(toggle),
      afterText: toggleBox.left >= textBox.left,
      verticalOverlap: Math.abs((toggleBox.top + toggleBox.bottom) / 2 - (textBox.top + textBox.bottom) / 2) < textBox.height,
      opacity: getComputedStyle(toggle).opacity,
    };
  });
  expect(layout.insideHeading).toBe(true);
  expect(layout.afterText).toBe(true);
  expect(layout.verticalOverlap).toBe(true);
  await expect.poll(() => taskSection.locator(".edgeever-heading-task-toggle").evaluate((element) => Number(getComputedStyle(element).opacity)))
    .toBeGreaterThan(0.5);
  await page.screenshot({ path: info.outputPath("heading-task-toggle.png"), fullPage: true });
});
