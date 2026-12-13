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
  const requested = ["Bulleted list", "Numbered list", "Task list", "Add subtask", "Mark / clear crossed-out task"];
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
  test(`plain child task inside a numbered parent stays independent (${viewport.name})`, async ({ page }, info) => {
    await page.setViewportSize(viewport);
    await setCaret(page, "Numbered parent");
    const numbered = page.getByRole("button", { name: /^Numbered task list/ });
    const plain = page.getByRole("button", { name: /^Task list/ });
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
    const plain = page.getByRole("button", { name: /^Task list/ });
    const ordered = page.getByRole("button", { name: /^Numbered task list/ });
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
  const numbered = page.getByRole("button", { name: /^Numbered task list/ });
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
    await page.getByRole("button", { name: /^Task list/ }).click();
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
  const plain = page.getByRole("button", { name: /^Task list/ });
  await expect(page.getByRole("button", { name: /^Numbered task list/ })).not.toHaveAttribute("aria-pressed", "true");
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
    await page.getByRole("button", { name: numbered ? /^Numbered task list/ : /^Task list/ }).click();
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
