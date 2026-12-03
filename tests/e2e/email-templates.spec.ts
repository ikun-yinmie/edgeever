import { expect, test, type Page } from "@playwright/test";

// Isolated production UI: every API call is intercepted; no account, database or SMTP is used.
test.use({ storageState: { cookies: [], origins: [] } });

const openEmailSettings = async (page: Page, initial: Record<string, unknown> = {}) => {
  const state = {
    settings: {
      registrationEnabled: true, registrationCodeRequired: true, registrationInviteRequired: false,
      codeTtlSeconds: 90, codeResendCooldownSeconds: 60, smtpHost: "smtp.example.test",
      smtpPort: 587, smtpSecure: false, smtpUsername: "sender", smtpFromAddress: "sender@example.test",
      smtpFromName: "Example", verificationEmailSubject: null, verificationEmailText: null,
      abuseGuardEnabled: true, codeIpHourlyLimit: 10, codeIpDailyLimit: 50,
      feedbackEnabled: false, feedbackRecipientEmail: null, contactEmail: null,
      siteName: "Example Notes", siteDescription: null, siteIcon: null, ...initial,
    },
    patches: [] as Record<string, unknown>[], tests: [] as unknown[], failure: false,
  };
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    const json = (value: unknown, status = 200) => route.fulfill({ status, json: value });
    if (path === "/api/v1/admin/instance-settings") {
      if (route.request().method() === "PATCH") {
        state.patches.push(route.request().postDataJSON());
        if (state.failure) return json({ error: { code: "unavailable", message: "Save failed" } }, 503);
        Object.assign(state.settings, route.request().postDataJSON());
      }
      return json({ settings: state.settings });
    }
    if (path === "/api/v1/admin/smtp/test") {
      state.tests.push(route.request().postDataJSON());
      return json({ ok: true, accepted: true });
    }
    if (path === "/api/v1/auth/session") return json({ authRequired: true, authenticated: true, demoMode: false,
      user: { id: "email-preview-owner", username: "preview", displayName: "Preview owner", role: "owner", accountType: "user" } });
    if (path === "/api/v1/public/registration") return json({ registration: { enabled: false } });
    if (path === "/api/health") return json({ ok: true });
    if (path === "/api/v1/notebooks") return json({ notebooks: [] });
    if (path === "/api/v1/memos") return json({ memos: [], totalCount: 0, nextCursor: null });
    if (path === "/api/v1/sync/bootstrap") return json({ notebooks: [], memos: [], snapshotCursor: 0, syncIdentity: "email-preview", totalCount: 0, nextAfterId: null });
    if (path === "/api/v1/sync/changes") return json({ changes: [], cursor: 0, serverCursor: 0, syncIdentity: "email-preview", hasMore: false });
    if (path === "/api/v1/tags") return json({ tags: [] });
    if (path === "/api/v1/shared-with-me") return json({ groups: [], notebooks: [], memos: [], sharedByMe: [] });
    if (path === "/api/v1/memo-link-shares") return json({ shares: [] });
    return json({ error: { code: "NOT_FOUND", message: "Outside email preview fixture" } }, 404);
  });
  await page.goto("/admin");
  await page.getByRole("button", { name: "邮件服务", exact: true }).click();
  return state;
};

