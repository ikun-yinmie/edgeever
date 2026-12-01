import { describe, expect, test } from "bun:test";
import { getSchema } from "@tiptap/core";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { history, undo } from "@tiptap/pm/history";
import { createEdgeEverDocumentExtensions } from "@edgeever/shared";
import { createTaskItemSubtaskPlugin, insertTaskItemFirstChild } from "./task-item-collapse.ts";

const schema = getSchema(createEdgeEverDocumentExtensions({ mathematics: [] }));
const paragraph = (text = "") => schema.nodes.paragraph.create(null, text ? schema.text(text) : null);
const image = schema.nodes.image.create({ src: "https://example.test/task.png", alt: "Evidence" });
const task = (children, attrs = {}) => schema.nodes.taskItem.create(attrs, [paragraph("Parent"), ...children]);
const createState = (children = [image], attrs = {}) => EditorState.create({
  plugins: [history()],
  doc: schema.nodes.doc.create(null, schema.nodes.taskList.create(null, task(children, attrs))),
});
const decorations = (state, editable = true) => {
  const plugin = createTaskItemSubtaskPlugin({ isEditable: () => editable, label: () => "添加子待办" });
  expect(plugin).toBeDefined();
  return plugin.props.decorations.call(plugin, state).find();
};

describe("expanded task's first subtask entry", () => {
  test("hides the entry for collapsed, read-only, and title-only tasks", () => {
    expect(decorations(createState([image], { collapsed: true }))).toHaveLength(0);
    expect(decorations(createState(), false)).toHaveLength(0);
    expect(decorations(createState([]))).toHaveLength(0);
  });

  test("does not duplicate an existing child list, even when it follows an image", () => {
    const children = schema.nodes.taskList.create(null, task([]));
    expect(decorations(createState([children, image]))).toHaveLength(0);
    expect(decorations(createState([image, children]))).toHaveLength(0);
  });

  test("finds nested parents but skips descendants hidden by a collapsed ancestor", () => {
    const nested = schema.nodes.taskList.create(null, task([image]));
    const state = createState([nested]);
    expect(decorations(state)).toHaveLength(1);
    expect(decorations(createState([nested], { collapsed: true }))).toHaveLength(0);
    const position = 3 + state.doc.firstChild.firstChild.firstChild.nodeSize;
    let next;
    expect(insertTaskItemFirstChild(state, tr => { next = state.apply(tr); }, position)).toBe(true);
    next.doc.check();
    expect(next.selection.$from.parent.textContent).toBe("");
    expect(next.selection.$from.node(-3).child(2).eq(image)).toBe(true);
    expect(decorations(next)).toHaveLength(0);
  });

  test("checks applicability without dispatch and rejects stale or duplicate targets", () => {
    const state = createState();
    const before = state.doc;
    expect(insertTaskItemFirstChild(state, undefined, 1)).toBe(true);
    expect(state.doc).toBe(before);
    const existing = schema.nodes.taskList.create(null, task([]));
    const invalid = [
      [state, -1], [state, state.doc.content.size], [state, 0], [state, 2],
      [createState([image], { collapsed: true }), 1],
      [createState([]), 1], [createState([existing, image]), 1],
    ];
    for (const [current, position] of invalid) {
      let dispatched = false;
      expect(insertTaskItemFirstChild(current, () => { dispatched = true; }, position)).toBe(false);
      expect(dispatched).toBe(false);
    }
  });

  test("creates and focuses the first child before attachments as one undoable change", () => {
    const original = createState([image, paragraph("Keep these details")], { checked: true, statusSource: "manual" });
    const state = original.apply(original.tr
      .setSelection(TextSelection.create(original.doc, 5))
      .setStoredMarks([schema.marks.bold.create()]));
    let next = state;
    expect(insertTaskItemFirstChild(state, tr => { next = state.apply(tr); }, 1)).toBe(true);
    next.doc.check();
    const parent = next.doc.firstChild.firstChild;
    const before = state.doc.firstChild.firstChild;
    expect(parent.attrs).toEqual(before.attrs);
    expect(parent.child(0).eq(before.child(0))).toBe(true);
    expect(parent.child(1).type.name).toBe("taskList");
    expect(parent.child(1).childCount).toBe(1);
    expect(parent.child(1).firstChild.attrs).toMatchObject({ checked: false, rejected: false, collapsed: false, statusSource: null });
    expect(parent.child(2).eq(image)).toBe(true);
    expect(parent.child(3).eq(before.child(2))).toBe(true);
    expect(next.selection.$from.parent.type.name).toBe("paragraph");
    expect(next.selection.$from.parent.textContent).toBe("");
    expect(next.selection.$from.node(-1).type.name).toBe("taskItem");
    expect(next.selection.$from.node(-3)).toBe(parent);
    expect(next.storedMarks).toEqual([]);
    expect(decorations(next)).toHaveLength(0);
    let restored;
    expect(undo(next, tr => { restored = next.apply(tr); })).toBe(true);
    expect(restored.doc.eq(state.doc)).toBe(true);
    expect(decorations(restored)).toHaveLength(1);
  });

  test("shows an entry before an image without adding an empty task to the document", () => {
    const state = createState();
    const before = state.doc;
    const entries = decorations(state);
    const parent = before.firstChild.firstChild;
    expect(entries).toHaveLength(1);
    expect(entries[0].from).toBe(2 + parent.firstChild.nodeSize);
    expect(state.doc).toBe(before);
    expect(parent.childCount).toBe(2);
  });
});
