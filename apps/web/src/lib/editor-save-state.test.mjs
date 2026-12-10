import { expect, test } from "bun:test";
import { reconcileEditorSaveStateAfterSync } from "./editor-save-state.ts";

test("clears a stale conflict after its queue row was resolved and the editor content is unchanged", () => {
  expect(reconcileEditorSaveStateAfterSync({ current: "conflict", queuedStatus: undefined })).toBe("saved");
});

test("keeps a live conflict while its queue row is still present", () => {
  expect(reconcileEditorSaveStateAfterSync({ current: "conflict", queuedStatus: "conflict" })).toBe("conflict");
});

test("does not rewrite unrelated save states during a same-content refresh", () => {
  expect(reconcileEditorSaveStateAfterSync({ current: "saved", queuedStatus: undefined })).toBe("saved");
  expect(reconcileEditorSaveStateAfterSync({ current: "queued", queuedStatus: "pending" })).toBe("queued");
});
