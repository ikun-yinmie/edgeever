import { expect, test, type Page } from "@playwright/test";

const expectedPlainText = "Alpha BETA Gamma\nDelta epsilon\nFinal words";
const expectedSingleLine = "Alpha BETA Gamma Delta epsilon Final words";

const documentContent = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      attrs: { lineHeight: "2", lineSpacing: 4 },
      content: [
        { type: "text", text: "Alpha \t  " },
        {
          type: "text",
          text: "BETA",
          marks: [
            { type: "bold" },
            { type: "textStyle", attrs: { color: "#c026d3" } },
          ],
        },
        { type: "text", text: " \t  Gamma" },
        { type: "hardBreak" },
        { type: "text", text: "Delta \t  epsilon" },
      ],
    },
    { type: "paragraph" },
    {
      type: "paragraph",
      attrs: { lineHeight: "1.5", lineSpacing: -2 },
      content: [{ type: "text", text: "Final \t  words" }],
    },
  ],
};

const readClipboard = async (page: Page) => page.evaluate(async () => {
  const items = await navigator.clipboard.read();
  const types = [...new Set(items.flatMap((item) => item.types))];
  const htmlItem = items.find((item) => item.types.includes("text/html"));
  return {
    text: await navigator.clipboard.readText(),
    types,
    html: htmlItem ? await (await htmlItem.getType("text/html")).text() : null,
  };
});

