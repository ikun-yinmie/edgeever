import { createRequire } from "node:module";
import { canonicalReleaseAsset } from "./update-download-routing.mjs";
import { runResumableUpdateDownload } from "./update-resume.mjs";
import { copyFile, mkdir, rename, unlink } from "node:fs/promises";
import { dirname } from "node:path";

const require = createRequire(import.meta.url);
const { Provider, parseUpdateInfo, resolveFiles } = require("electron-updater/out/providers/Provider.js");
const { valid, lte } = createRequire(require.resolve("electron-updater"))("semver");
export const CANONICAL_RELEASE_API = "https://api.github.com/repos/ikun-yinmie/edgeever/releases/latest";
const RELEASE_BASE = "https://github.com/ikun-yinmie/edgeever/releases/download/";
const SHA512 = /^[A-Za-z0-9+/]{86}==$/;
const badMetadata = () => new Error("Canonical release metadata/asset is invalid");

const validateFiles = (info, baseUrl, assets, version, releaseVersion) => {
  if (info?.version !== version || !Array.isArray(info.files) || !info.files.length || info.packages) throw badMetadata();
  for (const file of info.files) {
    if (typeof file?.url !== "string" || !SHA512.test(file.sha512 ?? "") || !Number.isSafeInteger(file.size) || file.size <= 0) throw badMetadata();
    const url = new URL(file.url, baseUrl);
    const canonical = canonicalReleaseAsset(url.href);
    const asset = canonical && assets.get(canonical.name);
    if (!asset || canonical.version !== releaseVersion || url.href !== asset.browser_download_url || file.size !== asset.size) throw badMetadata();
  }
};

/**
 * GitHub's API authenticates the release descriptor over TLS. Only bytes with
 * that descriptor's digest can be mirrored; no Atom/API descriptor is mirrored.
 * The normal updater still owns version/OS/rollout decisions and installation.
 */
export class TrustedGitHubReleaseProvider extends Provider {
  constructor(configuration, updater, runtimeOptions) {
    super({ ...runtimeOptions, isUseMultipleRangeRequest: false });
    this.routing = configuration.routing;
  }

  async getLatestVersion() {
    const release = await this.routing.readCanonicalJson(CANONICAL_RELEASE_API);
    if (!/^v\d+\.\d+\.\d+$/.test(release?.tag_name ?? "") || release.draft !== false || release.prerelease !== false || !Array.isArray(release.assets)) throw badMetadata();
    const assets = new Map();
    for (const asset of release.assets) {
      const canonical = canonicalReleaseAsset(asset?.browser_download_url);
      if (!canonical || canonical.version !== release.tag_name.slice(1) || canonical.name !== asset.name || assets.has(asset.name)
        || !Number.isSafeInteger(asset.size) || asset.size <= 0) throw badMetadata();
      assets.set(asset.name, asset);
    }
    const channel = `${this.getDefaultChannelName()}.yml`;
    const metadata = release.assets.find((asset) => asset.name === channel);
    if (!metadata) throw new Error(`Canonical GitHub release has no ${channel}`);
    const extension = this.runtimeOptions.platform === "linux" ? ".AppImage" : this.runtimeOptions.platform === "darwin" ? ".zip" : ".exe";
    const binaries = release.assets.filter((asset) => asset.name.endsWith(extension));
    const probeAsset = binaries.find((asset) => asset.name.includes(process.arch)) ?? binaries[0];
    this.routing.setProbeAsset(probeAsset?.browser_download_url);
    const baseUrl = new URL(`${RELEASE_BASE}${release.tag_name}/`);
    const url = new URL(channel, baseUrl).href;
    const digest = /^sha256:([a-f0-9]{64})$/.exec(metadata.digest ?? "")?.[1];
    const bytes = await this.routing.readAsset(url, { sha256: digest, size: metadata.size, maxBytes: 64 * 1024, directOnly: !digest, headers: this.requestHeaders });
    const info = parseUpdateInfo(bytes.toString("utf8"), channel, url);
    const releaseVersion = release.tag_name.slice(1);
    // A release may reuse an unchanged native build and its original version.
    if (!/^\d+\.\d+\.\d+$/.test(info?.version ?? "") || !valid(info.version) || !valid(releaseVersion) || !lte(info.version, releaseVersion)) throw badMetadata();
    validateFiles(info, baseUrl, assets, info.version, releaseVersion);
    this.baseUrl = baseUrl;
    this.assets = assets;
    this.version = info.version;
    this.releaseVersion = releaseVersion;
    return { ...info, tag: release.tag_name, releaseName: info.releaseName ?? release.name, releaseNotes: info.releaseNotes ?? release.body };
  }

  resolveFiles(info) {
    validateFiles(info, this.baseUrl, this.assets, this.version, this.releaseVersion);
    return resolveFiles(info, this.baseUrl);
  }
}

const routedExecutors = new WeakSet();

/**
 * MacUpdater calls httpExecutor.download, not netSession.fetch. Replace only
 * that transfer seam: executeDownload still owns the cache and updateDownloaded
 * still performs the native Squirrel handoff. Do not patch net.request globally.
 */
export const installRoutedMacUpdateDownloads = ({ updater, routing, directory, getSignal = () => undefined }) => {
  const executor = updater.httpExecutor;
  if (!executor || typeof executor.download !== "function") throw new Error("macOS updater has no supported download executor");
  if (routedExecutors.has(executor)) return;
  const original = executor.download.bind(executor);
  executor.download = async (url, destination, options) => {
    const canonical = canonicalReleaseAsset(url);
    if (!canonical) return original(url, destination, options);
    const current = updater.updateInfoAndProvider;
    const file = current?.provider.resolveFiles(current.info).find((item) => item.url.href === String(url));
    if (!file || file.info.sha512 !== options.sha512 || !SHA512.test(options.sha512 ?? "")) throw badMetadata();
    const controller = new AbortController();
    const signal = getSignal();
    const abort = () => controller.abort();
    signal?.addEventListener("abort", abort, { once: true });
    options.cancellationToken?.on("cancel", abort);
    if (signal?.aborted || options.cancellationToken?.cancelled) abort();
    try {
      await runResumableUpdateDownload({
        url: String(url), version: current.info.version, fileName: canonical.name,
        sha512: options.sha512, expectedSize: file.info.size, directory, routing,
        headers: options.headers, signal: controller.signal, onProgress: options.onProgress,
        deliver: async ({ completedPath }) => {
          await mkdir(dirname(destination), { recursive: true });
          try { await rename(completedPath, destination); }
          catch (error) {
            if (error?.code !== "EXDEV") throw error;
            await copyFile(completedPath, destination);
            await unlink(completedPath);
          }
        },
      });
      return destination;
    } finally {
      signal?.removeEventListener("abort", abort);
      options.cancellationToken?.removeListener("cancel", abort);
    }
  };
  // Blockmap/differential requests use a different executor entry point.
  updater.disableDifferentialDownload = true;
  routedExecutors.add(executor);
};
