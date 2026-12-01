import { expect, test, type Page } from "@playwright/test";

const sourceToken = "s".repeat(43);
const targetToken = "t".repeat(43);
const linkedPath = `/share/${sourceToken}/linked/memo_linked`;

const mockPublicShares = async (page: Page) => {
  const state = {
    sourceLocked: false,
    targetLocked: false,
    revoked: false,
    shared: false,
    email: "author@example.com" as string | null,
    template: null as string | null,
  };
  const share = (title: string, linked = false) => ({
    title, theme: null, status: null, tags: [], updatedAt: "2026-11-30T08:00:00.000Z",
    sharedByName: "测试作者", memoShareTokens: {}, contentMarkdown: "",
    contentJson: {
      type: "doc",
      content: [{ type: "paragraph", content: [{
        type: "text", text: linked ? "未分享的内链" : "目标笔记正文",
        ...(linked ? { marks: [{ type: "link", attrs: { href: "#memo=memo_linked", target: "_self" } }] } : {}),
      }] }],
    },
  });
  await page.route("**/api/public/shares/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    const error = (code: string, message: string, status: number) => route.fulfill({ status, json: { error: { code, message } } });
    if (path === `/api/public/shares/${sourceToken}/unlock`) {
      state.sourceLocked = false;
      return route.fulfill({ json: { ok: true } });
    }
    if (path === `/api/public/shares/${targetToken}/unlock`) {
      state.targetLocked = false;
      return route.fulfill({ json: { ok: true } });
    }
    if (state.revoked) return error("not_found", "分享已失效", 404);
    if (path.startsWith(`/api/public/shares/${sourceToken}`) && state.sourceLocked) {
      return error("share_password_required", "Password required", 403);
    }
    if (path === `/api/public/shares/${sourceToken}/linked/memo_linked`) {
      return route.fulfill({ json: { linkedShare: state.shared
        ? { token: targetToken }
        : { token: null, memoTitle: "内链项目计划", authorName: "测试作者", authorEmail: state.email, messageTemplate: state.template },
      } });
    }
    if (path === `/api/public/shares/${sourceToken}`) return route.fulfill({ json: { share: share("来源笔记", true) } });
    if (path === `/api/public/shares/${targetToken}`) {
      if (state.targetLocked) return error("share_password_required", "Password required", 403);
      return route.fulfill({ json: { share: share("已分享的目标") } });
    }
    return error("not_found", "分享已失效", 404);
  });
  return state;
};

test.describe("public linked-note access", () => {
  test.setTimeout(120_000);

  test("opens the unshared notice with author email and returns to the source", async ({ page }) => {
    await mockPublicShares(page);
    await page.goto(`/share/${sourceToken}`);
    const link = page.getByRole("link", { name: "未分享的内链", exact: true });
    await expect(link).toHaveAttribute("href", linkedPath);
    await link.click();
    await expect(page.getByRole("heading", { name: "笔记尚未分享", exact: true })).toBeVisible();
    await expect(page.getByText("《内链项目计划》尚未分享，请联系作者「测试作者」。", { exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "author@example.com", exact: true })).toHaveAttribute("href", "mailto:author%40example.com");
    await expect(page.getByText("目标笔记正文", { exact: true })).toHaveCount(0);
    await page.getByRole("link", { name: "返回来源笔记", exact: true }).click();
    await expect(page.getByRole("heading", { name: "来源笔记", exact: true })).toBeVisible();
  });

  test("renders custom copy as text and omits the contact row when no email is bound", async ({ page }) => {
    const state = await mockPublicShares(page);
    state.email = null;
    state.template = "{memoTitle} 暂未开放。\n请联系 {authorName}。<img src=x onerror=alert(1)>";
    await page.goto(linkedPath);
    await expect(page.getByRole("heading", { name: "笔记尚未分享", exact: true })).toBeVisible();
    await expect(page.getByText("内链项目计划 暂未开放。\n请联系 测试作者。<img src=x onerror=alert(1)>", { exact: true })).toBeVisible();
    await expect(page.getByText("联系邮箱", { exact: true })).toHaveCount(0);
    await expect(page.locator('a[href^="mailto:"]')).toHaveCount(0);
    await expect(page.locator('img[src="x"]')).toHaveCount(0);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: test.info().outputPath("unshared-linked-note-mobile.png") });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });

  test("keeps the target share password gate after resolving a shared link", async ({ page }) => {
    const state = await mockPublicShares(page);
    state.shared = true;
    state.targetLocked = true;
    await page.goto(linkedPath);
    await expect(page).toHaveURL(`/share/${targetToken}`);
    await expect(page.getByText("目标笔记正文", { exact: true })).toHaveCount(0);
    await page.locator('input[type="password"]').fill("target-password");
    await page.locator('button[type="submit"]').click();
    await expect(page.getByRole("heading", { name: "已分享的目标", exact: true })).toBeVisible();
    await expect(page.getByText("目标笔记正文", { exact: true })).toBeVisible();
  });

  test("requires the source password before showing author information", async ({ page }) => {
    const state = await mockPublicShares(page);
    state.sourceLocked = true;
    await page.goto(linkedPath);
    await expect(page.locator('input[type="password"]')).toBeVisible();
    await expect(page.getByText("author@example.com", { exact: true })).toHaveCount(0);
    await page.locator('input[type="password"]').fill("source-password");
    await page.locator('button[type="submit"]').click();
    await expect(page.getByRole("heading", { name: "笔记尚未分享", exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "author@example.com", exact: true })).toBeVisible();
  });

  test("clears author information when a loaded source share is revoked", async ({ page }) => {
    const state = await mockPublicShares(page);
    await page.goto(linkedPath);
    await expect(page.getByRole("link", { name: "author@example.com", exact: true })).toBeVisible();
    state.revoked = true;
    await page.evaluate(() => window.dispatchEvent(new Event("offline")));
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(page.getByText("分享已失效", { exact: true })).toBeVisible();
    await expect(page.getByText("author@example.com", { exact: true })).toHaveCount(0);
    await expect(page.getByText("内链项目计划", { exact: true })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "返回来源笔记", exact: true })).toHaveCount(0);
  });

  test("does not show author information after the source share is revoked", async ({ page }) => {
    const state = await mockPublicShares(page);
    state.revoked = true;
    await page.goto(linkedPath);
    await expect(page.getByText("分享已失效", { exact: true })).toBeVisible();
    await expect(page.getByText("author@example.com", { exact: true })).toHaveCount(0);
    await expect(page.getByText("内链项目计划", { exact: true })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "返回来源笔记", exact: true })).toHaveCount(0);
  });
});
