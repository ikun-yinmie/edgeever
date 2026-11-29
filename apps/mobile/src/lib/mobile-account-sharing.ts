import { ApiRequestError, type CollaborationGroup, type FeedbackSubmitPayload, type GroupShareSummary } from "@edgeever/client";
import type { AuthUser } from "@edgeever/shared";

export const canAdministerMobileGroups = (user: AuthUser | null | undefined) =>
  user?.role === "owner" || user?.role === "admin";

export const canManageMobileShare = (
  user: AuthUser | null | undefined,
  group: Pick<CollaborationGroup, "myRole"> | undefined,
  share: Pick<GroupShareSummary, "authorUsername">,
) => Boolean(user && (canAdministerMobileGroups(user) || group?.myRole === "manager" || share.authorUsername === user.username));

// This UUID is an idempotency identifier, not an authentication secret.
export const createMobileFeedbackRequestId = () => "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (char) => {
  const nibble = Math.floor(Math.random() * 16);
  return (char === "x" ? nibble : (nibble & 3) | 8).toString(16);
});

export type MobileFeedbackOperation = { signature: string; requestId: string };
export const resolveMobileFeedbackOperation = (previous: MobileFeedbackOperation | null, payload: Omit<FeedbackSubmitPayload, "requestId">): MobileFeedbackOperation => {
  const signature = JSON.stringify(payload);
  return previous?.signature === signature ? previous : { signature, requestId: createMobileFeedbackRequestId() };
};

export const mobileSettingsRetrySeconds = (error: unknown) => {
  if (!(error instanceof ApiRequestError) || !error.details || typeof error.details !== "object") return 0;
  const value = "retryAfterSeconds" in error.details ? error.details.retryAfterSeconds : undefined;
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.ceil(value) : 0;
};

export const mobileAccountError = (error: unknown): string => {
  if (error instanceof ApiRequestError) {
    switch (error.code) {
      case "invalid_current_password": return "当前密码不正确";
      case "smtp_not_configured": return "本站尚未配置 SMTP 邮件服务，请联系管理员。";
      case "email_exists": return "此邮箱已被其他账户绑定。";
      case "email_code_invalid": return "验证码不正确，请重新输入。";
      case "email_code_expired": return "验证码已过期，请重新获取。";
      case "account_email_rate_limited":
      case "email_code_rate_limited":
      case "email_rate_limited":
      case "email_code_cooldown": return "验证码发送过于频繁，请稍后再试。";
      case "account_email_unavailable": return "此账户不支持管理绑定邮箱。";
      case "feedback_email_unverified":
      case "feedback_email_mismatch": return "请先绑定并验证账户邮箱，再提交反馈。";
      case "feedback_disabled": return "本站未开启反馈或尚未配置 SMTP 邮件服务，请联系管理员。";
      case "feedback_rate_limited": return "反馈已达到限额，请在倒计时结束后重试。草稿已保留。";
      case "feedback_busy": return "反馈服务繁忙，请稍后重试。草稿已保留。";
      case "email_delivery_failed": return "邮件发送失败，请稍后重试。";
      case "already_shared": return "此内容已经共享到该群组。";
    }
    if (error.status === 403 || error.status === 404) return "内容不存在或访问权限已变更，请刷新后重试。";
    if (error.status === 409) return "内容已发生变化，请刷新后重试。";
    if (error.status === 429) return "请求过于频繁，请稍后再试。";
  }
  return "操作失败，请检查网络后重试。";
};
