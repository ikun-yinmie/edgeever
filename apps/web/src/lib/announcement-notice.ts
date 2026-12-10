import { isVersionOutdated } from "@edgeever/shared";

type ReceiptStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const receiptKey = (scope: string) => `edgeever.announcement-refresh:${encodeURIComponent(scope)}`;
export const isAnnouncementClientUpdateNeeded = (installed: string, target: string | null) => Boolean(target && isVersionOutdated(installed, target));
export const recordAnnouncementRefresh = (storage: ReceiptStorage, scope: string, receipt: { version: string; revision: string | null }) => {
  try { storage.setItem(receiptKey(scope), JSON.stringify({ ...receipt, createdAt: Date.now() })); } catch { /* Receipt is optional, data safety is not. */ }
};
export const consumeAnnouncementRefresh = (storage: ReceiptStorage, scope: string, version: string, options: { native?: boolean } = {}): { kind: "refreshed" | "upgraded"; version: string } | null => {
  try {
    const key = receiptKey(scope), raw = storage.getItem(key);
    if (!raw) return null;
    const receipt = JSON.parse(raw);
    if (typeof receipt.version !== "string" || !Number.isFinite(receipt.createdAt)) { storage.removeItem(key); return null; }
    const upgraded = isVersionOutdated(receipt.version, version);
    // Native updates may wait for a voluntary download/install and survive
    // same-version renderer restarts. Only a real newer runtime consumes it.
    if (options.native && !upgraded) return null;
    storage.removeItem(key);
    if (!options.native && Date.now() - receipt.createdAt > 15 * 60_000) return null;
    return { kind: upgraded ? "upgraded" : "refreshed", version };
  } catch { return null; }
};
