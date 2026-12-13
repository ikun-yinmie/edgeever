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

test("eraser graphic follows real pointer hover and drag, then hides outside eraser mode", async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 900 });
  await page.goto(url);
  const canvas = page.locator(".edgeever-handwriting-canvas");
  const surface = canvas.locator(".edgeever-handwriting-surface");
  const svg = surface.locator(":scope > svg:first-child");
  const cursor = surface.locator("g[data-handwriting-eraser-cursor]");
  const eraser = canvas.getByRole("button", { name: "橡皮擦", exact: true });
  const screenPoint = (x: number, y: number) => svg.evaluate((element, point) => {
    const screen = new DOMPoint(point.x, point.y).matrixTransform((element as SVGSVGElement).getScreenCTM()!);
    return { x: screen.x, y: screen.y };
  }, { x, y });
  const expectCursorAt = async (point: { x: number; y: number }) => {
    await expect(cursor).toBeVisible();
    await expect.poll(() => cursor.evaluate((element, point) => {
      const origin = new DOMPoint(0, 0).matrixTransform((element as SVGGElement).getScreenCTM()!);
      return Math.hypot(origin.x - point.x, origin.y - point.y);
    }, point)).toBeLessThan(1);
  };

  await eraser.click();
  await expect(eraser).toHaveAttribute("aria-pressed", "true");
  const hover = await screenPoint(300, 100);
  await page.mouse.move(hover.x, hover.y);
  await expectCursorAt(hover);
  await expect(cursor).toHaveAttribute("data-eraser-width", "28");
  await expect(cursor).toHaveAttribute("transform", /translate\([^)]+\).*scale\([^)]+\)/);
  expect(await cursor.locator("polygon, rect").count()).toBeGreaterThan(0);
  await expect(surface.locator('circle[pointer-events="none"]')).toHaveCount(0);
  expect(await getStrokes(page)).toEqual([]);

  const moved = await screenPoint(450, 130);
  await page.mouse.move(moved.x, moved.y, { steps: 4 });
  await expectCursorAt(moved);
  await page.mouse.down();
  const dragged = await screenPoint(650, 180);
  await page.mouse.move(dragged.x, dragged.y, { steps: 6 });
  await expectCursorAt(dragged);
  await page.mouse.up();
  await expectCursorAt(dragged);
  expect(await getStrokes(page)).toEqual([]);
  await page.screenshot({ path: test.info().outputPath("eraser-cursor-light-desktop.png") });

  const surfaceBox = (await surface.boundingBox())!;
  await page.mouse.move(surfaceBox.x + surfaceBox.width / 2, surfaceBox.y - 8);
  await expect(cursor).toBeHidden();
  await page.mouse.move(hover.x, hover.y);
  await expectCursorAt(hover);
  for (const name of ["画笔", "移动画布"]) {
    await canvas.getByRole("button", { name, exact: true }).click();
    await page.mouse.move(hover.x, hover.y);
    await expect(cursor).toBeHidden();
    await eraser.click();
    await page.mouse.move(hover.x, hover.y);
    await expectCursorAt(hover);
  }

  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => document.documentElement.classList.add("dark"));
  const narrowHover = await screenPoint(500, 140);
  await page.mouse.move(narrowHover.x, narrowHover.y);
  await expectCursorAt(narrowHover);
  await page.screenshot({ path: test.info().outputPath("eraser-cursor-dark-narrow.png") });
});

