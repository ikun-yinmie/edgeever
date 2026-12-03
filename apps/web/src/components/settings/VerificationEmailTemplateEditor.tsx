import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { getVerificationEmailTemplate, renderVerificationEmail, type VerificationEmailPurpose } from "@edgeever/shared/email-templates";
import type { InstanceAdminSettings } from "@edgeever/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { getVerificationTemplateErrors, hasCustomVerificationTemplate, insertVerificationVariable } from "./email-settings";

type Props = {
  draft: Pick<InstanceAdminSettings, "verificationEmailSubject" | "verificationEmailText" | "siteName" | "codeTtlSeconds">;
  disabled: boolean;
  onChange: (patch: Partial<InstanceAdminSettings>) => void;
};

/** Text-only editing and sending share the same safe, styled HTML renderer. */
export const VerificationEmailTemplateEditor = ({ draft, disabled, onChange }: Props) => {
  const { t, i18n } = useTranslation();
  const [purpose, setPurpose] = useState<VerificationEmailPurpose>("registration");
  const [locale, setLocale] = useState(() => (i18n.resolvedLanguage ?? i18n.language).startsWith("zh") ? "zh-CN" : "en-US");
  const [format, setFormat] = useState<"html" | "text">("html");
  const [editing, setEditing] = useState(false);
  const [target, setTarget] = useState<"subject" | "text">("text");
  const subjectRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const selection = useRef({ subject: { start: null as number | null, end: null as number | null }, text: { start: null as number | null, end: null as number | null } });
  const custom = hasCustomVerificationTemplate(draft);
  const canEdit = editing || custom;
  const defaults = getVerificationEmailTemplate(locale, purpose);
  const subject = draft.verificationEmailSubject ?? "";
  const text = draft.verificationEmailText ?? "";
  const errors = getVerificationTemplateErrors(subject, text);
  const ttlSeconds = Number.isFinite(draft.codeTtlSeconds) ? Math.min(3600, Math.max(30, draft.codeTtlSeconds)) : 60;
  const email = renderVerificationEmail(draft, "123456", locale, ttlSeconds, purpose);
  // No scripts, network, forms or navigation are allowed inside this isolated preview.
  const previewHtml = email.html.replace(/<head>/i, '<head><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src \'none\'; base-uri \'none\'; form-action \'none\'">');
  const rememberSelection = (field: "subject" | "text", element: HTMLInputElement | HTMLTextAreaElement) => {
    selection.current[field] = { start: element.selectionStart, end: element.selectionEnd };
  };
  const insertVariable = (variable: string) => {
    const field = target === "subject" ? "verificationEmailSubject" : "verificationEmailText";
    const current = target === "subject" ? subject : text;
    const { start, end } = selection.current[target];
    const result = insertVerificationVariable(current, variable, start, end);
    onChange({ [field]: result.value });
    selection.current[target] = { start: result.caret, end: result.caret };
    requestAnimationFrame(() => {
      const element = target === "subject" ? subjectRef.current : bodyRef.current;
      element?.focus();
      element?.setSelectionRange(result.caret, result.caret);
    });
  };

  return (
    <section aria-labelledby="verification-email-heading" className="min-w-0 space-y-4 border-t border-slate-100 pt-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-xs font-bold uppercase tracking-wide text-slate-500" id="verification-email-heading">{t("adminConsole.verificationEmailSection")}</h3>
        <span className={cn("rounded-full px-2.5 py-1 text-xs font-medium", custom ? "bg-amber-50 text-amber-800" : "bg-emerald-50 text-emerald-800")}>{t(custom ? "adminConsole.verificationEmailCustom" : "adminConsole.verificationEmailSystem")}</span>
      </div>
      <p className="text-xs leading-relaxed text-slate-500" id="verification-email-hint">{t("adminConsole.verificationEmailHint")}</p>
      <div className="flex flex-wrap items-center gap-2">
        <div aria-label={t("adminConsole.verificationEmailPurpose")} className="flex rounded-lg border border-slate-200 p-0.5" role="group">
          {(["registration", "account"] as const).map((value) => (
            <Button aria-pressed={purpose === value} className="h-8 px-3 text-xs" key={value} onClick={() => setPurpose(value)} size="sm" type="button" variant={purpose === value ? "soft" : "ghost"}>
              {t(value === "account" ? "adminConsole.verificationEmailAccount" : "adminConsole.verificationEmailRegistration")}
            </Button>
          ))}
        </div>
        <Select onValueChange={setLocale} value={locale}>
          <SelectTrigger aria-label={t("adminConsole.verificationEmailLanguage")} className="h-9 w-32 text-xs"><SelectValue /></SelectTrigger>
          <SelectContent><SelectItem value="zh-CN">中文</SelectItem><SelectItem value="en-US">English</SelectItem></SelectContent>
        </Select>
      </div>
      <p className="text-xs text-slate-500">{t("adminConsole.verificationEmailScopeHint")}</p>
      <div className="grid min-w-0 gap-4 xl:grid-cols-2">
        <fieldset className="min-w-0 space-y-3" disabled={disabled}>
          <label className="block space-y-1.5">
            <span className="text-xs font-semibold text-slate-600">{t("adminConsole.verificationEmailSubject")}</span>
            <Input
              aria-describedby="verification-email-hint verification-email-subject-error"
              aria-invalid={Boolean(errors.subject)} className="h-9" maxLength={200}
              onBlur={(event) => rememberSelection("subject", event.currentTarget)}
              onChange={(event) => onChange({ verificationEmailSubject: event.target.value })}
              onFocus={() => setTarget("subject")} onSelect={(event) => rememberSelection("subject", event.currentTarget)}
              placeholder={defaults.subject} readOnly={!canEdit} ref={subjectRef} value={canEdit ? subject : defaults.subject}
            />
          </label>
          {errors.subject ? <p className="text-xs text-rose-600" id="verification-email-subject-error" role="alert">{t(errors.subject)}</p> : null}
          <label className="block space-y-1.5">
            <span className="text-xs font-semibold text-slate-600">{t("adminConsole.verificationEmailText")}</span>
            <textarea
              aria-describedby="verification-email-hint verification-email-variables verification-email-text-error"
              aria-invalid={Boolean(errors.text)}
              className="min-h-56 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm leading-relaxed outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 read-only:bg-slate-50 disabled:opacity-50"
              maxLength={10000} onBlur={(event) => rememberSelection("text", event.currentTarget)}
              onChange={(event) => onChange({ verificationEmailText: event.target.value })}
              onFocus={() => setTarget("text")} onSelect={(event) => rememberSelection("text", event.currentTarget)}
              placeholder={defaults.text} readOnly={!canEdit} ref={bodyRef} rows={8} value={canEdit ? text : defaults.text}
            />
          </label>
          {errors.text ? <p className="text-xs text-rose-600" id="verification-email-text-error" role="alert">{t(errors.text)}</p> : null}
          <p className="text-xs leading-relaxed text-slate-500" id="verification-email-variables">{t("adminConsole.verificationEmailVariables")}</p>
          {canEdit ? <div className="flex flex-wrap gap-1.5">
            {["{code}", "{expiresMinutes}", "{expiresSeconds}", "{siteName}"].map((variable) => (
              <Button aria-label={t("adminConsole.verificationEmailInsert", { variable })} className="h-7 px-2 font-mono text-xs" disabled={target === "subject" && variable === "{code}"} key={variable} onClick={() => insertVariable(variable)} size="sm" type="button" variant="outline">{variable}</Button>
            ))}
          </div> : null}
          <div className="flex flex-wrap gap-2">
            {!canEdit ? <Button onClick={() => { setEditing(true); onChange({ verificationEmailSubject: defaults.subject, verificationEmailText: defaults.text }); }} type="button" variant="outline">{t("adminConsole.verificationEmailEditDefault")}</Button> : null}
            {canEdit ? <Button onClick={() => { setEditing(false); onChange({ verificationEmailSubject: "", verificationEmailText: "" }); }} type="button" variant="outline">{t("adminConsole.verificationEmailReset")}</Button> : null}
          </div>
          <p className="text-xs text-slate-500">{t("adminConsole.verificationEmailResetHint")}</p>
        </fieldset>
        <div className="min-w-0 space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-3">
          <h4 className="text-xs font-semibold text-slate-700">{t("adminConsole.verificationEmailPreview")}</h4>
          <p className="text-xs leading-relaxed text-slate-500">{t("adminConsole.verificationEmailPreviewHint", { code: "123456", expiresMinutes: ttlSeconds / 60, siteName: draft.siteName?.trim() || "EdgeEver" })}</p>
          <p className="whitespace-pre-wrap break-words text-sm font-medium text-slate-900">{email.subject}</p>
          <div aria-label={t("adminConsole.verificationEmailPreviewFormat")} className="flex flex-wrap gap-1" role="group">
            <Button aria-pressed={format === "html"} className="h-8 text-xs" onClick={() => setFormat("html")} size="sm" type="button" variant={format === "html" ? "soft" : "ghost"}>{t("adminConsole.verificationEmailHtmlPreview")}</Button>
            <Button aria-pressed={format === "text"} className="h-8 text-xs" onClick={() => setFormat("text")} size="sm" type="button" variant={format === "text" ? "soft" : "ghost"}>{t("adminConsole.verificationEmailPlainPreview")}</Button>
          </div>
          {format === "html" ? <iframe className="h-[520px] w-full rounded-lg border border-slate-200 bg-white" referrerPolicy="no-referrer" sandbox="" srcDoc={previewHtml} title={t("adminConsole.verificationEmailHtmlFrame")} />
            : <pre className="min-h-56 whitespace-pre-wrap break-words rounded-lg bg-white p-3 font-sans text-sm leading-relaxed text-slate-700" data-testid="email-plain-preview">{email.text}</pre>}
        </div>
      </div>
    </section>
  );
};
