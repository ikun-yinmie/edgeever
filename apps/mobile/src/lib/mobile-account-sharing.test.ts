import { describe, expect, test } from "bun:test";
import { ApiRequestError } from "@edgeever/client";
import type { AuthUser } from "@edgeever/shared";
import { canAdministerMobileGroups, canManageMobileShare, mobileAccountError, mobileSettingsRetrySeconds, resolveMobileFeedbackOperation } from "./mobile-account-sharing";
import { clearMobileSettingsQueryClient, createMobileSettingsQueryClient } from "./mobile-settings-cache";

const user = { id: "user-a", username: "alice", displayName: null, role: "member" } satisfies AuthUser;

describe("mobile account and sharing permissions", () => {
  test("only instance administrators manage groups; managers and authors manage shares", () => {
    expect(canAdministerMobileGroups(user)).toBe(false);
    expect(canAdministerMobileGroups({ ...user, role: "admin" })).toBe(true);
    expect(canAdministerMobileGroups({ ...user, role: "owner" })).toBe(true);
    expect(canManageMobileShare(user, { myRole: "member" }, { authorUsername: "bob" })).toBe(false);
    expect(canManageMobileShare(user, { myRole: "manager" }, { authorUsername: "bob" })).toBe(true);
    expect(canManageMobileShare(user, { myRole: "member" }, { authorUsername: "alice" })).toBe(true);
    expect(canManageMobileShare({ ...user, role: "admin" }, undefined, { authorUsername: null })).toBe(true);
    expect(canManageMobileShare(null, { myRole: "manager" }, { authorUsername: "alice" })).toBe(false);
  });

  test("feedback retry reuses the operation ID, edits create a fresh ID", () => {
    const payload = { content: "Feedback", replyTo: "verified@example.com", systemInfo: null };
    const first = resolveMobileFeedbackOperation(null, payload);
    expect(first.requestId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(resolveMobileFeedbackOperation(first, { ...payload })).toBe(first);
    expect(resolveMobileFeedbackOperation(first, { ...payload, content: "New feedback" }).requestId).not.toBe(first.requestId);
    expect(resolveMobileFeedbackOperation(first, { ...payload, replyTo: "new@example.com" }).requestId).not.toBe(first.requestId);
  });

  test("SMTP, verified-email and quota errors explain why actions are blocked", () => {
    expect(mobileAccountError(new ApiRequestError("opaque", 400, "smtp_not_configured"))).toContain("SMTP");
    expect(mobileAccountError(new ApiRequestError("opaque", 403, "feedback_email_unverified"))).toContain("绑定并验证");
    expect(mobileAccountError(new ApiRequestError("opaque", 429, "feedback_rate_limited"))).toContain("限额");
    expect(mobileAccountError(new ApiRequestError("opaque", 429, "account_email_rate_limited"))).toContain("验证码");
    expect(mobileAccountError(new ApiRequestError("private content", 403))).not.toContain("private content");
    expect(mobileSettingsRetrySeconds(new ApiRequestError("limit", 429, "feedback_rate_limited", { retryAfterSeconds: 12.5 }))).toBe(13);
    for (const retryAfterSeconds of [-10, "30", Infinity, NaN]) expect(mobileSettingsRetrySeconds(new ApiRequestError("limit", 429, "feedback_rate_limited", { retryAfterSeconds }))).toBe(0);
  });
});

describe("ephemeral settings cache", () => {
  test("separate accounts and workspace cache cannot read shared query data", () => {
    const accountA = createMobileSettingsQueryClient();
    const accountB = createMobileSettingsQueryClient();
    const personal = createMobileSettingsQueryClient();
    const key = ["native-sharing", "memo", "memo-a"];
    accountA.setQueryData(key, { privateSharedContent: "Account A" });
    expect(accountB.getQueryData(key)).toBeUndefined();
    expect(personal.getQueryData(key)).toBeUndefined();
    clearMobileSettingsQueryClient(accountA);
    expect(accountA.getQueryCache().getAll()).toHaveLength(0);
    clearMobileSettingsQueryClient(accountB);
    clearMobileSettingsQueryClient(personal);
  });

  test("closing or switching account cancels a late query result", async () => {
    const cache = createMobileSettingsQueryClient();
    let complete!: (value: string) => void;
    const request = cache.fetchQuery({ queryKey: ["native-sharing", "memo"], queryFn: () => new Promise<string>((resolve) => { complete = resolve; }) }).catch(() => undefined);
    clearMobileSettingsQueryClient(cache);
    complete("late private content");
    await request;
    expect(cache.getQueryCache().getAll()).toHaveLength(0);
  });
});
