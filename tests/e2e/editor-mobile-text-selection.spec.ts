import { randomUUID } from "node:crypto";
import type { Editor } from "@tiptap/core";
import type { MemoDetail, TiptapDoc } from "@edgeever/shared";
import {
  devices,
  expect as baseExpect,
  test,
  type APIRequestContext,
  type Locator,
  type Page,
} from "@playwright/test";
import { E2E_STORAGE_STATE_PATH } from "./global-setup";

// Full-app/API regressions, not the isolated editor fixture. A trusted CDP hold
// proves that touch reaches the body without opening our desktop menu. The
// separate synthetic contextmenu checks cancellation/selection at the DOM event
// boundary only: neither assertion proves OS selection handles, an OS copy menu,
// or the system clipboard on a real Android/iOS device.
test.describe.configure({ timeout: 150_000 });
const expect = baseExpect.configure({ timeout: 30_000 });

const documentContent: TiptapDoc = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      attrs: { lineHeight: "2", lineSpacing: 4 },
      content: [
        { type: "text", text: "Selectable Alpha " },
        {
          type: "text",
          text: "bravo",
          marks: [
            { type: "bold" },
            { type: "textStyle", attrs: { color: "#c026d3" } },
          ],
        },
        { type: "text", text: " Charlie text for copying." },
      ],
    },
    {
      type: "paragraph",
      content: [
        { type: "text", text: "Second paragraph stays unchanged.", marks: [{ type: "italic" }] },
        { type: "hardBreak" },
        { type: "text", text: "The line break must also survive selection." },
      ],
    },
  ],
};

type TouchObservation = {
  type: string;
  trusted: boolean;
  pointerType: string;
  timestamp: number;
};

const readMemo = async (api: APIRequestContext, memoId: string) => {
  const response = await api.get(`/api/v1/memos/${memoId}`, { maxRedirects: 0 });
  expect(response.status(), `read test memo ${memoId}`).toBe(200);
  return (await response.json() as { memo: MemoDetail }).memo;
};

const persistedDocument = (memo: MemoDetail) => ({
  title: memo.title,
  contentJson: memo.contentJson,
  contentMarkdown: memo.contentMarkdown,
  contentText: memo.contentText,
  contentHash: memo.contentHash,
  revision: memo.revision,
  tags: memo.tags,
});

const editorSnapshot = (editor: Locator) => editor.evaluate((element) => {
  const instance = (element as HTMLElement & { editor?: Editor }).editor;
  if (!instance || instance.isDestroyed) throw new Error("The real TipTap editor is not ready");
  return { doc: instance.getJSON(), html: element.innerHTML };
});

const holdBodyText = async (page: Page, editor: Locator, target: Locator) => {
  await target.scrollIntoViewIfNeeded();
  await expect(target).toBeInViewport({ ratio: 1 });
  const point = await target.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const rect = [...range.getClientRects()].find((box) => box.width > 0 && box.height > 0);
    if (!rect) throw new Error("No visible text rectangle for the long press");
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    const hit = document.elementFromPoint(x, y);
    return { x, y, hitsText: Boolean(hit && (hit === element || element.contains(hit))) };
  });
  expect(point.hitsText, "the held coordinate must hit body text, not an overlay").toBe(true);

  const probe = await editor.evaluateHandle((element) => {
    const state = { events: [] as TouchObservation[], menuOpened: false };
    const eventTypes = ["pointerdown", "pointerup", "pointercancel", "touchstart", "touchend", "contextmenu"];
    const record = (event: Event) => {
      if (!(event.target instanceof Node) || !element.contains(event.target)) return;
      state.events.push({
        type: event.type,
        trusted: event.isTrusted,
        pointerType: event instanceof PointerEvent ? event.pointerType : "",
        timestamp: event.timeStamp,
      });
    };
    // Record transient opens too, so a menu dismissed by touchEnd cannot turn
    // the negative assertion into a false pass.
    const observer = new MutationObserver(() => {
      if (document.querySelector('[role="menu"][data-state="open"]')) state.menuOpened = true;
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["data-state"],
    });
    for (const type of eventTypes) document.addEventListener(type, record, true);
    return {
      state,
      dispose() {
        observer.disconnect();
        for (const type of eventTypes) document.removeEventListener(type, record, true);
      },
    };
  });

  try {
    const cdp = await page.context().newCDPSession(page);
    try {
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [{ x: point.x, y: point.y, id: 1, radiusX: 2, radiusY: 2, force: 1 }],
      });
      // Deliberately hold past Radix's 700 ms timer. This delay is the gesture,
      // not a substitute for waiting for application readiness.
      await page.waitForTimeout(950);
      await expect(page.getByRole("menu"), "no custom menu while the finger is still down")
        .toHaveCount(0, { timeout: 1_000 });
    } finally {
      try {
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      } finally {
        await cdp.detach();
      }
    }

    const observed = await probe.evaluate((value) => value.state);
    expect(observed.events.some((event) => event.type === "pointerdown" && event.trusted && event.pointerType === "touch"),
      "a trusted touch pointerdown must reach the actual editor").toBe(true);
    const start = observed.events.find((event) => event.type === "touchstart" && event.trusted);
    const end = observed.events.find((event) => event.type === "touchend" && event.trusted);
    expect(start, "the editor must receive touchStart").toBeDefined();
    expect(end, "the editor must receive touchEnd").toBeDefined();
    expect(end!.timestamp - start!.timestamp, "the actual touch sequence must outlast 700 ms").toBeGreaterThan(700);
    expect(observed.menuOpened, "the app must never transiently open its custom menu during the hold").toBe(false);
    await expect(page.getByRole("menu")).toHaveCount(0);
  } finally {
    try {
      await test.info().attach("trusted-body-long-press", {
        body: JSON.stringify(await probe.evaluate((value) => value.state), null, 2),
        contentType: "application/json",
      });
    } finally {
      await probe.evaluate((value) => value.dispose());
      await probe.dispose();
    }
  }
};

