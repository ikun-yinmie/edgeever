export type VerificationEmailPurpose = "registration" | "account";

export type VerificationEmailConfig = {
  verificationEmailSubject?: string | null;
  verificationEmailText?: string | null;
  siteName?: string | null;
};

export type FeedbackEmailContent = {
  content: string;
  replyTo?: string | null;
  systemInfo?: string | null;
  sender?: { accountId: string; username: string; email: string };
};

type EmailTemplateValues = {
  code: string;
  expiresMinutes: number;
  expiresSeconds: number;
  siteName: string;
};

type EmailLocale = { lang: "zh-CN" | "en"; isChinese: boolean };

const resolveLocale = (locale: string | null): EmailLocale => {
  const isChinese = !locale || locale.toLowerCase().startsWith("zh");
  return { lang: isChinese ? "zh-CN" : "en", isChinese };
};

const resolveSiteName = (siteName?: string | null) => siteName?.trim() || "EdgeEver";

export const getVerificationEmailTemplate = (
  locale: string | null,
  purpose: VerificationEmailPurpose = "registration",
): { subject: string; text: string } => {
  const { isChinese } = resolveLocale(locale);
  if (isChinese) {
    if (purpose === "account") {
      return {
        subject: "{siteName} 邮箱验证",
        text: "你正在验证或绑定 {siteName} 账号邮箱。\n\n验证码：{code}\n\n验证码将在 {expiresSeconds} 秒后失效。请勿向他人提供验证码。如果不是你本人的操作，请忽略这封邮件。",
      };
    }
    return {
      subject: "{siteName} 注册验证码",
      text: "你正在注册 {siteName}。\n\n验证码：{code}\n\n{expiresSeconds} 秒内有效。请勿向他人提供验证码。如果不是你本人的操作，请忽略这封邮件。",
    };
  }

  if (purpose === "account") {
    return {
      subject: "{siteName} account email verification",
      text: "You are verifying or binding your {siteName} account email.\n\nVerification code: {code}\n\nThe code expires in {expiresSeconds} seconds. Never share this code. If this was not you, ignore this email.",
    };
  }
  return {
    subject: "{siteName} registration verification code",
    text: "Someone is registering for {siteName} with this email address.\n\nVerification code: {code}\n\nThe code expires in {expiresSeconds} seconds. Never share this code. If this was not you, ignore this email.",
  };
};

const replaceTemplateTokens = (template: string, values: EmailTemplateValues) =>
  template.replace(/\{(code|expiresMinutes|expiresSeconds|siteName)\}/g, (_match, name: keyof EmailTemplateValues) => String(values[name]));

export const renderEmailTextTemplate = (template: string, values: EmailTemplateValues): string =>
  replaceTemplateTokens(template, values);

const escapeHtml = (value: string) => value
  .replaceAll("&", "&amp;")
  .replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;")
  .replaceAll("'", "&#39;");

const renderTemplateHtml = (template: string, values: EmailTemplateValues) => {
  const tokenPattern = /\{(code|expiresMinutes|expiresSeconds|siteName)\}/g;
  let html = "";
  let previousIndex = 0;
  for (const match of template.matchAll(tokenPattern)) {
    const index = match.index ?? 0;
    html += escapeHtml(template.slice(previousIndex, index));
    const token = match[1] as keyof EmailTemplateValues;
    const value = escapeHtml(String(values[token]));
    html += token === "code"
      ? `<span style="display:inline-block;padding:8px 14px;border:1px solid #d4e6dd;border-radius:8px;background-color:#f5faf7;color:#173b2b;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:24px;font-weight:700;letter-spacing:0.18em;user-select:all;-webkit-user-select:all">${value}</span>`
      : value;
    previousIndex = index + match[0].length;
  }
  return html + escapeHtml(template.slice(previousIndex));
};

const renderShell = (options: {
  lang: string;
  siteName: string;
  heading: string;
  content: string;
}) => `<!doctype html>
<html lang="${options.lang}">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${escapeHtml(options.heading)}</title>
</head>
<body style="margin:0;padding:0;background-color:#f3f6f5;color:#24352e;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;background-color:#f3f6f5;border-collapse:collapse;">
<tr><td align="center" style="padding:28px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;border-collapse:separate;border-spacing:0;background-color:#ffffff;border:1px solid #e3eae6;border-radius:12px;">
<tr><td style="padding:22px 28px;background-color:#16A06E;color:#ffffff;border-radius:12px 12px 0 0;font-size:18px;font-weight:700;line-height:1.4;">${escapeHtml(options.siteName)}</td></tr>
<tr><td style="padding:28px;">
<h1 style="margin:0 0 20px;color:#20382d;font-size:22px;line-height:1.35;font-weight:700;">${escapeHtml(options.heading)}</h1>
${options.content}
</td></tr>
</table>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;border-collapse:collapse;"><tr><td style="padding:16px 12px;color:#718078;text-align:center;font-size:12px;line-height:1.6;">${escapeHtml(options.siteName)}</td></tr></table>
</td></tr></table>
</body>
</html>`;

