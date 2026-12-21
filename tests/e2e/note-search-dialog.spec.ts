import { expect, test } from "@playwright/test";

test("opens search dialog results at the matching body text using the list search navigation", async ({ page }) => {
  test.setTimeout(180_000);
  const marker = `dialog-location-${Date.now()}`;
  const notebookResponse = await page.request.post("/api/v1/notebooks", { data: { name: marker } });
  expect(notebookResponse.status()).toBe(201);
  const { notebook } = await notebookResponse.json();
  const memoIds: string[] = [];
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  const createMemo = async (title: string, contentMarkdown: string) => {
    const response = await page.request.post("/api/v1/memos", {
      data: { notebookId: notebook.id, title, contentMarkdown },
    });
    expect(response.status()).toBe(201);
    const { memo } = await response.json();
    memoIds.push(memo.id);
    return memo.id as string;
  };

  try {
    const memoId = await createMemo("弹窗正文定位回归", [
      ...Array.from({ length: 40 }, (_, index) => `Before the match ${index}.`),
      `First ${marker}.`,
      ...Array.from({ length: 40 }, (_, index) => `Between the matches ${index}.`),
      `Last ${marker}.`,
    ].join("\n\n"));
    const titleOnlyId = await createMemo(`仅标题匹配 ${marker}`, "No matching text in this note.");
    await page.goto("/");
    const sidebar = page.locator("#edgeever-notebook-sidebar");
    await sidebar.getByRole("button", { name: "全部笔记", exact: true }).click();
    await sidebar.getByRole("button", { name: "搜索笔记", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "搜索笔记", exact: true });
    await dialog.getByRole("combobox").fill(`  ${marker}  `);
    await dialog.getByRole("option").filter({ hasText: "弹窗正文定位回归" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByPlaceholder("无标题")).toHaveValue("弹窗正文定位回归");
    await expect(page.locator(`[data-memo-id="${memoId}"]`)).toBeVisible();

    const editor = page.locator(".ProseMirror").first();
    const navigation = page.locator('[data-note-search-mode="content"]');
    const counter = navigation.locator('[aria-live="polite"]');
    const listSearch = page.getByPlaceholder("搜索笔记", { exact: true });
    const expectActiveMatchVisible = async () => {
      await expect.poll(() => editor.evaluate((element) => {
        const active = element.querySelector(".edgeever-search-match-active");
        const container = element.closest("[data-editor-theme]");
        if (!active || !container) return false;
        const matchRect = active.getBoundingClientRect();
        const containerRect = container.getBoundingClientRect();
        return matchRect.top >= containerRect.top && matchRect.bottom <= containerRect.bottom;
      })).toBe(true);
    };
    await expect(navigation).toBeVisible();
    await expect(listSearch).toHaveValue(marker);
    await expect(editor.locator(".edgeever-search-match")).toHaveCount(2);
    await expect(counter).toHaveText("1/2");
    await expectActiveMatchVisible();
    await navigation.getByRole("button", { name: "下一个搜索结果", exact: true }).click();
    await expect(counter).toHaveText("2/2");
    await expectActiveMatchVisible();
    await navigation.getByRole("button", { name: "上一个搜索结果", exact: true }).click();
    await expect(counter).toHaveText("1/2");
    await expectActiveMatchVisible();
    await page.screenshot({ path: test.info().outputPath("dialog-body-match-location.png") });

    // The existing handoff to in-note search must behave the same for dialog results.
    await navigation.getByRole("button", { name: `在当前笔记内搜索: ${marker}`, exact: true }).click();
    const noteSearch = page.locator('[data-note-search-mode="note"]');
    const noteSearchInput = noteSearch.getByPlaceholder("在当前笔记内搜索");
    await expect(noteSearchInput).toHaveValue(marker);
    await noteSearchInput.press("Escape");
    await expect(navigation).toBeVisible();

    // Cancelling a new dialog search must leave the active search and note alone.
    await sidebar.getByRole("button", { name: "搜索笔记", exact: true }).click();
    await dialog.getByRole("combobox").fill(`missing-${marker}`);
    await expect(dialog).toContainText("没有找到匹配的笔记");
    await dialog.getByRole("combobox").press("Escape");
    await expect(listSearch).toHaveValue(marker);
    await expect(counter).toHaveText("1/2");
    await expect(page.getByPlaceholder("无标题")).toHaveValue("弹窗正文定位回归");

    // A title-only match still opens, without selecting unrelated body text.
    await sidebar.getByRole("button", { name: "搜索笔记", exact: true }).click();
    await dialog.getByRole("combobox").fill(marker);
    await dialog.getByRole("option").filter({ hasText: "仅标题匹配" }).click();
    await expect(page.getByPlaceholder("无标题")).toHaveValue(`仅标题匹配 ${marker}`);
    await expect(page.locator(`[data-memo-id="${titleOnlyId}"]`)).toBeVisible();
    await expect(counter).toHaveText("0/0");
    await expect(navigation.getByRole("button", { name: "下一个搜索结果", exact: true })).toBeDisabled();
    await expect(editor.locator(".edgeever-search-match")).toHaveCount(0);

    // Quick switching shares the component, but must not carry its query into the editor.
    await page.keyboard.press("ControlOrMeta+o");
    const switcher = page.getByRole("dialog");
    await switcher.getByRole("combobox").fill(marker);
    await switcher.getByRole("option").filter({ hasText: "弹窗正文定位回归" }).click();
    await expect(switcher).toHaveCount(0);
    await expect(page.getByPlaceholder("无标题")).toHaveValue("弹窗正文定位回归");
    await expect(listSearch).toHaveValue("");
    await expect(navigation).toHaveCount(0);
    await expect(editor.locator(".edgeever-search-match")).toHaveCount(0);
    expect(pageErrors).toEqual([]);
  } finally {
    for (const id of memoIds) {
      await page.request.delete(`/api/v1/memos/${id}`);
      await page.request.delete(`/api/v1/memos/${id}?permanent=1`);
    }
    await page.request.delete(`/api/v1/notebooks/${notebook.id}`);
  }
});

test("closes the search dialog with Escape from a focused match-option control", async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto("/");
  await page.locator("#edgeever-notebook-sidebar").getByRole("button", { name: "搜索笔记", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "搜索笔记", exact: true });
  const wholeWord = dialog.getByRole("button", { name: "全字匹配", exact: true });
  await wholeWord.focus();
  await expect(wholeWord).toBeFocused();

  await page.keyboard.press("Escape");

  await expect(dialog).toHaveCount(0);
});

