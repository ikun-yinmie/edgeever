import { expect, test } from "bun:test";
import {
  ANDROID_APPLICATION_ID,
  findNewerMobileRelease,
  getAndroidInstallUpdateSources,
} from "./mobile-release";

const responseWithTag = (tagName: string, androidVersion = tagName.replace(/^v/, "")) => new Response(JSON.stringify({
  assets: [{
    browser_download_url: `https://github.com/ikun-yinmie/edgeever/releases/download/${tagName}/edgeever-android-v${androidVersion}-arm64-v8a.apk`,
    digest: `sha256:${"a".repeat(64)}`,
    name: `edgeever-android-v${androidVersion}-arm64-v8a.apk`,
    size: 48_000_000,
  }],
  draft: false,
  prerelease: false,
  tag_name: tagName,
}), {
  headers: { "Content-Type": "application/json" },
  status: 200,
});

test("finds a newer formal GitHub release", async () => {
  const release = await findNewerMobileRelease("0.4.14", async () => responseWithTag("v0.4.15"));

  expect(release).toEqual({
    digest: `sha256:${"a".repeat(64)}`,
    downloadUrl: "https://github.com/ikun-yinmie/edgeever/releases/download/v0.4.15/edgeever-android-v0.4.15-arm64-v8a.apk",
    fileName: "edgeever-android-v0.4.15-arm64-v8a.apk",
    size: 48_000_000,
    version: "0.4.15",
  });
});

test("does not treat the current or an older release as an update", async () => {
  expect(await findNewerMobileRelease("0.4.15", async () => responseWithTag("v0.4.15"))).toBeNull();
  expect(await findNewerMobileRelease("0.4.15", async () => responseWithTag("v0.4.14"))).toBeNull();
});

test("uses the actual reused Android asset version instead of the overall release tag", async () => {
  expect(await findNewerMobileRelease("1.6.50", async () => responseWithTag("v1.7.0", "1.6.50"))).toBeNull();
  expect(await findNewerMobileRelease("1.6.49", async () => responseWithTag("v1.7.0", "1.6.50"))).toEqual({
    digest: `sha256:${"a".repeat(64)}`,
    downloadUrl: "https://github.com/ikun-yinmie/edgeever/releases/download/v1.7.0/edgeever-android-v1.6.50-arm64-v8a.apk",
    fileName: "edgeever-android-v1.6.50-arm64-v8a.apk",
    size: 48_000_000,
    version: "1.6.50",
  });
});

test("rejects invalid release responses instead of claiming the app is current", async () => {
  await expect(findNewerMobileRelease("0.4.14", async () => responseWithTag("latest"))).rejects.toThrow(
    "Invalid GitHub release version"
  );
  await expect(findNewerMobileRelease("0.4.14", async () => new Response(null, { status: 403 }))).rejects.toThrow(
    "status 403"
  );
  await expect(findNewerMobileRelease("0.4.14", async () => new Response(JSON.stringify({
    assets: [],
    draft: false,
    prerelease: false,
    tag_name: "v0.4.15",
  })))).rejects.toThrow("exactly one Android APK");
  await expect(findNewerMobileRelease("0.4.14", async () => new Response(JSON.stringify({
    assets: [{
      browser_download_url: "https://attacker.invalid/edgeever.apk",
      digest: `sha256:${"a".repeat(64)}`,
      name: "edgeever-android-v0.4.15-arm64-v8a.apk",
      size: 48_000_000,
    }],
    draft: false,
    prerelease: false,
    tag_name: "v0.4.15",
  })))).rejects.toThrow("exactly one Android APK");
});

test("offers only the exact discovered fork APK, never upstream Play or latest-page redirects", async () => {
  const release = await findNewerMobileRelease("1.6.49", async () => responseWithTag("v1.7.0", "1.6.50"));
  expect(ANDROID_APPLICATION_ID).toBe("org.edgeever.mobile");
  expect(getAndroidInstallUpdateSources(release!)).toEqual([{
    id: "github",
    labelEn: "Download APK from GitHub",
    labelJa: "GitHub から APK をダウンロード",
    labelZh: "从 GitHub 下载 APK",
    url: "https://github.com/ikun-yinmie/edgeever/releases/download/v1.7.0/edgeever-android-v1.6.50-arm64-v8a.apk",
  }]);
});

test("checks only the permanent fork canonical release API", async () => {
  const requests: unknown[] = [];
  await findNewerMobileRelease("0.4.14", async (url) => {
    requests.push(url);
    return responseWithTag("v0.4.15");
  });
  expect(requests).toEqual(["https://api.github.com/repos/ikun-yinmie/edgeever/releases/latest"]);
});

test("rejects draft, prerelease, or unspecified publication status", async () => {
  for (const flags of [
    { draft: true, prerelease: false },
    { draft: false, prerelease: true },
    { draft: undefined, prerelease: false },
    { draft: false, prerelease: undefined },
  ]) {
    const payload = await responseWithTag("v0.4.15").json();
    await expect(findNewerMobileRelease("0.4.14", async () => Response.json({ ...payload, ...flags })))
      .rejects.toThrow("published stable release");
  }
});

