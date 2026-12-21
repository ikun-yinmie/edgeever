import { expect, test } from "@playwright/test";

test("a dialog result for the active memo replaces its open in-note search", async ({ page }) => {
  test.setTimeout(180_000);
  const marker = `search-handoff-${Date.now()}`;
  const title = `${marker} same memo`;
  const notebooksResponse = await page.request.get("/api/v1/notebooks");
  expect(notebooksResponse.ok()).toBe(true);
  const { notebooks } = await notebooksResponse.json() as { notebooks: Array<{ id: string }> };
  const notebookId = notebooks[0]?.id;
  expect(notebookId).toBeTruthy();
  const createResponse = await page.request.post("/api/v1/memos", {
    data: {
      notebookId,
      title,
      contentMarkdown: `${marker}. Term term terminal. ${marker}.`,
    },
  });
  expect(createResponse.status()).toBe(201);
  const { memo } = await createResponse.json() as { memo: { id: string } };

  try {
    await page.goto("/");
    await page.getByRole("button", { name: "全部笔记", exact: true }).click();
    const globalSearch = page.getByPlaceholder("搜索笔记", { exact: true });
    await globalSearch.fill(marker);
    await page.locator(`[data-memo-id="${memo.id}"]`).locator("button").first().click();

    const editor = page.locator(".ProseMirror").first();
    const contentSearch = page.locator('[data-note-search-mode="content"]');
    await expect(contentSearch).toBeVisible();
    await contentSearch.getByRole("button", { name: `在当前笔记内搜索: ${marker}`, exact: true }).click();
    const inNoteSearch = page.locator('[data-note-search-mode="note"]');
    const inNoteInput = inNoteSearch.getByPlaceholder("在当前笔记内搜索");
    await inNoteInput.fill("terminal");
    await expect(inNoteSearch.locator('[aria-live="polite"]')).toHaveText("1/1");

    await page.locator("#edgeever-notebook-sidebar").getByRole("button", { name: "搜索笔记", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "搜索笔记", exact: true });
    const dialogSearch = dialog.getByRole("combobox");
    await dialogSearch.fill("term");
    await dialog.getByRole("button", { name: "区分大小写", exact: true }).click();
    await dialog.getByRole("button", { name: "全字匹配", exact: true }).click();
    const result = dialog.getByRole("option").filter({ hasText: title });
    await expect(result).toBeVisible();
    await result.click();

    await expect(dialog).toHaveCount(0);
    await expect(inNoteSearch).toHaveCount(0);
    await expect(contentSearch).toBeVisible();
    await expect(contentSearch.locator('[aria-live="polite"]')).toHaveText("1/1");
    await expect(editor.locator(".edgeever-search-match")).toHaveCount(1);
    await expect(editor.locator(".edgeever-search-match-active")).toHaveText("term");
  } finally {
    await page.request.delete(`/api/v1/memos/${memo.id}`);
    await page.request.delete(`/api/v1/memos/${memo.id}?permanent=1`);
  }
});