test.describe("cold remote search cursor flow", () => {
  test.use({ serviceWorkers: "block" });

  test("continues opaque remote cursors while the web mirror is cold", async ({ page }) => {
    test.setTimeout(180_000);
    const marker = `cold search pages ${Date.now()}`;
    const listCursors: Array<string | null> = [];
    const memoRequests: string[] = [];
    await page.route("**/api/v1/sync/bootstrap**", (route) => route.fulfill({
      status: 503,
      json: { error: "Keep this E2E mirror cold" },
    }));
    await page.route("**/api/v1/memos**", async (route) => {
      if (route.request().method() !== "GET") return route.continue();
      const url = new URL(route.request().url());
      memoRequests.push(url.pathname + url.search);
      const cursor = url.searchParams.get("cursor");
      if (url.searchParams.get("q") !== marker) {
        return route.fulfill({ json: { memos: [], totalCount: 0, nextCursor: null } });
      }
      listCursors.push(cursor);
      const makeMemo = (index: number) => ({
        id: `memo_cold_page_${index}`,
        notebookId: "nb_cold_page_fixture",
        title: `${marker} ${index}`,
        excerpt: "",
        tags: [],
        isPinned: false,
        theme: null,
        status: null,
        isArchived: false,
        isDeleted: false,
        revision: 1,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        deletedAt: null,
      });
      return route.fulfill({
        json: cursor === "opaque-page-2"
          ? { memos: [makeMemo(50)], totalCount: 51, nextCursor: null }
          : { memos: Array.from({ length: 50 }, (_, index) => makeMemo(index)), totalCount: 51, nextCursor: "opaque-page-2" },
      });
    });

    await page.goto("/");
    const sidebar = page.locator("#edgeever-notebook-sidebar");
    await sidebar.getByRole("button", { name: "搜索笔记", exact: true }).waitFor({ state: "visible" });
    await expect.poll(() => page.evaluate(async () => {
      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open("edgeever-local");
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const count = database.objectStoreNames.length;
      database.close();
      return count;
    })).toBeGreaterThan(0);
    await page.evaluate(async () => {
      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open("edgeever-local");
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      try {
        const storeNames = Array.from(database.objectStoreNames);
        await new Promise<void>((resolve, reject) => {
          const transaction = database.transaction(storeNames, "readwrite");
          transaction.oncomplete = () => resolve();
          transaction.onerror = () => reject(transaction.error);
          for (const storeName of storeNames) transaction.objectStore(storeName).clear();
        });
      } finally {
        database.close();
      }
    });
    await sidebar.getByRole("button", { name: "搜索笔记", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "搜索笔记", exact: true });
    await dialog.getByRole("combobox").fill(marker);
    await expect.poll(() => memoRequests.length).toBeGreaterThan(0);
    await expect.poll(() => listCursors.length).toBeGreaterThan(0);
    await expect(dialog.getByRole("option")).toHaveCount(50);
    await dialog.getByRole("button", { name: "加载更多", exact: true }).click();

    await expect(dialog.getByRole("option")).toHaveCount(51);
    expect(listCursors).toEqual([null, "opaque-page-2"]);
  });
});

