import type { createEdgeEverClient } from "@edgeever/client";
import { resolveSessionPlatform, type LoginDeviceSession } from "@edgeever/shared";

type LoginDevicesClient = Pick<ReturnType<typeof createEdgeEverClient>,
  "updateLoginDeviceSession" | "revokeLoginDeviceSession" | "revokeOtherLoginDeviceSessions">;

export type MobileLoginDeviceRevokeTarget =
  | { type: "session"; session: Pick<LoginDeviceSession, "id" | "isCurrent"> }
  | { type: "others" };
export type MobileLoginDeviceAction = MobileLoginDeviceRevokeTarget
  | { type: "label"; sessionId: string; label: string };

export const describeMobileLoginDevice = (session: Pick<LoginDeviceSession, "clientPlatform" | "clientKind" | "userAgent">) => {
  const platform = resolveSessionPlatform(session.clientPlatform, session.userAgent);
  return {
    platform: { windows: "Windows", macos: "macOS", linux: "Linux", android: "Android", ios: "iOS", unknown: "未知系统" }[platform],
    clientKind: session.clientKind === "web" ? "Web" : session.clientKind === "mobile" || session.clientKind === "desktop" ? "客户端" : "未知终端",
    deviceName: platform === "android" || platform === "ios" ? "手机" : platform === "unknown" ? "未知设备" : "电脑",
  };
};

export const formatMobileLoginDeviceTime = (value: string, locale: string) => {
  const time = new Date(value);
  return Number.isNaN(time.getTime()) ? "—" : new Intl.DateTimeFormat(locale, {
    year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
  }).format(time);
};

export const mobileLoginDeviceRevokePrompt = (target: MobileLoginDeviceRevokeTarget) => {
  if (target.type === "others") return {
    title: "让其他所有设备退出登录？",
    description: "除当前设备外，当前账号的其他登录会话都会立即失效。",
  };
  return target.session.isCurrent ? {
    title: "退出当前设备？",
    description: "此设备将退出登录，需要重新登录后才能继续使用。",
  } : {
    title: "让此设备退出登录？",
    description: "该设备的登录会话会立即失效，下次访问时需要重新登录。",
  };
};

export const mobileLoginDeviceActionError = (action: MobileLoginDeviceAction) => {
  if (action.type === "label") return "设备备注保存失败，请重试。";
  if (action.type === "others") return "无法退出其他设备，请稍后重试。";
  return action.session.isCurrent ? "退出当前设备失败，请重试。" : "无法退出该设备，请稍后重试。";
};

export const performMobileLoginDeviceAction = async (
  client: LoginDevicesClient,
  signOut: () => Promise<void>,
  action: MobileLoginDeviceAction,
) => {
  if (action.type === "label") {
    await client.updateLoginDeviceSession(action.sessionId, { label: action.label.trim() || null });
    return "设备备注已保存。";
  }
  if (action.type === "others") {
    await client.revokeOtherLoginDeviceSessions();
    return "其他设备已退出登录，当前设备保持登录。";
  }
  // The session provider owns logout, SecureStore cleanup and workspace caches.
  if (action.session.isCurrent) {
    await signOut();
    return null;
  }
  await client.revokeLoginDeviceSession(action.session.id);
  return "设备已退出登录。";
};
