import {
  MAX_ANNOUNCEMENT_REFRESH_TOAST_SECONDS,
  MIN_ANNOUNCEMENT_REFRESH_TOAST_SECONDS,
} from "@edgeever/shared";
import { useTranslation } from "react-i18next";
import { Megaphone } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { LoadingIndicator } from "@/components/ui/LoadingIndicator";
import { cn } from "@/lib/utils";
import { AdminSettingsSaveFooter } from "./AdminSettingsSaveFooter";
import { getAnnouncementSettingsError, getAnnouncementSettingsPayload } from "./announcement-settings";
import { useInstanceAdminSettings } from "./useInstanceAdminSettings";
import {
  SETTINGS_CARD_DESCRIPTION_CLASSNAME, SETTINGS_CARD_HEADER_CLASSNAME,
  SETTINGS_CARD_ICON_CLASSNAME, SETTINGS_CARD_TITLE_CLASSNAME,
} from "./settings-ui";

export const AnnouncementSettingsCard = () => {
  const { t } = useTranslation();
  const { draft, isLoading, isSaving, savedAt, saveError, update, save } = useInstanceAdminSettings();
  if (isLoading || !draft) {
    return <Card><CardContent className="py-8"><LoadingIndicator label={t("common.loading")} centered /></CardContent></Card>;
  }
  const validationError = getAnnouncementSettingsError(draft);
  const fieldClassName = "space-y-1.5 text-xs font-semibold text-slate-600";
  return (
    <Card className="shadow-none">
      <CardHeader className={SETTINGS_CARD_HEADER_CLASSNAME}>
        <Megaphone className={cn(SETTINGS_CARD_ICON_CLASSNAME, "text-emerald-600")} />
        <div className="min-w-0 flex-1">
          <CardTitle className={SETTINGS_CARD_TITLE_CLASSNAME}>{t("adminConsole.announcementSection")}</CardTitle>
          <CardDescription className={SETTINGS_CARD_DESCRIPTION_CLASSNAME}>{t("adminConsole.announcementDescription")}</CardDescription>
        </div>
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="flex items-center justify-between gap-4">
          <div className="space-y-1">
            <p className="text-sm font-medium" id="announcement-visible-label">{t("adminConsole.announcementEnabled")}</p>
            <p className="text-xs text-slate-500" id="announcement-visible-hint">{t("adminConsole.announcementEnabledHint")}</p>
          </div>
          <Switch
            aria-describedby="announcement-visible-hint"
            aria-labelledby="announcement-visible-label"
            checked={draft.announcementEnabled}
            onCheckedChange={(announcementEnabled) => update({ announcementEnabled })}
          />
        </div>
        <div className="flex items-center justify-between gap-4">
          <div className="space-y-1">
            <p className="text-sm font-medium" id="release-notice-visible-label">{t("adminConsole.releaseNoticeEnabled")}</p>
            <p className="text-xs text-slate-500" id="release-notice-visible-hint">{t("adminConsole.releaseNoticeEnabledHint")}</p>
          </div>
          <Switch
            aria-describedby="release-notice-visible-hint"
            aria-labelledby="release-notice-visible-label"
            checked={draft.releaseNoticeEnabled}
            onCheckedChange={(releaseNoticeEnabled) => update({ releaseNoticeEnabled })}
          />
        </div>
        <div className={fieldClassName}>
          <label htmlFor="announcement-toast-seconds">{t("adminConsole.announcementRefreshToastSeconds")}</label>
          <Input
            aria-describedby="announcement-toast-seconds-hint"
            className="h-9"
            id="announcement-toast-seconds"
            max={MAX_ANNOUNCEMENT_REFRESH_TOAST_SECONDS}
            min={MIN_ANNOUNCEMENT_REFRESH_TOAST_SECONDS}
            onChange={(event) => {
              const seconds = Number(event.target.value);
              update({
                announcementRefreshToastSeconds: Number.isFinite(seconds) && event.target.value !== ""
                  ? seconds
                  : 0,
              });
            }}
            step={1}
            type="number"
            value={draft.announcementRefreshToastSeconds}
          />
          <p className="font-normal text-slate-500" id="announcement-toast-seconds-hint">{t("adminConsole.announcementRefreshToastSecondsHint")}</p>
        </div>
        <div className={fieldClassName}>
          <label htmlFor="announcement-admin-title">{t("adminConsole.announcementTitle")}</label>
          <Input id="announcement-admin-title" maxLength={120} value={draft.announcementTitle}
            onChange={(event) => update({ announcementTitle: event.target.value })} />
        </div>
        <div className={fieldClassName}>
          <label htmlFor="announcement-admin-content">{t("adminConsole.announcementContent")}</label>
          <textarea
            className="min-h-[160px] w-full rounded-lg border border-slate-200 bg-transparent px-3 py-2 text-sm font-normal text-slate-900 outline-none focus:border-emerald-400 focus:ring-2 focus:ring-emerald-500/20"
            id="announcement-admin-content" maxLength={5000}
            value={draft.announcementContent}
            onChange={(event) => update({ announcementContent: event.target.value })}
          />
        </div>
        <div className={fieldClassName}>
          <label htmlFor="announcement-admin-version">{t("adminConsole.announcementClientVersion")}</label>
          <Input aria-describedby="announcement-version-hint" id="announcement-admin-version" placeholder="1.2.3"
            value={draft.announcementClientVersion ?? ""}
            onChange={(event) => update({ announcementClientVersion: event.target.value || null })} />
          <p className="font-normal text-slate-500" id="announcement-version-hint">{t("adminConsole.announcementClientVersionHint")}</p>
        </div>
        {draft.announcementContent.trim() ? (
          <section aria-label={t("adminConsole.announcementPreview")} className="rounded-lg border border-emerald-200 bg-emerald-50/50 p-4">
            <p className="mb-2 text-xs text-slate-500">{t("adminConsole.announcementPreview")}</p>
            <h3 className="break-words text-sm font-semibold">{draft.announcementTitle.trim() || t("announcement.title")}</h3>
            <p className="mt-2 max-h-60 overflow-auto whitespace-pre-wrap break-words text-sm">{draft.announcementContent.trim()}</p>
          </section>
        ) : null}
        <p className="text-xs leading-relaxed text-slate-500">{t("adminConsole.announcementPublishHint")}</p>
        {validationError ? <p className="text-sm text-rose-600" role="alert">{t(validationError)}</p> : null}
        {saveError ? <p className="text-sm text-rose-600" role="alert">{saveError}</p> : null}
        <AdminSettingsSaveFooter disabled={Boolean(validationError)} isSaving={isSaving} savedAt={savedAt}
          onSave={() => { if (!getAnnouncementSettingsError(draft)) save(getAnnouncementSettingsPayload(draft)); }} />
      </CardContent>
    </Card>
  );
};
