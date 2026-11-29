import { describe, expect, test } from "bun:test";
import type { MemoResponse } from "@edgeever/client";
import type { MemoEditSession, TiptapDoc } from "@edgeever/shared";
import { buildMobileSharedMemoSave, getMobileSharedMemoCapabilities, readMobileSharedEditorSnapshot, type MobileSharedEditorFlush } from "./mobile-shared-editor";

const doc: TiptapDoc = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "last keystroke" }] }] };
const editSession: MemoEditSession = { id: "edit-1", memoId: "shared-1", baseRevision: 19, baseContentHash: "base-hash", expiresAt: "2027-01-01T00:00:00Z" };

describe("shared native editor", () => {
  test("save preserves all conflict guards and never reassigns the author's notebook", () => {
    const payload = buildMobileSharedMemoSave(editSession, doc, " Edited title ");
    expect(payload).toEqual({ expectedRevision: 19, expectedContentHash: "base-hash", editSessionId: "edit-1", title: "Edited title", contentJson: doc });
    expect("notebookId" in payload).toBe(false);
  });

  test("permissions fail closed for missing and policy-filtered content", () => {
    const response = { memo: {}, access: { shared: true, canEdit: false, allowCopy: false, groupId: "group-1", groupName: "Group" } } as MemoResponse;
    expect(getMobileSharedMemoCapabilities(undefined)).toEqual({ canEdit: false, canCopy: false });
    expect(getMobileSharedMemoCapabilities(response)).toEqual({ canEdit: false, canCopy: false });
    const editable = { ...response, access: { ...response.access!, canEdit: true, allowCopy: true } };
    expect(getMobileSharedMemoCapabilities(editable)).toEqual({ canEdit: true, canCopy: true });
    expect(getMobileSharedMemoCapabilities({ ...editable, displayPolicy: { html: "hidden", markdown: "rendered" } })).toEqual({ canEdit: false, canCopy: false });
  });

  test("save waits for the acknowledged editor snapshot", async () => {
    const flush: MobileSharedEditorFlush = { current: null };
    let requested = false;
    const pending = readMobileSharedEditorSnapshot(flush, () => { requested = true; }, 100);
    expect(requested).toBe(true);
    flush.current?.(doc);
    expect(await pending).toBe(doc);
    expect(flush.current).toBeNull();
  });

  test("a missing editor acknowledgement cannot save a stale document", async () => {
    const flush: MobileSharedEditorFlush = { current: null };
    expect(await readMobileSharedEditorSnapshot(flush, () => undefined, 1)).toBeNull();
    expect(flush.current).toBeNull();
  });
});
