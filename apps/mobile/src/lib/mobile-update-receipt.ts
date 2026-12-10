import { gt, valid } from "semver";

const RECEIPT_KEY = "edgeever.mobile.client-update-receipt.v1";
const isVersion = (value: unknown): value is string => typeof value === "string"
  && /^\d+\.\d+\.\d+$/.test(value) && valid(value) === value;

export const createMobileUpdateReceipt = (storage: {
  getItem: (key: string) => Promise<string | null>;
  setItem: (key: string, value: string) => Promise<unknown>;
  removeItem: (key: string) => Promise<unknown>;
}) => ({
  record: async (runningVersion: string | null) => {
    if (isVersion(runningVersion)) await storage.setItem(RECEIPT_KEY, runningVersion);
  },
  consume: async (runningVersion: string | null): Promise<string | null> => {
    const previous = await storage.getItem(RECEIPT_KEY);
    if (!isVersion(previous) || !isVersion(runningVersion) || !gt(runningVersion, previous)) return null;
    await storage.removeItem(RECEIPT_KEY);
    return runningVersion;
  },
});
