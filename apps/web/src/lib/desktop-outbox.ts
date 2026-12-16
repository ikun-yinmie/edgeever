import type { DesktopOutboxItem, DesktopRpcResponses } from "@edgeever/shared";
import { getActiveSyncScope } from "./sync-preferences";
import { RefreshBlockedError } from "./safe-refresh";

export const assertDesktopScope = (scope: string, bridge: NonNullable<Window["edgeeverDesktop"]>) => {
  if (window.edgeeverDesktop !== bridge || !bridge.isAvailable || getActiveSyncScope() !== scope) throw new RefreshBlockedError("pending");
};

export const readDesktopOutbox = async (scope: string, bridge: NonNullable<Window["edgeeverDesktop"]>) => {
  assertDesktopScope(scope, bridge);
  const before = await bridge.sidecarRequest<DesktopRpcResponses["sync.status"]>("sync.status", {});
  const { items } = await bridge.sidecarRequest<{ items: DesktopOutboxItem[] }>("sync.outbox.list", { limit: 200, includeConflicts: true });
  const after = await bridge.sidecarRequest<typeof before>("sync.status", {});
  assertDesktopScope(scope, bridge);
  // The native list omits syncing rows and caps at 200. Never infer absence
  // from a truncated list or a status changed across these asynchronous reads.
  if (JSON.stringify(before) !== JSON.stringify(after) || after.syncing !== 0 || items.length !== after.pending + after.error + after.conflict) throw new RefreshBlockedError("pending");
  return items;
};

// serde_json sorts native object keys; insertion order is not a content change.
export const canonicalJson = (value: unknown) => JSON.stringify(value, (_key, entry) =>
  entry && typeof entry === "object" && !Array.isArray(entry)
    ? Object.fromEntries(Object.keys(entry).sort().map((key) => [key, entry[key]])) : entry);