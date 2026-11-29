import { describe, expect, test } from "bun:test";
import { classifySessionPlatform, LoginSchema, resolveSessionPlatform } from "@edgeever/shared";
import {
  classifySessionUserAgent,
  groupLoginDeviceSessions,
  resolveSessionClientKind,
  resolveSessionDeviceId,
  type LoginDeviceSessionRow,
} from "../apps/api/src/auth-session-devices";

describe("login device sessions", () => {
  test("accepts an optional stable client device id", () => {
    expect(LoginSchema.parse({ username: "owner", password: "secret", deviceId: "web-device-123456" }).deviceId)
      .toBe("web-device-123456");
    expect(LoginSchema.parse({ username: "owner", password: "secret" }).deviceId).toBeUndefined();
    expect(() => LoginSchema.parse({ username: "owner", password: "secret", deviceId: "short" })).toThrow();
  });

  test("accepts optional platform metadata and detects legacy OS without browser-specific slots", () => {
    expect(LoginSchema.parse({ username: "owner", password: "secret", clientKind: "mobile", clientPlatform: "android" }).clientPlatform).toBe("android");
    expect(() => LoginSchema.parse({ username: "owner", password: "secret", clientPlatform: "chrome" })).toThrow();
    expect(classifySessionPlatform("Mozilla/5.0 (Windows NT 10.0) Chrome/130")).toBe("windows");
    expect(classifySessionPlatform("Mozilla/5.0 (Windows NT 10.0) Firefox/132")).toBe("windows");
    expect(classifySessionPlatform("Mozilla/5.0 (Linux; Android 14) Mobile")).toBe("android");
    expect(classifySessionPlatform("Mozilla/5.0 (Macintosh; Intel Mac OS X 15_0)")).toBe("macos");
    expect(classifySessionPlatform("Mozilla/5.0 (Macintosh) Mobile Safari")).toBe("ios");
    expect(classifySessionPlatform("EdgeEver/1.0 CFNetwork/1490 Darwin/23")).toBe("ios");
    expect(classifySessionPlatform("okhttp/4.12.0")).toBe("android");
    expect(classifySessionPlatform(null)).toBe("unknown");
    expect(resolveSessionPlatform("android", null)).toBe("android");
  });

  test("falls back to a stable legacy user-agent device id", () => {
    expect(resolveSessionDeviceId(undefined, "EdgeEver/1.4.0", "sess_new"))
      .toBe("legacy-ua:EdgeEver/1.4.0");
    expect(resolveSessionDeviceId(undefined, null, "sess_new")).toBe("legacy-session:sess_new");
  });

  test("groups repeated sessions from the same device and preserves the current session", () => {
    const rows: LoginDeviceSessionRow[] = [
      {
        id: "sess_latest",
        device_id: "mobile-installation-1",
        user_agent: "EdgeEver/1.4.0",
        device_label: "手机",
        ip_address: "203.0.113.10",
        ip_country: "CN",
        ip_region: "Guangdong",
        created_at: "2026-07-20T00:00:00.000Z",
        last_seen_at: "2026-07-22T04:00:00.000Z",
        expires_at: "2027-07-20T00:00:00.000Z",
      },
      {
        id: "sess_current",
        device_id: "mobile-installation-1",
        user_agent: "EdgeEver/1.4.0",
        device_label: "手机",
        ip_address: "203.0.113.11",
        ip_country: "CN",
        ip_region: "Guangdong",
        created_at: "2026-07-18T00:00:00.000Z",
        last_seen_at: "2026-07-21T04:00:00.000Z",
        expires_at: "2027-07-18T00:00:00.000Z",
      },
    ];

    expect(groupLoginDeviceSessions(rows, "sess_current")).toEqual([
      {
        id: "sess_current",
        userAgent: "EdgeEver/1.4.0",
        clientKind: "desktop",
        clientPlatform: "unknown",
        label: "手机",
        ipAddress: "203.0.113.11",
        ipCountry: "CN",
        ipRegion: "Guangdong",
        isCurrent: true,
        createdAt: "2026-07-18T00:00:00.000Z",
        lastSeenAt: "2026-07-22T04:00:00.000Z",
        expiresAt: "2027-07-18T00:00:00.000Z",
      },
    ]);
  });

  test("classifies terminals from the reported kind or the user agent", () => {
    expect(classifySessionUserAgent("Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile")).toBe("web");
    expect(classifySessionUserAgent("EdgeEver/1.0 CFNetwork/1490.0.4 Darwin/23.2.0")).toBe("mobile");
    expect(classifySessionUserAgent("Mozilla/5.0 (Windows NT 10.0) EdgeEver/1.106.1 Chrome/130")).toBe("desktop");
    expect(classifySessionUserAgent("Mozilla/5.0 (Windows NT 10.0) Chrome/130")).toBe("web");
    expect(classifySessionUserAgent(null)).toBe("web");
    expect(resolveSessionClientKind("mobile", "Mozilla/5.0 (Windows NT 10.0) Chrome/130")).toBe("web");
    expect(resolveSessionClientKind("mobile", "okhttp/4.12.0")).toBe("mobile");
    expect(resolveSessionClientKind("invalid", "Mozilla/5.0 (Windows NT 10.0) Chrome/130")).toBe("web");
  });
});
