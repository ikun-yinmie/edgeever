import type { ReleaseNoticeStatus } from "@/lib/api";

export const RELEASE_NOTICE_DEVICE_SEEN_PREFIX = "edgeever:release-notice-seen:v1:";

export type ReleaseNoticeSurface = "workspace" | "share";

export const releaseNoticeDeviceSeenKey = (releaseKey: string) =>
  `${RELEASE_NOTICE_DEVICE_SEEN_PREFIX}${encodeURIComponent(releaseKey)}`;

export const hasSeenReleaseNoticeOnDevice = (releaseKey: string) => {
  try {
    return window.localStorage.getItem(releaseNoticeDeviceSeenKey(releaseKey)) === "1";
  } catch {
    return false;
  }
};

export const markReleaseNoticeSeenOnDevice = (releaseKey: string) => {
  try {
    window.localStorage.setItem(releaseNoticeDeviceSeenKey(releaseKey), "1");
  } catch {
    // Restricted browsing modes may not expose localStorage.
  }
};

/**
 * Workspace notices follow the signed-in account. Share pages follow the
 * account when the browser is signed in, otherwise the computer (localStorage).
 */
export const shouldShowReleaseNotice = ({
  status,
  surface,
  deviceSeen,
}: {
  status: Pick<ReleaseNoticeStatus, "active" | "authenticated" | "seen" | "remainingMs"> | null | undefined;
  surface: ReleaseNoticeSurface;
  deviceSeen: boolean;
}) => {
  if (!status?.active || status.remainingMs <= 0) return false;
  if (status.authenticated) return !status.seen;
  if (surface === "workspace") return !deviceSeen;
  return !deviceSeen;
};
