import { expect, test, type APIRequestContext } from "@playwright/test";
import type { MemoDetail, MemoShare, TiptapDoc } from "@edgeever/shared";

const getShare = async (request: APIRequestContext, memoId: string): Promise<MemoShare | null> => {
  const response = await request.get(`/api/v1/memos/${memoId}/share`);
  expect(response.ok()).toBe(true);
  return (await response.json()).share;
};

test("creates linked shares in one request and revokes only the last dependent share", async ({ page, request, context }) => {
  test.setTimeout(240_000);
  const created: string[] = [];
  const suffix = Date.now();
  const createMemo = async (name: string, targets: MemoDetail[] = []): Promise<MemoDetail> => {
    const contentJson: TiptapDoc = {
      type: "doc",
      content: [{
        type: "paragraph",
        content: targets.length
          ? targets.flatMap((target, index) => [
            ...(index ? [{ type: "text", text: " / " }] : []),
            { type: "text", text: target.title ?? target.id, marks: [{ type: "link", attrs: { href: `#memo=${target.id}` } }] },
          ])
          : [{ type: "text", text: `Private test content ${name}` }],
      }],
    };
    const response = await request.post("/api/v1/memos", {
      data: { notebookId: "nb_inbox", title: `linked-share-live-${suffix}-${name}`, contentJson, contentMarkdown: "" },
    });
    expect(response.ok()).toBe(true);
    const memo: MemoDetail = (await response.json()).memo;
    created.push(memo.id);
    return memo;
  };

  try {
    const automatic = await createMemo("automatic");
    const independent = await createMemo("independent");
    const missing = await createMemo("unshared");
    const source = await createMemo("source", [automatic, independent, missing]);
    const otherSource = await createMemo("other-source", [automatic]);
    expect((await request.post(`/api/v1/memos/${independent.id}/share`, { data: {} })).ok()).toBe(true);
    const independentShare = await getShare(request, independent.id);
    expect(independentShare?.independent).toBe(true);

    await page.goto(`/?openMemo=${source.id}`);
    await expect(page.getByRole("textbox", { name: "无标题笔记", exact: true })).toHaveValue(source.title ?? "", { timeout: 60_000 });
    await page.getByRole("button", { name: "笔记更多操作", exact: true }).click();
    await page.getByRole("menuitem", { name: "分享笔记", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "分享笔记", exact: true });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("tab", { name: "公开链接", exact: true }).click();
    await expect(dialog.getByRole("checkbox", { name: new RegExp(independent.title!) })).toBeDisabled();
    await dialog.getByRole("checkbox", { name: automatic.title!, exact: true }).check();
    const createRequest = page.waitForRequest((response) => response.method() === "POST"
      && new URL(response.url()).pathname === `/api/v1/memos/${source.id}/share`);
    await dialog.getByRole("button", { name: "创建分享链接", exact: true }).click();
    expect((await createRequest).postDataJSON()).toEqual({ linkedMemoIds: [automatic.id] });
    await expect(dialog.getByRole("button", { name: "取消分享", exact: true })).toBeVisible();
    const sourceShare = await getShare(request, source.id);
    const automaticShare = await getShare(request, automatic.id);
    expect(sourceShare?.independent).toBe(true);
    expect(automaticShare?.independent).toBe(false);
    expect(await getShare(request, missing.id)).toBeNull();
    expect((await getShare(request, independent.id))?.token).toBe(independentShare?.token);

    const publicPage = await context.newPage();
    await publicPage.goto(`/share/${sourceShare!.token}`);
    const [linkedPage] = await Promise.all([
      publicPage.waitForEvent("popup"),
      publicPage.getByRole("link", { name: missing.title!, exact: true }).click(),
    ]);
    await expect(linkedPage.getByRole("heading", { name: "笔记尚未分享", exact: true })).toBeVisible();
    await expect(linkedPage.getByText(new RegExp(missing.title!))).toBeVisible();
    await expect(linkedPage.getByText("Private test content unshared", { exact: true })).toHaveCount(0);

    expect((await request.post(`/api/v1/memos/${otherSource.id}/share`, { data: { linkedMemoIds: [automatic.id] } })).ok()).toBe(true);
    const candidatesResponse = await request.get(`/api/v1/memos/${otherSource.id}/share-linked-memos`);
    expect(candidatesResponse.ok()).toBe(true);
    expect((await candidatesResponse.json()).candidates).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: automatic.id, alreadyShared: true, independent: false }),
    ]));
    await page.bringToFront();
    await dialog.getByRole("button", { name: "取消分享", exact: true }).click();
    await expect(dialog.getByRole("button", { name: "创建分享链接", exact: true })).toBeVisible();
    expect(await getShare(request, source.id)).toBeNull();
    expect((await getShare(request, automatic.id))?.token).toBe(automaticShare?.token);
    expect((await getShare(request, independent.id))?.token).toBe(independentShare?.token);

    const lastRevoke = await request.delete(`/api/v1/memos/${otherSource.id}/share`);
    expect(lastRevoke.ok()).toBe(true);
    expect((await lastRevoke.json()).revokedMemoIds).toEqual([automatic.id]);
    expect(await getShare(request, automatic.id)).toBeNull();
    expect((await getShare(request, independent.id))?.token).toBe(independentShare?.token);
    expect((await request.get(`/api/public/shares/${automaticShare!.token}`)).status()).toBe(404);
    await linkedPage.reload();
    await expect(linkedPage.getByRole("heading", { name: "这篇分享笔记不可用", exact: true })).toBeVisible();
    await expect(linkedPage.getByText(new RegExp(missing.title!))).toHaveCount(0);
  } finally {
    for (const memoId of created.reverse()) {
      expect((await request.delete(`/api/v1/memos/${memoId}/share`)).ok()).toBe(true);
      expect((await request.delete(`/api/v1/memos/${memoId}`)).ok()).toBe(true);
    }
  }
});

test("exposes the linked-note message in the existing admin message settings", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto("/admin");
  await page.getByRole("button", { name: "提示文案", exact: true }).click();
  const message = page.getByRole("textbox", { name: "内链笔记未分享提示", exact: true });
  await expect(message).toBeVisible();
  await expect(message).toHaveAttribute("maxlength", "500");
  await expect(message).toHaveAttribute("placeholder", "《{memoTitle}》尚未分享，请联系作者「{authorName}」。");
  await expect(page.getByText("支持 {memoTitle}（笔记标题）和 {authorName}（作者名称）占位符。邮箱由系统另行展示；留空使用默认提示。", { exact: true })).toBeVisible();
});