test("loads search results beyond the first page using the keyboard", async ({ page }) => {
  test.setTimeout(240_000);
  const marker = `Search pages ${Date.now()}`;
  const notebookResponse = await page.request.post("/api/v1/notebooks", { data: { name: marker } });
  expect(notebookResponse.status()).toBe(201);
  const { notebook } = await notebookResponse.json();
  const ids: string[] = [];
  try {
    for (let index = 0; index < 51; index += 1) {
      const response = await page.request.post("/api/v1/memos", { data: { notebookId: notebook.id, title: `${marker} ${index}` } });
      expect(response.status()).toBe(201);
      ids.push((await response.json()).memo.id);
    }
    await page.goto("/");
    await page.locator(`[data-notebook-id="${notebook.id}"] [data-notebook-tree-button]`).click();
    await page.locator("#edgeever-notebook-sidebar").getByRole("button", { name: "搜索笔记", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "搜索笔记", exact: true });
    await dialog.getByRole("combobox").fill(marker);
    await expect(dialog.getByRole("option")).toHaveCount(50);
    await dialog.getByRole("button", { name: "加载更多", exact: true }).press("Enter");
    await expect(dialog.getByRole("option")).toHaveCount(51);
    await expect(dialog.getByRole("button", { name: "加载更多", exact: true })).toHaveCount(0);
    // Reopening must show the initial page even when the last page is cached.
    // Loading more can reveal the cached page again, including when nextCursor is null.
    for (let reopening = 0; reopening < 2; reopening += 1) {
      await dialog.getByRole("combobox").press("Escape");
      await expect(dialog).toHaveCount(0);
      await page.locator("#edgeever-notebook-sidebar").getByRole("button", { name: "搜索笔记", exact: true }).click();
      await dialog.getByRole("combobox").fill(marker);
      await expect(dialog.getByRole("option")).toHaveCount(50);
      await expect(dialog.getByRole("button", { name: "加载更多", exact: true })).toBeVisible();
      await dialog.getByRole("button", { name: "加载更多", exact: true }).press("Enter");
      await expect(dialog.getByRole("option")).toHaveCount(51);
      await expect(dialog.getByRole("button", { name: "加载更多", exact: true })).toHaveCount(0);
    }
    await dialog.getByRole("combobox").press("End");
    await dialog.getByRole("combobox").press("Enter");
    await expect(dialog).toHaveCount(0);
    await expect(page.getByPlaceholder("无标题")).toHaveValue(`${marker} 0`);
  } finally {
    for (const id of ids) {
      await page.request.delete(`/api/v1/memos/${id}`);
      await page.request.delete(`/api/v1/memos/${id}?permanent=1`);
    }
    await page.request.delete(`/api/v1/notebooks/${notebook.id}`);
  }
});

