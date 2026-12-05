import { expect, test } from "bun:test";
import type { MobileInstallUpdateSource } from "./mobile-release";
import { openMobileInstallUpdateSource } from "./mobile-update-destination";

const github: MobileInstallUpdateSource = {
  id: "github",
  labelEn: "Download APK from GitHub",
  labelJa: "GitHub から APK をダウンロード",
  labelZh: "从 GitHub 下载 APK",
  url: "https://github.com/ikun-yinmie/edgeever/releases/download/v1.7.0/edgeever-android-v1.6.50-arm64-v8a.apk",
};

test("opens the exact discovered APK in the external URL handler with its binding preserved", async () => {
  const openedUrls: string[] = [];
  const linking = {
    async openURL(url: string) {
      expect(this).toBe(linking);
      openedUrls.push(url);
    },
  };
  expect(await openMobileInstallUpdateSource(github, { linking })).toEqual({ status: "opened" });
  expect(openedUrls).toEqual([github.url]);
});

test.each([
  "market://details?id=org.edgeever.mobile",
  "https://play.google.com/store/apps/details?id=org.edgeever.mobile",
  "https://github.com/ikun-yinmie/edgeever/releases/latest",
  "https://github.com/tianma-if/edgeever/releases/download/v1.7.0/edgeever-android-v1.6.50-arm64-v8a.apk",
  github.url + "?redirect=1",
  github.url.replace("v1.7.0/", "v1.7.0-beta/"),
  github.url.replace("v1.6.50-arm64", "v01.6.50-arm64"),
  github.url.replace("github.com/", "github.com.evil.invalid/"),
])("refuses untrusted or nondiscovered destinations before opening: %s", async (url: string) => {
  const opened: string[] = [];
  await expect(openMobileInstallUpdateSource({ ...github, url }, {
    linking: { openURL: async (value) => { opened.push(value); } },
  })).rejects.toThrow("Invalid Android update destination");
  expect(opened).toEqual([]);
});

test("refuses an injected upstream store source even if its URL looks canonical", async () => {
  await expect(openMobileInstallUpdateSource({ ...github, id: "google-play" } as unknown as MobileInstallUpdateSource, {
    linking: { openURL: async () => { throw new Error("Must not open"); } },
  })).rejects.toThrow("Invalid Android update destination");
});

test("propagates external browser failures instead of claiming the destination opened", async () => {
  await expect(openMobileInstallUpdateSource(github, {
    linking: { openURL: async () => { throw new Error("browser unavailable"); } },
  })).rejects.toThrow("browser unavailable");
});

test.each(["\n", "\r", "\u2028"])("does not open a canonical-looking URL with a trailing line terminator %j", async (suffix: string) => {
  await expect(openMobileInstallUpdateSource({ ...github, url: github.url + suffix }, {
    linking: { openURL: async () => { throw new Error("Must not open"); } },
  })).rejects.toThrow("Invalid Android update destination");
});