test("stationary eraser hover hides on wheel scroll and viewport resize until the pointer moves", async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 900 });
  await page.goto(url);
  const initial = [{ id: "saved", color: "#ef4444", width: 4,
    points: [{ x: 500, y: 1300, pressure: 0.5 }] }];
  await page.evaluate((strokes) => (window as any).mountCanvas({
    height: 2048, windowHeight: 326, strokesJson: JSON.stringify(strokes),
  }), initial);
  const canvas = page.locator(".edgeever-handwriting-canvas");
  const surface = canvas.locator(".edgeever-handwriting-surface");
  const svg = surface.locator(":scope > svg:first-child");
  const cursor = surface.locator("[data-handwriting-eraser-cursor]");
  await canvas.getByRole("button", { name: "橡皮擦", exact: true }).click();
  const hover = await svg.evaluate((element) => {
    const point = new DOMPoint(300, 200).matrixTransform((element as SVGSVGElement).getScreenCTM()!);
    return { x: point.x, y: point.y };
  });
  const expectAligned = async (point: { x: number; y: number }) => {
    await expect(cursor).toBeVisible();
    await expect.poll(() => cursor.evaluate((element, expected) => {
      const origin = new DOMPoint(0, 0).matrixTransform((element as SVGGElement).getScreenCTM()!);
      return Math.hypot(origin.x - expected.x, origin.y - expected.y);
    }, point)).toBeLessThan(1);
  };
  await page.mouse.move(hover.x, hover.y);
  await expectAligned(hover);
  await page.mouse.wheel(0, 120);
  await expect.poll(() => surface.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  await expect(cursor).toBeHidden();
  await expect(surface).not.toHaveCSS("cursor", "none");
  const next = { x: hover.x + 1, y: hover.y };
  await page.mouse.move(next.x, next.y);
  await expectAligned(next);
  const width = await svg.evaluate((element) => element.getBoundingClientRect().width);
  await page.setViewportSize({ width: 800, height: 900 });
  await expect.poll(() => svg.evaluate((element) => element.getBoundingClientRect().width)).toBeLessThan(width);
  await expect(cursor).toBeHidden();
  await expect(surface).not.toHaveCSS("cursor", "none");
  const resized = { x: next.x + 1, y: next.y };
  await page.mouse.move(resized.x, resized.y);
  await expectAligned(resized);
  expect(await getStrokes(page)).toEqual(initial);
});

test("pen drawing retains saved ink DOM and reuses the active draft between real moves", async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 900 });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(url);
  const initial = Array.from({ length: 120 }, (_, index) => ({
    id: `saved-${index}`, color: "#ef4444", width: 4,
    points: Array.from({ length: 24 }, (_, point) => ({
      x: 30 + point * 35, y: 20 + index % 20 * 4, pressure: 0.5,
    })),
  }));
  await page.evaluate((strokes) => (window as any).mountCanvas({ strokesJson: JSON.stringify(strokes) }), initial);
  const svg = page.locator(".edgeever-handwriting-surface > svg:first-child");
  await expect(svg.locator("path")).toHaveCount(initial.length);
  await svg.evaluate((element) => {
    (window as any).savedInkDom = Array.from(element.querySelectorAll("path, circle"))
      .map((node) => ({ node, markup: node.outerHTML }));
  });
  const expectSavedInkRetained = async () => {
    expect(await svg.evaluate((element) => (window as any).savedInkDom.every(
      ({ node, markup }: { node: Element; markup: string }) =>
        node.isConnected && element.contains(node) && node.outerHTML === markup,
    )), "Drawing must not detach or rewrite any saved stroke element").toBe(true);
  };
  const screenPoint = (x: number, y: number) => svg.evaluate((element, point) => {
    const screen = new DOMPoint(point.x, point.y).matrixTransform((element as SVGSVGElement).getScreenCTM()!);
    return { x: screen.x, y: screen.y };
  }, { x, y });
  const start = await screenPoint(100, 180);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await expectSavedInkRetained();
  const firstMove = await screenPoint(200, 220);
  await page.mouse.move(firstMove.x, firstMove.y, { steps: 4 });
  await expect(svg.locator(":scope > path")).toHaveCount(initial.length + 1);
  const draft = svg.locator(":scope > path").last();
  await expect(draft).toHaveCount(1);
  await expect(draft).toBeVisible();
  await draft.evaluate((element) => {
    (window as any).activeDraftDom = element;
    (window as any).activeDraftPath = element.matches("path") ? element : element.querySelector("path");
  });
  const draftPathData = () => page.evaluate(() => (window as any).activeDraftPath?.getAttribute("d") as string | null);
  await expect.poll(draftPathData).toMatch(/^M/);
  for (const point of [{ x: 400, y: 120 }, { x: 600, y: 220 }, { x: 800, y: 160 }]) {
    const before = await draftPathData();
    const next = await screenPoint(point.x, point.y);
    await page.mouse.move(next.x, next.y, { steps: 6 });
    await expect.poll(draftPathData).not.toBe(before);
    expect(await draft.evaluate((element) => element === (window as any).activeDraftDom),
      "The active draft DOM element must be reused between pointer moves").toBe(true);
    expect(await svg.evaluate((element) => {
      const path = (window as any).activeDraftPath as SVGPathElement;
      return path.isConnected && element.contains(path);
    }), "Equal-pressure moves must extend the existing draft path, not replace it").toBe(true);
    await expectSavedInkRetained();
    expect(await getStrokes(page)).toEqual(initial);
  }
  await page.mouse.up();
  const saved = await getStrokes(page);
  expect(saved).toHaveLength(initial.length + 1);
  expect(saved.slice(0, -1)).toEqual(initial);
  expect(saved.at(-1).points[0].x).toBeCloseTo(100, 0);
  expect(saved.at(-1).points.at(-1).x).toBeCloseTo(800, 0);
  expect(saved.at(-1).points.at(-1).y).toBeCloseTo(160, 0);
  await expect(page.locator(".ProseMirror")).toContainText("Preserved prose");
  expect(errors).toEqual([]);
});