for (const viewport of [{ name: "desktop", width: 1440, height: 1000 }, { name: "phone", width: 390, height: 844 }]) {
  test.describe(`email templates ${viewport.name}`, () => {
    test.use({ viewport });
    test("shows real defaults, edits variables and resets only after an explicit save", async ({ page }) => {
      const state = await openEmailSettings(page);
      const section = page.getByRole("region", { name: "验证码邮件模板", exact: true });
      await expect(section.getByText("系统默认", { exact: true })).toBeVisible();
      const subject = section.getByRole("textbox", { name: "验证码邮件主题", exact: true });
      const body = section.getByRole("textbox", { name: "验证码邮件正文（纯文本）", exact: true });
      await expect(subject).toHaveValue(/\{siteName\}/);
      await expect(body).toHaveValue(/\{code\}/);
      await expect(body).toHaveAttribute("readonly", "");
      const preview = section.frameLocator('iframe[title="邮件 HTML 预览"]');
      await expect(preview.locator("body")).toContainText("Example Notes");
      await expect(preview.locator("body")).toContainText("123456");
      await expect(preview.locator("body")).toContainText("90");
      await section.getByRole("button", { name: "绑定邮箱", exact: true }).click();
      await expect(preview.locator("body")).toContainText("绑定");
      await section.getByRole("button", { name: "基于默认模板编辑", exact: true }).click();
      await expect(section.getByText("站点自定义", { exact: true })).toBeVisible();
      await expect(body).not.toHaveAttribute("readonly", "");
      await body.fill("Hi {code} <img src=x onerror=alert(1)>\n到期：");
      await body.press("End");
      await section.getByRole("button", { name: "插入 {expiresSeconds}", exact: true }).click();
      await expect(body).toHaveValue(/到期：\{expiresSeconds\}$/);
      await expect(preview.locator("body")).toContainText("Hi 123456 <img src=x onerror=alert(1)>");
      await expect(preview.locator("img,script")).toHaveCount(0);
      await expect(page.getByRole("button", { name: "发送 SMTP 测试邮件", exact: true })).toBeDisabled();
      expect(state.patches).toHaveLength(0);
      await page.getByRole("button", { name: "保存", exact: true }).click();
      await expect.poll(() => state.settings.verificationEmailText).toContain("{expiresSeconds}");
      await page.reload();
      await page.getByRole("button", { name: "邮件服务", exact: true }).click();
      await expect(body).toHaveValue(/Hi \{code\}/);
      await section.getByRole("button", { name: "恢复默认模板", exact: true }).click();
      await expect(section.getByText("系统默认", { exact: true })).toBeVisible();
      expect(state.settings.verificationEmailText).toContain("Hi");
      await page.getByRole("button", { name: "保存", exact: true }).click();
      await expect.poll(() => state.settings.verificationEmailText).toBe("");
      await section.getByRole("button", { name: "纯文本预览", exact: true }).click();
      await expect(section.getByTestId("email-plain-preview")).toContainText("123456");
      await section.getByRole("button", { name: "HTML 预览", exact: true }).click();
      await expect(preview.locator("body")).toContainText("123456");
      expect(await preview.locator("body").evaluate((body) => body.scrollWidth <= body.clientWidth + 1)).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await section.screenshot({ path: test.info().outputPath(`email-template-${viewport.name}.png`) });
      expect(state.tests).toHaveLength(0);
    });

    test("preserves independent legacy overrides, validation and failed-save drafts", async ({ page }) => {
      const state = await openEmailSettings(page, { verificationEmailSubject: "Existing {siteName}", verificationEmailText: "" });
      const section = page.getByRole("region", { name: "验证码邮件模板", exact: true });
      const body = section.getByRole("textbox", { name: "验证码邮件正文（纯文本）", exact: true });
      await expect(section.getByRole("textbox", { name: "验证码邮件主题", exact: true })).toHaveValue("Existing {siteName}");
      await expect(body).toHaveValue("");
      const preview = section.frameLocator('iframe[title="邮件 HTML 预览"]');
      await expect(preview.locator("body")).toContainText("123456");
      await body.fill("no code");
      await expect(page.getByRole("button", { name: "保存", exact: true })).toBeDisabled();
      await body.fill("Legacy {code}\n{siteName}");
      state.failure = true;
      await page.getByRole("button", { name: "保存", exact: true }).click();
      await expect(page.getByText("Save failed", { exact: true })).toBeVisible();
      await expect(body).toHaveValue("Legacy {code}\n{siteName}");
      expect(state.settings.verificationEmailText).toBe("");
      await expect(preview.locator("body")).toContainText("Legacy 123456");
    });
  });
}
