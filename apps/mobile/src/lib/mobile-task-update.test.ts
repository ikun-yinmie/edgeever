import { expect, test } from "bun:test";
import { markdownToDoc, type MemoDetail } from "@edgeever/shared";
import { collectMemoTasks } from "@edgeever/shared/memo-tasks";
import { prepareMobileTaskUpdate } from "./mobile-task-update";

const memo = {
  id: "memo_a", title: "Tasks", notebookId: "notebook_a", revision: 7, contentHash: "base-hash", isDeleted: false,
  contentMarkdown: "- [ ] Parent\n  - [ ] Child\n\nKeep this paragraph",
  contentJson: markdownToDoc("- [ ] Parent\n  - [ ] Child\n\nKeep this paragraph"),
} as MemoDetail;
const task = collectMemoTasks(memo.contentJson, memo.id)[0]!;

test("mobile task updates preserve the original revision base and cascade through nested tasks", () => {
  const payload = prepareMobileTaskUpdate(memo, task, "rejected", null);
  expect(collectMemoTasks(payload.contentJson, memo.id).map(item => item.status)).toEqual(["rejected", "rejected"]);
  expect(payload.contentMarkdown).toContain("Keep this paragraph");
  expect(memo.revision).toBe(7);
  expect(memo.contentHash).toBe("base-hash");
  expect(collectMemoTasks(memo.contentJson, memo.id).map(item => item.status)).toEqual(["pending", "pending"]);
});

test("mobile overview never overwrites an unsaved editor draft", () => {
  expect(() => prepareMobileTaskUpdate(memo, task, "done", { contentMarkdown: "unsaved change" })).toThrow("未保存");
  expect(prepareMobileTaskUpdate(memo, task, "done", { contentMarkdown: memo.contentMarkdown }).contentMarkdown).toContain("Parent");
});

test("mobile overview refuses deleted, absent, different, and changed note content", () => {
  expect(() => prepareMobileTaskUpdate(null, task, "done", null)).toThrow();
  expect(() => prepareMobileTaskUpdate({ ...memo, isDeleted: true }, task, "done", null)).toThrow();
  expect(() => prepareMobileTaskUpdate({ ...memo, id: "other_memo" }, task, "done", null)).toThrow();
  expect(() => prepareMobileTaskUpdate({ ...memo, contentJson: markdownToDoc("- [ ] A replacement task") }, task, "done", null)).toThrow("已变化");
});
