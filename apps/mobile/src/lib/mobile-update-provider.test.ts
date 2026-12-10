import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { build as bundle } from "esbuild";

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
  blocked: string | null;
  safetyCalls: number;
  storage: Map<string, string>;
  scans: number;
  onScan: ((scan: number) => Promise<void>) | null;
  onReceipt: (() => Promise<void>) | null;
};

type Safety = ReturnType<typeof import("./mobile-update-safety").createMobileClientUpdateSafety>;
let providerBundle: Promise<Uint8Array> | undefined;

// Substitute only native/environment boundaries; React, provider, controller,
// registry, draft scanner, receipt and destination logic all run for real.
const withProvider = async (options: Partial<Harness>, check: (update: any, h: Harness, safety: Safety, actual: any) => Promise<void>) => {
  const h: Harness = {
    locale: "en-US", otaEnabled: false, installedVersion: "1.6.49", failure: false,
    isDevelopment: false, isExpoGo: false,
    alerts: [], requests: [], openedUrls: [], otaCalls: 0, playCalls: 0, blocked: null, safetyCalls: 0,
    storage: new Map(), scans: 0, onScan: null, onReceipt: null, ...options,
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
    "@react-native-async-storage/async-storage": `const h = globalThis.__edgeeverUpdateHarness; export default {
      async getItem(key) { return h.storage.get(key) ?? null; },
      async setItem(key, value) { await h.onReceipt?.(); h.storage.set(key, value); },
      async removeItem(key) { h.storage.delete(key); },
      async getAllKeys() { h.scans++; await h.onScan?.(h.scans); return [...h.storage.keys()]; }
    };`,
  };
  try {
    globalThis.fetch = (async (url: string | URL | Request) => {
      h.requests.push(String(url));
      return h.failure ? new Response(null, { status: 403 }) : Response.json({
        draft: false, prerelease: false, tag_name: "v1.7.0",
        assets: [{ name: "edgeever-android-v1.6.50-arm64-v8a.apk", browser_download_url: apkUrl, digest: `sha256:${"a".repeat(64)}`, size: 48_000_000 }],
      });
    }) as typeof fetch;
    const contents = await (providerBundle ??= bundle({
      entryPoints: ["provider-fixture"], bundle: true,
      platform: "node", format: "esm", write: false,
      define: { __DEV__: "globalThis.__edgeeverUpdateHarness.isDevelopment" },
      plugins: [{ name: "native-update-boundaries", setup(build) {
        build.onResolve({ filter: /^react(?:\/|$)/ }, (args) => ({ path: require.resolve(args.path), external: true }));
        build.onResolve({ filter: /^provider-fixture$/ }, () => ({ path: "entry", namespace: "provider-fixture" }));
        build.onLoad({ filter: /.*/, namespace: "provider-fixture" }, () => ({
          loader: "ts", resolveDir: fileURLToPath(new URL(".", import.meta.url)),
          contents: `export * from ${JSON.stringify(fileURLToPath(new URL("./mobile-update.tsx", import.meta.url)))};
            export * from ${JSON.stringify(fileURLToPath(new URL("./mobile-update-safety.ts", import.meta.url)))};
            export * from ${JSON.stringify(fileURLToPath(new URL("./mobile-drafts.ts", import.meta.url)))};
            export * from ${JSON.stringify(fileURLToPath(new URL("./sync-queue.ts", import.meta.url)))};`,
        }));
        build.onResolve({ filter: /^(expo-constants|react-native|expo-updates|\.\.\/components\/LocalizedText|\.\/mobile-locale|@react-native-async-storage\/async-storage|\.\.\/\.\.\/modules\/edgeever-app-store)$/ }, (args) => ({ path: args.path, namespace: "native-fixture" }));
        build.onLoad({ filter: /.*/, namespace: "native-fixture" }, (args) => ({ contents: nativeModules[args.path]!, loader: "js" }));
      } }],
    }).then((result) => result.outputFiles![0]!.contents));
    const file = join(directory, "provider.mjs");
    await Bun.write(file, contents);
    const provider = await import(pathToFileURL(file).href);
    const safety = provider.mobileClientUpdateSafety as Safety;
    safety.registerGuard(async () => {
      h.safetyCalls++;
      if (h.blocked) return h.blocked;
      return provider.prepareMobileClientUpdate({
        hasActiveEditor: () => safety.hasActiveEditor(),
        flushActiveEditor: () => safety.flushActiveEditors(),
        hasLocalDrafts: () => provider.hasMobileLocalDrafts("fixture-scope", async () => true),
        verifyOnline: async () => undefined,
        syncAllPending: async () => undefined,
        readSummary: () => provider.loadMobileSyncQueueSummary("fixture-scope"),
      });
    });
    let update: any;
    const Probe = () => { update = provider.useMobileUpdate(); return null; };
    renderToString(createElement(provider.MobileUpdateProvider, null, createElement(Probe)));
    await check(update, h, safety, provider);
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

test.each(["pending", "conflict", "offline", "failed"])("the provider does not expose a download when safety is %s", async (blocked: string) => {
  await withProvider({ blocked }, async (update, h) => {
    await update.checkForUpdate();
    expect(h.safetyCalls).toBe(1);
    expect(h.openedUrls).toEqual([]);
    expect(h.requests).toEqual([]);
    expect(h.alerts.at(-1)?.buttons?.some((button) => button.icon === "github")).not.toBe(true);
    expect(h.alerts.at(-1)?.message).toBeTruthy();
  });
}, 30_000);

test("opening a previously offered source rechecks safety before leaving the app", async () => {
  await withProvider({}, async (update, h) => {
    await update.checkForUpdate();
    const source = h.alerts.at(-1)?.buttons?.find((button) => button.icon === "github");
    expect(source?.onPress).toBeFunction();
    h.blocked = "pending";
    await source!.onPress!();
    expect(h.openedUrls).toEqual([]);
    expect(h.safetyCalls).toBe(2);
  });
}, 30_000);

for (const boundary of ["initial draft scan", "final draft scan", "receipt write"] as const) {
  test.each(["editor opens", "editor opens then closes", "guard replaced"])(
    `lifecycle changes during ${boundary} block the external APK handoff: %s`, async (change: string) => {
      await withProvider({}, async (update, h, safety) => {
        await update.checkForUpdate();
        const source = h.alerts.at(-1)?.buttons?.find((button) => button.icon === "github");
        expect(source?.onPress).toBeFunction();
        const heldScan = h.scans + (boundary === "initial draft scan" ? 1 : 2);
        let entered!: () => void;
        let resume!: () => void;
        const paused = new Promise<void>((resolve) => { entered = resolve; });
        const released = new Promise<void>((resolve) => { resume = resolve; });
        const hold = async () => { entered(); await released; };
        if (boundary === "receipt write") h.onReceipt = hold;
        else h.onScan = async (scan) => { if (scan === heldScan) await hold(); };
        const handoff = source!.onPress!();
        await paused;
        let flushes = 0;
        let unregister: () => void;
        if (change === "guard replaced") unregister = safety.registerGuard(async () => null);
        else {
          unregister = safety.registerEditor(async () => { flushes++; });
          if (change === "editor opens then closes") unregister();
        }
        try {
          resume();
          await handoff;
          expect(h.openedUrls).toEqual([]);
          expect(safety.hasActiveEditor()).toBe(change === "editor opens");
          expect(flushes).toBe(0);
          expect(h.alerts.at(-1)?.title).toBe("Update paused. Your notes are kept.");
          // A persisted receipt is feedback metadata, never permission to leave.
          expect([...h.storage.values()]).toEqual(boundary === "receipt write" ? [h.installedVersion] : []);
        } finally {
          unregister();
        }
      });
    }, 30_000
  );
}

test("queue work created during receipt persistence revokes the APK handoff without an editor lifecycle", async () => {
  await withProvider({}, async (update, h, safety, actual) => {
    await update.checkForUpdate();
    const source = h.alerts.at(-1)?.buttons?.find((button) => button.icon === "github");
    expect(source?.onPress).toBeFunction();
    h.onReceipt = async () => {
      h.onReceipt = null;
      await actual.queueMobileMemoUpdate("fixture-scope", {
        memoId: "task-note", expectedRevision: 7, expectedContentHash: "a".repeat(64),
        title: "Task edit", contentMarkdown: "- [x] Not uploaded", notebookId: "nb", tags: [],
      });
    };
    await source!.onPress!();
    expect(safety.hasActiveEditor()).toBe(false);
    expect(await actual.loadMobileSyncQueueSummary("fixture-scope")).toEqual({ total: 1, pending: 1, syncing: 0, conflict: 0, error: 0 });
    expect(h.openedUrls).toEqual([]);
    expect(h.alerts.at(-1)?.title).toBe("Update paused. Your notes are kept.");
    expect((await actual.listMobileSyncQueueItems("fixture-scope"))[0]?.payload.contentMarkdown).toBe("- [x] Not uploaded");
  });
}, 30_000);