test("searches current notebook descendants or all notes without disturbing the editor", async ({ page }) => {
  test.setTimeout(240_000);
  const marker = `search-dialog-${Date.now()}`;
  const notebookIds: string[] = [];
  const memoIds: string[] = [];
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  const notebook = async (name: string, parentId: string | null = null) => {
    const response = await page.request.post("/api/v1/notebooks", { data: { name, parentId } });
    expect(response.status()).toBe(201);
    const { notebook } = await response.json();
    notebookIds.push(notebook.id);
    return notebook.id as string;
  };
  const memo = async (notebookId: string, title: string) => {
    const response = await page.request.post("/api/v1/memos", { data: { notebookId, title, contentMarkdown: `Body match ${marker}` } });
    expect(response.status()).toBe(201);
    const { memo } = await response.json();
    memoIds.push(memo.id);
    return memo.id as string;
  };

  try {
    const parentId = await notebook(`Search category ${marker}`);
    const childId = await notebook(`Child ${marker}`, parentId);
    const otherId = await notebook(`Other ${marker}`);
    const firstId = await memo(parentId, "搜索弹窗父级笔记");
    await memo(childId, "搜索弹窗子级笔记");
    const outsideId = await memo(otherId, "搜索弹窗外部笔记");
    const deletedId = await memo(parentId, "搜索弹窗已删除笔记");
    await page.request.delete(`/api/v1/memos/${deletedId}`);
    await page.goto("/");
    const sidebar = page.locator("#edgeever-notebook-sidebar");
    const parentButton = sidebar.locator(`[data-notebook-id="${parentId}"] [data-notebook-tree-button]`);
    await parentButton.click();
    await page.locator(`[data-memo-id="${firstId}"]`).locator("button").first().click();
    await expect(page.getByPlaceholder("无标题")).toHaveValue("搜索弹窗父级笔记");
    await sidebar.getByRole("button", { name: "搜索笔记", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "搜索笔记", exact: true });
    const input = dialog.getByRole("combobox");
    await expect(input).toBeFocused();
    const scopeGroup = dialog.getByRole("group", { name: "搜索范围", exact: true });
    const scopeBounds = await scopeGroup.boundingBox();
    const inputBounds = await input.boundingBox();
    const dialogBounds = await dialog.boundingBox();
    expect(scopeBounds!.y + scopeBounds!.height).toBeLessThan(inputBounds!.y);
    expect(inputBounds!.y - dialogBounds!.y).toBeGreaterThan(48);
    await expect(dialog.getByRole("button", { name: "当前分类", exact: true })).toHaveAttribute("aria-pressed", "true");
    await input.fill(marker);
    await expect(dialog.getByRole("option")).toHaveCount(2);
    await expect(dialog.getByRole("option").filter({ hasText: "搜索弹窗子级笔记" })).toBeVisible();
    await dialog.getByRole("button", { name: "全部笔记", exact: true }).focus();
    await dialog.getByRole("button", { name: "全部笔记", exact: true }).press("Enter");
    await expect(dialog.getByRole("option")).toHaveCount(3);
    await expect(dialog).not.toContainText("搜索弹窗已删除笔记");
    await page.screenshot({ path: test.info().outputPath("note-search-dialog.png") });
    await input.fill(`missing-${marker}`);
    await expect(dialog).toContainText("没有找到匹配的笔记");
    await input.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(parentButton).toHaveAttribute("aria-current", "page");
    await expect(page.getByPlaceholder("无标题")).toHaveValue("搜索弹窗父级笔记");

    await page.keyboard.press("ControlOrMeta+Shift+k");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("button", { name: "当前分类", exact: true })).toHaveAttribute("aria-pressed", "true");
    await input.fill(marker);
    await input.press("Escape");
    await page.keyboard.press("ControlOrMeta+Shift+f");
    await expect(dialog.getByRole("button", { name: "全部笔记", exact: true })).toHaveAttribute("aria-pressed", "true");
    await input.fill(marker);
    await dialog.getByRole("option").filter({ hasText: "搜索弹窗外部笔记" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByPlaceholder("无标题")).toHaveValue("搜索弹窗外部笔记");
    await expect(page.locator(`[data-memo-id="${outsideId}"]`)).toBeVisible();

    await sidebar.getByRole("button", { name: "全部笔记", exact: true }).click();
    await sidebar.getByRole("button", { name: "搜索笔记", exact: true }).click();
    await expect(dialog.getByRole("button", { name: "当前分类", exact: true })).toBeDisabled();
    await expect(dialog.getByRole("button", { name: "全部笔记", exact: true })).toHaveAttribute("aria-pressed", "true");
    await input.press("Escape");
    await sidebar.getByRole("button", { name: "收起笔记本栏", exact: true }).click();
    await sidebar.getByRole("button", { name: "搜索笔记", exact: true }).click();
    await input.fill(marker);
    await expect(dialog.getByRole("option")).toHaveCount(3);
    await page.evaluate(() => document.documentElement.classList.add("dark"));
    await page.screenshot({ path: test.info().outputPath("note-search-dialog-dark.png") });
    const originalViewport = page.viewportSize()!;
    await page.setViewportSize({ width: 390, height: 600 });
    // dvh-based max-height reflows after the viewport change; wait for it to fit.
    await expect.poll(async () => {
      const bounds = await dialog.boundingBox();
      return bounds ? bounds.y + bounds.height : Number.POSITIVE_INFINITY;
    }).toBeLessThanOrEqual(600);
    await page.screenshot({ path: test.info().outputPath("note-search-dialog-compact.png") });
    await input.press("Escape");
    await page.setViewportSize(originalViewport);
    await page.evaluate(() => document.documentElement.classList.remove("dark"));

    await page.goto("/settings");
    await page.getByRole("button", { name: "快捷键", exact: true }).click();
    const shortcutRow = page.getByText("打开搜索弹窗", { exact: true }).locator("../..");
    await shortcutRow.getByRole("button").click();
    await page.keyboard.press("ControlOrMeta+Alt+y");
    await expect(shortcutRow).toContainText("自定义");
    await page.keyboard.press("ControlOrMeta+Alt+y");
    await expect(dialog).toBeVisible();
    await input.press("Escape");
    expect(pageErrors).toEqual([]);
  } finally {
    for (const id of memoIds) {
      await page.request.delete(`/api/v1/memos/${id}`);
      await page.request.delete(`/api/v1/memos/${id}?permanent=1`);
    }
    for (const id of notebookIds.reverse()) await page.request.delete(`/api/v1/notebooks/${id}`);
  }
});

