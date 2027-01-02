import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  formatReleaseNoticeVersions,
  hasSeenReleaseNoticeOnDevice,
  isRunningDeployedRelease,
  markReleaseNoticeSeenOnDevice,
  releaseNoticeDeviceSeenKey,
  shouldShowReleaseNotice,
} from "./release-notice";

const values = new Map();
let originalWindow;

beforeEach(() => {
  originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  values.clear();
  globalThis.window = {
    localStorage: {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => values.set(key, String(value)),
    },
  };
});

afterEach(() => {
  if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
  else delete globalThis.window;
});

const status = (overrides = {}) => ({
  active: true,
  remainingMs: 60_000,
  authenticated: true,
  seen: false,
  ...overrides,
});

describe("release notice visibility", () => {
  test("requires an active three-hour window", () => {
    expect(shouldShowReleaseNotice({ status: status({ active: false }), surface: "workspace", deviceSeen: false })).toBe(false);
    expect(shouldShowReleaseNotice({ status: status({ remainingMs: 0 }), surface: "workspace", deviceSeen: false })).toBe(false);
    expect(shouldShowReleaseNotice({ status: null, surface: "workspace", deviceSeen: false })).toBe(false);
  });

  test("workspace notices are per account", () => {
    expect(shouldShowReleaseNotice({ status: status(), surface: "workspace", deviceSeen: false })).toBe(true);
    expect(shouldShowReleaseNotice({ status: status({ seen: true }), surface: "workspace", deviceSeen: false })).toBe(false);
    expect(shouldShowReleaseNotice({ status: status({ authenticated: false }), surface: "workspace", deviceSeen: true })).toBe(false);
    expect(shouldShowReleaseNotice({ status: status({ authenticated: false }), surface: "workspace", deviceSeen: false })).toBe(true);
  });

  test("share pages follow the account when signed in, otherwise the computer", () => {
    expect(shouldShowReleaseNotice({ status: status({ seen: true }), surface: "share", deviceSeen: false })).toBe(false);
    expect(shouldShowReleaseNotice({ status: status({ seen: false }), surface: "share", deviceSeen: true })).toBe(true);
    expect(shouldShowReleaseNotice({
      status: status({ authenticated: false, seen: false }),
      surface: "share",
      deviceSeen: true,
    })).toBe(false);
    expect(shouldShowReleaseNotice({
      status: status({ authenticated: false, seen: false }),
      surface: "share",
      deviceSeen: false,
    })).toBe(true);
  });

  test("device seen state is scoped to one release", () => {
    expect(hasSeenReleaseNoticeOnDevice("v1.0.0:abc")).toBe(false);
    markReleaseNoticeSeenOnDevice("v1.0.0:abc");
    expect(hasSeenReleaseNoticeOnDevice("v1.0.0:abc")).toBe(true);
    expect(hasSeenReleaseNoticeOnDevice("v1.1.0:def")).toBe(false);
    expect(values.has(releaseNoticeDeviceSeenKey("v1.0.0:abc"))).toBe(true);
  });

  test("never announces the release this tab already runs", () => {
    const release = {
      release: { version: "1.131.0", build: "aaaaaaaaaaaa", releaseKey: "1.131.0:aaaaaaaaaaaa", releasedAt: null },
    };
    const sameBuild = { version: "1.131.0", build: "aaaaaaaaaaaa" };
    const olderBuild = { version: "1.131.0", build: "bbbbbbbbbbbb" };
    const legacyCurrent = { version: "1.131.0", build: "local" };
    const legacyOlder = { version: "1.130.0", build: "local" };
    expect(isRunningDeployedRelease(release, sameBuild)).toBe(true);
    expect(isRunningDeployedRelease(release, olderBuild)).toBe(false);
    expect(isRunningDeployedRelease(release, legacyCurrent)).toBe(true);
    expect(isRunningDeployedRelease(release, legacyOlder)).toBe(false);
    expect(shouldShowReleaseNotice({
      status: { ...status(), ...release }, surface: "workspace", deviceSeen: false, client: sameBuild,
    })).toBe(false);
    expect(shouldShowReleaseNotice({
      status: { ...status(), ...release }, surface: "workspace", deviceSeen: false, client: olderBuild,
    })).toBe(true);
    expect(shouldShowReleaseNotice({
      status: { ...status(), ...release }, surface: "share", deviceSeen: false, client: legacyCurrent,
    })).toBe(false);
    expect(shouldShowReleaseNotice({
      status: { ...status(), ...release }, surface: "share", deviceSeen: false, client: legacyOlder,
    })).toBe(true);
  });

  test("distinguishes builds when the version string alone cannot", () => {
    const release = {
      release: { version: "1.131.0", build: "bbbbbbbbbbbb", releaseKey: "1.131.0:bbbbbbbbbbbb", releasedAt: null },
    };
    expect(formatReleaseNoticeVersions(release, { version: "1.131.0", build: "aaaaaaaaaaaa" }))
      .toEqual({ current: "1.131.0 (aaaaaaa)", latest: "1.131.0 (bbbbbbb)" });
    expect(formatReleaseNoticeVersions(release, { version: "1.131.0+2", build: "aaaaaaaaaaaa" }))
      .toEqual({ current: "1.131.0+2 (aaaaaaa)", latest: "1.131.0 (bbbbbbb)" });
    expect(formatReleaseNoticeVersions(release, { version: "1.130.0", build: "aaaaaaaaaaaa" }))
      .toEqual({ current: "1.130.0", latest: "1.131.0" });
    expect(formatReleaseNoticeVersions(release, { version: "1.131.0", build: "local" }))
      .toEqual({ current: "1.131.0", latest: "1.131.0" });
  });
});
