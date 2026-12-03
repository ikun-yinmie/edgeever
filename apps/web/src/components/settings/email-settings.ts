import type { InstanceAdminSettings } from "@edgeever/client";

const SMTP_TEST_FIELDS = [
  "smtpHost", "smtpPort", "smtpSecure", "smtpUsername", "smtpFromAddress", "smtpFromName",
  "verificationEmailSubject", "verificationEmailText",
] as const satisfies readonly (keyof InstanceAdminSettings)[];

export const hasUnsavedSmtpSettings = (
  draft: InstanceAdminSettings,
  saved: InstanceAdminSettings | null,
  password: string,
) => !saved || Boolean(password) || SMTP_TEST_FIELDS.some((field) => draft[field] !== saved[field]);

export const getSmtpSettingsError = ({ smtpHost, smtpPort, smtpSecure }: Pick<InstanceAdminSettings, "smtpHost" | "smtpPort" | "smtpSecure">) => {
  if (!smtpHost?.trim() && smtpPort === null) return null;
  // A blank port uses the same 587 fallback as the server.
  const port = smtpPort ?? 587;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return "adminConsole.smtpPortInvalid";
  if ([993, 995, 143, 110].includes(port)) return "adminConsole.smtpReceivingPortError";
  if (port === 465 && !smtpSecure) return "adminConsole.smtpPort465Error";
  if (port === 587 && smtpSecure) return "adminConsole.smtpPort587Error";
  return null;
};

export const hasCustomVerificationTemplate = (settings: {
  verificationEmailSubject?: string | null;
  verificationEmailText?: string | null;
}) => Boolean(settings.verificationEmailSubject?.trim() || settings.verificationEmailText?.trim());

export const insertVerificationVariable = (
  text: string, variable: string, start: number | null, end: number | null,
) => {
  const from = Math.max(0, Math.min(text.length, start ?? text.length));
  const to = Math.max(from, Math.min(text.length, end ?? from));
  return { value: text.slice(0, from) + variable + text.slice(to), caret: from + variable.length };
};

export const getVerificationTemplateErrors = (subject: string, text: string) => ({
  subject: subject.length > 200 || /[\r\n]/.test(subject) || subject.includes("{code}")
    ? "adminConsole.verificationEmailSubjectError" : null,
  text: text.length > 10000 || (text.trim() !== "" && !text.includes("{code}"))
    ? "adminConsole.verificationEmailTextError" : null,
} as const);

export const getVerificationPreviewValues = ({ codeTtlSeconds, siteName }: Pick<InstanceAdminSettings, "codeTtlSeconds" | "siteName">) => ({
  code: "123456",
  expiresMinutes: Math.max(30, codeTtlSeconds) / 60,
  siteName: siteName?.trim() || "EdgeEver",
});

export const previewVerificationTemplate = (
  template: string,
  values: { code: string; expiresMinutes: number; siteName: string },
) => template.replace(/\{(code|expiresMinutes|siteName)\}/g, (_, key: keyof typeof values) => String(values[key]));
