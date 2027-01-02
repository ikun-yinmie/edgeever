import releaseSummary from "../../../release-summary.json";
import { isoNow } from "./entity-utils";
import { INSTANCE_BUILD_ID } from "./instance-build";
import { isReleaseNoticeEnabled } from "./instance-settings-service";
import type { DatabaseAdapter } from "./storage-contract";

export const RELEASE_NOTICE_WINDOW_MS = 3 * 60 * 60 * 1000;

export type ReleaseMetadata = {
  version: string;
  build: string;
  releaseKey: string;
  releasedAt: string | null;
};

export type ReleaseNoticeStatus = {
  release: ReleaseMetadata;
  active: boolean;
  remainingMs: number;
  windowMs: number;
  authenticated: boolean;
  seen: boolean;
};

const releaseBuild = INSTANCE_BUILD_ID.slice(0, 12) || "unknown";

export const resolveReleaseKey = (version: string, build: string) => `${version}:${build}`;

/**
 * Record when this deployment was first observed and return the stable
 * release identity shared by every request. A missing database (for example
 * the static `/api/release` probe in tests) simply yields no announcement.
 */
export const getReleaseMetadata = async (
  database?: DatabaseAdapter | null,
): Promise<ReleaseMetadata> => {
  const version = releaseSummary.version;
  const build = releaseBuild;
  const releaseKey = resolveReleaseKey(version, build);
  let releasedAt: string | null = null;

  if (database) {
    try {
      const existing = await database
        .prepare("SELECT first_seen_at FROM release_notices WHERE release_key = ?")
        .bind(releaseKey)
        .first<{ first_seen_at: string }>();
      if (existing?.first_seen_at) {
        releasedAt = existing.first_seen_at;
      } else {
        const firstSeenAt = isoNow();
        await database
          .prepare(
            `INSERT OR IGNORE INTO release_notices (release_key, version, build, first_seen_at)
             VALUES (?, ?, ?, ?)`,
          )
          .bind(releaseKey, version, build, firstSeenAt)
          .run();
        const row = await database
          .prepare("SELECT first_seen_at FROM release_notices WHERE release_key = ?")
          .bind(releaseKey)
          .first<{ first_seen_at: string }>();
        releasedAt = row?.first_seen_at ?? firstSeenAt;
      }
    } catch {
      releasedAt = null;
    }
  }

  // The version/build pair is the announcement identity; the first observation
  // anchors the three-hour window even across restarts.
  return { version, build, releaseKey, releasedAt };
};

export const getReleaseNoticeStatus = async (
  database?: DatabaseAdapter | null,
  userId?: string | null,
  nowMs = Date.now(),
): Promise<ReleaseNoticeStatus> => {
  const release = await getReleaseMetadata(database);
  let seen = false;

  if (database && userId) {
    try {
      const row = await database
        .prepare("SELECT 1 AS seen FROM release_notice_views WHERE user_id = ? AND release_key = ?")
        .bind(userId, release.releaseKey)
        .first<{ seen: number }>();
      seen = Boolean(row);
    } catch {
      seen = false;
    }
  }

  const releasedMs = release.releasedAt ? Date.parse(release.releasedAt) : Number.NaN;
  const remainingMs = Number.isFinite(releasedMs)
    ? Math.max(0, releasedMs + RELEASE_NOTICE_WINDOW_MS - nowMs)
    : 0;
  // Administrators can switch the release notice off without changing the
  // three-hour window; the window resumes if it is switched back on in time.
  const enabled = database ? await isReleaseNoticeEnabled(database) : true;

  return {
    release,
    active: enabled && remainingMs > 0,
    remainingMs,
    windowMs: RELEASE_NOTICE_WINDOW_MS,
    authenticated: Boolean(userId),
    seen,
  };
};

export const markReleaseNoticeSeen = async (
  database: DatabaseAdapter,
  userId: string,
  release: Pick<ReleaseMetadata, "releaseKey">,
) => {
  await database
    .prepare(
      `INSERT OR IGNORE INTO release_notice_views (user_id, release_key, seen_at)
       VALUES (?, ?, ?)`,
    )
    .bind(userId, release.releaseKey, isoNow())
    .run();
};