test("mouse grab pans the viewport without changing ink, then drawing stays aligned", async ({ page }) => {
  await page.goto(url);
  const initial = [{ id: "old-ink", color: "#ef4444", width: 8, points: [{ x: 100, y: 100, pressure: 0.5 }] }];
  await page.evaluate((strokes) => (window as any).mountCanvas({
    height: 2200, windowHeight: 240, strokesJson: JSON.stringify(strokes),
  }), initial);
  const canvas = page.locator(".edgeever-handwriting-canvas");
  const surface = canvas.locator(".edgeever-handwriting-surface");
  const pan = canvas.getByRole("button", { name: "移动画布", exact: true });
  await pan.click();
  await expect(pan).toHaveAttribute("aria-pressed", "true");
  const before = await page.evaluate(() => (window as any).canvasEditor.getJSON());
  const box = (await surface.boundingBox())!;
  await page.mouse.move(box.x + 100, box.y + 200);
  await page.mouse.down();
  await page.mouse.move(box.x + 100, box.y + 60, { steps: 8 });
  await expect.poll(() => surface.evaluate((element) => element.scrollTop)).toBe(140);
  await expect(surface).toHaveCSS("cursor", "grabbing");
  await page.mouse.up();
  await expect(surface).toHaveCSS("cursor", "grab");
  expect(await page.evaluate(() => (window as any).canvasEditor.getJSON())).toEqual(before);
  await canvas.getByRole("button", { name: "画笔", exact: true }).click();
  const target = await surface.locator(":scope > svg").evaluate((element) => {
    const point = new DOMPoint(400, 300).matrixTransform((element as SVGSVGElement).getScreenCTM()!);
    return { x: point.x, y: point.y };
  });
  await page.mouse.click(target.x, target.y);
  const strokes = await getStrokes(page);
  expect(strokes).toHaveLength(2);
  expect(strokes[0]).toEqual(initial[0]);
  expect(strokes[1].points[0].x).toBeCloseTo(400, 0);
  expect(strokes[1].points[0].y).toBeCloseTo(300, 0);
  await expect(page.locator(".ProseMirror")).toContainText("Preserved prose");
});

