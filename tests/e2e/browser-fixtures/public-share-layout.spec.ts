import { createServer, type Server } from "node:http";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { build } from "esbuild";
import postcss from "postcss";
import tailwindcss from "tailwindcss";
import { expect, test, type Page } from "@playwright/test";
import type { PublicMemoShare, TiptapNode } from "@edgeever/shared";
import webTailwind from "../../../apps/web/tailwind.config";

let server: Server;
let url: string;
const text = (value: string) => ({ type: "text" as const, text: value });
const paragraph = (value: string): TiptapNode => ({ type: "paragraph", content: [text(value)] });
const columns = ["参数", "小米 85", "TCL 85", "创维 85", "海信 85 E8N"];
const share: PublicMemoShare = {
  title: "四机型五列对比", theme: null, tags: ["布局回归"],
  updatedAt: "2026-12-01T08:00:00.000Z", sharedByName: "布局夹具", memoShareTokens: {},
  contentMarkdown: "",
  contentJson: {
    type: "doc", content: [
      { type: "heading", attrs: { level: 2 }, content: [text("宽表格")] },
      {
        type: "table", content: [
          { type: "tableRow", content: columns.map(value => ({ type: "tableHeader", attrs: { colwidth: [240] }, content: [paragraph(value)] })) },
          ...["峰值亮度", "控光分区", "处理器"].map((value, index) => ({
            type: "tableRow", content: [value, "完整小米参数", "完整 TCL 参数", "完整创维参数", `海信末列完整参数 ${index + 1}`].map(value => ({
              type: "tableCell", attrs: { colwidth: [240] }, content: [paragraph(value)],
            })),
          })),
        ],
      },
      { type: "heading", attrs: { level: 2 }, content: [text("长代码与大图")] },
      {
        type: "codeBlock", attrs: { language: "plaintext", meta: { v: 1, title: "长行末尾不可丢失", width: "wide", collapsed: false, lineNumbers: true, wrap: false } },
        content: [text(`const payload = "${"wide-code-".repeat(80)}CODE_END_SENTINEL";`)],
      },
      { type: "image", attrs: { src: "/fixture-image.svg", alt: "Large shared image", width: 100 } },
      ...Array.from({ length: 35 }, (_, index) => paragraph(`长文段落 ${index + 1}：分享笔记的正文应能滚动阅读，不能因固定页面高度丢失底部。`)),
      paragraph("PUBLIC_SHARE_DOCUMENT_END"),
    ],
  },
};

