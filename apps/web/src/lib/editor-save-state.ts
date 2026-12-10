export type EditorSaveState = "idle" | "saving" | "saved" | "queued" | "conflict" | "error";

/** Keep an already-resolved note from being blocked by a stale UI conflict state. */
export const reconcileEditorSaveStateAfterSync = (input: {
  current: EditorSaveState;
  queuedStatus?: string;
}): EditorSaveState => {
  if (input.current === "conflict" && !input.queuedStatus) return "saved";
  return input.current;
};