test("a diagonal grab opens paper on the left and top, with aligned drawing, erasing and undo", async ({ page }) => {
  await page.goto(url);
  const initial = [{ id: "old", color: "#ef4444", width: 8, points: [{ x: 340, y: 120, pressure: 0.5 }] }];
  await page.evaluate((strokes) => (window as any).mountCanvas({ strokesJson: JSON.stringify(strokes) }), initial);
  const canvas = page.locator(".edgeever-handwriting-canvas");
  const surface = canvas.locator(".edgeever-handwriting-surface");
  const svg = surface.locator(":scope > svg");
  const tool = (name: string) => canvas.getByRole("button", { name, exact: true }).click();
  await tool("移动画布");
  const oldInk = svg.locator("circle").first();
  const start = (await oldInk.boundingBox())!;
  const box = (await surface.boundingBox())!;
  await page.mouse.move(box.x + 200, box.y + 100);
  await page.mouse.down();
  await page.mouse.move(box.x + 400, box.y + 220, { steps: 10 });
  const moved = (await oldInk.boundingBox())!;
  expect(Math.abs(moved.x - start.x - 200)).toBeLessThan(1);
  expect(Math.abs(moved.y - start.y - 120)).toBeLessThan(1);
  await page.mouse.up();
  expect(await oldInk.boundingBox()).toEqual(moved);
  expect(await getStrokes(page)).toEqual(initial);
  await tool("画笔");
  const x = box.x + 80, y = box.y + 50;
  await page.mouse.click(x, y);
  const ink = await getStrokes(page);
  expect(ink[1].points[0].x).toBeLessThan(0);
  expect(ink[1].points[0].y).toBeLessThan(0);
  const center = async (locator: Locator) => locator.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  });
  const dot = await center(svg.locator("circle").last());
  expect(dot.x).toBeCloseTo(x, 1);
  expect(dot.y).toBeCloseTo(y, 1);
  await tool("橡皮擦");
  await page.mouse.move(x, y);
  const cursor = await surface.locator("[data-handwriting-eraser-cursor]").evaluate((el) => {
    const matrix = (el as SVGGElement).getScreenCTM()!;
    return { x: matrix.e, y: matrix.f };
  });
  expect(cursor.x).toBeCloseTo(x, 1);
  expect(cursor.y).toBeCloseTo(y, 1);
  await page.mouse.click(x, y);
  expect(await getStrokes(page)).toEqual(initial);
  await tool("撤销");
  expect(await getStrokes(page)).toEqual(ink);
  await page.evaluate(() => (window as any).roundTripCanvas());
  expect(await getStrokes(page)).toEqual(ink);
  await expect(page.locator(".ProseMirror")).toContainText("Preserved prose");
});

test("dragging past the right edge grows writable paper without shrinking existing ink", async ({ page }) => {
  await page.goto(url);
  const initial = [{ id: "old", color: "#ef4444", width: 8, points: [{ x: 500, y: 100, pressure: 0.5 }] }];
  await page.evaluate((strokes) => (window as any).mountCanvas({ strokesJson: JSON.stringify(strokes) }), initial);
  const canvas = page.locator(".edgeever-handwriting-canvas");
  const surface = canvas.locator(".edgeever-handwriting-surface");
  const svg = surface.locator(":scope > svg");
  await canvas.getByRole("button", { name: "移动画布", exact: true }).click();
  const oldInk = svg.locator("circle").first();
  const start = (await oldInk.boundingBox())!;
  const box = (await surface.boundingBox())!;
  const before = await page.evaluate(() => (window as any).canvasEditor.getJSON());
  await page.mouse.move(box.x + 400, box.y + 150);
  await page.mouse.down();
  await page.mouse.move(box.x + 220, box.y + 150, { steps: 8 });
  expect(await surface.evaluate((el) => el.scrollLeft)).toBeCloseTo(180, 0);
  expect(await page.evaluate(() => (window as any).canvasEditor.getJSON())).toEqual(before);
  await page.mouse.up();
  const moved = (await oldInk.boundingBox())!;
  expect(moved.x).toBeCloseTo(start.x - 180, 0);
  expect(moved.width).toBeCloseTo(start.width, 2);
  expect(await getStrokes(page)).toEqual(initial);
  await canvas.getByRole("button", { name: "画笔", exact: true }).click();
  const x = box.x + box.width - 60, y = box.y + 120;
  await page.mouse.click(x, y);
  const ink = await getStrokes(page);
  expect(ink[1].points[0].x).toBeGreaterThan(1024);
  const reloaded = await page.evaluate(() => (window as any).roundTripCanvas());
  expect(reloaded.content[0].attrs.width).toBeGreaterThan(ink[1].points[0].x);
  expect(await getStrokes(page)).toEqual(ink);
  await expect(page.locator(".ProseMirror")).toContainText("Preserved prose");
});

