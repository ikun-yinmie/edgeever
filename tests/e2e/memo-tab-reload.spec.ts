import { expect, test } from "@playwright/test";

test("tab context menu reloads the target note from the server without reloading the page", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const { notebooks } = await (await page.request.get("/api/v1/notebooks")).json() as { notebooks: Array<{ id: string }> };
  expect(notebooks[0]?.id).toBeTruthy();
  const marker = `tab-reload-${Date.now()}`;
  const created = await page.request.post("/api/v1/memos", {
    data: { notebookId: notebooks[0].id, title: marker, contentMarkdown: `Initial body ${marker}` },
  });
  expect(created.status()).toBe(201);
  const { memo } = await created.json() as { memo: { id: string } };

  try {
    await page.goto(`/?openMemo=${encodeURIComponent(memo.id)}`);
    const tab = page.locator(`[data-memo-tab-id="${memo.id}"]`);
    await expect(tab).toHaveAttribute("aria-selected", "true");
    const editor = page.locator(".ProseMirror").first();
    await expect(editor).toContainText(`Initial body ${marker}`, { timeout: 60_000 });

    const detail = await (await page.request.get(`/api/v1/memos/${memo.id}`)).json();
    const session = await (await page.request.post(`/api/v1/memos/${memo.id}/edit-sessions`, { data: {} })).json();
    const remoteBody = `Updated remotely ${marker}`;
    const saved = await page.request.post(`/api/v1/memos/${memo.id}/save`, {
      data: {
        expectedRevision: detail.memo.revision,
        expectedContentHash: detail.memo.contentHash,
        editSessionId: session.editSession.id,
        title: detail.memo.title,
        tags: detail.memo.tags,
        contentMarkdown: remoteBody,
      },
    });
    expect(saved.ok()).toBe(true);

    const pageUrlBefore = page.url();
    const manualDetailRequest = page.waitForResponse((response) => (
      response.request().method() === "GET" && response.url().endsWith(`/api/v1/memos/${memo.id}`)
    ));
    await tab.click({ button: "right" });
    const reload = page.getByRole("menuitem", { name: "重新加载笔记", exact: true });
    await expect(reload).toBeVisible();
    await reload.click();
    const reloaded = await manualDetailRequest;
    expect(reloaded.ok()).toBe(true);
    await expect(page.locator(".ProseMirror").first()).toContainText(remoteBody, { timeout: 20_000 });
    await expect(tab).toHaveAttribute("aria-selected", "true");
    expect(page.url()).toBe(pageUrlBefore);
  } finally {
    await page.request.delete(`/api/v1/memos/${memo.id}`);
    await page.request.delete(`/api/v1/memos/${memo.id}?permanent=1`);
  }
});

test("reloading the active note saves local edits and reloading a background tab preserves selection", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const { notebooks } = await (await page.request.get("/api/v1/notebooks")).json();
  const marker = `safe-tab-reload-${Date.now()}`;
  const ids: string[] = [];
  try {
    for (const suffix of ["first", "second"]) {
      const response = await page.request.post("/api/v1/memos", {
        data: { notebookId: notebooks[0].id, title: `${marker}-${suffix}`, contentMarkdown: `Body ${suffix}` },
      });
      expect(response.status()).toBe(201);
      ids.push((await response.json()).memo.id);
    }
    await page.goto(`/?openMemo=${encodeURIComponent(ids[0])}`);
    const editor = page.locator(".ProseMirror").first();
    await expect(editor).toContainText("Body first", { timeout: 60_000 });
    await page.getByRole("radio", { name: "编辑", exact: true }).click();
    await editor.click();
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.insertText(` local edit ${marker}`);
    const active = page.locator(`[data-memo-tab-id="${ids[0]}"]`);
    const url = page.url();
    const dialogs: string[] = [];
    page.on("dialog", async (dialog) => { dialogs.push(dialog.message()); await dialog.dismiss(); });
    await active.click({ button: "right" });
    await page.getByRole("menuitem", { name: "重新加载笔记", exact: true }).click();
    await expect(editor).toContainText(`local edit ${marker}`);
    await expect.poll(async () => {
      const response = await page.request.get(`/api/v1/memos/${ids[0]}`);
      return (await response.json()).memo.contentMarkdown;
    }, { timeout: 30_000 }).toContain(`local edit ${marker}`);
    expect(dialogs).toEqual([]);
    expect(page.url()).toBe(url);
    await page.locator(`[data-memo-id="${ids[1]}"]`).locator("button").first().click();
    const second = page.locator(`[data-memo-tab-id="${ids[1]}"]`);
    await expect(second).toHaveAttribute("aria-selected", "true");
    await active.click();
    await expect(active).toHaveAttribute("aria-selected", "true");
    const activeUrl = page.url();
    await second.click({ button: "right" });
    await page.getByRole("menuitem", { name: "重新加载笔记", exact: true }).click();
    await expect(active).toHaveAttribute("aria-selected", "true");
    await expect(second).toHaveAttribute("aria-selected", "false");
    await expect(editor).toContainText(`local edit ${marker}`);
    expect(page.url()).toBe(activeUrl);
    expect(dialogs).toEqual([]);
  } finally {
    for (const id of ids) {
      await page.request.delete(`/api/v1/memos/${id}`);
      await page.request.delete(`/api/v1/memos/${id}?permanent=1`);
    }
  }
});
