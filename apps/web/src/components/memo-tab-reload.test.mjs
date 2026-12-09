import { describe, expect, test } from "bun:test";
import { createMemoTabReloadController } from "./memo-tab-reload.ts";

const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
const harness = () => {
  let states = {};
  const updates = [];
  const timers = new Map();
  let nextId = 0;
  const controller = createMemoTabReloadController(next => { states = next; updates.push(next); }, {
    setTimeout: (callback, delay) => { const id = ++nextId; timers.set(id, { callback, delay }); return id; },
    clearTimeout: id => timers.delete(id),
  });
  return { controller, updates, timers, states: () => states, expire: () => {
    const current = [...timers.values()]; timers.clear(); current.forEach(timer => timer.callback());
  } };
};

describe("memo tab reload controller", () => {
  test("single-flights each note while other notes can reload independently", async () => {
    const h = harness();
    const a = deferred(), b = deferred();
    let calls = 0;
    const first = h.controller.reload("a", () => { calls++; return a.promise; });
    expect(h.controller.reload("a", () => { calls++; })).toBe(first);
    const second = h.controller.reload("b", () => { calls++; return b.promise; });
    expect(h.states()).toEqual({ a: "pending", b: "pending" });
    await Promise.resolve();
    expect(calls).toBe(2);
    b.resolve(); a.resolve();
    await Promise.all([first, second]);
    h.controller.dispose();
  });

  test("failures are visible, consumed and retryable without accumulating stale dismissal timers", async () => {
    const h = harness();
    for (let attempt = 0; attempt < 3; attempt++) {
      await h.controller.reload("b", () => { throw new Error("read or flush failed"); });
      expect(h.states()).toEqual({ b: "error" });
      expect(h.timers.size).toBe(1);
      expect([...h.timers.values()][0].delay).toBe(6000);
    }
    await h.controller.reload("b", () => Promise.reject(new Error("async read failure")));
    expect(h.states()).toEqual({ b: "error" });
    expect(h.timers.size).toBe(1);
    await h.controller.reload("b", () => {});
    expect(h.states()).toEqual({ b: "success" });
    expect(h.timers.size).toBe(1);
    h.expire();
    expect(h.states()).toEqual({});
    h.controller.dispose();
  });

  test("out-of-order completion and expiry affect only their own note", async () => {
    const h = harness();
    const a = deferred(), b = deferred();
    const first = h.controller.reload("a", () => a.promise);
    const second = h.controller.reload("b", () => b.promise);
    b.reject(new Error("b failed"));
    await second;
    expect(h.states()).toEqual({ a: "pending", b: "error" });
    h.expire();
    expect(h.states()).toEqual({ a: "pending" });
    a.resolve();
    await first;
    expect(h.states()).toEqual({ a: "success" });
    h.controller.dispose();
    expect(h.timers.size).toBe(0);
  });

  test("disposal clears existing timers and suppresses both late success and late failure", async () => {
    for (const fail of [false, true]) {
      const h = harness();
      await h.controller.reload("visible", () => {});
      expect(h.timers.size).toBe(1);
      const pending = deferred();
      const request = h.controller.reload("pending", () => pending.promise);
      await Promise.resolve();
      const before = h.updates.length;
      h.controller.dispose();
      expect(h.timers.size).toBe(0);
      fail ? pending.reject(new Error("late failure")) : pending.resolve();
      await request;
      await h.controller.reload("disposed", () => { throw new Error("must not run"); });
      expect(h.updates.length).toBe(before);
      expect(h.timers.size).toBe(0);
    }
  });

  test("even an unchanged successful read publishes a fresh transient success after each attempt", async () => {
    const h = harness();
    await h.controller.reload("b", () => {});
    expect(h.states()).toEqual({ b: "success" });
    expect(h.timers.size).toBe(1);
    expect([...h.timers.values()][0].delay).toBe(4000);
    const retry = h.controller.reload("b", () => {});
    expect(h.states()).toEqual({ b: "pending" });
    expect(h.timers.size).toBe(0);
    await retry;
    expect(h.states()).toEqual({ b: "success" });
    expect(h.timers.size).toBe(1);
    h.expire();
    expect(h.states()).toEqual({});
    h.controller.dispose();
  });
});
