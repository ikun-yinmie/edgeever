import { expect, test, type Page } from "@playwright/test";

const E2E_USERNAME = process.env.EDGE_EVER_E2E_USERNAME || "admin";
const E2E_PASSWORD = process.env.EDGE_EVER_E2E_PASSWORD || "admin123";

// Local development (`bun run dev`) signs in with a session minted by
// `bun scripts/local-dev.mjs auth-session`, which allows several device
// sessions for the same account where the password login does not.
const authenticate = async (page: Page) => {
  const token = process.env.EDGE_EVER_E2E_SESSION_TOKEN?.trim();
  if (token) {
    await page.context().addCookies([{
      name: "edgeever_session",
      value: token,
      url: "http://127.0.0.1:5173",
    }]);
    return;
  }

  const response = await page.request.post("/api/v1/auth/login", {
    data: { username: E2E_USERNAME, password: E2E_PASSWORD },
  });
  expect(response.ok(), `login failed: ${response.status()} ${await response.text()}`).toBe(true);
};

test("attachment right-click opens resource actions instead of the note body menu", async ({ page }) => {
  test.setTimeout(60_000);
  await authenticate(page);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));

  const { notebooks } = await (await page.request.get("/api/v1/notebooks")).json();
  const hostCreated = await page.request.post("/api/v1/memos", { data: {
    notebookId: notebooks[0].id,
    title: `attachment-context-menu-host-${Date.now()}`,
    contentMarkdown: "资源宿主",
  } });
  expect(hostCreated.status()).toBe(201);
  const { memo: hostMemo } = await hostCreated.json() as { memo: { id: string } };

  let memoId: string | null = null;
  try {
    const uploaded = await page.request.post(`/api/v1/memos/${hostMemo.id}/resources`, {
      multipart: {
        file: { name: "brief.txt", mimeType: "text/plain", buffer: Buffer.from("attachment payload") },
      },
    });
    expect(uploaded.status()).toBe(201);
    const { resource } = await uploaded.json() as { resource: { id: string } };
    const resourceUrl = `/api/v1/resources/${resource.id}/blob`;

    const created = await page.request.post("/api/v1/memos", { data: {
      notebookId: notebooks[0].id,
      title: `attachment-context-menu-${Date.now()}`,
      // Paragraph two is the standalone attachment card; the surrounding text
      // stays plain body copy.
      contentMarkdown: `前文提到 附件：brief.txt ${resourceUrl} 的链接。\n\n[附件：brief.txt](${resourceUrl})\n\n收尾正文。`,
    } });
    expect(created.status()).toBe(201);
    const { memo } = await created.json() as { memo: { id: string } };
    memoId = memo.id;

    await page.goto("/");
    await page.getByRole("button", { name: "全部笔记", exact: true }).click();
    await page.locator(`[data-memo-id="${memo.id}"]`).locator("button").first().click();
    await page.getByRole("radio", { name: "编辑", exact: true }).click();

    const card = page.locator(".edgeever-file-viewer").first();
    await expect(card).toBeVisible();
    const box = (await card.boundingBox())!;
    // Click the card header, away from the in-card action buttons on the right.
    await page.mouse.click(box.x + 32, box.y + 20, { button: "right" });

    const menu = page.locator("[data-attachment-actions-menu]");
    await expect(menu).toBeVisible();
    await expect(menu.getByRole("menuitem")).toHaveCount(5);
    // The note body menu must not open on top of the attachment.
    await expect(page.getByRole("menuitem", { name: "复制纯文本", exact: true })).toHaveCount(0);

    // ProseMirror re-focuses the editor after a right click on a leaf node.
    await page.waitForTimeout(500);
    await expect(menu).toBeVisible();

    // A left click elsewhere still dismisses it.
    const trailingParagraph = page.locator(".ProseMirror p").last();
    const paragraphBox = (await trailingParagraph.boundingBox())!;
    await page.mouse.click(paragraphBox.x + 20, paragraphBox.y + paragraphBox.height / 2);
    await expect(menu).toHaveCount(0);

    // Note body text keeps the body menu: only attachments opt out of it.
    await page.mouse.click(paragraphBox.x + 20, paragraphBox.y + paragraphBox.height / 2, { button: "right" });
    await expect(page.getByRole("menuitem", { name: "复制纯文本", exact: true })).toBeVisible();
    await expect(menu).toHaveCount(0);
    await page.keyboard.press("Escape");

    expect(errors).toEqual([]);
  } finally {
    if (memoId) {
      await page.request.delete(`/api/v1/memos/${memoId}`);
      await page.request.delete(`/api/v1/memos/${memoId}?permanent=1`);
    }
    await page.request.delete(`/api/v1/memos/${hostMemo.id}`);
    await page.request.delete(`/api/v1/memos/${hostMemo.id}?permanent=1`);
  }
});
