import { describe, expect, test } from "bun:test";
import { createSafeRefreshRegistry } from "./safe-refresh";

const clean = () => ({ summary: { total: 0, conflict: 0, error: 0 }, unqueuedDrafts: 0 });
const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };

describe("safe refresh registry", () => {
  test("fails closed without a workspace guard", async () => {
    let reloaded = false;
    await expect(createSafeRefreshRegistry().run(() => { reloaded = true; })).rejects.toMatchObject({ reason: "blocked" });
    expect(reloaded).toBe(false);
  });

  test("waits for the editor then syncs all work before allowing the action", async () => {
    const { prepareSafeRefresh } = await import("./safe-refresh");
    const saved = deferred();
    const calls = [];
    const registry = createSafeRefreshRegistry();
    registry.register(() => prepareSafeRefresh({
      flush: async () => { calls.push("save"); await saved.promise; },
      captureEditor: () => () => {},
      sync: async () => { calls.push("sync-other-notes"); },
      readState: async () => { calls.push("summary"); return clean(); },
      isOffline: () => false,
    }));
    const run = registry.run(() => { calls.push("reload"); });
    await Promise.resolve();
    expect(calls).toEqual(["save"]);
    saved.resolve();
    await run;
    expect(calls).toEqual(["save", "sync-other-notes", "summary", "summary", "reload"]);
  });

  test.each([
    ["conflict", { summary: { total: 0, conflict: 1, error: 0 }, unqueuedDrafts: 0 }],
    ["failed", { summary: { total: 0, conflict: 0, error: 1 }, unqueuedDrafts: 0 }],
    ["pending", { summary: { total: 1, conflict: 0, error: 0 }, unqueuedDrafts: 0 }],
    ["pending", { summary: { total: 0, conflict: 0, error: 0 }, unqueuedDrafts: 1 }],
  ])("blocks %s without losing the ability to retry", async (reason, state) => {
    const { prepareSafeRefresh } = await import("./safe-refresh");
    const registry = createSafeRefreshRegistry();
    let current = state, reloaded = 0;
    registry.register(() => prepareSafeRefresh({ flush: async () => {}, captureEditor: () => () => {},
      sync: async () => {}, readState: async () => current, isOffline: () => false }));
    await expect(registry.run(() => { reloaded++; })).rejects.toMatchObject({ reason });
    expect(reloaded).toBe(0);
    current = clean();
    await registry.run(() => { reloaded++; });
    expect(reloaded).toBe(1);
  });

  test("offline saves locally but cannot authorize refresh", async () => {
    const { prepareSafeRefresh } = await import("./safe-refresh");
    const calls = [];
    await expect(prepareSafeRefresh({ flush: async () => { calls.push("save"); }, captureEditor: () => () => {},
      sync: async () => { calls.push("sync"); }, readState: async () => clean(), isOffline: () => true,
    })).rejects.toMatchObject({ reason: "offline" });
    expect(calls).toEqual(["save"]);
  });

  test("rechecks editor changes at the final handoff", async () => {
    const registry = createSafeRefreshRegistry();
    const synced = deferred();
    const captured = deferred();
    let revision = 1, reloaded = false;
    const { prepareSafeRefresh, RefreshBlockedError } = await import("./safe-refresh");
    registry.register(() => prepareSafeRefresh({ flush: async () => {}, captureEditor: () => {
      const before = revision;
      captured.resolve();
      return () => { if (before !== revision) throw new RefreshBlockedError("pending"); };
    }, sync: () => synced.promise, readState: async () => clean(), isOffline: () => false }));
    const action = registry.run(() => { reloaded = true; });
    await captured.promise;
    revision++;
    synced.resolve();
    await expect(action).rejects.toMatchObject({ reason: "pending" });
    expect(reloaded).toBe(false);
  });

  test("new queued work while a service worker is being applied blocks the final reload", async () => {
    const { prepareSafeRefresh } = await import("./safe-refresh");
    const registry = createSafeRefreshRegistry();
    let state = clean(), reloaded = false;
    registry.register(() => prepareSafeRefresh({
      flush: async () => {}, captureEditor: () => () => {}, sync: async () => {},
      readState: async () => state, isOffline: () => false,
    }));
    await expect(registry.run(async (assertSafe) => {
      state = { summary: { total: 1, conflict: 0, error: 0 }, unqueuedDrafts: 0 };
      await assertSafe();
      reloaded = true;
    })).rejects.toMatchObject({ reason: "pending" });
    expect(reloaded).toBe(false);
  });

  test("a scope change invalidates an in-flight authorization", async () => {
    const registry = createSafeRefreshRegistry();
    const gate = deferred();
    const unregister = registry.register(async () => { await gate.promise; return () => {}; });
    let reloaded = false;
    const result = registry.run(() => { reloaded = true; });
    registry.register(async () => () => {});
    unregister();
    gate.resolve();
    await expect(result).rejects.toMatchObject({ reason: "blocked" });
    expect(reloaded).toBe(false);
    await registry.run(() => { reloaded = true; });
    expect(reloaded).toBe(true);
  });
});