const checkContextMenuEventBoundary = async (page: Page, target: Locator) => {
  const result = await target.evaluate((element) => {
    // Set a deterministic DOM range only for the event-boundary assertion.
    // Do not mistake this scripted range for native long-press selection.
    const range = document.createRange();
    range.selectNodeContents(element);
    const selection = window.getSelection();
    if (!selection) throw new Error("DOM selection is unavailable");
    selection.removeAllRanges();
    selection.addRange(range);
    const selectionBefore = selection.toString();
    const rect = range.getBoundingClientRect();
    const event = new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      button: 2,
      clientX: rect.left + rect.width / 2,
      clientY: rect.top + rect.height / 2,
    });
    const allowed = element.dispatchEvent(event);
    return {
      allowed,
      defaultPrevented: event.defaultPrevented,
      trusted: event.isTrusted,
      cancelable: event.cancelable,
      selectionBefore,
      selectionAfter: selection.toString(),
    };
  });
  expect(result, "the browser contextmenu event must remain uncancelled and keep the selected text").toEqual({
    allowed: true,
    defaultPrevented: false,
    trusted: false,
    cancelable: true,
    selectionBefore: "bravo",
    selectionAfter: "bravo",
  });
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe("bravo");
};

for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 844 }]) {
  const wideTouch = viewport.width >= 1024;
  test.describe(`mobile body selection: ${wideTouch ? "wide touch viewport" : "narrow phone"} (${viewport.width}px)`, () => {
    test.use({
      userAgent: devices["Pixel 7"].userAgent,
      deviceScaleFactor: devices["Pixel 7"].deviceScaleFactor,
      viewport,
      isMobile: true,
      hasTouch: true,
      // Reuse the existing local E2E login; never read credentials or sign in.
      storageState: E2E_STORAGE_STATE_PATH,
    });

    test("long press leaves the native copy event boundary available without changing the note", async ({ page, baseURL }) => {
      if (!baseURL) throw new Error("A local E2E baseURL is required");
      const origin = new URL(baseURL);
      expect(["127.0.0.1", "localhost", "[::1]"], "test data must never be written to an external instance")
        .toContain(origin.hostname);
      expect(["http:", "https:"]).toContain(origin.protocol);

      const errors = { page: [] as string[], console: [] as string[] };
      page.on("pageerror", (error) => errors.page.push(error.message));
      page.on("console", (message) => {
        if (message.type() === "error") errors.console.push(message.text());
      });
      const contentWrites: string[] = [];
      let memoId: string | null = null;
      page.on("request", (request) => {
        if (!memoId) return;
        const path = new URL(request.url()).pathname;
        const writesDetail = path === `/api/v1/memos/${memoId}` && ["PUT", "PATCH"].includes(request.method());
        const savesContent = path === `/api/v1/memos/${memoId}/save` && request.method() === "POST";
        if (writesDetail || savesContent) contentWrites.push(`${request.method()} ${path}`);
      });

      try {
        const notebooksResponse = await page.request.get("/api/v1/notebooks", { maxRedirects: 0 });
        expect(notebooksResponse.ok()).toBe(true);
        const { notebooks } = await notebooksResponse.json() as { notebooks: Array<{ id: string }> };
        const notebookId = notebooks[0]?.id;
        expect(notebookId, "the isolated local E2E workspace needs a notebook").toBeTruthy();
        const title = `e2e-mobile-text-selection-${viewport.width}-${randomUUID()}`;
        const createdResponse = await page.request.post("/api/v1/memos", {
          maxRedirects: 0,
          data: { notebookId, title, contentJson: documentContent },
        });
        const created = await createdResponse.json() as { memo?: { id: string } };
        memoId = created.memo?.id ?? null;
        expect(createdResponse.status()).toBe(201);
        expect(memoId).toBeTruthy();
        const savedBefore = persistedDocument(await readMemo(page.request, memoId!));

        await page.goto(`/?openMemo=${memoId}`);
        const workspaceEditor = page.locator(".edgeever-workspace-editor");
        await expect(workspaceEditor).toBeVisible();
        await expect(workspaceEditor.getByRole("textbox", { name: "无标题笔记", exact: true })).toHaveValue(title);
        const editor = workspaceEditor.locator(".edgeever-note-rich-editor.ProseMirror");
        await expect(editor).toHaveCount(1);
        await expect(editor).toContainText("Selectable Alpha");
        await expect(editor).toContainText("The line break must also survive selection.");
        expect(await page.evaluate(() => navigator.maxTouchPoints)).toBeGreaterThan(0);
        expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches)).toBe(true);
        expect(await page.evaluate(() => matchMedia("(min-width: 1024px)").matches)).toBe(wideTouch);

        if (wideTouch) {
          // A wide touch layout opens in desktop editing mode. Enter its real
          // preview through the UI rather than changing TipTap or mocking APIs.
          await expect(editor).toHaveAttribute("contenteditable", "true");
          const previewMode = workspaceEditor.getByRole("radio", { name: "预览", exact: true });
          await previewMode.tap();
          await expect(previewMode).toHaveAttribute("aria-checked", "true");
        } else {
          // The existing phone reading view must be tested as opened; do not
          // visit mobile-edit.html or force a read-only instance in page JS.
          await expect(page.getByRole("button", { name: "编辑笔记", exact: true })).toBeVisible();
          await expect(page.locator(".edgeever-workspace-memo-list")).not.toBeVisible();
        }
        await expect(editor).toHaveAttribute("contenteditable", "false");
        await expect(page).toHaveURL(new RegExp(`openMemo=${memoId}`));
        await expect(page.getByRole("menu")).toHaveCount(0);
        const target = editor.locator("strong").filter({ hasText: /^bravo$/ });
        await expect(target).toHaveCount(1);
        expect(await target.evaluate((element) => getComputedStyle(element).userSelect), "body text must remain selectable")
          .not.toBe("none");
        const before = await editorSnapshot(editor);

        await holdBodyText(page, editor, target);
        expect(await editorSnapshot(editor), "a trusted long press must not rewrite the rendered document").toEqual(before);
        await checkContextMenuEventBoundary(page, target);
        expect(await editorSnapshot(editor), "the contextmenu event must not rewrite the rendered document").toEqual(before);
        expect(persistedDocument(await readMemo(page.request, memoId!)), "the saved content/hash/revision must remain unchanged")
          .toEqual(savedBefore);
        expect(contentWrites, "reading and selecting must not submit a content save").toEqual([]);
      } finally {
        try {
          if (memoId) {
            const softDelete = await page.request.delete(`/api/v1/memos/${memoId}`, { maxRedirects: 0 });
            expect.soft(softDelete.ok(), `soft-delete test memo ${memoId}`).toBe(true);
            const permanentDelete = await page.request.delete(`/api/v1/memos/${memoId}?permanent=1`, { maxRedirects: 0 });
            expect.soft(permanentDelete.ok(), `permanently delete test memo ${memoId}`).toBe(true);
            const verification = await page.request.get(`/api/v1/memos/${memoId}`, { maxRedirects: 0 });
            expect.soft(verification.status(), `test memo ${memoId} must be gone`).toBe(404);
          }
        } finally {
          expect.soft(errors, "no page errors or console errors during the full-app regression").toEqual({ page: [], console: [] });
        }
      }
    });
  });
}
