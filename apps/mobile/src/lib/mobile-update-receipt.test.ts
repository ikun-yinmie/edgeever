import { expect, test } from "bun:test";

const receipt = async (): Promise<Record<string, any>> => import("./mobile-update-receipt").catch(() => ({}));

test("receipts welcome only a real newer running client, never a download or announcement revision", async () => {
  const { createMobileUpdateReceipt } = await receipt();
  expect(createMobileUpdateReceipt).toBeFunction();
  const storage = new Map<string, string>();
  const store = {getItem: async (key: string) => storage.get(key) ?? null,
    setItem: async (key: string, value: string) => { storage.set(key, value); },
    removeItem: async (key: string) => { storage.delete(key); }};
  const flow = createMobileUpdateReceipt(store);
  expect(await flow.consume("1.2.3")).toBeNull();
  await flow.record("1.2.3");
  expect(await flow.consume("1.2.3")).toBeNull();
  expect(await flow.consume(null)).toBeNull();
  expect(await flow.consume("1.2.2")).toBeNull();
  expect(await flow.consume("1.3.0")).toBe("1.3.0");
  expect(await flow.consume("1.3.0")).toBeNull();
});
