import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const FIXTURE_DIR = fileURLToPath(new URL("./fixtures/office", import.meta.url));

const fixtureBuffer = (filename: string) => readFileSync(join(FIXTURE_DIR, filename));

const createAttachmentMemo = async (
  page: Page,
  input: { name: string; mimeType: string; buffer: Buffer },
) => {
  const notebooksResponse = await page.request.get("/api/v1/notebooks");
  expect(notebooksResponse.ok(), await notebooksResponse.text()).toBe(true);
  const { notebooks } = await notebooksResponse.json() as { notebooks: Array<{ id: string }> };
  const hostCreated = await page.request.post("/api/v1/memos", {
    data: {
      notebookId: notebooks[0]!.id,
      title: `office-preview-host-${Date.now()}`,
      contentMarkdown: "资源宿主",
    },
  });
  expect(hostCreated.status(), await hostCreated.text()).toBe(201);
  const { memo: hostMemo } = await hostCreated.json() as { memo: { id: string } };

  const uploaded = await page.request.post(`/api/v1/memos/${hostMemo.id}/resources`, {
    multipart: {
      file: { name: input.name, mimeType: input.mimeType, buffer: input.buffer },
    },
  });
  expect(uploaded.status(), await uploaded.text()).toBe(201);
  const { resource } = await uploaded.json() as { resource: { id: string } };
  const resourceUrl = `/api/v1/resources/${resource.id}/blob`;

  const created = await page.request.post("/api/v1/memos", {
    data: {
      notebookId: notebooks[0]!.id,
      title: `office-preview-${Date.now()}`,
      contentMarkdown: `[附件：${input.name}](${resourceUrl})`,
    },
  });
  expect(created.status(), await created.text()).toBe(201);
  const { memo } = await created.json() as { memo: { id: string } };
  return {
    memoId: memo.id,
    hostMemoId: hostMemo.id,
    resourceUrl,
    cleanup: async () => {
      for (const id of [memo.id, hostMemo.id]) {
        await page.request.delete(`/api/v1/memos/${id}`);
        await page.request.delete(`/api/v1/memos/${id}?permanent=1`);
      }
    },
  };
};

const openMemoEditor = async (page: Page, memoId: string) => {
  await page.goto("/");
  await page.getByRole("button", { name: "全部笔记", exact: true }).click();
  await page.locator(`[data-memo-id="${memoId}"]`).locator("button").first().click();
  await page.getByRole("radio", { name: "编辑", exact: true }).click();
  const card = page.locator(".edgeever-file-viewer").first();
  await expect(card).toBeVisible();
  return card;
};

test.describe("office attachment preview", () => {
  test("opens xlsx, xls and docx attachments in the in-browser preview page", async ({ page }) => {
    test.setTimeout(120_000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));

    const cases = [
      {
        name: "财务表.xlsx",
        mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        fixture: "财务表.xlsx",
        assert: async (popup: Page) => {
          await expect(popup.locator(".office-preview__sheet")).toContainText("金额");
          await expect(popup.locator(".office-preview__cell--numeric").first()).toHaveText("1.50");
          await popup.getByRole("tab", { name: "第二页" }).click();
          await expect(popup.locator(".office-preview__sheet")).toContainText("second-sheet-value");
        },
      },
      {
        name: "旧版报表.xls",
        mimeType: "application/vnd.ms-excel",
        fixture: "旧版报表.xls",
        assert: async (popup: Page) => {
          await expect(popup.locator(".office-preview__sheet")).toContainText("旧版参数");
          await expect(popup.locator(".office-preview__sheet")).toContainText("42");
        },
      },
      {
        name: "季度方案.docx",
        mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        fixture: "季度方案.docx",
        assert: async (popup: Page) => {
          await expect(popup.locator(".office-preview__document h1")).toHaveText("季度计划");
          await expect(popup.locator(".office-preview__document")).toContainText("这是 Word 预览测试段落。");
          await expect(popup.locator(".office-preview__document strong")).toHaveText("加粗文字");
        },
      },
    ];

    for (const item of cases) {
      const created = await createAttachmentMemo(page, {
        name: item.name,
        mimeType: item.mimeType,
        buffer: fixtureBuffer(item.fixture),
      });
      try {
        const card = await openMemoEditor(page, created.memoId);
        const externalLink = card.locator('a.pdf-viewer-action[aria-label="在外部打开"]');
        await expect(externalLink).toHaveCount(1);
        const [popup] = await Promise.all([
          page.waitForEvent("popup"),
          externalLink.click(),
        ]);
        await popup.waitForLoadState("domcontentloaded");
        await expect(popup).toHaveURL(/\/office-preview\.html\?src=.*&name=/);
        await item.assert(popup);
        await popup.close();
      } finally {
        await created.cleanup();
      }
    }

    expect(errors).toEqual([]);
  });

  test("right-click 在新窗口打开 also routes office files to the preview page", async ({ page }) => {
    test.setTimeout(90_000);
    const created = await createAttachmentMemo(page, {
      name: "财务表.xlsx",
      mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      buffer: fixtureBuffer("财务表.xlsx"),
    });
    try {
      const card = await openMemoEditor(page, created.memoId);
      const box = (await card.boundingBox())!;
      await page.mouse.click(box.x + 32, box.y + 20, { button: "right" });
      const menu = page.locator("[data-attachment-actions-menu]");
      await expect(menu).toBeVisible();
      const [popup] = await Promise.all([
        page.waitForEvent("popup"),
        menu.getByRole("menuitem", { name: "在新窗口打开", exact: true }).click(),
      ]);
      await expect(popup).toHaveURL(/\/office-preview\.html\?src=.*&name=/);
      await expect(popup.locator(".office-preview__sheet")).toContainText("金额");
      await popup.close();
    } finally {
      await created.cleanup();
    }
  });

  test("keeps hiding the external-open button for formats without a preview", async ({ page }) => {
    const created = await createAttachmentMemo(page, {
      name: "archive.rar",
      mimeType: "application/x-rar-compressed",
      buffer: Buffer.from("Rar!\u001A\u0007\u0000not-a-real-archive"),
    });
    try {
      const card = await openMemoEditor(page, created.memoId);
      await expect(card.locator('a.pdf-viewer-action[aria-label="在外部打开"]')).toHaveCount(0);
      await expect(card.locator("a[download]")).toHaveCount(1);
    } finally {
      await created.cleanup();
    }
  });
});