test("expanded ink survives HTML export and import into a fresh editor", async ({ page }) => {
  await page.goto(url);
  const ink = [{ id: "across", color: "#ef4444", width: 6,
    points: [{ x: -150, y: -80, pressure: 0.3 }, { x: 1250, y: 650, pressure: 0.8 }] }];
  const attrs = { originX: -200, originY: -100, width: 1500, height: 800, strokesJson: JSON.stringify(ink) };
  const exported = await page.evaluate((attrs) => {
    const host = window as any;
    host.mountCanvas(attrs);
    const html = host.canvasEditor.getHTML();
    const doc = new DOMParser().parseFromString(html, "text/html");
    host.mountCanvas();
    host.canvasEditor.commands.setContent(html);
    return { viewBox: doc.querySelector("figure svg")?.getAttribute("viewBox"),
      path: doc.querySelector("figure path")?.getAttribute("d"), attrs: host.canvasEditor.getJSON().content[0].attrs };
  }, attrs);
  expect(exported.viewBox).toBe("-200 -100 1500 800");
  expect(exported.path).toBe("M-150 -80 L1250 650");
  const { strokesJson, ...bounds } = attrs;
  expect(exported.attrs).toMatchObject(bounds);
  expect(JSON.parse(exported.attrs.strokesJson)).toEqual(JSON.parse(strokesJson));
  await expect(page.locator(".edgeever-handwriting-surface > svg path")).toHaveAttribute("d", exported.path!);
  await expect(page.locator(".ProseMirror")).toContainText("Preserved prose");
});

test("classic scrollbars keep the scale and the grabbed point stable", async ({ playwright }) => {
  const browser = await playwright.chromium.launch({ ignoreDefaultArgs: ["--hide-scrollbars"] });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await page.goto(url);
    await page.evaluate(() => (window as any).mountCanvas({ windowWidth: null, windowHeight: null }));
    const surface = page.locator(".edgeever-handwriting-surface");
    const geometry = () => surface.evaluate((el) => {
      const matrix = el.querySelector("svg")!.getScreenCTM()!;
      const point = new DOMPoint(460, 240).matrixTransform(matrix);
      return { x: point.x, y: point.y, scale: matrix.a, scrollLeft: el.scrollLeft };
    });
    await page.getByRole("button", { name: "移动画布", exact: true }).click();
    const start = await geometry();
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(start.x - 100, start.y + 60, { steps: 6 });
    await page.mouse.up();
    const end = await geometry();
    expect(end.scale).toBeCloseTo(start.scale, 3);
    expect(end.scrollLeft).toBe(100);
    expect(Math.abs(end.x - start.x + 100)).toBeLessThan(1);
    expect(Math.abs(end.y - start.y - 60)).toBeLessThan(1);
  } finally {
    await browser.close();
  }
});

test("an automatic narrow window stays fully writable when dragging past its bottom edge", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 844 });
  await page.goto(url);
  await page.evaluate(() => (window as any).mountCanvas({ windowHeight: null, windowWidth: null }));
  const canvas = page.locator(".edgeever-handwriting-canvas");
  const surface = canvas.locator(".edgeever-handwriting-surface");
  await canvas.getByRole("button", { name: "移动画布", exact: true }).click();
  const box = (await surface.boundingBox())!;
  const x = box.x + box.width / 2, y = box.y + box.height - 25;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y - 120, { steps: 6 });
  await page.mouse.up();
  expect(await surface.evaluate((el) => el.scrollTop)).toBeCloseTo(120, 0);
  expect(await surface.boundingBox()).toEqual(box);
  await canvas.getByRole("button", { name: "画笔", exact: true }).click();
  await page.mouse.click(x, y);
  const dot = (await surface.locator("circle").boundingBox())!;
  expect(dot.y + dot.height / 2).toBeCloseTo(y, 1);
});