test("context menu and toolbar copy nonblank lines separately or as one line", async ({ page }) => {
  test.setTimeout(120_000);
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));

  let memoId: string | null = null;
  try {
    const notebooksResponse = await page.request.get("/api/v1/notebooks");
    expect(notebooksResponse.ok()).toBe(true);
    const notebooks = await notebooksResponse.json() as { notebooks: Array<{ id: string }> };
    const notebookId = notebooks.notebooks[0]?.id;
    expect(notebookId).toBeTruthy();

    const createdResponse = await page.request.post("/api/v1/memos", {
      data: {
        notebookId,
        title: `e2e-plain-text-copy-${Date.now()}`,
        contentJson: documentContent,
      },
    });
    const created = await createdResponse.json() as { memo?: { id: string } };
    memoId = created.memo?.id ?? null;
    expect(createdResponse.status()).toBe(201);
    expect(memoId).toBeTruthy();

    const initialReadResponse = await page.request.get(`/api/v1/memos/${memoId}`);
    expect(initialReadResponse.ok()).toBe(true);
    const initialRead = await initialReadResponse.json() as { memo: { contentJson: unknown } };
    const savedDocumentBeforeCopy = initialRead.memo.contentJson;

    await page.goto("/");
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"], {
      origin: "http://127.0.0.1:5173",
    });
    await page.getByRole("button", { name: "全部笔记", exact: true }).click();
    await page.locator(`[data-memo-id="${memoId}"]`).locator("button").first().click();
    await page.getByRole("radio", { name: "编辑", exact: true }).click();

    const editor = page.locator(".ProseMirror[contenteditable='true']").first();
    await expect(editor).toContainText("Alpha");
    await expect(editor).toContainText("Final words");
    await expect(editor.locator(":scope > p")).toHaveCount(3);
    await expect(editor.locator(":scope > p").nth(1)).toBeEmpty();
    await expect(editor.locator(":scope > p").nth(0)).toHaveAttribute("data-line-height", "2");
    await expect(editor.locator(":scope > p").nth(0)).toHaveAttribute("data-line-spacing", "4");
    await expect(editor.locator(":scope > p").nth(2)).toHaveAttribute("data-line-height", "1.5");
    await expect(editor.locator("strong").filter({ hasText: "BETA" })).toHaveCount(1);

    const beforeCopy = await editor.evaluate((element) => {
      const instance = (element as any).editor;
      return { json: instance.getJSON(), html: element.innerHTML };
    });

    const selectWholeDocument = async () => {
      await editor.locator(":scope > p").first().click();
      await page.keyboard.press("Control+A");
      const selection = await editor.evaluate((element) => {
        const instance = (element as any).editor;
        return {
          from: instance.state.selection.from,
          to: instance.state.selection.to,
          text: window.getSelection()?.toString() ?? "",
        };
      });
      expect(selection.from).toBeLessThan(selection.to);
      expect(selection.text.replace(/\s+/g, " ").trim()).toBe(expectedSingleLine);
    };

    const copyPlainText = async (source: "context" | "toolbar", name: string, expected: string) => {
      await selectWholeDocument();
      if (source === "context") {
        await editor.locator("strong").filter({ hasText: "BETA" }).click({ button: "right" });
      } else {
        const toolbar = page.getByRole("toolbar", { name: "编辑器工具栏" });
        const copy = toolbar.getByRole("button", { name: "复制", exact: true });
        if (!await copy.isVisible()) {
          await toolbar.getByRole("button", { name: "显示更多编辑工具", exact: true }).click();
        }
        await copy.click();
      }
      const menuItem = page.getByRole("menuitem", { name, exact: true });
      await expect(menuItem).toBeVisible();
      await menuItem.click();

      await expect.poll(async () => (await readClipboard(page)).text, { timeout: 10_000 }).toBe(expected);
      const clipboard = await readClipboard(page);
      expect(clipboard.types).toContain("text/plain");
      expect(clipboard.types).not.toContain("text/html");
      expect(clipboard.html).toBeNull();
    };

    for (const source of ["context", "toolbar"] as const) {
      await copyPlainText(source, "复制纯文本", expectedPlainText);
      await copyPlainText(source, "复制为单行纯文本", expectedSingleLine);
    }

    const afterPlainCopy = await editor.evaluate((element) => {
      const instance = (element as any).editor;
      return { json: instance.getJSON(), html: element.innerHTML };
    });
    expect(afterPlainCopy).toEqual(beforeCopy);

    await selectWholeDocument();
    await editor.locator("strong").filter({ hasText: "BETA" }).click({ button: "right" });
    const richCopyMenuItem = page.getByRole("menuitem", { name: "复制", exact: true });
    await expect(richCopyMenuItem).toBeVisible();
    await richCopyMenuItem.click();

    await expect.poll(async () => (await readClipboard(page)).types, { timeout: 10_000 })
      .toContain("text/html");
    const richClipboard = await readClipboard(page);
    expect(richClipboard.types).toContain("text/plain");
    expect(richClipboard.types).toContain("text/html");
    expect(richClipboard.text).toMatch(/\r?\n/);
    expect(richClipboard.html).toContain("<p");
    expect(richClipboard.html).toMatch(/<strong\b/i);
    expect(richClipboard.html?.toLowerCase()).toMatch(/#c026d3|rgb\(192,\s*38,\s*211\)/);

    const afterRichCopy = await editor.evaluate((element) => {
      const instance = (element as any).editor;
      return { json: instance.getJSON(), html: element.innerHTML };
    });
    expect(afterRichCopy).toEqual(beforeCopy);

    const finalReadResponse = await page.request.get(`/api/v1/memos/${memoId}`);
    expect(finalReadResponse.ok()).toBe(true);
    const finalRead = await finalReadResponse.json() as { memo: { contentJson: unknown } };
    expect(finalRead.memo.contentJson).toEqual(savedDocumentBeforeCopy);
    expect(pageErrors).toEqual([]);
  } finally {
    if (memoId) {
      const softDelete = await page.request.delete(`/api/v1/memos/${memoId}`);
      expect(softDelete.ok()).toBe(true);
      const permanentDelete = await page.request.delete(`/api/v1/memos/${memoId}?permanent=1`);
      expect(permanentDelete.ok()).toBe(true);
      const cleanupVerification = await page.request.get(`/api/v1/memos/${memoId}`);
      expect(cleanupVerification.status()).toBe(404);
    }
  }
});
