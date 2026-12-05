import { clean, gt, valid } from "semver";

const LATEST_RELEASE_API_URL = "https://api.github.com/repos/ikun-yinmie/edgeever/releases/latest";

export const ANDROID_APPLICATION_ID = "org.edgeever.mobile";

export type MobileInstallUpdateSource = {
  id: "github";
  labelEn: string;
  labelJa: string;
  labelZh: string;
  url: string;
};

type LatestReleaseResponse = {
  draft?: unknown;
  prerelease?: unknown;
  assets?: unknown;
  tag_name?: unknown;
};

export type MobileRelease = {
  digest: string;
  downloadUrl: string;
  fileName: string;
  size: number;
  version: string;
};

const normalizeVersion = (value: string) => {
  const normalized = clean(value);
  return normalized && valid(normalized) ? normalized : null;
};

const ANDROID_ASSET_PATTERN = /^edgeever-android-v(\d+\.\d+\.\d+)-arm64-v8a\.apk$/;

const isStableReleaseTag = (tag: string) => /^v\d+\.\d+\.\d+$/.test(tag) && valid(tag.slice(1)) !== null;

export const isCanonicalAndroidApkUrl = (url: string, fileName?: string, tagName?: string) => {
  const match = /^https:\/\/github\.com\/ikun-yinmie\/edgeever\/releases\/download\/(v\d+\.\d+\.\d+)\/(edgeever-android-v(\d+\.\d+\.\d+)-arm64-v8a\.apk)$/.exec(url);
  return Boolean(match && isStableReleaseTag(match[1]) && valid(match[3]) === match[3]
    && (fileName === undefined || fileName === match[2])
    && (tagName === undefined || tagName === match[1]));
};

const findAndroidReleaseAsset = (assets: unknown, tagName?: string): MobileRelease | null => {
  if (!Array.isArray(assets)) return null;
  const releases = assets
    .map((asset) => {
      if (
        !asset ||
        typeof asset !== "object" ||
        !("name" in asset) ||
        typeof asset.name !== "string"
      ) {
        return null;
      }
      const version = ANDROID_ASSET_PATTERN.exec(asset.name)?.[1];
      if (
        !version ||
        valid(version) !== version ||
        !("browser_download_url" in asset) ||
        typeof asset.browser_download_url !== "string" ||
        !isCanonicalAndroidApkUrl(asset.browser_download_url, asset.name, tagName) ||
        !("digest" in asset) ||
        typeof asset.digest !== "string" ||
        !/^sha256:[a-f0-9]{64}$/.test(asset.digest) ||
        !("size" in asset) ||
        typeof asset.size !== "number" ||
        !Number.isSafeInteger(asset.size) ||
        asset.size <= 0
      ) {
        return null;
      }
      return {
        digest: asset.digest,
        downloadUrl: asset.browser_download_url,
        fileName: asset.name,
        size: asset.size,
        version,
      };
    })
    .filter((release): release is MobileRelease => Boolean(release));
  return releases.length === 1 ? releases[0] : null;
};

export const findAndroidReleaseVersion = (assets: unknown) => findAndroidReleaseAsset(assets)?.version ?? null;

export const findNewerMobileRelease = async (
  currentVersion: string,
  fetchRelease: typeof fetch = fetch,
  timeoutMs = 10_000
): Promise<MobileRelease | null> => {
  const normalizedCurrentVersion = normalizeVersion(currentVersion);
  if (!normalizedCurrentVersion) {
    throw new Error(`Invalid installed app version: ${currentVersion}`);
  }

  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error("GitHub release check timed out"));
      controller.abort();
    }, timeoutMs);
  });
  let release: LatestReleaseResponse;
  try {
    // Race the entire request, including JSON, even if a transport ignores abort.
    release = await Promise.race([
      (async () => {
        const response = await fetchRelease(LATEST_RELEASE_API_URL, {
          headers: {
            Accept: "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
          },
          redirect: "error",
          signal: controller.signal,
        });
        if (!response.ok) {
          throw new Error(`GitHub release check failed with status ${response.status}`);
        }
        return await response.json() as LatestReleaseResponse;
      })(),
      timeout,
    ]);
  } finally {
    clearTimeout(timer);
  }
  if (typeof release.tag_name !== "string") {
    throw new Error("GitHub release response does not contain a version tag");
  }
  if (!isStableReleaseTag(release.tag_name)) {
    throw new Error(`Invalid GitHub release version: ${release.tag_name}`);
  }
  if (release.draft !== false || release.prerelease !== false) {
    throw new Error("GitHub release is not a published stable release");
  }
  const latestRelease = findAndroidReleaseAsset(release.assets, release.tag_name);
  if (!latestRelease) {
    throw new Error("GitHub release response does not contain exactly one Android APK");
  }

  return gt(latestRelease.version, normalizedCurrentVersion) ? latestRelease : null;
};

/** Only external-browser APK downloads; no upstream store or native installer. */
export const getAndroidInstallUpdateSources = (release: MobileRelease): readonly MobileInstallUpdateSource[] => [{
  id: "github",
  labelEn: "Download APK from GitHub",
  labelJa: "GitHub から APK をダウンロード",
  labelZh: "从 GitHub 下载 APK",
  url: release.downloadUrl,
}];
