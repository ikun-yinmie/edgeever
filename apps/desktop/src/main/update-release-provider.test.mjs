import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventEmitter } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { describe, expect, spyOn, test } from "bun:test";
import { createUpdateDownloadRouter } from "./update-download-routing.mjs";
import { hashFileSha512, runResumableUpdateDownload } from "./update-resume.mjs";

const require = createRequire(import.meta.url);
const { createClient } = require("electron-updater/out/providerFactory.js");
const providerModule = await import("./update-release-provider.mjs").catch(() => ({}));
const base = "https://github.com/ikun-yinmie/edgeever/releases/download/v2.0.0/";
const api = "https://api.github.com/repos/ikun-yinmie/edgeever/releases/latest";
const name = "EdgeEver-2.0.0-linux-x64.AppImage";
const binary = Buffer.from("public app image");
const sha512 = createHash("sha512").update(binary).digest("base64");
const yaml = `version: 2.0.0\nfiles:\n  - url: ${name}\n    sha512: ${sha512}\n    size: ${binary.length}\npath: ${name}\nsha512: ${sha512}\n`;
const descriptor = (text = yaml) => ({
  tag_name: "v2.0.0", draft: false, prerelease: false, name: "Two", body: "Release notes",
  assets: [
    { name: "latest-linux.yml", size: Buffer.byteLength(text), digest: `sha256:${createHash("sha256").update(text).digest("hex")}`, browser_download_url: `${base}latest-linux.yml` },
    { name, size: binary.length, browser_download_url: `${base}${name}` },
  ],
});
const harness = ({ text = yaml, release = descriptor(text), platform = "linux", fetchOverride, downloadSource = "gh-proxy", routerOptions = {} } = {}) => {
  const calls = [];
  const router = createUpdateDownloadRouter({
    getPreferences: () => ({ downloadSource }),
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      const overridden = await fetchOverride?.(url, init);
      if (overridden !== undefined) return overridden;
      if (url === api) return Response.json(release);
      if (url.endsWith(".yml")) return new Response(text);
      throw new Error(`Unexpected request ${url}`);
    }, ...routerOptions,
  });
  const provider = createClient({ provider: "custom", updateProvider: providerModule.TrustedGitHubReleaseProvider, routing: router }, {}, { platform, executor: {} });
  return { provider, calls, router };
};

