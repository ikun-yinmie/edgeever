import { expect, test } from "bun:test";

const load = async (): Promise<Record<string, any>> => import("./mobile-update-safety").catch(() => ({}));
const clean = { total: 0, conflict: 0, pending: 0, syncing: 0, error: 0 };

test("update handoff requires no active editor and all queued edits to have actually synced", async () => {
  const { prepareMobileClientUpdate } = await load();
  expect(prepareMobileClientUpdate).toBeFunction();
  const events: string[] = [];
  let active = true;
  const options = {
    hasActiveEditor: () => active,
    verifyOnline: async () => { events.push("online"); },
    syncAllPending: async () => { events.push("sync"); },
    readSummary: async () => { events.push("summary"); return clean; },
  };
  expect(await prepareMobileClientUpdate(options)).toBe("pending");
  expect(events).toEqual([]);
  active = false;
  expect(await prepareMobileClientUpdate(options)).toBeNull();
  expect(events).toEqual(["online", "sync", "summary"]);
});

test("an active editor is flushed durably without closing it or handing off the update", async () => {
  const { prepareMobileClientUpdate } = await load();
  const events: string[] = [];
  const result = await prepareMobileClientUpdate({
    hasActiveEditor: () => true,
    flushActiveEditor: async () => { events.push("flush-draft"); },
    verifyOnline: async () => { events.push("online"); },
    syncAllPending: async () => { events.push("sync"); },
    readSummary: async () => clean,
  });
  expect(events).toEqual(["flush-draft"]);
  expect(result).toBe("pending");
});

test.each([
  [{ ...clean, total: 1, conflict: 1 }, "conflict"],
  [{ ...clean, total: 1, pending: 1 }, "pending"],
  [{ ...clean, total: 1, syncing: 1 }, "pending"],
  [{ ...clean, total: 1, error: 1 }, "pending"],
])("the entire post-sync queue blocks handoff: %j", async (summary, expected) => {
  const { prepareMobileClientUpdate } = await load();
  expect(await prepareMobileClientUpdate({
    hasActiveEditor: () => false,
    verifyOnline: async () => undefined,
    syncAllPending: async () => undefined,
    readSummary: async () => summary,
  })).toBe(expected);
});

test("offline and failed sync never reach a safe handoff", async () => {
  const { prepareMobileClientUpdate } = await load();
  let syncCalls = 0;
  const options = {
    hasActiveEditor: () => false,
    verifyOnline: async () => { throw new Error("offline"); },
    syncAllPending: async () => { syncCalls++; },
    readSummary: async () => clean,
  };
  expect(await prepareMobileClientUpdate(options)).toBe("offline");
  expect(syncCalls).toBe(0);
  expect(await prepareMobileClientUpdate({ ...options, verifyOnline: async () => undefined,
    syncAllPending: async () => { throw new Error("sync failed"); },
  })).toBe("failed");
});

test("update guards coalesce repeated taps and fail closed after their workspace unmounts", async () => {
  const { createMobileClientUpdateSafety } = await load();
  expect(createMobileClientUpdateSafety).toBeFunction();
  const safety = createMobileClientUpdateSafety();
  expect(await safety.prepare()).toBe("pending");
  let resolve!: (value: null) => void;
  let calls = 0;
  const unregister = safety.registerGuard(() => { calls++; return new Promise((done) => { resolve = done; }); });
  const first = safety.prepare();
  const second = safety.prepare();
  expect(calls).toBe(1);
  resolve(null);
  expect(await first).toBeNull();
  expect(await second).toBeNull();
  unregister();
  expect(await safety.prepare()).toBe("pending");
});

test("unsubmitted durable drafts block the update even when the queue is empty", async () => {
  const { prepareMobileClientUpdate } = await load();
  expect(await prepareMobileClientUpdate({
    hasActiveEditor: () => false,
    hasLocalDrafts: async () => true,
    verifyOnline: async () => undefined,
    syncAllPending: async () => undefined,
    readSummary: async () => clean,
  })).toBe("pending");
});

test.each(["editor opens", "editor opens then closes", "guard replaced", "guard unmounted", "same guard remounted"])(
  "registry changes invalidate an in-flight safety scan: %s", async (change: string) => {
    const { createMobileClientUpdateSafety } = await load();
    const safety = createMobileClientUpdateSafety();
    let resume!: () => void;
    const released = new Promise<void>((resolve) => { resume = resolve; });
    const guard = async () => { await released; return null; };
    const unregisterGuard = safety.registerGuard(guard);
    const prepared = safety.prepare();
    let unregisterEditor: (() => void) | undefined;
    if (change.startsWith("editor")) {
      const unregister = safety.registerEditor(async () => undefined);
      unregisterEditor = unregister;
      if (change === "editor opens then closes") unregister();
    } else if (change === "guard replaced") {
      safety.registerGuard(async () => null);
    } else {
      unregisterGuard();
      if (change === "same guard remounted") safety.registerGuard(guard);
    }
    try {
      resume();
      expect(await prepared).toBe("pending");
    } finally {
      unregisterEditor?.();
    }
  }
);
