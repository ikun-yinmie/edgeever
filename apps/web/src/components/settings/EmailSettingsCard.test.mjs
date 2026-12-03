import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createInstance } from "i18next";
import { ApiRequestError, createEdgeEverClient } from "@edgeever/client";
import { enUS } from "../../../../../packages/shared/src/i18n/en-US.ts";
import { ja } from "../../../../../packages/shared/src/i18n/ja.ts";
import { zhCN } from "../../../../../packages/shared/src/i18n/zh-CN.ts";
import * as emailSettings from "./email-settings.ts";
import { getSmtpSettingsError, getVerificationPreviewValues, getVerificationTemplateErrors, hasUnsavedSmtpSettings, previewVerificationTemplate } from "./email-settings.ts";

// The editor must distinguish inherited defaults from an explicit site override.
describe("verification template editing", () => {
  test("detects independent defaults without treating blank or legacy null values as custom", () => {
    expect(typeof emailSettings.hasCustomVerificationTemplate).toBe("function");
    const custom = emailSettings.hasCustomVerificationTemplate;
    expect(custom({ verificationEmailSubject: null, verificationEmailText: "  " })).toBe(false);
    expect(custom({ verificationEmailSubject: "Verify", verificationEmailText: "" })).toBe(true);
    expect(custom({ verificationEmailSubject: "", verificationEmailText: "{code}" })).toBe(true);
  });

  test("inserts a variable at the saved selection without losing surrounding text", () => {
    expect(typeof emailSettings.insertVerificationVariable).toBe("function");
    expect(emailSettings.insertVerificationVariable("Hello world!", "{code}", 6, 11)).toEqual({ value: "Hello {code}!", caret: 12 });
    expect(emailSettings.insertVerificationVariable("Text", "{siteName}", null, null)).toEqual({ value: "Text{siteName}", caret: 14 });
  });
});

const source = ["./EmailSettingsCard.tsx", "./VerificationEmailTemplateEditor.tsx"].map((path) => readFileSync(new URL(path, import.meta.url), "utf8")).join("\n");
const saved = {
  smtpHost: "smtp.example.com", smtpPort: 587, smtpSecure: false, smtpUsername: "sender@example.com",
  smtpFromAddress: "sender@example.com", smtpFromName: "Site", verificationEmailSubject: "", verificationEmailText: "",
};

describe("admin email settings validation", () => {
  test.each([993, 995, 143, 110])("rejects receiving port %s", (smtpPort) => {
    expect(getSmtpSettingsError({ ...saved, smtpPort })).toBe("adminConsole.smtpReceivingPortError");
  });

  test("requires direct TLS for 465 and STARTTLS for 587, including its blank-port fallback", () => {
    expect(getSmtpSettingsError({ ...saved, smtpPort: 465 })).toBe("adminConsole.smtpPort465Error");
    expect(getSmtpSettingsError({ ...saved, smtpPort: 465, smtpSecure: true })).toBeNull();
    expect(getSmtpSettingsError({ ...saved, smtpSecure: true })).toBe("adminConsole.smtpPort587Error");
    expect(getSmtpSettingsError({ ...saved, smtpPort: null, smtpSecure: true })).toBe("adminConsole.smtpPort587Error");
    expect(getSmtpSettingsError(saved)).toBeNull();
    expect(getSmtpSettingsError({ ...saved, smtpPort: 2525 })).toBeNull();
  });

  test.each([0, -1, 65536, 465.5, NaN])("rejects invalid port %s", (smtpPort) => {
    expect(getSmtpSettingsError({ ...saved, smtpPort })).toBe("adminConsole.smtpPortInvalid");
  });

  test("allows an unconfigured SMTP sender so other email settings can be saved", () => {
    expect(getSmtpSettingsError({ smtpHost: null, smtpPort: null, smtpSecure: true })).toBeNull();
  });

  test("requires saved configuration, including password edits and template edits, before testing", () => {
    expect(hasUnsavedSmtpSettings(saved, saved, "")).toBe(false);
    expect(hasUnsavedSmtpSettings(saved, null, "")).toBe(true);
    expect(hasUnsavedSmtpSettings(saved, saved, "new-password")).toBe(true);
    for (const [field, value] of Object.entries({
      smtpHost: "other.example.com", smtpPort: 465, smtpSecure: true, smtpUsername: "other",
      smtpFromAddress: "other@example.com", smtpFromName: "Other", verificationEmailSubject: "Verify {siteName}",
      verificationEmailText: "Your code: {code}",
    })) {
      expect(hasUnsavedSmtpSettings({ ...saved, [field]: value }, saved, "")).toBe(true);
    }
    expect(hasUnsavedSmtpSettings({ ...saved, feedbackEnabled: true }, saved, "")).toBe(false);
  });

  test("accepts independent defaults and requires the code only in custom bodies", () => {
    expect(getVerificationTemplateErrors("", "")).toEqual({ subject: null, text: null });
    expect(getVerificationTemplateErrors("Verify {siteName}", "{code} · {expiresMinutes}")).toEqual({ subject: null, text: null });
    expect(getVerificationTemplateErrors("", "Missing code").text).toBe("adminConsole.verificationEmailTextError");
    expect(getVerificationTemplateErrors("", "{code}" + "x".repeat(9994)).text).toBeNull();
    expect(getVerificationTemplateErrors("", "{code}" + "x".repeat(9995)).text).toBe("adminConsole.verificationEmailTextError");
  });

  test.each(["Code {code}", "Subject\rInjected", "Subject\nInjected", "x".repeat(201)])("rejects unsafe or long subject %#", (subject) => {
    expect(getVerificationTemplateErrors(subject, "{code}").subject).toBe("adminConsole.verificationEmailSubjectError");
  });

  test.each([[30, 0.5], [60, 1], [90, 1.5], [600, 10]])("previews the exact lifetime for %s seconds", (codeTtlSeconds, expiresMinutes) => {
    expect(getVerificationPreviewValues({ codeTtlSeconds, siteName: " Example " })).toEqual({ code: "123456", expiresMinutes, siteName: "Example" });
    expect(getVerificationPreviewValues({ codeTtlSeconds, siteName: null }).siteName).toBe("EdgeEver");
  });

  test("previews variables in one pass, preserving plain text and line breaks", () => {
    expect(previewVerificationTemplate("{siteName}\n{code} / {expiresMinutes} / {code}\n<b>text</b>", {
      code: "123456", expiresMinutes: 10, siteName: "A {code} site",
    })).toBe("A {code} site\n123456 / 10 / 123456\n<b>text</b>");
  });
});