describe("canonical GitHub release provider", () => {
  test("accepts cold release metadata beyond the legacy fifteen-second deadline", async () => {
    const timings = [];
    const { provider } = harness({ fetchOverride: async (url, init) => {
      if (url === api) return undefined;
      if (!url.startsWith("https://gh-proxy.com/")) throw new Error("other metadata sources unavailable");
      const started = performance.now();
      try {
        await delay(16_000, undefined, { signal: init.signal });
        return new Response(yaml);
      } finally { timings.push({ elapsedMs: Math.round(performance.now() - started), aborted: init.signal.aborted }); }
    } });
    try {
      expect((await provider.getLatestVersion()).version).toBe("2.0.0");
      expect(timings).toHaveLength(1);
      expect(timings[0].elapsedMs).toBeGreaterThan(15_000);
      expect(timings[0].aborted).toBe(false);
    } finally { console.info(JSON.stringify({ case: "cold-metadata-real-clock", timings })); }
  }, 25_000);

  test("completes real sixteen-second cold responses from probe through metadata and installer sha512 delivery", async () => {
    const directory = await mkdtemp(join(tmpdir(), "edgeever-cold-update-"));
    const timings = [];
    let delivered = 0;
    const { provider, router, calls } = harness({ downloadSource: "auto", fetchOverride: async (url, init) => {
      if (url === api) return undefined;
      if (!url.startsWith("https://gh-proxy.com/")) throw new Error("other release sources unavailable");
      const stage = new Headers(init.headers).has("range") ? "probe" : url.endsWith(".yml") ? "metadata" : "installer";
      const started = performance.now();
      try {
        await delay(16_000, undefined, { signal: init.signal });
        if (stage === "probe") return new Response(binary, { status: 206, headers: { "content-range": `bytes 0-${binary.length - 1}/${binary.length}` } });
        return new Response(stage === "metadata" ? yaml : binary);
      } finally { timings.push({ stage, elapsedMs: Math.round(performance.now() - started), aborted: init.signal.aborted }); }
    } });
    try {
      const info = await provider.getLatestVersion();
      const file = provider.resolveFiles(info)[0];
      await runResumableUpdateDownload({
        url: file.url.href, version: info.version, fileName: name, directory, routing: router,
        sha512: file.info.sha512, expectedSize: file.info.size,
        deliver: async ({ completedPath }) => {
          expect(await readFile(completedPath)).toEqual(binary);
          expect(await hashFileSha512(completedPath)).toBe(sha512);
          delivered += 1;
        },
      });
      expect(delivered).toBe(1);
      expect(timings.map(({ stage }) => stage)).toEqual(["probe", "metadata", "installer"]);
      for (const timing of timings) {
        expect(timing.elapsedMs).toBeGreaterThan(15_000);
        expect(timing.aborted).toBe(false);
      }
      expect(calls.filter(({ init }) => new Headers(init.headers).has("range"))).toHaveLength(2);
      expect(calls.at(-1).url).toBe(`https://gh-proxy.com/${base}${name}`);
    } finally {
      console.info(JSON.stringify({ case: "cold-update-through-digest-real-clock", delivered, timings }));
      await rm(directory, { recursive: true, force: true });
    }
  }, 65_000);

  test("routes the installed MacUpdater executor download while preserving its native cache and Squirrel handoff", async () => {
    expect(providerModule.installRoutedMacUpdateDownloads).toBeFunction();
    const { MacUpdater } = require("electron-updater/out/MacUpdater.js");
    const directory = await mkdtemp(join(tmpdir(), "edgeever-mac-routing-"));
    const architecture = spyOn(require("node:child_process"), "execFileSync").mockImplementation(() => "x86_64");
    try {
      const zipName = name.replace(".AppImage", ".zip");
      const text = yaml.replaceAll(name, zipName);
      const release = descriptor(text);
      release.assets[0].name = "latest-mac.yml";
      release.assets[0].browser_download_url = base + "latest-mac.yml";
      release.assets[1].name = zipName;
      release.assets[1].browser_download_url = base + zipName;
      const { provider, router, calls } = harness({ text, release, platform: "darwin", fetchOverride: (url) => url.endsWith(".zip") ? new Response(binary) : undefined });
      const info = await provider.getLatestVersion();
      const updater = Object.create(MacUpdater.prototype);
      updater.downloadedUpdateHelper = { cacheDir: directory };
      updater._logger = { info() {}, warn() {}, debug() {} };
      updater.httpExecutor = { download: async () => { throw new Error("original net.request must not bypass routing"); } };
      updater.updateInfoAndProvider = { info, provider };
      let nativeHandoff = 0;
      const destination = join(directory, "pending.zip");
      updater.updateDownloaded = async (file, event) => { nativeHandoff += 1; expect(file.info.sha512).toBe(sha512); expect(await readFile(event.downloadedFile)).toEqual(binary); return [event.downloadedFile]; };
      updater.executeDownload = async (task) => {
        await task.task(destination, { sha512: task.fileInfo.info.sha512, cancellationToken: new EventEmitter() });
        return task.done({ downloadedFile: destination, version: info.version });
      };
      providerModule.installRoutedMacUpdateDownloads({ updater, routing: router, directory: join(directory, "parts") });
      expect(await updater.doDownloadUpdate({ updateInfoAndProvider: { info, provider }, disableDifferentialDownload: true })).toEqual([destination]);
      expect(nativeHandoff).toBe(1);
      expect(calls.at(-1).url).toBe(`https://gh-proxy.com/${base}${zipName}`);
    } finally { architecture.mockRestore(); await rm(directory, { recursive: true, force: true }); }
  });

  test("accepts unchanged native artifacts reused under a newer overall release tag", async () => {
    const release = descriptor();
    release.tag_name = "v2.1.0";
    release.assets = release.assets.map((asset) => ({ ...asset, browser_download_url: asset.browser_download_url.replace("/v2.0.0/", "/v2.1.0/") }));
    const { provider } = harness({ release });
    const info = await provider.getLatestVersion();
    expect(info.version).toBe("2.0.0");
    expect(info.tag).toBe("v2.1.0");
    expect(provider.resolveFiles(info)[0].url.href).toBe(`${base.replace("/v2.0.0/", "/v2.1.0/")}${name}`);
    const newerYaml = yaml.replace("version: 2.0.0", "version: 9.0.0");
    const invalid = descriptor(newerYaml);
    const bad = harness({ text: newerYaml, release: invalid }).provider;
    await expect(bad.getLatestVersion()).rejects.toThrow(/version|metadata/i);
  });

  test("rejects release and file substitutions before the updater can trust their checksums", async () => {
    for (const release of [
      { ...descriptor(), draft: true },
      { ...descriptor(), prerelease: true },
      { ...descriptor(), tag_name: "v3.0.0" },
      { ...descriptor(), assets: descriptor().assets.map((asset) => ({ ...asset, browser_download_url: asset.browser_download_url.replace("ikun-yinmie", "other") })) },
      { ...descriptor(), assets: [...descriptor().assets, descriptor().assets[0]] },
    ]) {
      const { provider } = harness({ release });
      await expect(provider.getLatestVersion()).rejects.toThrow(/canonical|release|metadata|asset/i);
    }
    for (const text of [
      yaml.replace(`url: ${name}`, "url: https://evil.test/update.AppImage"),
      yaml.replace(`url: ${name}`, "url: ../escaped.AppImage"),
      yaml.replace(sha512, "not-a-digest"),
      yaml.replace(`size: ${binary.length}`, "size: 999"),
      `${yaml}packages:\n  x64:\n    path: https://evil.test/payload.7z\n`,
    ]) {
      const { provider } = harness({ text });
      await expect(provider.getLatestVersion()).rejects.toThrow(/canonical|release|metadata|asset/i);
    }
  });

  test("auto ranks actual installer ranges before metadata and reuses that decision for the release", async () => {
    const { provider, calls, router } = harness({ downloadSource: "auto", fetchOverride: (url, init) => {
      if (new Headers(init.headers).has("range")) {
        expect(url.endsWith(name)).toBe(true);
        return new Response(binary, { status: 206, headers: { "content-range": `bytes 0-${binary.length - 1}/${binary.length}` } });
      }
      return undefined;
    } });
    const info = await provider.getLatestVersion();
    expect(info.version).toBe("2.0.0");
    expect(calls[0].url).toBe(api);
    expect(calls.filter(({ init }) => new Headers(init.headers).has("range"))).toHaveLength(2);
    await router.routesFor(base + name);
    expect(calls.filter(({ init }) => new Headers(init.headers).has("range"))).toHaveLength(2);
  });

  test("fails honestly on canonical API rate limiting without consulting mirror descriptors", async () => {
    const { provider, calls } = harness({ fetchOverride: (url) => url === api ? new Response("rate limit", { status: 403 }) : undefined });
    await expect(provider.getLatestVersion()).rejects.toThrow("Canonical GitHub API failed with HTTP 403");
    expect(calls.map(({ url }) => url)).toEqual([api]);
  });

  test("rejects mirrored metadata tampering and retries the canonical bytes", async () => {
    const { provider, calls } = harness({ fetchOverride: (url) => url.startsWith("https://gh-proxy.com/") ? new Response(yaml.replace("version: 2.0.0", "version: 9.0.0")) : undefined });
    expect((await provider.getLatestVersion()).version).toBe("2.0.0");
    expect(calls.map(({ url }) => url)).toEqual([api, `https://gh-proxy.com/${base}latest-linux.yml`, `${base}latest-linux.yml`]);
  });

  test("missing GitHub digest permits only canonical TLS metadata, never unsigned mirror metadata", async () => {
    const release = descriptor();
    delete release.assets[0].digest;
    const { provider, calls } = harness({ release });
    expect((await provider.getLatestVersion()).version).toBe("2.0.0");
    expect(calls.map(({ url }) => url)).toEqual([api, `${base}latest-linux.yml`]);
  });

  test("uses the installed updater custom-provider API to authenticate mirrored YAML before resolving canonical files", async () => {
    expect(providerModule.TrustedGitHubReleaseProvider).toBeFunction();
    const { provider, calls } = harness();
    const info = await provider.getLatestVersion();
    expect(info.version).toBe("2.0.0");
    expect(info.releaseNotes).toBe("Release notes");
    expect(provider.resolveFiles(info)[0].url.href).toBe(base + name);
    expect(provider.resolveFiles(info)[0].info.sha512).toBe(sha512);
    expect(calls.map(({ url }) => url)).toEqual([api, `https://gh-proxy.com/${base}latest-linux.yml`]);
    expect(calls[0].init.redirect).toBe("manual");
    expect(calls[0].init.credentials).toBe("omit");
  });
});