const verificationPurposeHeading = (locale: EmailLocale, purpose: VerificationEmailPurpose) => locale.isChinese
  ? purpose === "account" ? "邮箱验证" : "注册验证码"
  : purpose === "account" ? "Account email verification" : "Registration verification code";

export const renderVerificationEmail = (
  config: VerificationEmailConfig,
  code: string,
  locale: string | null,
  ttlSeconds = 600,
  purpose: VerificationEmailPurpose = "registration",
  options: { notice?: string } = {},
): { subject: string; text: string; html: string } => {
  const language = resolveLocale(locale);
  const siteName = resolveSiteName(config.siteName);
  const template = getVerificationEmailTemplate(locale, purpose);
  const values: EmailTemplateValues = {
    code,
    expiresMinutes: ttlSeconds / 60,
    expiresSeconds: ttlSeconds,
    siteName,
  };
  const subjectTemplate = config.verificationEmailSubject?.trim() ? config.verificationEmailSubject : template.subject;
  const textTemplate = config.verificationEmailText?.trim() ? config.verificationEmailText : template.text;
  const renderedText = renderEmailTextTemplate(textTemplate, values);
  const notice = options.notice || "";
  const text = notice ? `${notice}\n\n${renderedText}` : renderedText;
  const noticeHtml = notice
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;margin:0 0 20px;border-collapse:collapse;"><tr><td style="padding:14px 16px;border-left:4px solid #16A06E;border-radius:4px;background-color:#edf8f2;color:#174d35;font-size:14px;line-height:1.55;white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word;">${escapeHtml(notice)}</td></tr></table>`
    : "";
  const bodyHtml = `<div style="color:#35463d;font-size:15px;line-height:1.75;white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word;">${renderTemplateHtml(textTemplate, values)}</div>`;
  return {
    subject: renderEmailTextTemplate(subjectTemplate, values),
    text,
    html: renderShell({
      lang: language.lang,
      siteName,
      heading: verificationPurposeHeading(language, purpose),
      content: noticeHtml + bodyHtml,
    }),
  };
};

const formatFeedbackText = (feedback: FeedbackEmailContent) => [
  ...(feedback.sender ? [
    `Account / 账号: ${feedback.sender.username}`,
    `Account ID / 账号 ID: ${feedback.sender.accountId}`,
    `Verified email / 已验证邮箱: ${feedback.sender.email}`,
    "",
  ] : []),
  feedback.content,
  ...(feedback.systemInfo ? ["", "--- System information / 系统信息 ---", feedback.systemInfo] : []),
].join("\n");

const renderFeedbackSection = (heading: string, content: string) => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;margin:0 0 20px;border-collapse:collapse;"><tr><td style="padding:14px 16px;border:1px solid #e3eae6;border-radius:8px;vertical-align:top;"><h2 style="margin:0 0 10px;color:#53675d;font-size:13px;line-height:1.4;font-weight:700;">${escapeHtml(heading)}</h2><div style="color:#293b31;font-size:14px;line-height:1.65;white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word;">${escapeHtml(content)}</div></td></tr></table>`;

export const renderFeedbackEmail = (
  config: { siteName?: string | null },
  feedback: FeedbackEmailContent,
): { subject: string; text: string; html: string; replyTo?: string | null } => {
  const siteName = resolveSiteName(config.siteName);
  const senderFields = feedback.sender
    ? [
      `Account / 账号: ${feedback.sender.username}`,
      `Account ID / 账号 ID: ${feedback.sender.accountId}`,
      `Verified email / 已验证邮箱: ${feedback.sender.email}`,
    ].join("\n")
    : "";
  const bodyContent = [
    ...(feedback.sender ? [renderFeedbackSection("Sender / 发件人", senderFields)] : []),
    renderFeedbackSection("Feedback / 反馈", feedback.content),
    ...(feedback.systemInfo ? [renderFeedbackSection("System information / 系统信息", feedback.systemInfo)] : []),
  ].join("");
  return {
    subject: config.siteName?.trim() ? `${siteName} 用户反馈 / User feedback` : "EdgeEver 用户反馈 / User feedback",
    text: formatFeedbackText(feedback),
    html: renderShell({ lang: "en", siteName, heading: "Feedback / 用户反馈", content: bodyContent }),
    replyTo: feedback.replyTo,
  };
};
