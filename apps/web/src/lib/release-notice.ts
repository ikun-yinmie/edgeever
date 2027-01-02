import type { ReleaseNoticeStatus } from "@/lib/api";

export const RELEASE_NOTICE_DEVICE_SEEN_PREFIX = "edgeever:release-notice-seen:v1:";

export type ReleaseNoticeSurface = "workspace" | "share";

export type ReleaseNoticeClient = {
  version: string;
  build: string;
};

// Real commit build ids are hex; "local" and "unknown" come from builds that
// never received a commit sha and cannot identify a deployment.
const CONCRETE_BUILD_ID = /^[0-9a-f]{7,40}$/i;

const concreteBuildId = (value: string | null | undefined) => {
  const trimmed = value?.trim();
  return trimmed && CONCRETE_BUILD_ID.test(trimmed) ? trimmed.toLowerCase() : null;
};

const stripVersionPrefix = (version: string) => version.trim().replace(/^v/i, "");
const baseVersion = (version: string) => stripVersionPrefix(version).split("+")[0];

const compareBaseVersions = (left: string, right: string): number | null => {
  const leftParts = baseVersion(left).split(".").map((part) => Number.parseInt(part, 10));
  const rightParts = baseVersion(right).split(".").map((part) => Number.parseInt(part, 10));
  if (leftParts.length !== 3 || rightParts.length !== 3) return null;
  if ([...leftParts, ...rightParts].some((part) => !Number.isFinite(part))) return null;
  for (let index = 0; index < 3; index += 1) {
    if (leftParts[index] !== rightParts[index]) return leftParts[index] < rightParts[index] ? -1 : 1;
  }
  return 0;
};

/**
 * Whether this tab already runs the deployed build. Commit build ids are
 * authoritative; builds without one (older self-hosted images) fall back to
 * the version so an already-current page never announces itself.
 */
export const isRunningDeployedRelease = (
  status: Pick<ReleaseNoticeStatus, "release">,
  client: ReleaseNoticeClient,
): boolean => {
  const deployedBuild = concreteBuildId(status.release.build);
  const runningBuild = concreteBuildId(client.build);
  if (deployedBuild && runningBuild) return deployedBuild === runningBuild;
  const comparison = compareBaseVersions(client.version, status.release.version);
  if (comparison !== null) return comparison >= 0;
  return stripVersionPrefix(client.version) === stripVersionPrefix(status.release.version);
};

/**
 * Show the commit suffix only when the version alone cannot tell the builds
 * apart, so a same-version deployment never reads as "current = latest".
 */
export const formatReleaseNoticeVersions = (
  status: Pick<ReleaseNoticeStatus, "release">,
  client: ReleaseNoticeClient,
) => {
  const current = stripVersionPrefix(client.version);
  const latest = stripVersionPrefix(status.release.version);
  if (baseVersion(current) !== baseVersion(latest)) return { current, latest };
  const runningBuild = concreteBuildId(client.build)?.slice(0, 7) ?? null;
  const deployedBuild = concreteBuildId(status.release.build)?.slice(0, 7) ?? null;
  if (!runningBuild || !deployedBuild || runningBuild === deployedBuild) return { current, latest };
  return {
    current: `${current} (${runningBuild})`,
    latest: `${latest} (${deployedBuild})`,
  };
};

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
  deviceSeen,
  client,
}: {
  status: (Pick<ReleaseNoticeStatus, "active" | "authenticated" | "seen" | "remainingMs">
    & Partial<Pick<ReleaseNoticeStatus, "release">>) | null | undefined;
  surface: ReleaseNoticeSurface;
  deviceSeen: boolean;
  client?: ReleaseNoticeClient;
}) => {
  if (!status?.active || status.remainingMs <= 0) return false;
  if (client && status.release && isRunningDeployedRelease(status as Pick<ReleaseNoticeStatus, "release">, client)) return false;
  if (status.authenticated) return !status.seen;
  return !deviceSeen;
};