describe("SMTP test client contract", () => {
  test("posts only the recipient and preserves the SMTP acceptance response", async () => {
    const requests = [];
    const client = createEdgeEverClient({ baseUrl: "https://notes.example", fetch: async (url, init) => {
      requests.push({ url, method: init.method, body: JSON.parse(init.body) });
      return Response.json({ ok: true, accepted: true });
    } });
    expect(await client.testSmtp({ to: "recipient@example.com" })).toEqual({ ok: true, accepted: true });
    expect(requests).toEqual([{ url: "https://notes.example/api/v1/admin/smtp/test", method: "POST", body: { to: "recipient@example.com" } }]);
  });

  test("propagates the real backend failure for display", async () => {
    const client = createEdgeEverClient({ fetch: async () => Response.json({ error: { code: "smtp_test_failed", message: "SMTP AUTH failed (535)" } }, { status: 502 }) });
    try {
      await client.testSmtp({ to: "recipient@example.com" });
      throw new Error("Expected SMTP rejection");
    } catch (error) {
      expect(error).toBeInstanceOf(ApiRequestError);
      expect(error.message).toBe("SMTP AUTH failed (535)");
      expect(error.status).toBe(502);
    }
  });
});

describe("email settings UI translations", () => {
  test.each([["zh-CN", zhCN], ["en-US", enUS], ["ja", ja]])("resolves SMTP and template copy and placeholders in %s", async (locale, catalog) => {
    const i18n = createInstance();
    await i18n.init({ lng: locale, resources: { [locale]: { translation: catalog } } });
    const keys = [...source.matchAll(/adminConsole\.(smtp\w+|verificationEmail\w+)/g)].map((match) => match[0]);
    for (const key of keys) expect(i18n.exists(key)).toBe(true);
    const variables = i18n.t("adminConsole.verificationEmailVariables");
    for (const placeholder of ["{code}", "{expiresMinutes}", "{siteName}"]) expect(variables).toContain(placeholder);
    const accepted = i18n.t("adminConsole.smtpTestAccepted", { to: "recipient@example.com" });
    expect(accepted).toContain("recipient@example.com");
    expect(accepted).not.toContain("{{");
    expect(i18n.t("adminConsole.smtpTestFailed", { detail: "SMTP 535" })).toContain("SMTP 535");
    expect(i18n.t("adminConsole.verificationEmailPreviewHint", { code: "123456", expiresMinutes: 10, siteName: "Example" })).toContain("Example");
  });
});