// Use the actual public page, read-only TipTap renderer and global CSS. Only
// public GET responses are fixtures; no account, API server, or database exists.
test.beforeAll(async () => {
  test.setTimeout(120_000);
  const root = process.cwd();
  const result = await build({
    entryPoints: { fixture: resolve(root, "tests/e2e/browser-fixtures/public-share-layout.fixture.tsx") },
    bundle: true, write: false, splitting: true, format: "esm", platform: "browser", jsx: "automatic",
    outdir: resolve(root, "public-share-layout-in-memory"), chunkNames: "chunks/[name]-[hash]",
    define: {
      "process.env.NODE_ENV": '"development"',
      "import.meta.env": JSON.stringify({ DEV: false, PROD: true, BASE_URL: "/", MODE: "test" }),
      "__EDGEEVER_DEVELOPMENT_PROFILE__": '""',
    },
    loader: { ".woff": "dataurl", ".woff2": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" },
    plugins: [{ name: "vite-asset-compatibility", setup(plugin) {
      plugin.onResolve({ filter: /\?url$/ }, args => ({ path: args.path, namespace: "unused-worker-url" }));
      plugin.onLoad({ filter: /.*/, namespace: "unused-worker-url" }, () => ({ contents: 'export default "/unused-pdf-worker.mjs"', loader: "js" }));
      plugin.onResolve({ filter: /\?inline$/ }, async args => {
        const result = await plugin.resolve(args.path.slice(0, -7), { resolveDir: args.resolveDir, kind: "import-statement" });
        return { path: result.path, namespace: "inline-style" };
      });
      plugin.onLoad({ filter: /.*/, namespace: "inline-style" }, async args => ({
        contents: `export default ${JSON.stringify(await readFile(args.path, "utf8"))}`, loader: "js",
      }));
      plugin.onResolve({ filter: /^virtual:note-html-interactions$/ }, args => ({ path: args.path, namespace: "html-interactions" }));
      plugin.onLoad({ filter: /.*/, namespace: "html-interactions" }, async () => {
        const built = await build({
          entryPoints: [resolve(root, "apps/web/src/lib/note-html-interactions.tsx")],
          bundle: true, write: false, outdir: "share-layout-export-assets", format: "iife", platform: "browser",
          target: "es2022", jsx: "automatic", minify: true,
          define: { "process.env.NODE_ENV": '"production"' },
          alias: { "@": resolve(root, "apps/web/src") },
        });
        return { contents: `export const script = ${JSON.stringify(built.outputFiles.find(file => file.path.endsWith(".js"))!.text)}; export const styles = ${JSON.stringify(built.outputFiles.find(file => file.path.endsWith(".css"))!.text)};`, loader: "js" };
      });
    } }],
    tsconfig: resolve(root, "apps/web/tsconfig.json"),
  });
  const assets = new Map<string, { body: string; type: string }>();
  for (const file of result.outputFiles) {
    const name = file.path.slice(resolve(root, "public-share-layout-in-memory").length);
    const css = name.endsWith(".css");
    const body = css ? (await postcss([tailwindcss({
      ...webTailwind, content: [resolve(root, "apps/web/src/**/*.{ts,tsx}")],
    })]).process(file.text, { from: undefined })).css : file.text;
    assets.set(name, { body, type: css ? "text/css" : "text/javascript" });
  }
  server = createServer((request, response) => {
    response.setHeader("Cache-Control", "no-store");
    if (request.method !== "GET") return void response.writeHead(405).end();
    if (request.url === "/favicon.ico") return void response.writeHead(204).end();
    if (request.url?.split("?")[0] === "/fixture-image.svg") {
      response.setHeader("Content-Type", "image/svg+xml");
      return void response.end('<svg xmlns="http://www.w3.org/2000/svg" width="2400" height="1200" viewBox="0 0 2400 1200"><rect width="2400" height="1200" fill="#d1fae5"/><rect x="2200" width="200" height="1200" fill="#065f46"/><text x="80" y="600" font-size="120">Large shared image — right edge</text></svg>');
    }
    const asset = assets.get(request.url ?? "");
    if (asset) { response.setHeader("Content-Type", `${asset.type}; charset=utf-8`); return void response.end(asset.body); }
    if (request.url !== "/") return void response.writeHead(404).end("Unknown fixture route");
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    response.end('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/fixture.css"><div id="root"></div><script type="module" src="/fixture.js"></script></html>');
  });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Share fixture did not bind");
  url = `http://127.0.0.1:${address.port}`;
});

test.afterAll(async () => {
  if (server) await new Promise<void>((done, reject) => server.close(error => error ? reject(error) : done()));
});

const ready = async (page: Page, fixedColumns = true, longDescriptions = false, extraContent: TiptapNode[] = [], prependContent: TiptapNode[] = []) => {
  const errors: string[] = [];
  const unexpected: string[] = [];
  const reads: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
  await page.context().route("**/*", route => {
    const request = route.request();
    const target = new URL(request.url());
    if (request.method() !== "GET" || target.origin !== url) {
      unexpected.push(`${request.method()} ${target.pathname}`);
      return route.abort("blockedbyclient");
    }
    if (target.pathname === "/api/public/shares/layout-fixture") {
      reads.push(target.pathname);
      const fixtureShare = structuredClone(share);
      fixtureShare.contentJson.content.unshift(...structuredClone(prependContent));
      fixtureShare.contentJson.content.push(...structuredClone(extraContent));
      if (!fixedColumns) {
        const table = fixtureShare.contentJson.content.find(node => node.type === "table")!;
        for (const row of table.content ?? []) {
          if (!("content" in row)) continue;
          for (const cell of row.content ?? []) {
            if ("content" in cell) {
              cell.attrs = { ...cell.attrs, colwidth: null };
              if (longDescriptions && cell.type === "tableCell") {
                const label = cell.content?.[0];
                if (label && "content" in label) label.content?.push(text("，亮度和分区参数应在单元格内自然换行，不应把普通对比表撑到正文之外。".repeat(3)));
              }
            }
          }
        }
      }
      return route.fulfill({ json: { share: fixtureShare } });
    }
    if (target.pathname === "/api/v1/public/site") {
      reads.push(target.pathname);
      return route.fulfill({ json: { site: { name: "布局夹具", description: null, iconUpdatedAt: null } } });
    }
    if (target.pathname === "/fixture-image-link") {
      reads.push(target.pathname);
      return route.fulfill({ contentType: "text/html", body: "<!doctype html><p>Linked image destination</p>" });
    }
    if (target.pathname.startsWith("/api/")) {
      unexpected.push(`${request.method()} ${target.pathname}`);
      return route.abort("blockedbyclient");
    }
    return route.continue();
  });
  await page.goto(url);
  await expect.poll(async () => {
    if (errors.length) throw new Error(`Share fixture startup failed: ${errors.join("; ")}`);
    return page.locator('.edgeever-public-share .ProseMirror[contenteditable="false"]').count();
  }).toBe(1);
  await expect(page.locator(".tableWrapper")).toHaveCount(1);
  await expect(page.locator(".tableWrapper tr:last-child td:last-child")).toContainText("海信末列完整参数 3");
  await expect.poll(() => page.getByAltText("Large shared image").evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth === 2400)).toBe(true);
  return { errors, unexpected, reads };
};

