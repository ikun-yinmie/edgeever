import { useState } from "react";
import { z } from "zod";
import { useTranslation } from "react-i18next";
import { Mail } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { LoadingIndicator } from "@/components/ui/LoadingIndicator";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { api, type InstanceAdminSettings } from "@/lib/api";
import { cn } from "@/lib/utils";
import { getSmtpSettingsError, getVerificationPreviewValues, getVerificationTemplateErrors, hasUnsavedSmtpSettings, previewVerificationTemplate } from "./email-settings";
import { AdminSettingsSaveFooter } from "./AdminSettingsSaveFooter";
import { useInstanceAdminSettings } from "./useInstanceAdminSettings";
import {
  SETTINGS_CARD_DESCRIPTION_CLASSNAME,
  SETTINGS_CARD_HEADER_CLASSNAME,
  SETTINGS_CARD_ICON_CLASSNAME,
  SETTINGS_CARD_TITLE_CLASSNAME,
} from "./settings-ui";

const SECTION_CLASSNAME = "text-xs font-bold uppercase tracking-wide text-slate-500";

const Field = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <label className="block space-y-1.5">
    <span className="text-xs font-semibold text-slate-600">{label}</span>
    {children}
  </label>
);

/** SMTP sender plus the send-rate limits that guard the verification endpoint. */
export const EmailSettingsCard = () => {
  const { t } = useTranslation();
  const { draft, savedSettings, isLoading, isSaving, savedAt, saveError, update, save } = useInstanceAdminSettings();
  const [smtpPassword, setSmtpPassword] = useState("");
  const [testRecipient, setTestRecipient] = useState("");
  const [isTesting, setIsTesting] = useState(false);
  const [testRecipientInvalid, setTestRecipientInvalid] = useState(false);
  const [testFeedback, setTestFeedback] = useState<{ success: boolean; message: string } | null>(null);
  const [feedbackErrors, setFeedbackErrors] = useState<{ recipient?: string; contact?: string }>({});

  if (isLoading || !draft) {
    return (
      <Card>
        <CardContent className="py-8"><LoadingIndicator label={t("common.loading")} centered /></CardContent>
      </Card>
    );
  }

  const subject = draft.verificationEmailSubject ?? "";
  const text = draft.verificationEmailText ?? "";
  const smtpError = getSmtpSettingsError(draft);
  const templateErrors = getVerificationTemplateErrors(subject, text);
  const hasValidationError = Boolean(smtpError || templateErrors.subject || templateErrors.text);
  const smtpUnsaved = hasUnsavedSmtpSettings(draft, savedSettings, smtpPassword);
  const smtpConfigured = Boolean(savedSettings?.smtpHost?.trim() && savedSettings.smtpFromAddress?.trim());
  const testBlocked = isSaving || isTesting || smtpUnsaved || !smtpConfigured || hasValidationError;
  const previewValues = getVerificationPreviewValues(draft);
  const updateEmailSettings = (patch: Partial<InstanceAdminSettings>) => {
    setTestFeedback(null);
    update(patch);
  };

  const handleTest = async () => {
    if (testBlocked) return;
    const to = testRecipient.trim();
    setTestFeedback(null);
    if (!z.email().max(200).safeParse(to).success) {
      setTestRecipientInvalid(true);
      return;
    }
    setTestRecipientInvalid(false);
    setIsTesting(true);
    try {
      const result = await api.testSmtp({ to });
      if (result.ok !== true || result.accepted !== true) throw new Error(t("adminConsole.smtpTestUnexpectedResponse"));
      setTestFeedback({ success: true, message: t("adminConsole.smtpTestAccepted", { to }) });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      setTestFeedback({ success: false, message: t("adminConsole.smtpTestFailed", { detail }) });
    } finally {
      setIsTesting(false);
    }
  };

  const handleSave = () => {
    if (isTesting || hasValidationError) return;
    setTestFeedback(null);
    const recipient = draft.feedbackRecipientEmail?.trim() || null;
    const contact = draft.contactEmail?.trim() || null;
    const errors = {
      ...(draft.feedbackEnabled && !recipient
        ? { recipient: t("adminConsole.feedbackRecipientRequired") }
        : recipient && !z.email().max(200).safeParse(recipient).success
          ? { recipient: t("adminConsole.feedbackRecipientInvalid") } : {}),
      ...(contact && !z.email().max(200).safeParse(contact).success
        ? { contact: t("adminConsole.contactEmailInvalid") } : {}),
    };
    setFeedbackErrors(errors);
    if (Object.keys(errors).length) return;
    save(
      {
        feedbackEnabled: draft.feedbackEnabled ?? false,
        feedbackRecipientEmail: recipient,
        contactEmail: contact,
        smtpHost: draft.smtpHost,
        smtpPort: draft.smtpPort,
        smtpSecure: draft.smtpSecure,
        smtpUsername: draft.smtpUsername,
        smtpFromAddress: draft.smtpFromAddress,
        smtpFromName: draft.smtpFromName,
        verificationEmailSubject: subject,
        verificationEmailText: text,
        abuseGuardEnabled: draft.abuseGuardEnabled,
        codeIpHourlyLimit: draft.codeIpHourlyLimit,
        codeIpDailyLimit: draft.codeIpDailyLimit,
        ...(smtpPassword ? { smtpPassword } : {}),
      },
      () => setSmtpPassword(""),
    );
  };

  return (
    <Card className="shadow-none">
      <CardHeader className={SETTINGS_CARD_HEADER_CLASSNAME}>
        <Mail className={cn(SETTINGS_CARD_ICON_CLASSNAME, "text-emerald-600")} />
        <div className="min-w-0 flex-1">
          <CardTitle className={SETTINGS_CARD_TITLE_CLASSNAME}>{t("adminConsole.smtpSection")}</CardTitle>
          <CardDescription className={SETTINGS_CARD_DESCRIPTION_CLASSNAME}>
            {t("adminConsole.emailCardDescription")}
          </CardDescription>
        </div>
      </CardHeader>
      <CardContent className="space-y-6">
        {draft.registrationEnabled && draft.registrationCodeRequired ? null : (
          <p className="rounded-lg border border-amber-200 bg-amber-50/70 px-3.5 py-2.5 text-xs text-amber-900">
            {t("adminConsole.emailInactiveHint")}
          </p>
        )}

        <fieldset className="space-y-3" disabled={isSaving || isTesting}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t("adminConsole.smtpHost")}>
              <Input
                className="h-9"
                onChange={(event) => updateEmailSettings({ smtpHost: event.target.value || null })}
                value={draft.smtpHost ?? ""}
              />
            </Field>
            <Field label={t("adminConsole.smtpPort")}>
              <Input
                aria-describedby="smtp-port-hint smtp-port-error"
                aria-invalid={Boolean(smtpError)}
                className="h-9"
                placeholder="587"
                max={65535}
                min={1}
                onChange={(event) => updateEmailSettings({ smtpPort: event.target.value ? Number(event.target.value) : null })}
                type="number"
                value={draft.smtpPort ?? ""}
              />
            </Field>
            <Field label={t("adminConsole.smtpUsername")}>
              <Input
                className="h-9"
                onChange={(event) => updateEmailSettings({ smtpUsername: event.target.value || null })}
                value={draft.smtpUsername ?? ""}
              />
            </Field>
            <Field label={t("adminConsole.smtpPassword")}>
              <Input
                className="h-9"
                onChange={(event) => { setSmtpPassword(event.target.value); setTestFeedback(null); }}
                placeholder={t("adminConsole.smtpPasswordPlaceholder")}
                type="password"
                value={smtpPassword}
              />
            </Field>
            <Field label={t("adminConsole.smtpFromAddress")}>
              <Input
                className="h-9"
                onChange={(event) => updateEmailSettings({ smtpFromAddress: event.target.value || null })}
                type="email"
                value={draft.smtpFromAddress ?? ""}
              />
            </Field>
            <Field label={t("adminConsole.smtpFromName")}>
              <Input
                className="h-9"
                onChange={(event) => updateEmailSettings({ smtpFromName: event.target.value || null })}
                value={draft.smtpFromName ?? ""}
              />
            </Field>
          </div>
          <div className="flex items-center justify-between gap-4">
            <div>
              <p className="text-sm font-medium text-slate-900">{t("adminConsole.smtpSecureLabel")}</p>
              <p className="text-xs text-slate-500" id="smtp-port-hint">{t("adminConsole.smtpSecureHint")}</p>
            </div>
            <Switch aria-label={t("adminConsole.smtpSecureLabel")} checked={draft.smtpSecure} onCheckedChange={(checked) => updateEmailSettings({ smtpSecure: checked })} />
          </div>
          {smtpError ? <p className="text-xs text-rose-600" id="smtp-port-error" role="alert">{t(smtpError)}</p> : null}
        </fieldset>

        <section className="space-y-3 border-t border-slate-100 pt-5">
          <h3 className={SECTION_CLASSNAME}>{t("adminConsole.smtpTestSection")}</h3>
          <p className="text-xs text-slate-500" id="smtp-test-hint">{t("adminConsole.smtpTestHint")}</p>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
            <div className="min-w-0 flex-1">
              <Field label={t("adminConsole.smtpTestRecipient")}>
                <Input
                  aria-describedby="smtp-test-hint smtp-test-recipient-error"
                  aria-invalid={testRecipientInvalid}
                  autoComplete="email"
                  className="h-9"
                  disabled={isTesting || isSaving}
                  onChange={(event) => { setTestRecipient(event.target.value); setTestRecipientInvalid(false); setTestFeedback(null); }}
                  type="email"
                  value={testRecipient}
                />
              </Field>
            </div>
            <Button aria-busy={isTesting} disabled={testBlocked} onClick={() => void handleTest()} type="button" variant="outline">
              {t(isTesting ? "adminConsole.smtpTesting" : "adminConsole.smtpTestSend")}
            </Button>
          </div>
          {testRecipientInvalid ? <p className="text-xs text-rose-600" id="smtp-test-recipient-error" role="alert">{t("adminConsole.smtpTestRecipientInvalid")}</p> : null}
          {smtpUnsaved ? <p className="text-xs text-amber-700">{t("adminConsole.smtpTestSaveFirst")}</p> : !smtpConfigured ? <p className="text-xs text-amber-700">{t("adminConsole.smtpTestConfigureFirst")}</p> : null}
          {isTesting ? <LoadingIndicator label={t("adminConsole.smtpTesting")} /> : null}
          {testFeedback ? <p className={cn("break-words text-xs", testFeedback.success ? "text-emerald-700" : "text-rose-600")} role={testFeedback.success ? "status" : "alert"}>{testFeedback.message}</p> : null}
        </section>

        <section className="space-y-3 border-t border-slate-100 pt-5">
          <h3 className={SECTION_CLASSNAME}>{t("adminConsole.verificationEmailSection")}</h3>
          <p className="text-xs text-slate-500" id="verification-email-hint">{t("adminConsole.verificationEmailHint")}</p>
          <p className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600" id="verification-email-variables">{t("adminConsole.verificationEmailVariables")}</p>
          <fieldset className="space-y-3" disabled={isSaving || isTesting}>
            <Field label={t("adminConsole.verificationEmailSubject")}>
              <Input
                aria-describedby="verification-email-hint verification-email-variables verification-email-subject-error"
                aria-invalid={Boolean(templateErrors.subject)}
                className="h-9"
                maxLength={200}
                onChange={(event) => updateEmailSettings({ verificationEmailSubject: event.target.value })}
                placeholder={t("adminConsole.verificationEmailDefaultSubject")}
                value={subject}
              />
            </Field>
            {templateErrors.subject ? <p className="text-xs text-rose-600" id="verification-email-subject-error" role="alert">{t(templateErrors.subject)}</p> : null}
            <Field label={t("adminConsole.verificationEmailText")}>
              <textarea
                aria-describedby="verification-email-hint verification-email-variables verification-email-text-error"
                aria-invalid={Boolean(templateErrors.text)}
                className="min-h-32 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 disabled:opacity-50"
                maxLength={10000}
                onChange={(event) => updateEmailSettings({ verificationEmailText: event.target.value })}
                placeholder={t("adminConsole.verificationEmailDefaultText")}
                rows={6}
                value={text}
              />
            </Field>
            {templateErrors.text ? <p className="text-xs text-rose-600" id="verification-email-text-error" role="alert">{t(templateErrors.text)}</p> : null}
            <Button onClick={() => updateEmailSettings({ verificationEmailSubject: "", verificationEmailText: "" })} type="button" variant="outline">
              {t("adminConsole.verificationEmailReset")}
            </Button>
            <p className="text-xs text-slate-500">{t("adminConsole.verificationEmailResetHint")}</p>
          </fieldset>
          <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
            <h4 className="text-xs font-semibold text-slate-700">{t("adminConsole.verificationEmailPreview")}</h4>
            <p className="text-xs text-slate-500">{t("adminConsole.verificationEmailPreviewHint", previewValues)}</p>
            <p className="whitespace-pre-wrap break-words text-sm font-medium text-slate-900">{subject.trim() ? previewVerificationTemplate(subject, previewValues) : t("adminConsole.verificationEmailDefaultSubject")}</p>
            <p className="whitespace-pre-wrap break-words text-sm text-slate-700">{text.trim() ? previewVerificationTemplate(text, previewValues) : t("adminConsole.verificationEmailDefaultText")}</p>
          </div>
        </section>

        <section className="space-y-3 border-t border-slate-100 pt-5">
          <h3 className={SECTION_CLASSNAME}>{t("adminConsole.feedbackSection")}</h3>
          <div className="flex items-center justify-between gap-4">
            <div>
              <p className="text-sm font-medium text-slate-900">{t("adminConsole.feedbackEnabled")}</p>
              <p className="text-xs text-slate-500">{t("adminConsole.feedbackEnabledHint")}</p>
            </div>
            <Switch
              aria-label={t("adminConsole.feedbackEnabled")}
              checked={draft.feedbackEnabled ?? false}
              onCheckedChange={(checked) => { update({ feedbackEnabled: checked }); setFeedbackErrors({}); }}
            />
          </div>
          <Field label={t("adminConsole.feedbackRecipientEmail")}>
            <Input
              aria-describedby="feedback-recipient-hint feedback-recipient-error"
              aria-invalid={Boolean(feedbackErrors.recipient)}
              className="h-9"
              onChange={(event) => { update({ feedbackRecipientEmail: event.target.value || null }); setFeedbackErrors((current) => ({ ...current, recipient: undefined })); }}
              type="email"
              value={draft.feedbackRecipientEmail ?? ""}
            />
          </Field>
          <p className="text-xs text-slate-500" id="feedback-recipient-hint">{t("adminConsole.feedbackRecipientHint")}</p>
          <p className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">{t("adminConsole.feedbackLimitHint")}</p>
          {feedbackErrors.recipient ? <p className="text-xs text-rose-600" id="feedback-recipient-error" role="alert">{feedbackErrors.recipient}</p> : null}
          <Field label={t("adminConsole.contactEmail")}>
            <Input
              aria-describedby="feedback-contact-hint feedback-contact-error"
              aria-invalid={Boolean(feedbackErrors.contact)}
              className="h-9"
              onChange={(event) => { update({ contactEmail: event.target.value || null }); setFeedbackErrors((current) => ({ ...current, contact: undefined })); }}
              type="email"
              value={draft.contactEmail ?? ""}
            />
          </Field>
          <p className="text-xs text-slate-500" id="feedback-contact-hint">{t("adminConsole.contactEmailHint")}</p>
          {feedbackErrors.contact ? <p className="text-xs text-rose-600" id="feedback-contact-error" role="alert">{feedbackErrors.contact}</p> : null}
        </section>

        <section className="space-y-3 border-t border-slate-100 pt-5">
          <h3 className={SECTION_CLASSNAME}>{t("adminConsole.abuseSection")}</h3>
          <div className="flex items-center justify-between gap-4">
            <div>
              <p className="text-sm font-medium text-slate-900">{t("adminConsole.abuseGuardEnabled")}</p>
              <p className="text-xs text-slate-500">{t("adminConsole.abuseGuardEnabledHint")}</p>
            </div>
            <Switch
              aria-label={t("adminConsole.abuseGuardEnabled")}
              checked={draft.abuseGuardEnabled}
              onCheckedChange={(checked) => update({ abuseGuardEnabled: checked })}
            />
          </div>
          <div
            className={cn(
              "grid gap-3 transition sm:grid-cols-2",
              draft.abuseGuardEnabled ? "" : "pointer-events-none opacity-40",
            )}
          >
            <Field label={t("adminConsole.codeIpHourlyLimit")}>
              <Input
                className="h-9"
                min={1}
                max={1000}
                onChange={(event) =>
                  update({
                    codeIpHourlyLimit: event.target.value ? Number(event.target.value) : draft.codeIpHourlyLimit,
                  })
                }
                type="number"
                value={draft.codeIpHourlyLimit}
              />
            </Field>
            <Field label={t("adminConsole.codeIpDailyLimit")}>
              <Input
                className="h-9"
                min={1}
                max={10000}
                onChange={(event) =>
                  update({ codeIpDailyLimit: event.target.value ? Number(event.target.value) : draft.codeIpDailyLimit })
                }
                type="number"
                value={draft.codeIpDailyLimit}
              />
            </Field>
          </div>
          <p className="text-xs text-slate-500">{t("adminConsole.abuseHint")}</p>
        </section>

        {saveError ? <p className="text-sm text-rose-600">{saveError}</p> : null}

        <AdminSettingsSaveFooter disabled={isTesting || hasValidationError} isSaving={isSaving} savedAt={savedAt} onSave={handleSave} />
      </CardContent>
    </Card>
  );
};
