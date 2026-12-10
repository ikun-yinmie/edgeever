import { expect, test } from "@playwright/test";
test.setTimeout(120_000);

test("announcement reaches admin, desktop and mobile web without refreshing on arrival", async ({ page }) => {
  await page.route("**/api/v1/public/announcement", (route) => route.fulfill({ json: { announcement: {
    revision: "test-revision", title: "Announcement browser fixture", content: "Plain text <script> stays visible", clientVersion: null, updatedAt: "2026-12-09T00:00:00Z",
  } } }));
  await page.goto("/");
  const notice = page.getByTestId("instance-announcement");
  await expect(notice).toContainText("Announcement browser fixture");
  await expect(notice).toContainText("Plain text <script> stays visible");
  await expect(notice.getByRole("button", { name: "同步并刷新", exact: true })).toBeVisible();
  expect(await page.evaluate(() => performance.getEntriesByType("navigation").length)).toBe(1);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(notice).toBeVisible();
  const box = await notice.boundingBox();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(391);
  await notice.getByRole("button", { name: "稍后", exact: true }).click();
  await expect(notice).toHaveCount(0);
  await page.goto("/admin");
  await page.getByRole("button", { name: "公告管理", exact: true }).last().click();
  await expect(page.getByLabel("公告内容", { exact: true })).toBeVisible();
  await expect(page.getByRole("switch", { name: "显示公告通知", exact: true })).toBeVisible();
});

test("failed or conflicting sync blocks reload, then a resolved retry refreshes once and confirms success", async ({ page }) => {
  await page.route("**/api/v1/public/announcement", (route) => route.fulfill({ json: { announcement: {
    revision: "test-retry", title: "Retry fixture", content: "Protect all notes", clientVersion: null, updatedAt: "2026-12-09T00:00:00Z",
  } } }));
  await page.goto("/");
  await expect(page.getByTestId("instance-announcement")).toBeVisible();
  // Seed durable queue state, not a second Vite/HMR module singleton.
  await page.evaluate(async () => {
    const session = await fetch("/api/v1/auth/session").then(response => response.json());
    const scope = `${location.origin}|${session.user?.id ?? "anonymous"}`;
    const now = new Date().toISOString();
    await new Promise<void>((resolve, reject) => {
      const open = indexedDB.open("edgeever-local");
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const transaction = db.transaction("syncQueue", "readwrite");
        transaction.objectStore("syncQueue").put({ id: "announcement-conflict-fixture", memoId: "announcement-conflict-fixture",
          scope, kind: "tag.rename", status: "conflict", payload: {}, attemptCount: 1,
          lastError: "fixture conflict", nextAttemptAt: null, claimId: null, createdAt: now, updatedAt: now });
        transaction.oncomplete = () => { db.close(); resolve(); };
        transaction.onerror = () => { db.close(); reject(transaction.error); };
      };
    });
    (window as any).__announcementBefore = performance.timeOrigin;
  });
  await page.getByTestId("instance-announcement").getByRole("button", { name: "同步并刷新", exact: true }).click();
  await expect(page.getByTestId("instance-announcement")).toContainText("有笔记同步冲突");
  expect(await page.evaluate(() => performance.timeOrigin === (window as any).__announcementBefore)).toBe(true);
  await page.evaluate(() => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open("edgeever-local");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const transaction = db.transaction("syncQueue", "readwrite");
      transaction.objectStore("syncQueue").delete("announcement-conflict-fixture");
      transaction.oncomplete = () => { db.close(); resolve(); };
      transaction.onerror = () => { db.close(); reject(transaction.error); };
    };
  }));
  await page.getByRole("button", { name: "处理后继续刷新", exact: true }).click();
  await expect(page.getByText("页面已刷新，笔记已安全同步。", { exact: true })).toBeVisible({ timeout: 60_000 });
  await page.reload();
  await expect(page.getByText("页面已刷新，笔记已安全同步。", { exact: true })).toHaveCount(0);
});
