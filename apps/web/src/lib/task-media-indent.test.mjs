import { describe, expect, test } from "bun:test";
import { getSchema } from "@tiptap/core";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { history, undo } from "@tiptap/pm/history";
import { createEdgeEverDocumentExtensions } from "@edgeever/shared";
import { handleConsecutiveListEnter, sinkListItemPreservingAttrs, splitTaskItemWithoutInheritedMarks, wrapIndentedParagraphInList } from "./editor-shortcuts.ts";

const schema = getSchema(createEdgeEverDocumentExtensions({ mathematics: [] }));
const paragraph = (text = "") => schema.nodes.paragraph.create(null, text ? schema.text(text) : null);
const task = (text, children = [], attrs = {}) => schema.nodes.taskItem.create(attrs, [paragraph(text), ...children]);
const taskList = (items) => schema.nodes.taskList.create({ numbered: true }, items);
const tab = (state) => {
  let next = state;
  const dispatch = tr => { next = state.apply(tr); };
  expect(wrapIndentedParagraphInList(state, dispatch) || sinkListItemPreservingAttrs(state, dispatch)).toBe(true);
  next.doc.check();
  return next;
};

describe("Tab after task media", () => {
  test("Enter in a styled task body preserves existing formatting but clears typing marks", () => {
    const marks = [schema.marks.bold.create()];
    const body = schema.nodes.paragraph.create({ indentLeft: 24 }, schema.text("styled", marks));
    const previous = task("Previous");
    const parent = task("Parent", [body], { checked: true, statusSource: "manual" });
    const doc = schema.nodes.doc.create(null, taskList([previous, parent]));
    let cursor;
    doc.descendants((node, pos) => { if (node === body) cursor = pos + 1 + "sty".length; });
    const state = EditorState.create({ doc, selection: TextSelection.create(doc, cursor), plugins: [history()] });
    expect(body.attrs.indentLeft).toBe(24);
    let entered;
    const dispatch = tr => { entered = state.apply(tr); };
    expect(handleConsecutiveListEnter(state, dispatch) || splitTaskItemWithoutInheritedMarks(state, dispatch)).toBe(true);
    entered.doc.check();
    expect(entered.doc.childCount).toBe(1);
    const list = entered.doc.firstChild;
    expect(list.attrs).toEqual(doc.firstChild.attrs);
    expect(list.childCount).toBe(2);
    expect(list.firstChild.eq(previous)).toBe(true);
    const updated = list.lastChild;
    expect(updated.attrs).toEqual(parent.attrs);
    expect(updated.firstChild.eq(parent.firstChild)).toBe(true);
    expect(updated.childCount).toBe(3);
    expect([updated.child(1).toJSON(), updated.child(2).toJSON()]).toEqual([
      schema.nodes.paragraph.create(body.attrs, schema.text("sty", marks)).toJSON(),
      schema.nodes.paragraph.create(body.attrs, schema.text("led", marks)).toJSON(),
    ]);
    expect(entered.selection.$from.node(-1)).toBe(updated);
    expect(entered.selection.$from.parent).toBe(updated.child(2));
    expect(entered.selection.$from.parentOffset).toBe(0);
    expect(entered.storedMarks).toEqual([]);

    const typed = entered.apply(entered.tr.insertText("X"));
    typed.doc.check();
    expect(typed.doc.firstChild.lastChild.child(2).toJSON()).toEqual(
      schema.nodes.paragraph.create(body.attrs, [schema.text("X"), schema.text("led", marks)]).toJSON(),
    );
    expect(typed.doc.firstChild.lastChild.child(1).eq(updated.child(1))).toBe(true);

    let restored;
    expect(undo(entered, tr => { restored = entered.apply(tr); })).toBe(true);
    expect(restored.doc.eq(doc)).toBe(true);
    expect(restored.selection.eq(state.selection)).toBe(true);
  });
  test("Enter in a styled task title still clears sibling formatting", () => {
    const marks = [schema.marks.bold.create()];
    const title = schema.nodes.paragraph.create({ indentLeft: 24 }, schema.text("styled", marks));
    const parent = schema.nodes.taskItem.create({ checked: true }, title);
    const doc = schema.nodes.doc.create(null, taskList([parent]));
    let cursor;
    doc.descendants((node, pos) => { if (node === title) cursor = pos + 1 + "sty".length; });
    const state = EditorState.create({ doc, selection: TextSelection.create(doc, cursor) });
    let entered;
    const dispatch = tr => { entered = state.apply(tr); };
    expect(splitTaskItemWithoutInheritedMarks(state, dispatch)).toBe(true);
    entered.doc.check();
    expect(entered.doc.firstChild.childCount).toBe(2);
    expect(entered.doc.firstChild.firstChild.attrs).toEqual(parent.attrs);
    expect(entered.doc.firstChild.firstChild.firstChild.toJSON()).toEqual(
      schema.nodes.paragraph.create(title.attrs, schema.text("sty", marks)).toJSON(),
    );
    expect(entered.doc.firstChild.lastChild.eq(task("led"))).toBe(true);
    const typed = entered.apply(entered.tr.insertText("X"));
    expect(typed.doc.firstChild.lastChild.eq(task("Xled"))).toBe(true);
  });
  test.each(["edgeeverFileAttachment", "edgeeverPdfAttachment"])("Enter after %s leaves the new line after the attachment for Tab", (type) => {
    const media = schema.nodes.paragraph.create(null, schema.nodes[type].create({ url: "/attachment", filename: "Evidence" }));
    const parent = task("Parent", [media]);
    const previous = task("Previous");
    const doc = schema.nodes.doc.create(null, taskList([previous, parent]));
    let cursor;
    doc.descendants((node, pos) => { if (node === media) cursor = pos + 1 + node.content.size; });
    const state = EditorState.create({ doc, selection: TextSelection.create(doc, cursor), plugins: [history()] });
    let entered;
    const dispatch = tr => { entered = state.apply(tr); };
    expect(handleConsecutiveListEnter(state, dispatch) || splitTaskItemWithoutInheritedMarks(state, dispatch)).toBe(true);
    expect(entered.doc.firstChild.childCount).toBe(2);
    expect(entered.doc.firstChild.lastChild.child(1).eq(media)).toBe(true);
    expect(entered.selection.$from.parent.content.size).toBe(0);
    expect(entered.selection.$from.node(-1)).toBe(entered.doc.firstChild.lastChild);
    const next = tab(entered);
    const updated = next.doc.firstChild.lastChild;
    expect(updated.child(1).eq(media)).toBe(true);
    expect(updated.lastChild.type.name).toBe("taskList");
    expect(next.selection.$from.node(-1)).toBe(updated.lastChild.firstChild);
  });
  test("turns only the image's following line into a child, not the entire parent task", () => {
    const image = schema.nodes.image.create({ src: "https://example.test/evidence.png" });
    const line = paragraph();
    const previous = task("Previous task");
    const parent = task("Parent", [image, line], { checked: true, statusSource: "manual" });
    const doc = schema.nodes.doc.create(null, taskList([previous, parent]));
    let cursor;
    doc.descendants((node, pos) => { if (node === line) cursor = pos + 1; });
    const state = EditorState.create({ doc, selection: TextSelection.create(doc, cursor), plugins: [history()] });
    const next = tab(state);
    const list = next.doc.firstChild;
    expect(list.childCount).toBe(2);
    expect(list.firstChild.eq(previous)).toBe(true);
    const updated = list.lastChild;
    expect(updated.attrs).toEqual(parent.attrs);
    expect(updated.firstChild.eq(parent.firstChild)).toBe(true);
    expect(updated.child(1).eq(image)).toBe(true);
    expect(updated.lastChild.type.name).toBe("taskList");
    expect(updated.lastChild.attrs.numbered).toBe(true);
    expect(updated.lastChild.firstChild.attrs).toMatchObject({ checked: false, rejected: false, collapsed: false, statusSource: null });
    expect(next.selection.$from.node(-1)).toBe(updated.lastChild.firstChild);
    expect(next.selection.$from.parent.content.size).toBe(0);
    let restored;
    expect(undo(next, tr => { restored = next.apply(tr); })).toBe(true);
    expect(restored.doc.eq(doc)).toBe(true);
    expect(restored.selection.eq(state.selection)).toBe(true);
  });
});
