import { describe, expect, test } from "bun:test";
import { flushEditorBeforeUpdateInstall, registerEditorUpdateFlush } from "./update-install-flush.ts";

describe("editor update-install flush registry", () => {
  test("runs the registered editor flush and ignores stale unregister calls", async () => {
    const calls = [];
    const unregisterFirst = registerEditorUpdateFlush(async () => { calls.push("first"); });
    const unregisterSecond = registerEditorUpdateFlush(async () => { calls.push("second"); });

    await flushEditorBeforeUpdateInstall();
    expect(calls).toEqual(["second"]);

    // An older editor unmounting must not remove the newer registration.
    unregisterFirst();
    await flushEditorBeforeUpdateInstall();
    expect(calls).toEqual(["second", "second"]);

    unregisterSecond();
    await flushEditorBeforeUpdateInstall();
    expect(calls).toEqual(["second", "second"]);
  });

  test("rejects when the active editor cannot save", async () => {
    const unregister = registerEditorUpdateFlush(async () => { throw new Error("save failed"); });
    await expect(flushEditorBeforeUpdateInstall()).rejects.toThrow("save failed");
    unregister();
  });
  test("keeps conflicted editor data untouched and rejects an unfinished save", async () => {
    const { flushEditorForSafeUpdate } = await import("./update-install-flush.ts");
    let writes = 0;
    const options = { isSaving: () => false, hasChanges: () => true, isConflict: () => true,
      isRealtime: () => false, save: async () => { writes++; } };
    await expect(flushEditorForSafeUpdate(options)).rejects.toMatchObject({ reason: "conflict" });
    expect(writes).toBe(0);
    await expect(flushEditorForSafeUpdate({ ...options, isConflict: () => false })).rejects.toMatchObject({ reason: "pending" });
    expect(writes).toBe(1);
  });
  test("rejects replacing the editor while its flush is still pending", async () => {
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const oldEditor = registerEditorUpdateFlush(() => gate);
    const pending = flushEditorBeforeUpdateInstall();
    const newEditor = registerEditorUpdateFlush(async () => {});
    release();
    try { await expect(pending).rejects.toMatchObject({ reason: "pending" }); }
    finally { oldEditor(); newEditor(); }
  });
  test("rejects a note switch inside the same registered editor while saving", async () => {
    let release;
    let snapshot = "note-a";
    const gate = new Promise((resolve) => { release = resolve; });
    const unregister = registerEditorUpdateFlush(() => gate, () => snapshot);
    const pending = flushEditorBeforeUpdateInstall();
    snapshot = "note-b";
    release();
    try { await expect(pending).rejects.toMatchObject({ reason: "pending" }); }
    finally { unregister(); }
  });
  test("a transient editor lifecycle invalidates an otherwise empty checkpoint", async () => {
    const { captureEditorUpdateCheckpoint } = await import("./update-install-flush.ts");
    const checkpoint = captureEditorUpdateCheckpoint();
    const stop = registerEditorUpdateFlush(async () => {});
    stop();
    expect(checkpoint).toThrow("pending");
  });
  test("captures editor state and rejects new edits or a changed editor", async () => {
    const { captureEditorUpdateCheckpoint } = await import("./update-install-flush.ts");
    let version = 1;
    const unregister = registerEditorUpdateFlush(async () => {}, () => String(version));
    const checkpoint = captureEditorUpdateCheckpoint();
    checkpoint();
    version++;
    expect(checkpoint).toThrow("pending");
    const second = captureEditorUpdateCheckpoint();
    unregister();
    expect(second).toThrow("pending");
  });
});
