import type { SessionClientPlatform } from "./types";

export const classifySessionPlatform = (userAgent: string | null): SessionClientPlatform => {
  const ua = userAgent ?? "";
  if (/Android|okhttp/i.test(ua)) return "android";
  if (/iPhone|iPad|iPod|CFNetwork|Darwin|Macintosh.*Mobile/i.test(ua)) return "ios";
  if (/Windows/i.test(ua)) return "windows";
  if (/Macintosh|Mac OS X|macOS/i.test(ua)) return "macos";
  if (/Linux|X11/i.test(ua)) return "linux";
  return "unknown";
};

export const resolveSessionPlatform = (
  requestedPlatform: unknown,
  userAgent: string | null,
): SessionClientPlatform => {
  if (requestedPlatform === "windows" || requestedPlatform === "macos" || requestedPlatform === "linux"
    || requestedPlatform === "android" || requestedPlatform === "ios") return requestedPlatform;
  return classifySessionPlatform(userAgent);
};