test("a full note in a content-sized host keeps the viewport steady as paper grows", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(url);
  await page.addStyleTag({ content: "#editor { padding:0 } .ProseMirror { white-space:pre-wrap }" });
  await page.evaluate(() => (window as any).mountCanvas({ layout: "page", windowHeight: null, windowWidth: null }));
  const surface = page.locator(".edgeever-handwriting-surface");
  await page.getByRole("button", { name: "移动画布", exact: true }).click();
  const box = (await surface.boundingBox())!;
  const x = box.x + box.width / 2, y = box.y + 110;
  for (let i = 0; i < 2; i++) {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x - 80, y + 60, { steps: 5 });
    await page.mouse.up();
    expect(await surface.boundingBox()).toEqual(box);
  }
  expect(await surface.evaluate((el) => el.scrollLeft)).toBe(160);
});

test("full note grabs cross the lower edge and preserve new ink through window mode and reopening", async ({ page }) => {
  await page.goto(url);
  await page.evaluate(() => (window as any).mountCanvas({ layout: "page", windowHeight: null, windowWidth: null }));
  const canvas = page.locator(".edgeever-handwriting-canvas");
  const surface = canvas.locator(".edgeever-handwriting-surface");
  const svg = surface.locator(":scope > svg");
  const tool = (name: string) => canvas.getByRole("button", { name, exact: true }).click();
  await tool("移动画布");
  const box = (await surface.boundingBox())!;
  const maxScroll = await surface.evaluate((el) => el.scrollHeight - el.clientHeight);
  const startHeight = await svg.evaluate((el) => (el as SVGSVGElement).viewBox.baseVal.height);
  const x = box.x + box.width / 2;
  const y = box.y + box.height - 35;
  const drag = async (dy: number) => {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y - dy, { steps: 6 });
    await page.mouse.up();
  };
  for (let distance = maxScroll; distance > 0; distance -= 140) await drag(Math.min(140, distance));
  await drag(120);
  expect(await surface.evaluate((el) => el.scrollTop)).toBeCloseTo(maxScroll + 120, 0);
  expect(await surface.boundingBox()).toEqual(box);
  expect(await svg.evaluate((el) => (el as SVGSVGElement).viewBox.baseVal.height)).toBeGreaterThan(startHeight);
  await tool("画笔");
  await page.mouse.click(x, y);
  const ink = await getStrokes(page);
  expect(ink[0].points[0].y).toBeGreaterThan(startHeight);
  await tool("窗口画布");
  await expect(page.getByText("Preserved prose")).toBeVisible();
  const attrs = await page.evaluate(() => (window as any).roundTripCanvas().content[0].attrs);
  await page.evaluate((attrs) => (window as any).mountCanvas(attrs, false), attrs);
  await expect(canvas.locator(".edgeever-handwriting-toolbar")).toBeHidden();
  await svg.locator("circle").scrollIntoViewIfNeeded();
  await expect(svg.locator("circle")).toBeInViewport();
  expect(await getStrokes(page)).toEqual(ink);
});

