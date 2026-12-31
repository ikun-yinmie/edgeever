import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  hasSeenReleaseNoticeOnDevice,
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
});
