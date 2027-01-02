import {
  MAX_ANNOUNCEMENT_REFRESH_TOAST_SECONDS,
  MIN_ANNOUNCEMENT_REFRESH_TOAST_SECONDS,
} from "@edgeever/shared";
import type { InstanceAdminSettings, InstanceAdminSettingsUpdatePayload } from "@/lib/api";

type AnnouncementDraft = Pick<InstanceAdminSettings,
  | "announcementEnabled"
  | "announcementTitle"
  | "announcementContent"
  | "announcementClientVersion"
  | "announcementRefreshToastSeconds"
  | "releaseNoticeEnabled">;

const VERSION_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export const getAnnouncementSettingsError = (draft: AnnouncementDraft): string | null => {
  if (draft.announcementEnabled && !draft.announcementContent.trim()) return "adminConsole.announcementContentRequired";
  if (draft.announcementTitle.trim().length > 120) return "adminConsole.announcementTitleTooLong";
  if (draft.announcementContent.trim().length > 5000) return "adminConsole.announcementContentTooLong";
  const version = draft.announcementClientVersion?.trim();
  if (version && !VERSION_PATTERN.test(version)) return "adminConsole.announcementVersionInvalid";
  const toastSeconds = draft.announcementRefreshToastSeconds;
  if (!Number.isInteger(toastSeconds)
    || toastSeconds < MIN_ANNOUNCEMENT_REFRESH_TOAST_SECONDS
    || toastSeconds > MAX_ANNOUNCEMENT_REFRESH_TOAST_SECONDS) {
    return "adminConsole.announcementRefreshToastSecondsInvalid";
  }
  return null;
};

/** Keep unrelated admin settings and server-owned revision out of the PATCH. */
export const getAnnouncementSettingsPayload = (draft: AnnouncementDraft): InstanceAdminSettingsUpdatePayload => ({
  announcementEnabled: draft.announcementEnabled,
  announcementTitle: draft.announcementTitle.trim(),
  announcementContent: draft.announcementContent.trim(),
  announcementClientVersion: draft.announcementClientVersion?.trim() || null,
  announcementRefreshToastSeconds: draft.announcementRefreshToastSeconds,
  releaseNoticeEnabled: draft.releaseNoticeEnabled,
});
