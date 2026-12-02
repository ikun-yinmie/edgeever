import { createServer, type Server } from "node:http";
import { build } from "esbuild";
import { expect, test, type Locator, type Page } from "@playwright/test";

// Exercise the production NodeView without an account, API, or user database.
let server: Server;
let url: string;

test.beforeAll(async () => {
  const { outputFiles } = await build({
    stdin: {
      contents: `
        import { Editor } from '@tiptap/core';
        import StarterKit from '@tiptap/starter-kit';
        import { HandwritingCanvas } from './packages/shared/src/handwriting.ts';
        import { docToMarkdown, markdownToDoc } from './packages/shared/src/content.ts';
        window.mountCanvas = (attrs = {}, editable = true) => {
          window.canvasEditor?.destroy();
          window.canvasEditor = new Editor({
            element: document.querySelector('#editor'),
            extensions: [StarterKit, HandwritingCanvas], editable,
            content: { type: 'doc', content: [
              { type: 'edgeeverHandwritingCanvas', attrs: {
                id: 'browser-canvas', layout: 'window', height: 512,
                windowWidth: 942, windowHeight: 326, strokesJson: '[]', ...attrs,
              } },
              { type: 'paragraph', content: [{ type: 'text', text: 'Preserved prose' }] },
            ] },
          });
        };
        window.roundTripCanvas = () => {
          const doc = markdownToDoc(docToMarkdown(window.canvasEditor.getJSON()));
          window.canvasEditor.commands.setContent(doc);
          return doc;
        };
        window.mountCanvas();
      `,
      resolveDir: process.cwd(), loader: "ts",
    },
    bundle: true, write: false, format: "iife", platform: "browser",
  });
  const script = outputFiles[0]!.text;
  server = createServer((request, response) => {
    response.setHeader("Content-Type", request.url === "/fixture.js" ? "text/javascript" : "text/html");
    response.end(request.url === "/fixture.js" ? script : `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
      <style>
        * { box-sizing: border-box; }
        body { margin: 0; font: 14px/1.6 system-ui; color: #27272a; background: white; }
        #editor { padding: 16px; max-width: 100%; }
        .ProseMirror { outline: none; }
        .dark body { color: #eee; background: #18181b; }
      </style><div data-handwriting-host="true"><div id="editor"></div></div><script src="/fixture.js"></script></html>`);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Fixture server failed to bind");
  url = `http://127.0.0.1:${address.port}`;
});

test.afterAll(async () => {
  if (server) await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
});

const getStrokes = (page: Page) => page.evaluate(() => JSON.parse((window as any).canvasEditor.getJSON().content[0].attrs.strokesJson));

for (const viewport of [{ width: 1200, height: 900 }, { width: 390, height: 844 }]) {
  test(`canvas uses the full drawable width without stretching at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto(url);
    const svg = page.locator(".edgeever-handwriting-surface > svg");
    await expect(svg).toBeVisible();
    const geometry = await svg.evaluate((element) => {
      const svg = element as SVGSVGElement;
      const rect = svg.getBoundingClientRect();
      const matrix = svg.getScreenCTM()!;
      const left = new DOMPoint(0, 0).matrixTransform(matrix).x;
      const right = new DOMPoint(svg.viewBox.baseVal.width, 0).matrixTransform(matrix).x;
      return { rectLeft: rect.left, rectRight: rect.right, left, right, scaleX: matrix.a, scaleY: matrix.d };
    });
    expect(Math.abs(geometry.left - geometry.rectLeft)).toBeLessThanOrEqual(1);
    expect(Math.abs(geometry.right - geometry.rectRight)).toBeLessThanOrEqual(1);
    expect(geometry.scaleX).toBeCloseTo(geometry.scaleY, 5);
    const box = (await svg.boundingBox())!;
    await page.mouse.click(box.x + 8, box.y + 24);
    await page.mouse.click(box.x + box.width - 8, box.y + 24);
    const strokes = await getStrokes(page);
    expect(strokes).toHaveLength(2);
    expect(strokes[0].points[0].x).toBeGreaterThan(0);
    expect(strokes[1].points[0].x).toBeLessThan(1024);
    expect(strokes[0].points[0].x).toBeCloseTo(8 / box.width * 1024, 1);
    await page.screenshot({ path: test.info().outputPath(`full-width-${viewport.width}.png`) });
  });
}

for (const [theme, viewport] of [
  ["light", { width: 1200, height: 900 }],
  ["dark", { width: 390, height: 844 }],
] as const) {
  test(`${theme} eraser opens a local gap during a real drag and retains it through Markdown reload`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(url);
    await page.evaluate((theme) => {
      document.documentElement.classList.toggle("dark", theme === "dark");
      (window as any).mountCanvas({ strokesJson: JSON.stringify([{
        id: "line", color: "#ef4444", width: 8,
        points: [{ x: 100, y: 100, pressure: 0.2 }, { x: 900, y: 100, pressure: 0.8 }],
      }]) });
    }, theme);
    const canvas = page.locator(".edgeever-handwriting-canvas");
    const paths = canvas.locator(".edgeever-handwriting-surface path");
    await expect(paths).toHaveCount(1);
    await canvas.getByRole("button", { name: "橡皮擦", exact: true }).click();
    const screenPoint = (x: number, y: number) => canvas.locator(".edgeever-handwriting-surface > svg").evaluate((element, { x, y }) => {
      const point = new DOMPoint(x, y).matrixTransform((element as SVGSVGElement).getScreenCTM()!);
      return { x: point.x, y: point.y };
    }, { x, y });
    const start = await screenPoint(500, 40);
    const end = await screenPoint(500, 160);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(end.x, end.y, { steps: 4 });
    await expect(paths).toHaveCount(2);
    expect(await getStrokes(page)).toHaveLength(1);
    const hitResults = await paths.evaluateAll((elements) => [200, 500, 800].map((x) =>
      elements.some((element) => (element as SVGPathElement).isPointInStroke(new DOMPoint(x, 100)))));
    expect(hitResults).toEqual([true, false, true]);
    const preview = await paths.evaluateAll((elements) => elements.map((element) => element.outerHTML));
    await page.mouse.up();
    expect(await getStrokes(page)).toHaveLength(2);
    expect(await paths.evaluateAll((elements) => elements.map((element) => element.outerHTML))).toEqual(preview);
    const erased = await getStrokes(page);
    await page.screenshot({ path: test.info().outputPath(`local-erase-${theme}.png`) });
    await page.evaluate(() => (window as any).canvasEditor.commands.undo());
    expect(await getStrokes(page)).toHaveLength(1);
    await page.evaluate(() => (window as any).canvasEditor.commands.redo());
    expect(await getStrokes(page)).toHaveLength(2);
    await page.evaluate(() => (window as any).roundTripCanvas());
    expect(await getStrokes(page)).toEqual(erased);
    await expect(page.locator(".ProseMirror")).toContainText("Preserved prose");
    expect(errors).toEqual([]);
  });
}

test.describe("touch canvas navigation", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("pan reaches old ink without drawing and preserves drawing/erasing coordinates after touch scrolling", async ({ page }) => {
    await page.goto(url);
    const initial = [{
      id: "bottom", color: "#ef4444", width: 12,
      points: [{ x: 500, y: 1900, pressure: 0.5 }],
    }];
    await page.evaluate((strokes) => (window as any).mountCanvas({
      height: 2200, windowHeight: 200, strokesJson: JSON.stringify(strokes),
    }), initial);
    const canvas = page.locator(".edgeever-handwriting-canvas");
    const surface = canvas.locator(".edgeever-handwriting-surface");
    const svg = surface.locator(":scope > svg");
    const pan = canvas.getByRole("button", { name: "移动画布", exact: true });
    const pen = canvas.getByRole("button", { name: "画笔", exact: true });
    const eraser = canvas.getByRole("button", { name: "橡皮擦", exact: true });
    const cdp = await page.context().newCDPSession(page);
    const touch = (point: { x: number; y: number }) => ({ ...point, id: 1, radiusX: 1, radiusY: 1, force: 0.5 });
    // Button activation is checked through the accessible control; canvas gestures below use CDP touch.
    const tapButton = async (control: Locator) => control.click();
    const touchDrag = async (from: { x: number; y: number }, to: { x: number; y: number }) => {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [touch(from)] });
      for (let step = 1; step <= 8; step++) {
        await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [touch({
          x: from.x + (to.x - from.x) * step / 8,
          y: from.y + (to.y - from.y) * step / 8,
        })] });
        await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
      }
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    };
    const scrollTop = () => surface.evaluate((element) => element.scrollTop);
    const screenPoint = (x: number, y: number) => svg.evaluate((element, point) => {
      const screen = new DOMPoint(point.x, point.y).matrixTransform((element as SVGSVGElement).getScreenCTM()!);
      return { x: screen.x, y: screen.y };
    }, { x, y });
    const swipeUp = async () => {
      const box = (await surface.boundingBox())!;
      await touchDrag({ x: box.x + box.width / 2, y: box.y + 172 }, { x: box.x + box.width / 2, y: box.y + 36 });
    };

    await expect.poll(() => surface.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true);
    // On the broken toolbar, still send the real swipe so RED exposes the
    // blocked scroll and accidental stroke, not just a missing-button timeout.
    if (await pan.count()) await tapButton(pan);
    await swipeUp();
    await expect.poll(async () => ({ scrolled: await scrollTop() > 50, strokes: await getStrokes(page) }))
      .toEqual({ scrolled: true, strokes: initial });
    await expect(pan).toHaveAttribute("aria-pressed", "true");
    await expect(surface).toHaveCSS("touch-action", "pan-y");
    await expect(svg).toHaveCSS("touch-action", "pan-y");
    const maxScroll = await surface.evaluate((element) => element.scrollHeight - element.clientHeight);
    for (let swipe = 0; swipe < 6 && await scrollTop() < maxScroll - 1; swipe++) {
      const before = await scrollTop();
      await swipeUp();
      await expect.poll(scrollTop).toBeGreaterThan(before);
    }
    // Reach the end naturally; no script-set scrollTop or scrollIntoView.
    await expect.poll(scrollTop).toBeGreaterThanOrEqual(maxScroll - 1);
    const dotBox = (await surface.locator("circle").boundingBox())!;
    const surfaceBox = (await surface.boundingBox())!;
    expect(dotBox.y).toBeGreaterThan(surfaceBox.y);
    expect(dotBox.y + dotBox.height).toBeLessThan(surfaceBox.y + surfaceBox.height);
    expect(await getStrokes(page)).toEqual(initial);

    await tapButton(pen);
    await expect(pan).toHaveAttribute("aria-pressed", "false");
    await expect(pen).toHaveAttribute("aria-pressed", "true");
    await expect(surface).toHaveCSS("touch-action", "none");
    await expect(svg).toHaveCSS("touch-action", "none");
    const scrolled = await scrollTop();
    await touchDrag(await screenPoint(150, 1800), await screenPoint(850, 1800));
    const drawn = await getStrokes(page);
    expect(drawn).toHaveLength(2);
    expect(drawn[0]).toEqual(initial[0]);
    expect(drawn[1].points[0].x).toBeCloseTo(150, 0);
    expect(drawn[1].points.at(-1).x).toBeCloseTo(850, 0);
    for (const point of drawn[1].points) expect(point.y).toBeCloseTo(1800, 0);
    expect(await scrollTop()).toBe(scrolled);

    await tapButton(eraser);
    await expect(eraser).toHaveAttribute("aria-pressed", "true");
    await expect(surface).toHaveCSS("touch-action", "none");
    await expect(svg).toHaveCSS("touch-action", "none");
    await touchDrag(await screenPoint(500, 1740), await screenPoint(500, 1860));
    const erased = await getStrokes(page);
    expect(erased).toHaveLength(3);
    expect(erased[0]).toEqual(initial[0]);
    expect(erased[1].points[0]).toEqual(drawn[1].points[0]);
    expect(erased[2].points.at(-1)).toEqual(drawn[1].points.at(-1));
    expect(erased[1].points.at(-1).x).toBeGreaterThan(480);
    expect(erased[1].points.at(-1).x).toBeLessThan(490);
    expect(erased[2].points[0].x).toBeGreaterThan(510);
    expect(erased[2].points[0].x).toBeLessThan(520);
    const hits = await surface.locator("path").evaluateAll((paths) => [250, 500, 750].map((x) =>
      paths.some((path) => (path as SVGPathElement).isPointInStroke(new DOMPoint(x, 1800)))));
    expect(hits).toEqual([true, false, true]);
    expect(await scrollTop()).toBe(scrolled);

    // Pan after erasing must not keep an eraser draft or damage the old ink.
    await tapButton(pan);
    await expect(pan).toHaveAttribute("aria-pressed", "true");
    const box = (await surface.boundingBox())!;
    await touchDrag({ x: box.x + box.width / 2, y: box.y + 36 }, { x: box.x + box.width / 2, y: box.y + 172 });
    await expect.poll(scrollTop).toBeLessThan(scrolled - 50);
    expect(await getStrokes(page)).toEqual(erased);
    await expect(page.locator(".ProseMirror")).toContainText("Preserved prose");
    await test.info().attach("touch-pan-coordinates", {
      contentType: "application/json",
      body: JSON.stringify({ maxScroll, scrolled, savedPoint: erased[0].points[0], drawnEndpoints: [drawn[1].points[0], drawn[1].points.at(-1)], erasedGap: [erased[1].points.at(-1), erased[2].points[0]] }),
    });
  });
});

test("tall saved ink stays proportional and accessible by vertical scrolling after shrinking", async ({ page }) => {
  await page.goto(url);
  await page.evaluate(() => (window as any).mountCanvas({
    height: 2200, windowHeight: 200,
    strokesJson: JSON.stringify([{ id: "bottom", color: "#ef4444", width: 12, points: [{ x: 500, y: 1900, pressure: 0.5 }] }]),
  }));
  const surface = page.locator(".edgeever-handwriting-surface");
  await expect.poll(() => surface.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true);
  await surface.evaluate((element) => element.scrollTop = element.scrollHeight);
  const dot = page.locator(".edgeever-handwriting-surface circle");
  const dotBox = (await dot.boundingBox())!;
  const surfaceBox = (await surface.boundingBox())!;
  // Scroll directly to the old ink, not just to the end of its logical extent.
  await surface.evaluate((element) => element.scrollTop -= 300);
  await dot.scrollIntoViewIfNeeded();
  const visibleDotBox = (await dot.boundingBox())!;
  expect(dotBox.width).toBeCloseTo(dotBox.height, 2);
  expect(visibleDotBox.y).toBeGreaterThanOrEqual(surfaceBox.y);
  expect(visibleDotBox.y + visibleDotBox.height).toBeLessThanOrEqual(surfaceBox.y + surfaceBox.height);
  expect((await getStrokes(page))[0].points[0].y).toBe(1900);
});
