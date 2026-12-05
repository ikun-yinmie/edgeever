import { createServer, type Server } from "node:http";
import { readFileSync } from "node:fs";
import { build } from "esbuild";
import { expect, test, type Page } from "@playwright/test";

// Exercise the actual EditorPane trigger and responsive state, not a copied
// implementation. Only the surrounding app/API and unrelated menu items are omitted.
let server: Server;
let url: string;

test.beforeAll(async () => {
  const source = readFileSync("apps/web/src/components/EditorPane.tsx", "utf8");
  const stateStart = source.indexOf("  const [isMobileViewport, setIsMobileViewport]");
  const stateEnd = source.indexOf("  const [isMobileEditing", stateStart);
  const effectStart = source.indexOf("  useEffect(() => {\n    const mediaQuery = window.matchMedia(MOBILE_EDITOR_QUERY);");
  const effectEnd = source.indexOf("  useEffect(() => {", effectStart + 1);
  const triggerStart = source.indexOf("<ContextMenuTrigger\n");
  const triggerEnd = source.indexOf("</ContextMenuTrigger>", triggerStart) + "</ContextMenuTrigger>".length;
  if (stateStart < 0 || stateEnd < stateStart || effectStart < 0 || effectEnd < effectStart || triggerStart < 0 || triggerEnd < triggerStart) {
    throw new Error("Could not locate the production editor trigger and media-query lifecycle");
  }
  const { outputFiles } = await build({
    stdin: {
      contents: `
        import React, { useEffect, useState } from 'react';
        import { createRoot } from 'react-dom/client';
        import { EditorContent, useEditor } from '@tiptap/react';
        import StarterKit from '@tiptap/starter-kit';
        import { ContextMenu, ContextMenuTrigger, ContextMenuContent, ContextMenuItem } from './apps/web/src/components/ui/context-menu';
        import { MOBILE_EDITOR_QUERY } from './apps/web/src/components/editor/editor-pane-helpers';
        window.fixtureEvents = [];
        for (const type of ['pointerdown', 'pointercancel', 'pointerup', 'contextmenu']) {
          document.addEventListener(type, event => window.fixtureEvents.push({
            type, trusted: event.isTrusted, pointerType: event.pointerType || '', prevented: event.defaultPrevented
          }));
        }
        function Fixture() {
          ${source.slice(stateStart, stateEnd)}
          ${source.slice(effectStart, effectEnd)}
          const effectiveReadOnly = !new URLSearchParams(location.search).has('editable');
          const editor = useEditor({
            extensions: [StarterKit], editable: !effectiveReadOnly,
            content: '<p>Selectable Alpha <strong>bravo</strong> Charlie text for copying.</p><p>Second paragraph stays unchanged.</p>'
          });
          useEffect(() => { window.fixtureEditor = editor; }, [editor]);
          return <main>
            <ContextMenu>
              ${source.slice(triggerStart, triggerEnd)}
              <ContextMenuContent><ContextMenuItem>Copy selected text</ContextMenuItem></ContextMenuContent>
            </ContextMenu>
            <p>Outside the editor</p>
            <button onClick={() => window.neutralTaps = (window.neutralTaps || 0) + 1}>Neutral touch control</button>
          </main>;
        }
        createRoot(document.querySelector('#root')).render(<Fixture />);
      `,
      resolveDir: process.cwd(), loader: "tsx",
    },
    bundle: true, write: false, format: "iife", platform: "browser", jsx: "automatic",
    define: { "process.env.NODE_ENV": '"development"' },
  });
  const script = outputFiles[0].text;
  server = createServer((request, response) => {
    if (request.url === "/fixture.js") {
      response.setHeader("Content-Type", "text/javascript");
      response.end(script);
    } else {
      response.setHeader("Content-Type", "text/html");
      response.end(`<!doctype html><html><meta name="viewport" content="width=device-width,initial-scale=1"><meta charset="utf-8">
        <style>body{margin:0}main{padding:24px;max-width:720px}.ProseMirror{font:18px/1.8 sans-serif;min-height:180px;outline:none}
        [role=menu]{background:white;color:black;border:1px solid gray;padding:12px}button{min-height:44px}</style>
        <div id="root"></div><script src="/fixture.js"></script></html>`);
    }
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Editor selection fixture failed to listen");
  url = `http://127.0.0.1:${address.port}`;
});

test.afterAll(async () => {
  if (server) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
});

const ready = async (page: Page, editable = false) => {
  await page.route("**/*", route => new URL(route.request().url()).origin === url ? route.continue() : route.abort());
  await page.goto(`${url}/${editable ? "?editable" : ""}`);
  await expect(page.locator(".ProseMirror")).toContainText("Selectable Alpha");
  await expect.poll(() => page.evaluate(() => Boolean((window as any).fixtureEditor))).toBe(true);
};
const snapshot = (page: Page) => page.evaluate(() => {
  const editor = (window as any).fixtureEditor;
  return { doc: editor.getJSON(), selection: editor.state.selection.toJSON() };
});
const selectText = (page: Page) => page.evaluate(() => {
  const editor = (window as any).fixtureEditor;
  editor.commands.setTextSelection({ from: 1, to: 17 });
  const firstText = document.querySelector(".ProseMirror p")!.firstChild!;
  const range = document.createRange();
  range.setStart(firstText, 0);
  range.setEnd(firstText, 16);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  return selection.toString();
});
const contextEvent = (page: Page) => page.locator(".ProseMirror p").first().evaluate(element => {
  const box = element.getBoundingClientRect();
  const event = new MouseEvent("contextmenu", {
    bubbles: true, cancelable: true, clientX: box.right - 12, clientY: box.top + 12,
  });
  return { allowed: element.dispatchEvent(event), prevented: event.defaultPrevented };
});

for (const width of [390, 1280]) {
  test.describe(`touch viewport ${width}`, () => {
    test.use({ viewport: { width, height: 844 }, hasTouch: true, isMobile: true });

    for (const editable of [false, true]) {
      test(`native context menu keeps the text selection (${editable ? "editing" : "reading"})`, async ({ page }) => {
        await ready(page, editable);
        expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches)).toBe(true);
        const text = await selectText(page);
        const before = await snapshot(page);
        const event = await contextEvent(page);
        expect(event, "the app must not cancel the browser's copy menu").toEqual({ allowed: true, prevented: false });
        await expect(page.getByRole("menu")).toHaveCount(0);
        expect(await snapshot(page)).toEqual(before);
        expect(await page.evaluate(() => window.getSelection()?.toString())).toBe(text);
        const callout = await page.locator(".ProseMirror").evaluate(element => (element.closest<HTMLElement>("[data-state]")!.style as any).WebkitTouchCallout);
        expect(callout, "Radix's iOS touch-callout:none must be overridden locally").toBe("default");
      });
    }

    test("trusted long press does not open the desktop menu or change content", async ({ page }) => {
      await ready(page);
      const before = (await snapshot(page)).doc;
      const target = await page.locator(".ProseMirror p").first().boundingBox();
      expect(target).toBeTruthy();
      const cdp = await page.context().newCDPSession(page);
      try {
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchStart", touchPoints: [{ x: target!.x + 80, y: target!.y + 12, radiusX: 2, radiusY: 2, force: 1, id: 1 }],
        });
        // A held gesture must outlast Radix's 700ms timer; this is the gesture,
        // not an application-readiness sleep.
        await page.waitForTimeout(950);
        await expect(page.getByRole("menu")).toHaveCount(0);
      } finally {
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        await cdp.detach();
      }
      const events = await page.evaluate(() => (window as any).fixtureEvents);
      expect(events.some((event: any) => event.type === "pointerdown" && event.trusted && event.pointerType === "touch")).toBe(true);
      expect((await snapshot(page)).doc).toEqual(before);
      await page.getByRole("button", { name: "Neutral touch control" }).tap();
      await expect.poll(() => page.evaluate(() => (window as any).neutralTaps)).toBe(1);
    });
  });
}

