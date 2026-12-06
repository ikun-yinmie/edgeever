import { expect, test } from "@playwright/test";

test("desktop editor has no empty scroll tail through visibility restoration", async ({ page }) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.addInitScript(() => localStorage.setItem("edgeever.editor.phonePreviewOpen", "true"));
  const notebooksResponse = await page.request.get("/api/v1/notebooks");
  expect(notebooksResponse.ok()).toBe(true);
  const { notebooks } = await notebooksResponse.json() as { notebooks: Array<{ id: string }> };
  expect(notebooks[0]?.id).toBeTruthy();
  const marker = `idle-resume-${Date.now()}`;
  const body = `Paragraph 1 ${marker}: editable note content remains here.\n\nParagraph 2 ${marker}: the document ends here.`;
  const created = await page.request.post("/api/v1/memos", {
    data: { notebookId: notebooks[0].id, title: marker, contentMarkdown: body },
  });
  expect(created.status()).toBe(201);
  const { memo } = await created.json() as { memo: { id: string } };
  const editor = page.locator(".ProseMirror").first();
  const scroller = page.locator(".edgeever-editor").first();
  const geometry = () => scroller.evaluate((element) => {
    const editorElement = element.querySelector<HTMLElement>(".ProseMirror");
    const lastBlock = editorElement?.lastElementChild as HTMLElement | null;
    if (!editorElement || !lastBlock) return null;
    const scrollBounds = element.getBoundingClientRect();
    const lastBounds = lastBlock.getBoundingClientRect();
    const lastContentBottom = lastBounds.bottom - scrollBounds.top + element.scrollTop;
    const parent = element.parentElement;
    const parentScrollTail = parent ? Math.max(0, parent.scrollHeight - parent.clientHeight) : 0;
    return {
      clientHeight: element.clientHeight,
      scrollHeight: element.scrollHeight,
      scrollTop: element.scrollTop,
      lastContentBottom,
      emptyTail: element.scrollHeight - Math.max(element.clientHeight, lastContentBottom),
      parentScrollTail,
      lastBlockTag: lastBlock.tagName,
      editorChildren: editorElement.childElementCount,
    };
  });

  try {
    await page.goto(`/?openMemo=${encodeURIComponent(memo.id)}`);
    await expect(editor).toContainText(`Paragraph 2 ${marker}`, { timeout: 60_000 });
    await page.getByRole("radio", { name: "编辑", exact: true }).click();
    await expect(page.locator(".ProseMirror[contenteditable='true']")).toBeVisible();

    const scrollToEnd = async () => {
      await scroller.evaluate((element) => element.scrollTo({ top: element.scrollHeight, behavior: "instant" }));
      return geometry();
    };
    const before = await scrollToEnd();
    expect(before).not.toBeNull();
    expect(before!.editorChildren).toBeGreaterThan(1);
    expect(before!.emptyTail).toBeLessThan(180);
    expect(before!.parentScrollTail).toBeLessThan(4);

    // Headless Chromium does not expose a second visible page as a real tab switch,
    // so exercise the same production visibility listener with a deterministic
    // hidden/visible transition. This keeps the regression focused on the app's
    // resume path rather than window-manager behavior.
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await expect.poll(() => page.evaluate(() => document.visibilityState)).toBe("hidden");
    await page.waitForTimeout(30_000);
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("pageshow"));
      window.dispatchEvent(new Event("focus"));
    });
    await expect.poll(() => page.evaluate(() => document.visibilityState)).toBe("visible");
    await expect(editor).toContainText(`Paragraph 2 ${marker}`, { timeout: 30_000 });
    const after = await scrollToEnd();
    expect(after).not.toBeNull();
    expect(after!.editorChildren).toBeGreaterThan(1);
    expect(after!.emptyTail).toBeLessThan(180);
    expect(after!.parentScrollTail).toBeLessThan(4);
    expect(after!.scrollHeight).toBeLessThanOrEqual(before!.scrollHeight + 4);
    expect(after!.lastBlockTag).toBe(before!.lastBlockTag);
  } finally {
    await page.request.delete(`/api/v1/memos/${memo.id}`);
    await page.request.delete(`/api/v1/memos/${memo.id}?permanent=1`);
  }
});
