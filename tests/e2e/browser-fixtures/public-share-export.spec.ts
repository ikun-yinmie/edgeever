import { resolve } from "node:path";
import { createServer, type ViteDevServer } from "vite";
import { expect, test, type Page } from "@playwright/test";
import { FILE_ATTACHMENT_NODE_TYPE, markdownToDoc, PDF_ATTACHMENT_NODE_TYPE, type PublicMemoShare } from "../../../packages/shared/src/index";

let server: ViteDevServer;
let origin: string;
const markdown = "## Full shared content\n\nExport the complete note, not only the visible viewport.\n\n| Model | APF |\n| --- | --- |\n| Hisense | 6.28 |\n\n![Fixture image](/api/v1/resources/public-image/blob)\n\n[Linked note](edgeever://memo/linked-memo)\n\nFINAL-EXPORT-MARKER";
const attachments = [
  { type: PDF_ATTACHMENT_NODE_TYPE, id: "public-pdf", label: 'Visible PDF <report> & "safe".pdf', filename: "report.pdf" },
  { type: FILE_ATTACHMENT_NODE_TYPE, id: "public-file", label: 'Visible archive <bundle> & "safe".zip', filename: "bundle.zip" },
];
const share: PublicMemoShare = {
  title: "Shared export fixture", tags: ["export"], updatedAt: "2026-12-08T06:10:00.000Z", sharedByName: "Fixture",
  contentMarkdown: markdown,
  contentJson: { type: "doc", content: [
    ...markdownToDoc(markdown).content,
    ...attachments.map(({ type, id, label, filename }) => ({ type: "paragraph", content: [{ type, attrs: {
      url: `/api/v1/resources/${id}/blob`, label, filename, byteSize: 1024, displayMode: "compact",
    } }] })),
  ] },
  memoShareTokens: {},
};
const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="80"><rect width="240" height="80" fill="#16a06e"/><text x="12" y="45" font-size="20" fill="white">PUBLIC IMAGE</text></svg>';

test.beforeAll(async () => {
  test.setTimeout(120_000);
  const root = process.cwd();
  server = await createServer({
    configFile: resolve(root, "apps/web/vite.config.ts"),
    cacheDir: resolve(process.env.TMPDIR!, "public-share-export-vite-cache"),
    server: { host: "127.0.0.1", port: 0, hmr: false, open: false },
    plugins: [{ name: "public-share-export-fixture", configureServer(vite) {
      vite.middlewares.use(async (request, response, next) => {
        if (request.url?.split("?")[0] !== "/__share_fixture__") return next();
        const html = '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="/@fs/' + resolve(root, "tests/e2e/browser-fixtures/public-share-export.fixture.tsx") + '"></script></body></html>';
        response.setHeader("Content-Type", "text/html;charset=utf-8");
        response.end(await vite.transformIndexHtml(request.url!, html));
      });
    }}],
  });
  await server.listen();
  const address = server.httpServer!.address();
  if (!address || typeof address === "string") throw new Error("No fixture listener");
  origin = `http://127.0.0.1:${address.port}`;
});
test.afterAll(async () => { await server?.close(); });

async function ready(page: Page, options: { locked?: boolean; locale?: string; title?: string; extraContent?: PublicMemoShare["contentJson"]["content"] } = {}) {
  await page.context().route("**/api/**", async (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === "/api/v1/public/site") return route.fulfill({ json: { site: { name: "Fixture", description: null, iconUpdatedAt: null } } });
    if (pathname === "/api/public/shares/export-fixture") {
      if (options.locked) return route.fulfill({ status: 401, json: { error: { code: "share_password_required", message: "Password required" } } });
      const contentJson = options.extraContent ? { ...share.contentJson, content: [...share.contentJson.content, ...options.extraContent] } : share.contentJson;
      return route.fulfill({ json: { share: { ...share, contentJson, ...(options.title ? { title: options.title } : {}) } } });
    }
    if (pathname === "/api/public/shares/export-fixture/resources/public-image/blob") return route.fulfill({ contentType: "image/svg+xml", body: svg });
    throw new Error(`Unexpected fixture API request: ${route.request().method()} ${pathname}`);
  });
  await page.goto(`${origin}/__share_fixture__?locale=${options.locale || "en-US"}`);
  if (!options.locked) {
    await expect(page.locator(".ProseMirror")).toContainText("FINAL-EXPORT-MARKER");
    // The reader still uses the real attachment NodeViews; exports must not depend on them.
    for (const { label } of attachments) await expect(page.locator(".ProseMirror")).toContainText(label);
  }
}