test("desktop mouse right-click still opens the custom menu without losing a selected range", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  await ready(page, true);
  await selectText(page);
  const before = await snapshot(page);
  await page.locator(".ProseMirror p").first().click({ button: "right", position: { x: 40, y: 12 } });
  await expect(page.getByRole("menuitem", { name: "Copy selected text", exact: true })).toBeVisible();
  expect(await snapshot(page)).toEqual(before);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
});

test("resizing into and out of phone layout updates the context menu policy", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  await ready(page);
  expect(await contextEvent(page)).toEqual({ allowed: false, prevented: true });
  await expect(page.getByRole("menu")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => page.locator(".ProseMirror").evaluate(element => element.closest("[data-state]")?.hasAttribute("data-disabled"))).toBe(true);
  expect(await contextEvent(page)).toEqual({ allowed: true, prevented: false });
  await expect(page.getByRole("menu")).toHaveCount(0);
  await page.setViewportSize({ width: 1280, height: 844 });
  await expect.poll(() => page.locator(".ProseMirror").evaluate(element => element.closest("[data-state]")?.hasAttribute("data-disabled"))).toBe(false);
  expect(await contextEvent(page)).toEqual({ allowed: false, prevented: true });
  await expect(page.getByRole("menu")).toBeVisible();
});