const layout = async (page: Page) => page.evaluate(() => {
  const editor = document.querySelector<HTMLElement>(".edgeever-public-share .ProseMirror")!;
  const wrapper = editor.querySelector<HTMLElement>(".tableWrapper")!;
  const article = editor.closest("article")!;
  const lastCell = wrapper.querySelector<HTMLElement>("tr:last-child td:last-child")!;
  const image = editor.querySelector<HTMLImageElement>("img")!;
  const code = editor.querySelector<HTMLElement>(".edgeever-code-block")!;
  const rect = (element: Element) => { const r = element.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width }; };
  return {
    viewport: innerWidth, documentWidth: document.documentElement.scrollWidth,
    article: { ...rect(article), clientWidth: article.clientWidth, scrollWidth: article.scrollWidth, overflowX: getComputedStyle(article).overflowX },
    editor: rect(editor), wrapper: { ...rect(wrapper), clientWidth: wrapper.clientWidth, scrollWidth: wrapper.scrollWidth, scrollLeft: wrapper.scrollLeft, overflowX: getComputedStyle(wrapper).overflowX },
    lastCell: rect(lastCell), image: rect(image), code: rect(code),
  };
});

const expectWithinArticle = (report: Awaited<ReturnType<typeof layout>>) => {
  expect(report.documentWidth, "the share must not overflow the viewport").toBeLessThanOrEqual(report.viewport + 1);
  expect(report.wrapper.left, "table scroll viewport starts inside the article").toBeGreaterThanOrEqual(report.article.left);
  expect(report.wrapper.right, "table scroll viewport must not be clipped by the article").toBeLessThanOrEqual(report.article.right);
  expect(report.article.scrollWidth, "content must not create hidden horizontal overflow on the article").toBeLessThanOrEqual(report.article.clientWidth + 1);
};

const capture = async (page: Page, name: string, report: unknown) => {
  await test.info().attach(name, { body: JSON.stringify(report, null, 2), contentType: "application/json" });
  await page.screenshot({ path: test.info().outputPath(`${name}.png`) });
};

const expectClean = (audit: Awaited<ReturnType<typeof ready>>) => {
  expect(audit.errors, "real public page has no browser errors").toEqual([]);
  expect(audit.unexpected, "no account, write, or external request escapes the fixture").toEqual([]);
  expect(audit.reads).toContain("/api/public/shares/layout-fixture");
  expect(audit.reads).toContain("/api/v1/public/site");
};

test("native double click opens the shared image preview", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const audit = await ready(page);
  const image = page.getByAltText("Large shared image");
  await image.scrollIntoViewIfNeeded();
  await image.dblclick();
  await expect(page.locator(".edgeever-image-viewer")).toBeVisible();
  await expect(page.locator(".yarl__slide_current img")).toHaveAttribute("src", "/fixture-image.svg");
  expectClean(audit);
});

const openImageFromNativeDoubleClick = async (page: Page, image: import("@playwright/test").Locator, expectedSrc: string) => {
  await expect.poll(() => image.evaluate((element: HTMLImageElement) => element.complete && element.naturalWidth > 0)).toBe(true);
  await image.scrollIntoViewIfNeeded();
  await image.evaluate(element => {
    element.addEventListener("dblclick", event => {
      document.documentElement.dataset.sharedImageDoubleClickTrusted = String(event.isTrusted);
    }, { once: true });
  });
  const box = await image.boundingBox();
  expect(box).toBeTruthy();
  await image.dblclick({ position: { x: box!.width - 10, y: box!.height - 10 } });
  await expect(page.locator("html")).toHaveAttribute("data-shared-image-double-click-trusted", "true");
  await expect(page.locator(".edgeever-image-viewer")).toBeVisible();
  await expect(page.locator(".yarl__slide_current img")).toHaveAttribute("src", expectedSrc);
};