async function expectPortableAttachments(page: Page, root: string) {
  for (const { id, label } of attachments) {
    const link = page.locator(root).getByRole("link", { name: label, exact: true });
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute("href", `${origin}/api/public/shares/export-fixture/resources/${id}/blob`);
  }
  await expect(page.locator(`${root} report, ${root} bundle`)).toHaveCount(0);
  await expect(page.locator(`${root} [data-type="edgeever-pdf-attachment"], ${root} [data-type="edgeever-file-attachment"]`)).toHaveCount(0);
}

// Observe the real offscreen PNG card at its browser rasterization boundary.
// This does not replace html-to-image, canvas, or the downloaded PNG bytes.
async function capturePngCard(page: Page) {
  await page.evaluate(() => {
    const originalDrawImage = CanvasRenderingContext2D.prototype.drawImage;
    CanvasRenderingContext2D.prototype.drawImage = new Proxy(originalDrawImage, { apply(target, context, args) {
      const image = args[0];
      const card = document.querySelector<HTMLElement>(".edgeever-image-card");
      if (card && image instanceof HTMLImageElement && image.src.startsWith("data:image/svg+xml")) {
        const box = card.getBoundingClientRect();
        const capture = { svg: image.src, width: box.width, height: box.height,
          labels: [...card.querySelectorAll("a")].filter(link => link.href.includes("/resources/public-pdf/") || link.href.includes("/resources/public-file/")).map(link => {
            const rect = link.getBoundingClientRect();
            const style = getComputedStyle(link);
            return { text: link.textContent || "", width: rect.width, height: rect.height, display: style.display, visibility: style.visibility };
          }),
        };
        (window as unknown as { pngAttachmentCard: typeof capture }).pngAttachmentCard = capture;
        CanvasRenderingContext2D.prototype.drawImage = originalDrawImage;
      }
      return Reflect.apply(target, context, args);
    } });
  });
}

test.setTimeout(120_000);
test.use({ actionTimeout: 10_000 });

for (const width of [390, 1280]) {
  for (const title of ["长中文标题".repeat(16), "UnbrokenTitle".repeat(12)]) {
    test(`long title and export button never overlap at ${width}px (${title.startsWith("长") ? "Chinese" : "unbroken"})`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await ready(page, { title });
      const measure = async () => page.locator("article header").evaluate(header => {
        const title = header.querySelector("h1")!;
        const button = header.querySelector('[data-public-share-export] button')!;
        const range = document.createRange(); range.selectNodeContents(title);
        const b = button.getBoundingClientRect();
        const overlap = [...range.getClientRects()].some(r => r.left < b.right && r.right > b.left && r.top < b.bottom && r.bottom > b.top);
        const feedback = header.querySelector('[role="alert"], [role="status"]');
        return { overlap, buttonRight: b.right, buttonLeft: b.left, viewport: innerWidth, feedbackTop: feedback?.getBoundingClientRect().top ?? 0, titleBottom: title.getBoundingClientRect().bottom };
      });
      const initial = await measure();
      expect(initial.overlap, "the title text does not paint beneath the export action").toBe(false);
      expect(initial.buttonRight).toBeLessThanOrEqual(width);
      expect(initial.buttonLeft).toBeGreaterThanOrEqual(0);
      await page.evaluate(() => { window.open = () => null; });
      await page.getByRole("button", { name: "Export note", exact: true }).click();
      await page.getByRole("menuitem", { name: "Export PDF", exact: true }).click();
      await expect(page.getByRole("alert")).toBeVisible();
      const after = await measure();
      expect(after.overlap, "long failure feedback cannot squeeze the export action over the title").toBe(false);
      expect(after.feedbackTop, "feedback is below the title row").toBeGreaterThanOrEqual(after.titleBottom);
    });
  }
}