test.each(["0.4.15", " v0.4.15", "v0.4.15 ", "v0.4.15\n", "v0.4.15\r", "v0.4.15-beta.1", "v0.4.15+build", "v00.4.15"] )(
  "rejects nonliteral stable release tag %j", async (tag: string) => {
    await expect(findNewerMobileRelease("0.4.14", async () => responseWithTag(tag, "0.4.15")))
      .rejects.toThrow("Invalid GitHub release version");
  }
);

test.each([
  "https://github.com/ikun-yinmie/edgeever/releases/download/v0.4.16/edgeever-android-v0.4.15-arm64-v8a.apk",
  "https://github.com/ikun-yinmie/edgeever/releases/download/v0.4.15/different.apk",
  "https://github.com/ikun-yinmie/edgeever/releases/download/v0.4.15/edgeever-android-v0.4.15-arm64-v8a.apk?redirect=1",
  "https://github.com/ikun-yinmie/edgeever/releases/download/v0.4.15/edgeever-android-v0.4.15-arm64-v8a.apk#fragment",
  "https://github.com/ikun-yinmie/edgeever/releases/download/v0.4.15/../edgeever-android-v0.4.15-arm64-v8a.apk",
  "https://github.com/ikun-yinmie/edgeever/releases/download/%760.4.15/edgeever-android-v0.4.15-arm64-v8a.apk",
  "https://github.com/tianma-if/edgeever/releases/download/v0.4.15/edgeever-android-v0.4.15-arm64-v8a.apk",
  "https://github.com.evil.invalid/ikun-yinmie/edgeever/releases/download/v0.4.15/edgeever-android-v0.4.15-arm64-v8a.apk",
  "https://github.com/ikun-yinmie/edgeever-extra/releases/download/v0.4.15/edgeever-android-v0.4.15-arm64-v8a.apk",
])("binds the APK URL to the exact canonical fork, literal release tag and filename: %s", async (url: string) => {
  const payload = await responseWithTag("v0.4.15").json();
  payload.assets[0].browser_download_url = url;
  await expect(findNewerMobileRelease("0.4.14", async () => Response.json(payload)))
    .rejects.toThrow("exactly one Android APK");
});

test("rejects an APK filename with an invalid semantic version", async () => {
  await expect(findNewerMobileRelease("0.4.14", async () => responseWithTag("v0.4.15", "00.4.15")))
    .rejects.toThrow("exactly one Android APK");
});

test("sets an abort signal and disallows canonical API redirects", async () => {
  let options: RequestInit | undefined;
  await findNewerMobileRelease("0.4.14", async (_url, init) => {
    options = init;
    return responseWithTag("v0.4.15");
  });
  expect(options?.signal).toBeInstanceOf(AbortSignal);
  expect(options?.redirect).toBe("error");
  expect(options?.signal?.aborted).toBe(false);
});

test.each(["fetch", "body"])("bounds a stalled %s even when the transport ignores abort", async (stage: string) => {
  let signal: AbortSignal | null | undefined;
  const check = findNewerMobileRelease("0.4.14", async (_url, init) => {
    signal = init?.signal;
    if (stage === "fetch") return new Promise<Response>(() => undefined);
    return { ok: true, json: () => new Promise(() => undefined) } as Response;
  }, 20).then(() => "unexpected success", (error: Error) => error.message);
  const watchdog = new Promise<string>((resolve) => setTimeout(() => resolve("still pending"), 200));
  expect(await Promise.race([check, watchdog])).toContain("timed out");
  expect(signal?.aborted).toBe(true);
});

test.each([
  { digest: "sha256:short" },
  { digest: `sha512:${"a".repeat(64)}` },
  { digest: undefined },
  { size: 0 },
  { size: -1 },
  { size: 1.5 },
  { size: "48000000" },
  { size: Number.MAX_SAFE_INTEGER + 1 },
  { name: "edgeever-android-v0.4.15-arm64-v8a.apk.exe" },
])("retains the APK metadata and stable filename safety checks: %j", async (change: Record<string, unknown>) => {
  const payload = await responseWithTag("v0.4.15").json();
  Object.assign(payload.assets[0], change);
  await expect(findNewerMobileRelease("0.4.14", async () => Response.json(payload)))
    .rejects.toThrow("exactly one Android APK");
});

test("does not choose between ambiguous Android APKs", async () => {
  const payload = await responseWithTag("v0.4.15").json();
  payload.assets.push({ ...payload.assets[0] });
  await expect(findNewerMobileRelease("0.4.14", async () => Response.json(payload)))
    .rejects.toThrow("exactly one Android APK");
});

test.each(["\n", "\r", "\u2028"])("rejects trailing URL line terminators instead of treating a regex prefix as exact: %j", async (suffix: string) => {
  const payload = await responseWithTag("v0.4.15").json();
  payload.assets[0].browser_download_url += suffix;
  await expect(findNewerMobileRelease("0.4.14", async () => Response.json(payload)))
    .rejects.toThrow("exactly one Android APK");
});