test("native double click opens the final shared image preview", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const audit = await ready(page, true, false, [
    { type: "image", attrs: { src: "/fixture-image.svg?final", alt: "Final shared image" } },
  ]);
  await openImageFromNativeDoubleClick(page, page.getByAltText("Final shared image"), "/fixture-image.svg?final");
  await page.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(page.locator(".edgeever-image-viewer")).toHaveCount(0);
  expectClean(audit);
});

for (const index of [1, 2, 3]) {
  test(`native double click opens shared gallery image ${index}`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const audit = await ready(page, true, false, [
      { type: "edgeeverImageGallery", attrs: { layout: "3" }, content: [1, 2, 3].map(imageIndex => ({
        type: "image", attrs: { src: `/fixture-image.svg?gallery-${imageIndex}`, alt: `Gallery image ${imageIndex}` },
      })) },
    ]);
    await openImageFromNativeDoubleClick(
      page,
      page.getByAltText(`Gallery image ${index}`, { exact: true }),
      `/fixture-image.svg?gallery-${index}`,
    );
    await page.getByRole("button", { name: "关闭", exact: true }).click();
    await expect(page.locator(".edgeever-image-viewer")).toHaveCount(0);
    expectClean(audit);
  });
}

test("ordinary five-column comparison shows the complete final column on desktop without horizontal scrolling", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const audit = await ready(page, false);
  const report = await layout(page);
  await capture(page, "natural-five-columns-desktop", report);
  expectWithinArticle(report);
  expect(report.lastCell.right, "the natural five-column Hisense column fits in the initial desktop view").toBeLessThanOrEqual(report.wrapper.right + 1);
  expect(report.wrapper.scrollWidth, "ordinary five-column tables use the desktop reading width").toBeLessThanOrEqual(report.wrapper.clientWidth + 1);
  expectClean(audit);
});

test("ordinary desktop comparison wraps long cell descriptions instead of hiding its last column", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const audit = await ready(page, false, true);
  const report = await layout(page);
  await capture(page, "natural-five-columns-long-descriptions", report);
  expectWithinArticle(report);
  expect(report.lastCell.right, "natural long descriptions wrap before the final column leaves the reading viewport").toBeLessThanOrEqual(report.wrapper.right + 1);
  expect(report.wrapper.scrollWidth).toBeLessThanOrEqual(report.wrapper.clientWidth + 1);
  expectClean(audit);
});