test("public share exposes a four-option circular export control", async ({ page }) => {
  await ready(page);
  const trigger = page.getByRole("button", { name: "Export note", exact: true });
  await expect(trigger).toBeVisible();
  await expect(trigger).toHaveAttribute("aria-expanded", "false");
  await trigger.click();
  const menu = page.getByRole("menu", { name: "Export note", exact: true });
  await expect(menu.getByRole("menuitem")).toHaveCount(4);
  for (const format of ["HTML", "PDF", "PNG", "Markdown"]) {
    await expect(menu.getByRole("menuitem", { name: `Export ${format}`, exact: true })).toBeInViewport();
  }
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(trigger).toBeFocused();
});

for (const [format, extension] of [["Markdown", "md"], ["HTML", "html"], ["PNG", "png"]] as const) {
  test(`public reader exports complete ${format} using public resources`, async ({ page }, testInfo) => {
    await ready(page);
    if (extension === "png") await capturePngCard(page);
    await page.getByRole("button", { name: "Export note", exact: true }).click();
    const downloadPromise = page.waitForEvent("download");
    await page.getByRole("menuitem", { name: `Export ${format}`, exact: true }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe(`Shared export fixture.${extension}`);
    const path = testInfo.outputPath(`shared-note.${extension}`);
    await download.saveAs(path);
    const { readFile } = await import("node:fs/promises");
    const bytes = await readFile(path);
    if (extension === "png") {
      expect(bytes.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
      expect(bytes.readUInt32BE(20)).toBeGreaterThan(400);
      const capture = await page.evaluate(() => (window as unknown as { pngAttachmentCard: {
        svg: string; width: number; height: number;
        labels: Array<{ text: string; width: number; height: number; display: string; visibility: string }>;
      } }).pngAttachmentCard);
      expect(capture, "the actual PNG rasterizer consumed the attachment card").toBeTruthy();
      expect(capture.labels.map(label => label.text)).toEqual(attachments.map(attachment => attachment.label));
      for (const label of capture.labels) {
        expect(label.width).toBeGreaterThan(0);
        expect(label.height).toBeGreaterThan(0);
        expect(label.display).not.toBe("none");
        expect(label.visibility).toBe("visible");
      }
      const raster = await page.evaluate(async source => {
        const xml = await (await fetch(source)).text();
        const svg = new DOMParser().parseFromString(xml, "image/svg+xml");
        return { xml, text: svg.documentElement.textContent, injectedElements: svg.querySelectorAll("report, bundle").length };
      }, capture.svg);
      for (const { label } of attachments) expect(raster.text).toContain(label);
      expect(raster.injectedElements).toBe(0);
      const { writeFile } = await import("node:fs/promises");
      await writeFile(testInfo.outputPath("png-raster-input.svg"), raster.xml);
      await writeFile(testInfo.outputPath("png-attachment-labels.json"), JSON.stringify({ ...capture, svg: "png-raster-input.svg" }, null, 2));
    } else {
      const content = bytes.toString("utf8");
      expect(content).toContain("FINAL-EXPORT-MARKER");
      expect(content).not.toContain("/api/v1/resources/");
      if (extension === "md") {
        expect(content).toContain(`${origin}/api/public/shares/export-fixture/resources/public-image/blob`);
        for (const { id, label } of attachments) expect(content).toContain(`[${label}](${origin}/api/public/shares/export-fixture/resources/${id}/blob)`);
      }
      if (extension === "html") {
        expect(content).toContain("data:image/svg+xml");
        expect(content).toContain("Hisense");
        const exported = await page.context().newPage();
        try {
          await exported.setContent(content);
          await expectPortableAttachments(exported, ".edgeever-html-document");
          await exported.screenshot({ path: testInfo.outputPath("exported-attachments-html.png"), fullPage: true });
        } finally { await exported.close(); }
      }
    }
    await expect(page.getByRole("button", { name: "Export note", exact: true })).toBeEnabled();
  });
}

test("downloaded HTML keeps hostile attachment labels inert and unsafe attachment URLs unlinked", async ({ page }) => {
  const unsafeAttachments = [
    { type: PDF_ATTACHMENT_NODE_TYPE, url: "java\nscript:alert(1)", label: '<img src=x onerror="alert(1)"> Visible PDF' },
    { type: FILE_ATTACHMENT_NODE_TYPE, url: "data:text/html,<script>alert(1)</script>", label: '<script>alert(1)</script> Visible file & safe' },
  ];
  await ready(page, { extraContent: unsafeAttachments.map(({ type, url, label }) => ({ type: "paragraph", content: [
    { type, attrs: { url, label, byteSize: 1024, displayMode: "compact" } },
  ] })) });
  await page.getByRole("button", { name: "Export note", exact: true }).click();
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("menuitem", { name: "Export HTML", exact: true }).click();
  const stream = await (await downloadPromise).createReadStream();
  if (!stream) throw new Error("No HTML download stream");
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  const exported = await page.context().newPage();
  try {
    await exported.setContent(Buffer.concat(chunks).toString("utf8"));
    await expectPortableAttachments(exported, ".edgeever-html-document");
    for (const { label } of unsafeAttachments) {
      const text = exported.locator(".edgeever-html-document").getByText(label, { exact: true });
      await expect(text).toBeVisible();
      expect(await text.evaluate(element => element.closest("a") !== null)).toBe(false);
    }
    await expect(exported.locator(".edgeever-html-document img")).toHaveCount(1);
    await expect(exported.locator(".edgeever-html-document script, .edgeever-html-document [onerror], .edgeever-html-document a[href^='javascript:'], .edgeever-html-document a[href^='data:']")).toHaveCount(0);
  } finally { await exported.close(); }
});

test("PDF action opens the actual print preview with the complete public note", async ({ page }, testInfo) => {
  await ready(page);
  await page.getByRole("button", { name: "Export note", exact: true }).click();
  const popupPromise = page.waitForEvent("popup");
  await page.getByRole("menuitem", { name: "Export PDF", exact: true }).click();
  const popup = await popupPromise;
  await expect(popup.locator("#print-status")).toHaveText("Print preview is ready", { timeout: 60_000 });
  await expect(popup.locator("#print-preview")).toContainText("FINAL-EXPORT-MARKER");
  await expectPortableAttachments(popup, "#print-preview");
  await expect(popup.locator("#print-action")).toBeEnabled();
  await expect.poll(() => popup.locator('#print-preview img').evaluateAll(images => images.length > 0 && images.every(image => (image as HTMLImageElement).complete && (image as HTMLImageElement).naturalWidth > 0))).toBe(true);
  const pdf = await popup.pdf({ path: testInfo.outputPath("shared-note.pdf"), preferCSSPageSize: true, printBackground: true });
  expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
  await popup.close();
});

test("390px touch menu is circular, unclipped, and downloads Markdown", async ({ browser }, testInfo) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  try {
    await ready(page, { locale: "zh-CN" });
    const trigger = page.getByRole("button", { name: "导出笔记", exact: true });
    await trigger.tap();
    const menu = page.getByRole("menu", { name: "导出笔记", exact: true });
    await expect(menu).toBeInViewport();
    const geometry = await menu.evaluate(element => {
      const rect = element.getBoundingClientRect();
      const items = [...element.querySelectorAll('[role="menuitem"]')].map(item => {
        const box = item.getBoundingClientRect();
        const x = box.left + box.width / 2, y = box.top + box.height / 2;
        return { x, y, hit: document.elementFromPoint(x, y)?.closest('[role="menuitem"]') === item };
      });
      return { left: rect.left, right: rect.right, width: rect.width, height: rect.height, items, viewport: innerWidth };
    });
    expect(geometry.left).toBeGreaterThanOrEqual(0);
    expect(geometry.right).toBeLessThanOrEqual(geometry.viewport);
    expect(geometry.width).toBeCloseTo(geometry.height, 0);
    expect(geometry.items.every(item => item.hit)).toBe(true);
    expect(geometry.items[0]!.y).toBeLessThan(geometry.items[1]!.y);
    expect(geometry.items[1]!.x).toBeGreaterThan(geometry.items[2]!.x);
    expect(geometry.items[2]!.y).toBeGreaterThan(geometry.items[3]!.y);
    await page.screenshot({ path: testInfo.outputPath("export-circle-390.png") });
    const downloadPromise = page.waitForEvent("download");
    await menu.getByRole("menuitem", { name: "导出 Markdown", exact: true }).tap();
    expect((await downloadPromise).suggestedFilename()).toMatch(/\.md$/);
    await expect(menu).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  } finally { await context.close(); }
});

test("keyboard selection and outside dismissal keep native menu behavior", async ({ page }) => {
  await ready(page);
  const trigger = page.getByRole("button", { name: "Export note", exact: true });
  await trigger.focus();
  await page.keyboard.press("Enter");
  const menu = page.getByRole("menu", { name: "Export note", exact: true });
  await expect(menu).toBeVisible();
  const downloadPromise = page.waitForEvent("download");
  await page.keyboard.press("End");
  await expect(menu.getByRole("menuitem", { name: "Export Markdown", exact: true })).toBeFocused();
  await page.keyboard.press("Enter");
  expect((await downloadPromise).suggestedFilename()).toMatch(/\.md$/);
  await trigger.click();
  await page.locator("h1").click();
  await expect(menu).toHaveCount(0);
});

test("password-gated notes never expose an export control", async ({ page }) => {
  await ready(page, { locked: true });
  await expect(page.locator('input[type="password"]')).toBeVisible();
  await expect(page.locator(".ProseMirror")).toHaveCount(0);
  await expect(page.locator('[data-public-share-export]')).toHaveCount(0);
});

test("a blocked PDF popup gives an actionable error and allows retry", async ({ page }) => {
  await ready(page);
  await page.evaluate(() => { window.open = () => null; });
  const trigger = page.getByRole("button", { name: "Export note", exact: true });
  await trigger.click();
  await page.getByRole("menuitem", { name: "Export PDF", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Allow pop-ups");
  await expect(trigger).toBeEnabled();
});

test("HTML export is single-flight and warns when images cannot be embedded", async ({ page }) => {
  await ready(page);
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  let requests = 0;
  await page.context().route("**/api/public/shares/export-fixture/resources/public-image/blob", async route => {
    requests += 1;
    await held;
    await route.fulfill({ status: 404, body: "No fixture image" });
  });
  const trigger = page.getByRole("button", { name: "Export note", exact: true });
  await trigger.click();
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("menuitem", { name: "Export HTML", exact: true }).click();
  await expect(trigger).toBeDisabled();
  await expect(trigger).toHaveAttribute("aria-busy", "true");
  await expect.poll(() => requests).toBe(1);
  await page.keyboard.press("Enter");
  expect(requests).toBe(1);
  release();
  await downloadPromise;
  await expect(trigger).toBeEnabled();
  await expect(page.getByRole("status")).toContainText("none of the 1 images could be embedded");
});
