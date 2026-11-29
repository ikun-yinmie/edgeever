import { describe, expect, test } from "bun:test";
import { createEdgeEverClient } from "@edgeever/client";
import {
  describeMobileLoginDevice,
  formatMobileLoginDeviceTime,
  mobileLoginDeviceActionError,
  mobileLoginDeviceRevokePrompt,
  performMobileLoginDeviceAction,
  type MobileLoginDeviceAction,
} from "./mobile-login-devices";
import { translateMobileText } from "./mobile-locale";

const other = { type: "session", session: { id: "other-device", isCurrent: false } } as const;
const current = { type: "session", session: { id: "current-device", isCurrent: true } } as const;
const others = { type: "others" } as const;
const label = { type: "label", sessionId: "other-device", label: " Office " } as const;

const createTestClient = (status = 200) => {
  const calls: Array<{ path: string; method: string; body: unknown; authorization: string | null }> = [];
  const client = createEdgeEverClient({
    baseUrl: "https://notes.example",
    token: "mobile-test-token",
    fetch: (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({
        path: new URL(String(url)).pathname,
        method: init?.method ?? "GET",
        body: init?.body ? JSON.parse(String(init.body)) : null,
        authorization: new Headers(init?.headers).get("Authorization"),
      });
      return new Response(JSON.stringify(status === 200 ? { ok: true, sessions: [] } : { error: { code: "unavailable", message: "private server details" } }), {
        status,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch,
  });
  return { client, calls };
};

describe("native login device platform display", () => {
  test("uses stored platform even when user agent is missing or disagrees", () => {
    for (const [clientPlatform, expected] of [
      ["windows", "Windows"], ["macos", "macOS"], ["linux", "Linux"], ["android", "Android"], ["ios", "iOS"],
    ] as const) {
      expect(describeMobileLoginDevice({ clientPlatform, clientKind: "web", userAgent: "Android okhttp" })).toMatchObject({ platform: expected, clientKind: "Web" });
      expect(describeMobileLoginDevice({ clientPlatform, clientKind: "mobile", userAgent: null })).toMatchObject({ platform: expected, clientKind: "客户端" });
    }
  });

  test("groups native mobile and desktop as clients and never guesses legacy client kind", () => {
    for (const clientKind of ["mobile", "desktop"] as const) {
      expect(describeMobileLoginDevice({ clientKind, userAgent: null }).clientKind).toBe("客户端");
    }
    expect(describeMobileLoginDevice({ userAgent: "Android okhttp" })).toEqual({ platform: "Android", clientKind: "未知终端", deviceName: "手机" });
    expect(describeMobileLoginDevice({ clientPlatform: "unknown", clientKind: "web", userAgent: "Windows NT" })).toEqual({ platform: "Windows", clientKind: "Web", deviceName: "电脑" });
    expect(describeMobileLoginDevice({ userAgent: null })).toEqual({ platform: "未知系统", clientKind: "未知终端", deviceName: "未知设备" });
  });

  test("malformed legacy timestamps cannot crash the device list", () => {
    expect(formatMobileLoginDeviceTime("bad-date", "en-US")).toBe("—");
    expect(formatMobileLoginDeviceTime("2026-11-29T12:00:00Z", "en-US")).toContain("2026");
    expect(formatMobileLoginDeviceTime("2026-11-29T12:00:00Z", "ja")).not.toBe(formatMobileLoginDeviceTime("2026-11-29T12:00:00Z", "en-US"));
  });
});

describe("native login device API actions", () => {
  test("lists, renames, clears labels and revokes the intended sessions with mobile authentication", async () => {
    const { client, calls } = createTestClient();
    let signOuts = 0;
    const signOut = async () => { signOuts++; };
    expect(await client.listLoginDeviceSessions()).toEqual({ ok: true, sessions: [] });
    expect(await performMobileLoginDeviceAction(client, signOut, label)).toBe("设备备注已保存。");
    await performMobileLoginDeviceAction(client, signOut, { ...label, label: "   " });
    expect(await performMobileLoginDeviceAction(client, signOut, other)).toBe("设备已退出登录。");
    expect(await performMobileLoginDeviceAction(client, signOut, others)).toBe("其他设备已退出登录，当前设备保持登录。");
    expect(calls.map(({ path, method, body }) => ({ path, method, body }))).toEqual([
      { path: "/api/v1/auth/sessions", method: "GET", body: null },
      { path: "/api/v1/auth/sessions/other-device", method: "PATCH", body: { label: "Office" } },
      { path: "/api/v1/auth/sessions/other-device", method: "PATCH", body: { label: null } },
      { path: "/api/v1/auth/sessions/other-device", method: "DELETE", body: null },
      { path: "/api/v1/auth/sessions", method: "DELETE", body: null },
    ]);
    expect(calls.every((call) => call.authorization === "Bearer mobile-test-token")).toBe(true);
    expect(signOuts).toBe(0);
  });

  test("current device delegates to session signOut and its logout endpoint instead of generic revocation", async () => {
    const { client, calls } = createTestClient();
    let localSessionCleared = false;
    const signOut = async () => { await client.logout(); localSessionCleared = true; };
    expect(await performMobileLoginDeviceAction(client, signOut, current)).toBeNull();
    expect(localSessionCleared).toBe(true);
    expect(calls.map(({ path, method }) => ({ path, method }))).toEqual([{ path: "/api/v1/auth/logout", method: "POST" }]);
  });

  test("failed mutations do not report success or retry destructive endpoints", async () => {
    for (const action of [label, other, others] satisfies MobileLoginDeviceAction[]) {
      const { client, calls } = createTestClient(503);
      await expect(performMobileLoginDeviceAction(client, async () => undefined, action)).rejects.toThrow();
      expect(calls).toHaveLength(1);
      expect(mobileLoginDeviceActionError(action)).not.toContain("private server details");
    }
    const { client, calls } = createTestClient();
    await expect(performMobileLoginDeviceAction(client, async () => { throw new Error("SecureStore failure"); }, current)).rejects.toThrow("SecureStore failure");
    expect(calls).toHaveLength(0);
  });
});

describe("native login device confirmation and result messages", () => {
  test("current device and other-device prompts explain the correct scope", () => {
    expect(mobileLoginDeviceRevokePrompt(current)).toEqual({ title: "退出当前设备？", description: "此设备将退出登录，需要重新登录后才能继续使用。" });
    expect(mobileLoginDeviceRevokePrompt(other)).toEqual({ title: "让此设备退出登录？", description: "该设备的登录会话会立即失效，下次访问时需要重新登录。" });
    expect(mobileLoginDeviceRevokePrompt(others)).toEqual({ title: "让其他所有设备退出登录？", description: "除当前设备外，当前账号的其他登录会话都会立即失效。" });
    expect([label, current, other, others].map(mobileLoginDeviceActionError)).toEqual([
      "设备备注保存失败，请重试。", "退出当前设备失败，请重试。", "无法退出该设备，请稍后重试。", "无法退出其他设备，请稍后重试。",
    ]);
  });

  test("loading, retry, platform, confirmations and distinct action results translate in English and Japanese", () => {
    const prompts = [current, other, others].flatMap((target) => Object.values(mobileLoginDeviceRevokePrompt(target)));
    const messages = [
      "登录设备", "客户端", "未知系统", "未知终端", "当前设备", "正在加载登录设备...", "登录设备加载失败，请稍后重试。", "暂无有效的登录设备。",
      "重试", "刷新", "取消", "确认退出", "编辑设备备注", "保存设备备注", "取消编辑设备备注", "退出此设备", "退出其他所有设备", "正在退出...", "正在保存设备备注...",
      "设备备注已保存。", "设备已退出登录。", "其他设备已退出登录，当前设备保持登录。",
      ...prompts, ...[label, current, other, others].map(mobileLoginDeviceActionError),
    ];
    for (const source of messages) {
      expect(translateMobileText(source, "zh-CN")).toBe(source);
      expect(translateMobileText(source, "en-US")).not.toBe(source);
      expect(translateMobileText(source, "ja")).not.toBe(source);
    }
    expect(translateMobileText("Web", "en-US")).toBe("Web");
    expect(translateMobileText("上次访问：2026/11/29", "en-US")).toBe("Last active: 2026/11/29");
  });
});