for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
  test(`wide table has a contained scrollbar and reachable final column at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const audit = await ready(page);
    const before = await layout(page);
    await capture(page, `table-${viewport.width}-initial`, before);
    expectWithinArticle(before);
    expect(before.wrapper.scrollWidth).toBeGreaterThan(before.wrapper.clientWidth);
    await page.locator(".tableWrapper").evaluate(element => { element.scrollLeft = element.scrollWidth; });
    const after = await layout(page);
    expect(after.wrapper.scrollLeft, "the table itself, not a clipped ancestor, scrolls").toBeGreaterThan(0);
    expect(after.lastCell.right, "the complete Hisense column is reachable").toBeLessThanOrEqual(after.wrapper.right + 1);
    expect(after.lastCell.left).toBeGreaterThanOrEqual(after.wrapper.left - 1);
    await capture(page, `table-${viewport.width}-final-column`, after);
    expectClean(audit);
  });

  test(`long code, large media, and the document bottom remain reachable at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const audit = await ready(page);
    const initial = await layout(page);
    expectWithinArticle(initial);
    expect(initial.code.left, "wide code does not disappear beyond the left article edge").toBeGreaterThanOrEqual(initial.article.left);
    expect(initial.code.right, "wide code remains inside the article").toBeLessThanOrEqual(initial.article.right);
    expect(initial.image.left).toBeGreaterThanOrEqual(initial.article.left);
    expect(initial.image.right).toBeLessThanOrEqual(initial.article.right);
    const source = page.locator(".edgeever-code-source");
    await source.scrollIntoViewIfNeeded();
    await expect(source).toContainText("CODE_END_SENTINEL");
    const codeBefore = await source.evaluate(element => ({ client: element.clientWidth, scroll: element.scrollWidth }));
    expect(codeBefore.scroll, "the long line has actual local horizontal overflow").toBeGreaterThan(codeBefore.client);
    await source.evaluate(element => { element.scrollLeft = element.scrollWidth; });
    expect(await source.evaluate(element => element.scrollLeft)).toBeGreaterThan(0);
    const codeEnd = await source.evaluate(element => {
      const nodes = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      let match: Text | null = null;
      while (nodes.nextNode()) if (nodes.currentNode.textContent?.includes("CODE_END_SENTINEL")) match = nodes.currentNode as Text;
      if (!match) throw new Error("Missing final code token");
      const start = match.textContent!.indexOf("CODE_END_SENTINEL");
      const range = document.createRange(); range.setStart(match, start); range.setEnd(match, start + "CODE_END_SENTINEL".length);
      const token = range.getBoundingClientRect(); const host = element.getBoundingClientRect();
      return { tokenLeft: token.left, tokenRight: token.right, hostLeft: host.left, hostRight: host.right };
    });
    expect(codeEnd.tokenLeft).toBeGreaterThanOrEqual(codeEnd.hostLeft);
    expect(codeEnd.tokenRight).toBeLessThanOrEqual(codeEnd.hostRight);
    await capture(page, `code-${viewport.width}-end`, codeEnd);

    const image = page.getByAltText("Large shared image");
    await image.scrollIntoViewIfNeeded();
    await expect(image).toBeInViewport({ ratio: 1 });
    const imageSize = await image.evaluate((element: HTMLImageElement) => ({ width: element.clientWidth, height: element.clientHeight, naturalWidth: element.naturalWidth, naturalHeight: element.naturalHeight }));
    expect(imageSize.width).toBeGreaterThan(0);
    expect(imageSize.height).toBeGreaterThan(0);
    expect(Math.abs(imageSize.width / imageSize.height - imageSize.naturalWidth / imageSize.naturalHeight)).toBeLessThan(0.03);
    await capture(page, `image-${viewport.width}`, imageSize);

    const end = page.getByText("PUBLIC_SHARE_DOCUMENT_END", { exact: true });
    await end.scrollIntoViewIfNeeded();
    await expect(end).toBeInViewport({ ratio: 1 });
    const endPosition = await end.evaluate(element => {
      const article = element.closest("article")!; const rect = element.getBoundingClientRect(); const card = article.getBoundingClientRect();
      return { top: rect.top, bottom: rect.bottom, articleTop: card.top, articleBottom: card.bottom, articleScrollTop: article.scrollTop, windowScrollY: scrollY, innerHeight };
    });
    if (viewport.width >= 1024) {
      expect(endPosition.articleScrollTop).toBeGreaterThan(0);
      expect(endPosition.bottom).toBeLessThanOrEqual(endPosition.articleBottom);
    } else {
      expect(endPosition.windowScrollY).toBeGreaterThan(0);
      expect(endPosition.bottom).toBeLessThanOrEqual(endPosition.innerHeight);
    }
    expectWithinArticle(await layout(page));
    await capture(page, `document-${viewport.width}-bottom`, endPosition);
    expectClean(audit);
  });
}

test("390px trusted touch swipes reveal the complete last table column without moving the document sideways", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  try {
    const audit = await ready(page);
    const wrapper = page.locator(".tableWrapper");
    await wrapper.scrollIntoViewIfNeeded();
    await wrapper.evaluate(element => {
      element.addEventListener("touchmove", event => {
        if (event.isTrusted) document.documentElement.dataset.trustedTableTouch = "true";
      }, { passive: true });
    });
    const session = await context.newCDPSession(page);
    try {
      for (let swipe = 0; swipe < 8; swipe++) {
        const remaining = await wrapper.evaluate(element => element.scrollWidth - element.clientWidth - element.scrollLeft);
        if (remaining <= 1) break;
        const box = (await wrapper.boundingBox())!;
        const y = box.y + Math.min(box.height / 2, 80);
        const fromX = box.x + box.width - 20; const toX = box.x + 20;
        expect(await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest(".tableWrapper"), { x: fromX, y })).toBe(true);
        const before = await wrapper.evaluate(element => element.scrollLeft);
        await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: fromX, y }] });
        try {
          for (let step = 1; step <= 10; step++) {
            await session.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: fromX + (toX - fromX) * step / 10, y }] });
            await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => done())));
          }
        } finally {
          await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        }
        await expect.poll(() => wrapper.evaluate(element => element.scrollLeft)).toBeGreaterThan(before);
      }
      await expect(page.locator("html")).toHaveAttribute("data-trusted-table-touch", "true");
      const report = await layout(page);
      expect(report.wrapper.scrollLeft).toBeGreaterThan(0);
      expect(report.lastCell.right).toBeLessThanOrEqual(report.wrapper.right + 1);
      expect(report.lastCell.left).toBeGreaterThanOrEqual(report.wrapper.left - 1);
      expect(await page.evaluate(() => scrollX)).toBe(0);
      expectWithinArticle(report);
      await capture(page, "touch-390-final-column", report);
      expectClean(audit);
    } finally {
      await session.detach();
    }
  } finally {
    await context.close();
  }
});