test("search dialog scopes note ID/title/content and applies IDEA-style match controls", async ({ page }) => {
  test.setTimeout(180_000);
  const marker = `advanced-dialog-${Date.now()}`;
  const wholeWordToken = `w${Date.now().toString(36)}`;
  const notebookResponse = await page.request.post("/api/v1/notebooks", { data: { name: marker } });
  expect(notebookResponse.status()).toBe(201);
  const { notebook } = await notebookResponse.json() as { notebook: { id: string } };
  const memoIds: string[] = [];
  const createMemo = async (title: string, contentMarkdown: string) => {
    const response = await page.request.post("/api/v1/memos", {
      data: { notebookId: notebook.id, title, contentMarkdown },
    });
    expect(response.status()).toBe(201);
    const { memo } = await response.json() as { memo: { id: string } };
    memoIds.push(memo.id);
    return memo.id;
  };

  try {
    const idOnlyId = await createMemo(`ID fixture ${marker}`, "No ID string in note text.");
    await createMemo(`title-only-${marker}`, "Body has no title marker.");
    await createMemo("Content fixture", `content-only-${marker}`);
    await createMemo(`Needle-${marker}`, "Unrelated body.");
    await createMemo(`needle-${marker}`, "Unrelated body.");
    await createMemo(`concatenate-${marker}`, `prefix ${wholeWordToken}inside body.`);
    const wholeWordId = await createMemo(`Whole-word fixture ${marker}`, `prefix ${wholeWordToken.toUpperCase()}! ${marker}`);

    await page.goto("/");
    const sidebar = page.locator("#edgeever-notebook-sidebar");
    await sidebar.getByRole("button", { name: "全部笔记", exact: true }).click();
    await sidebar.getByRole("button", { name: "搜索笔记", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "搜索笔记", exact: true });
    const input = dialog.getByRole("combobox");
    await expect(input).toBeFocused();
    const fields = dialog.getByRole("group", { name: "搜索字段", exact: true });
    const fieldButton = (name: string) => fields.getByRole("button", { name, exact: true });
    const setPressed = async (button: ReturnType<typeof fieldButton>, pressed: boolean) => {
      if ((await button.getAttribute("aria-pressed")) !== String(pressed)) await button.click();
      await expect(button).toHaveAttribute("aria-pressed", String(pressed));
    };

    await setPressed(fieldButton("笔记 ID"), true);
    await setPressed(fieldButton("标题"), false);
    await setPressed(fieldButton("内容"), false);
    await input.fill(idOnlyId);
    await expect(dialog.getByRole("option")).toHaveCount(1);
    await expect(dialog.getByRole("option")).toContainText(`ID fixture ${marker}`);

    await setPressed(fieldButton("标题"), true);
    await setPressed(fieldButton("笔记 ID"), false);
    await input.fill(`title-only-${marker}`);
    await expect(dialog.getByRole("option")).toHaveCount(1);
    await expect(dialog.getByRole("option")).toContainText(`title-only-${marker}`);

    await setPressed(fieldButton("内容"), true);
    await setPressed(fieldButton("标题"), false);
    await input.fill(`content-only-${marker}`);
    await expect(dialog.getByRole("option")).toHaveCount(1);
    await expect(dialog.getByRole("option")).toContainText("Content fixture");

    await setPressed(fieldButton("标题"), true);
    await setPressed(fieldButton("内容"), false);
    const caseSensitive = dialog.getByRole("button", { name: "区分大小写", exact: true });
    await caseSensitive.click();
    await expect(caseSensitive).toHaveAttribute("aria-pressed", "true");
    await input.fill(`Needle-${marker}`);
    await expect(dialog.getByRole("option")).toHaveCount(1);
    await expect(dialog.getByRole("option")).toContainText(`Needle-${marker}`);

    await caseSensitive.click();
    const wholeWord = dialog.getByRole("button", { name: "全字匹配", exact: true });
    await wholeWord.click();
    await expect(wholeWord).toHaveAttribute("aria-pressed", "true");
    await setPressed(fieldButton("内容"), true);
    await setPressed(fieldButton("标题"), false);
    await input.fill(wholeWordToken);
    await expect(dialog.getByRole("option")).toHaveCount(1);
    await expect(dialog.getByRole("option")).toContainText(`Whole-word fixture ${marker}`);
    await page.screenshot({ path: test.info().outputPath("note-search-dialog-advanced-options.png") });
    await dialog.getByRole("option").click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByPlaceholder("无标题")).toHaveValue(`Whole-word fixture ${marker}`);
    await expect(page.locator(`[data-memo-id="${wholeWordId}"]`)).toBeVisible();
    const bodySearch = page.locator('[data-note-search-mode="content"]');
    await expect(bodySearch.locator('[aria-live="polite"]')).toHaveText("1/1");
    await expect(page.locator(".ProseMirror .edgeever-search-match")).toHaveCount(1);
  } finally {
    for (const id of memoIds) {
      await page.request.delete(`/api/v1/memos/${id}`);
      await page.request.delete(`/api/v1/memos/${id}?permanent=1`);
    }
    await page.request.delete(`/api/v1/notebooks/${notebook.id}`);
  }
});