test("width slider follows a held mouse drag in both directions without dragging the canvas node", async ({ page }) => {
  await page.goto(url);
  const slider = page.locator('.edgeever-handwriting-toolbar input[type="range"]');
  await expect(slider).toBeVisible();
  await page.evaluate(() => {
    (window as any).widthEvents = { inputs: [] as number[], drags: 0 };
    document.addEventListener("dragstart", () => (window as any).widthEvents.drags++);
    document.querySelector('input[type="range"]')!.addEventListener("input", (event) => {
      (window as any).widthEvents.inputs.push(Number((event.target as HTMLInputElement).value));
    });
  });
  const before = await page.evaluate(() => (window as any).canvasEditor.getJSON());
  const box = (await slider.boundingBox())!;
  const start = box.x + 8 + (box.width - 16) * (3 - 0.5) / (48 - 0.5);
  await page.mouse.move(start, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.7, box.y + box.height / 2, { steps: 12 });
  await expect.poll(() => slider.inputValue().then(Number)).toBeGreaterThan(25);
  const high = Number(await slider.inputValue());
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height / 2, { steps: 12 });
  await expect.poll(() => slider.inputValue().then(Number)).toBeLessThan(high - 10);
  await page.mouse.up();
  const events = await page.evaluate(() => (window as any).widthEvents);
  expect(events.drags).toBe(0);
  expect(new Set(events.inputs).size).toBeGreaterThan(8);
  expect(await page.evaluate(() => (window as any).canvasEditor.getJSON())).toEqual(before);
  const value = Number(await slider.inputValue());
  await slider.press("ArrowRight");
  await expect(slider).toHaveValue(String(value + 0.5));
});

test("dragged sizes affect pen ink and the live eraser footprint independently", async ({ page }) => {
  await page.goto(url);
  const original = [{ id: "line", color: "#ef4444", width: 8,
    points: [{ x: 100, y: 100, pressure: 0.5 }, { x: 900, y: 100, pressure: 0.5 }] }];
  await page.evaluate((strokes) => (window as any).mountCanvas({ strokesJson: JSON.stringify(strokes) }), original);
  const canvas = page.locator(".edgeever-handwriting-canvas");
  const slider = canvas.locator('input[type="range"]');
  const surface = canvas.locator(".edgeever-handwriting-surface");
  const dragSize = async (fraction: number) => {
    const state = await slider.evaluate((element) => {
      const input = element as HTMLInputElement;
      const rect = input.getBoundingClientRect();
      return { x: rect.x, y: rect.y + rect.height / 2, width: rect.width,
        fraction: (Number(input.value) - Number(input.min)) / (Number(input.max) - Number(input.min)) };
    });
    await page.mouse.move(state.x + 8 + (state.width - 16) * state.fraction, state.y);
    await page.mouse.down();
    await page.mouse.move(state.x + state.width * fraction, state.y, { steps: 12 });
    const value = Number(await slider.inputValue());
    await page.mouse.up();
    return value;
  };
  const penSize = await dragSize(0.3);
  expect(penSize).toBeGreaterThan(5);
  await canvas.getByRole("button", { name: "橡皮擦", exact: true }).click();
  await expect(slider).toHaveAccessibleName("橡皮粗细");
  await expect(slider).toHaveValue("28");
  expect(await dragSize(-0.2)).toBe(1);
  const atInk = await surface.locator(":scope > svg").evaluate((element) => {
    const point = new DOMPoint(500, 100).matrixTransform((element as SVGSVGElement).getScreenCTM()!);
    return { x: point.x, y: point.y };
  });
  const gaps: number[] = [];
  for (const size of [1, 96]) {
    if (size === 96) expect(await dragSize(1.2)).toBe(96);
    await page.mouse.move(atInk.x, atInk.y);
    await page.mouse.down();
    const cursor = surface.locator("g[data-handwriting-eraser-cursor]");
    await expect(cursor).toBeVisible();
    await expect(cursor).toHaveAttribute("data-eraser-width", String(size));
    if (size === 96) await page.screenshot({ path: test.info().outputPath("eraser-size-preview.png") });
    await page.mouse.up();
    const erased = await getStrokes(page);
    expect(erased).toHaveLength(2);
    gaps.push(erased[1].points[0].x - erased[0].points.at(-1).x);
    await canvas.getByRole("button", { name: "撤销", exact: true }).click();
    expect(await getStrokes(page)).toEqual(original);
  }
  expect(gaps[0]).toBeCloseTo(6, 0);
  expect(gaps[1]).toBeCloseTo(101, 0);
  await canvas.getByRole("button", { name: "画笔", exact: true }).click();
  await expect(slider).toHaveAccessibleName("画笔粗细");
  await expect(slider).toHaveValue(String(penSize));
  await page.mouse.click(atInk.x, atInk.y + 60);
  expect((await getStrokes(page)).at(-1).width).toBe(penSize);
  const saved = await getStrokes(page);
  await page.evaluate(() => (window as any).roundTripCanvas());
  expect(await getStrokes(page)).toEqual(saved);
  await expect(page.locator(".ProseMirror")).toContainText("Preserved prose");
});

