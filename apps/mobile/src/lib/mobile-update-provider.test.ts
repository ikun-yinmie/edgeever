import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createElement } from "react";
import { renderToString } from "react-dom/server";

const require = createRequire(import.meta.url);
const apkUrl = "https://github.com/ikun-yinmie/edgeever/releases/download/v1.7.0/edgeever-android-v1.6.50-arm64-v8a.apk";

type Harness = {
  locale: string;
  otaEnabled: boolean;
  installedVersion: string;
  failure: boolean;
  isDevelopment: boolean;
  isExpoGo: boolean;
  alerts: { title: string; message: string; buttons?: { icon?: string; text: string; onPress?: () => unknown }[] }[];
  requests: string[];
  openedUrls: string[];
  otaCalls: number;
  playCalls: number;
};

// Substitute only native/environment boundaries; React, provider, controller,
// release validation, version comparison and destination logic all run for real.
const withProvider = async (options: Partial<Harness>, check: (update: any, h: Harness) => Promise<void>) => {
  const h: Harness = {
    locale: "en-US", otaEnabled: false, installedVersion: "1.6.49", failure: false,
    isDevelopment: false, isExpoGo: false,
    alerts: [], requests: [], openedUrls: [], otaCalls: 0, playCalls: 0, ...options,
  };
  const runtime = globalThis as any;
  const oldFetch = globalThis.fetch;
  const directory = mkdtempSync(join(tmpdir(), "edgeever-update-provider-"));
  runtime.__edgeeverUpdateHarness = h;
  const nativeModules: Record<string, string> = {
    "expo-constants": `const h = globalThis.__edgeeverUpdateHarness; export default { expoConfig: { version: h.installedVersion }, executionEnvironment: h.isExpoGo ? "storeClient" : "bare", appOwnership: h.isExpoGo ? "expo" : null };`,
    "react-native": `const h = globalThis.__edgeeverUpdateHarness; export const Platform = { OS: "android" }; export const AppState = { addEventListener: () => ({ remove() {} }) }; export const Linking = { async openURL(url) { h.openedUrls.push(url); } };`,
    "expo-updates": `const h = globalThis.__edgeeverUpdateHarness; export const isEnabled = h.otaEnabled; export const runtimeVersion = h.installedVersion; export async function checkForUpdateAsync() { h.otaCalls++; return { isAvailable: true }; } export async function fetchUpdateAsync() { h.otaCalls++; return { isNew: true }; } export async function reloadAsync() { h.otaCalls++; }`,
    "../components/LocalizedText": `export const Alert = { alert(title, message, buttons) { globalThis.__edgeeverUpdateHarness.alerts.push({ title, message, buttons }); } };`,
    "./mobile-locale": `export const useMobileLocale = () => ({ resolvedLocale: globalThis.__edgeeverUpdateHarness.locale });`,
    "../../modules/edgeever-app-store": `export function openGooglePlayDetails() { globalThis.__edgeeverUpdateHarness.playCalls++; return "opened"; }`,
  };
  try {
    globalThis.fetch = (async (url: string | URL | Request) => {
      h.requests.push(String(url));
      return h.failure ? new Response(null, { status: 403 }) : Response.json({
        draft: false, prerelease: false, tag_name: "v1.7.0",
        assets: [{ name: "edgeever-android-v1.6.50-arm64-v8a.apk", browser_download_url: apkUrl, digest: `sha256:${"a".repeat(64)}`, size: 48_000_000 }],
      });
    }) as typeof fetch;
    const result = await Bun.build({
      entrypoints: [fileURLToPath(new URL("./mobile-update.tsx", import.meta.url))],
      target: "bun", format: "esm", write: false,
      define: { __DEV__: "globalThis.__edgeeverUpdateHarness.isDevelopment" },
      plugins: [{ name: "native-update-boundaries", setup(build) {
        build.onResolve({ filter: /^react(?:\/|$)/ }, (args) => ({ path: require.resolve(args.path), external: true }));
        build.onResolve({ filter: /^(expo-constants|react-native|expo-updates|\.\.\/components\/LocalizedText|\.\/mobile-locale|\.\.\/\.\.\/modules\/edgeever-app-store)$/ }, (args) => ({ path: args.path, namespace: "native-fixture" }));
        build.onLoad({ filter: /.*/, namespace: "native-fixture" }, (args) => ({ contents: nativeModules[args.path]!, loader: "js" }));
      } }],
    });
    if (!result.success) throw new Error(result.logs.map(String).join("\n"));
    const file = join(directory, "provider.mjs");
    await Bun.write(file, result.outputs[0]!);
    const provider = await import(pathToFileURL(file).href);
    let update: any;
    const Probe = () => { update = provider.useMobileUpdate(); return null; };
    renderToString(createElement(provider.MobileUpdateProvider, null, createElement(Probe)));
    await check(update, h);
  } finally {
    globalThis.fetch = oldFetch;
    delete runtime.__edgeeverUpdateHarness;
    rmSync(directory, { recursive: true, force: true });
  }
};

test.each([
  ["en-US", "Update available", "Download APK from GitHub"],
  ["zh-CN", "发现新版本", "从 GitHub 下载 APK"],
  ["ja", "アップデートがあります", "GitHub から APK をダウンロード"],
])("provider wires the OTA-disabled fork APK check and exact external download in %s", async (locale: string, title: string, downloadLabel: string) => {
  await withProvider({ locale }, async (update, h) => {
    expect(update.isSupported).toBe(true);
    await update.checkForUpdate();
    expect(h.requests).toEqual(["https://api.github.com/repos/ikun-yinmie/edgeever/releases/latest"]);
    expect(h.alerts.at(-1)?.title).toBe(title);
    const button = h.alerts.at(-1)?.buttons?.find((item) => item.text === downloadLabel);
    expect(button?.onPress).toBeFunction();
    await button!.onPress!();
    expect(h.openedUrls).toEqual([apkUrl]);
    expect(h.otaCalls).toBe(0);
    expect(h.playCalls).toBe(0);
    expect(h.alerts.at(-1)?.message).toContain("1.6.50");
  });
}, 30_000);

test.each([
  [false, "Up to date"],
  [true, "Could not check for updates"],
])("manual provider result %s has distinct visible feedback and never falls back to upstream OTA", async (failure: boolean, title: string) => {
  await withProvider({ failure, otaEnabled: true, installedVersion: "1.6.50" }, async (update, h) => {
    await update.checkForUpdate();
    expect(h.alerts.at(-1)?.title).toBe(title);
    expect(h.otaCalls).toBe(0);
  });
}, 30_000);
