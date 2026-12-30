import { describe, expect, test } from "bun:test";
import { updateMemoTaskDocument } from "./memo-tasks.ts";

const task = (text, attrs = {}, children = []) => ({
  type: "taskItem",
  attrs: { checked: false, rejected: false, ...attrs },
  content: [
    { type: "paragraph", content: [{ type: "text", text }] },
    ...(children.length ? [{ type: "taskList", content: children }] : []),
  ],
});

const docWith = (...tasks) => ({
  type: "doc",
  content: [{ type: "taskList", content: tasks }],
});

const markTask = (doc, path, text, mark) => {
  const updated = updateMemoTaskDocument(doc, {
    id: "memo:task", memoId: "memo", path, position: 0, text, heading: "", parentId: null,
    checked: false, rejected: false, status: "pending",
  }, mark);
  expect(updated).not.toBeNull();
  return updated;
};

const at = (doc, path) => {
  let node = doc.content[path[0]];
  for (const index of path.slice(1)) node = node.content[index];
  return node;
};

describe("memo task mark propagation", () => {
  test("a parent completion marks untouched child branches done and incomplete marked branches rejected", () => {
    const doc = docWith(task("Parent", {}, [
      task("Untouched"),
      task("Has marked descendant", {}, [task("Already done", { checked: true })]),
    ]));
    const updated = markTask(doc, [0, 0], "Parent", "done");
    expect(at(updated, [0, 0]).attrs).toMatchObject({ checked: true, rejected: false, statusSource: "manual" });
    expect(at(updated, [0, 0, 1, 0]).attrs).toMatchObject({ checked: true, rejected: false, statusSource: "auto" });
    expect(at(updated, [0, 0, 1, 1]).attrs).toMatchObject({ checked: false, rejected: true, statusSource: "auto" });
    expect(at(updated, [0, 0, 1, 1, 1, 0]).attrs).toMatchObject({ checked: true, rejected: false });
  });

  test("child states aggregate upward as all rejected, all done, or done when mixed", () => {
    const makeParent = (children) => docWith(task("Parent", { statusSource: "auto" }, children));
    const rejected = markTask(makeParent([task("A", { rejected: true }), task("B", { rejected: true })]), [0, 0, 1, 0], "A", "rejected");
    expect(at(rejected, [0, 0]).attrs).toMatchObject({ checked: false, rejected: true, statusSource: "auto" });

    const done = markTask(makeParent([task("A", { checked: true }), task("B", { checked: true })]), [0, 0, 1, 0], "A", "done");
    expect(at(done, [0, 0]).attrs).toMatchObject({ checked: true, rejected: false, statusSource: "auto" });

    const mixed = markTask(makeParent([task("A", { checked: true }), task("B", { rejected: true })]), [0, 0, 1, 0], "A", "done");
    expect(at(mixed, [0, 0]).attrs).toMatchObject({ checked: true, rejected: false, statusSource: "auto" });
  });
});