test.describe("touch canvas navigation", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("width slider follows a continuous real touch drag and restores node dragging", async ({ page }) => {
    await page.goto(url);
    const slider = page.locator('input[type="range"]');
    await expect(slider).toBeVisible();
    const box = (await slider.boundingBox())!;
    const cdp = await page.context().newCDPSession(page);
    const y = box.y + box.height / 2;
    const touch = (x: number) => ({ x, y, id: 1, radiusX: 1, radiusY: 1, force: 0.5 });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [touch(box.x + 12)] });
    for (let step = 1; step <= 12; step++) {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [touch(box.x + 12 + step * 5)] });
    }
    await expect.poll(() => slider.inputValue().then(Number)).toBeGreaterThan(30);
    const high = Number(await slider.inputValue());
    for (let step = 1; step <= 10; step++) {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [touch(box.x + 72 - step * 5)] });
    }
    await expect.poll(() => slider.inputValue().then(Number)).toBeLessThan(high - 20);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    expect(await page.locator("figure").evaluate((element) => (element as HTMLElement).draggable)).toBe(true);
    expect(await getStrokes(page)).toEqual([]);
    await page.screenshot({ path: test.info().outputPath("touch-width-slider.png") });
  });

  test("touch grabs extend the sheet horizontally and past both vertical edges without drawing", async ({ page }) => {
    await page.goto(url);
    const canvas = page.locator(".edgeever-handwriting-canvas");
    const surface = canvas.locator(".edgeever-handwriting-surface");
    const bounds = () => page.evaluate(() => (window as any).canvasEditor.getJSON().content[0].attrs);
    await canvas.getByRole("button", { name: "移动画布", exact: true }).tap();
    const box = (await surface.boundingBox())!;
    const cdp = await page.context().newCDPSession(page);
    const swipe = async (dx: number, dy: number) => {
      const points = (step: number) => [{
        x: box.x + box.width / 2 + dx * step / 8, y: box.y + box.height / 2 + dy * step / 8, id: 1,
      }];
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: points(0) });
      for (let i = 1; i <= 8; i++) {
        await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: points(i) });
      }
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    };
    const original = await bounds();
    await swipe(-100, 0);
    expect((await bounds()).width).toBeGreaterThan(original.width);
    expect(await surface.evaluate((el) => el.scrollLeft)).toBeCloseTo(100, 0);
    await swipe(135, 0);
    expect((await bounds()).originX).toBeLessThan(0);
    await swipe(0, 100);
    const top = await bounds();
    expect(top.originY).toBeLessThan(0);
    await swipe(0, -120);
    await expect.poll(() => surface.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThanOrEqual(1);
    await swipe(0, -90);
    expect((await bounds()).height).toBeGreaterThan(top.height);
    expect(await getStrokes(page)).toEqual([]);
    await canvas.getByRole("button", { name: "画笔", exact: true }).tap();
    await page.touchscreen.tap(box.x + 15, box.y + box.height - 35);
    const strokes = await getStrokes(page);
    expect(strokes).toHaveLength(1);
    expect(strokes[0].points[0].x).toBeLessThan(0);
    expect(strokes[0].points[0].y).toBeGreaterThan(512);
    await page.evaluate(() => (window as any).roundTripCanvas());
    expect(await getStrokes(page)).toEqual(strokes);
  });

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
