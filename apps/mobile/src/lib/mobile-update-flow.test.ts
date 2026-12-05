import { expect, test } from "bun:test";
import { createMobileUpdateController, type MobileUpdateCheckState } from "./mobile-update-flow";

const releaseResponse = () => Response.json({
  draft: false,
  prerelease: false,
  tag_name: "v1.7.0",
  assets: [{
    name: "edgeever-android-v1.6.50-arm64-v8a.apk",
    browser_download_url: "https://github.com/ikun-yinmie/edgeever/releases/download/v1.7.0/edgeever-android-v1.6.50-arm64-v8a.apk",
    digest: `sha256:${"a".repeat(64)}`,
    size: 48_000_000,
  }],
});

test("release Android discovers the actual fork APK even when Expo Updates is disabled", async () => {
  const states: MobileUpdateCheckState[] = [];
  const feedback: string[] = [];
  const requests: unknown[] = [];
  let otaChecks = 0;
  const controller = createMobileUpdateController({
    platform: "android",
    isDevelopment: false,
    isExpoGo: false,
    otaEnabled: false,
    installedVersion: "1.6.49",
    fetchRelease: async (url: unknown) => { requests.push(url); return releaseResponse(); },
    checkOta: async () => { otaChecks++; return { isAvailable: true }; },
    onStateChange: (state) => states.push(state),
    onFeedback: (kind: string) => feedback.push(kind),
  });
  expect(controller.isSupported).toBe(true);
  await controller.checkForUpdate(true);
  expect(requests).toEqual(["https://api.github.com/repos/ikun-yinmie/edgeever/releases/latest"]);
  expect(states.map((state) => state.status)).toEqual(["checking", "available"]);
  expect(states.at(-1)!.updateKind).toBe("install");
  expect(states.at(-1)!.installRelease!.version).toBe("1.6.50");
  expect(otaChecks).toBe(0);
  expect(feedback).toEqual(["available"]);
});

test("manual current feedback uses the reused APK version without falling back to upstream OTA", async () => {
  const states: MobileUpdateCheckState[] = [];
  const feedback: string[] = [];
  let otaChecks = 0;
  const controller = createMobileUpdateController({
    platform: "android", isDevelopment: false, isExpoGo: false, otaEnabled: true,
    installedVersion: "1.6.50",
    fetchRelease: async () => releaseResponse(),
    checkOta: async () => { otaChecks++; return { isAvailable: true }; },
    onStateChange: (state) => states.push(state),
    onFeedback: (kind) => feedback.push(kind),
  });
  await controller.checkForUpdate(true);
  expect(states.at(-1)).toEqual({ status: "current", updateKind: null, installRelease: null });
  expect(feedback).toEqual(["current"]);
  expect(otaChecks).toBe(0);
});

test.each(["http", "json", "timeout", "version"])("manual %s failure is error, never current or upstream OTA, and can retry", async (failure: string) => {
  const states: MobileUpdateCheckState[] = [];
  const feedback: string[] = [];
  let broken = true;
  let otaChecks = 0;
  const controller = createMobileUpdateController({
    platform: "android", isDevelopment: false, isExpoGo: false, otaEnabled: true,
    installedVersion: failure === "version" ? null : "1.6.50",
    releaseTimeoutMs: 10,
    fetchRelease: async () => {
      if (!broken) return releaseResponse();
      if (failure === "timeout") return new Promise<Response>(() => undefined);
      if (failure === "json") return new Response("not-json");
      return new Response(null, { status: 403 });
    },
    checkOta: async () => { otaChecks++; return { isAvailable: true }; },
    onStateChange: (state) => states.push(state),
    onFeedback: (kind) => feedback.push(kind),
  });
  await controller.checkForUpdate(true);
  expect(states.at(-1)).toEqual({ status: "error", updateKind: null, installRelease: null });
  expect(feedback).toEqual(["error"]);
  expect(otaChecks).toBe(0);
  broken = false;
  await controller.checkForUpdate(true);
  expect(states.at(-1)!.status).toBe(failure === "version" ? "error" : "current");
});

test("coalesces foreground and manual checks while preserving one manual result notification", async () => {
  const states: MobileUpdateCheckState[] = [];
  const feedback: string[] = [];
  let requests = 0;
  let finish!: (response: Response) => void;
  const pending = new Promise<Response>((resolve) => { finish = resolve; });
  const controller = createMobileUpdateController({
    platform: "android", isDevelopment: false, isExpoGo: false, otaEnabled: false,
    installedVersion: "1.6.50",
    fetchRelease: async () => { requests++; return pending; },
    checkOta: async () => { throw new Error("No upstream fallback"); },
    onStateChange: (state) => states.push(state),
    onFeedback: (kind) => feedback.push(kind),
  });
  const automatic = controller.checkForUpdate(false);
  const manual = controller.checkForUpdate(true);
  expect(manual).toBe(automatic);
  finish(releaseResponse());
  await manual;
  expect(requests).toBe(1);
  expect(feedback).toEqual(["current"]);
  feedback.length = 0;
  await controller.checkForUpdate(false);
  expect(feedback).toEqual([]);
});

test.each([
  { platform: "android", isDevelopment: true, isExpoGo: false, otaEnabled: true },
  { platform: "android", isDevelopment: false, isExpoGo: true, otaEnabled: true },
  { platform: "ios", isDevelopment: false, isExpoGo: false, otaEnabled: false },
])("does not contact update services in unsupported environments: %j", async (environment) => {
  let requests = 0;
  const feedback: string[] = [];
  const controller = createMobileUpdateController({
    ...environment, installedVersion: "1.6.50",
    fetchRelease: async () => { requests++; return releaseResponse(); },
    checkOta: async () => { requests++; return { isAvailable: true }; },
    onStateChange: () => undefined, onFeedback: (kind) => feedback.push(kind),
  });
  expect(controller.isSupported).toBe(false);
  await controller.checkForUpdate(false);
  expect(feedback).toEqual([]);
  await controller.checkForUpdate(true);
  expect(requests).toBe(0);
  expect(feedback).toEqual(["unsupported"]);
});

test("preserves the enabled non-Android OTA check without contacting the APK service", async () => {
  const states: MobileUpdateCheckState[] = [];
  let apkRequests = 0;
  let otaChecks = 0;
  const controller = createMobileUpdateController({
    platform: "ios", isDevelopment: false, isExpoGo: false, otaEnabled: true,
    installedVersion: null,
    fetchRelease: async () => { apkRequests++; return releaseResponse(); },
    checkOta: async () => { otaChecks++; return { isAvailable: true }; },
    onStateChange: (state) => states.push(state), onFeedback: () => undefined,
  });
  await controller.checkForUpdate(true);
  expect(states.at(-1)).toEqual({ status: "available", updateKind: "ota", installRelease: null });
  expect(apkRequests).toBe(0);
  expect(otaChecks).toBe(1);
});
