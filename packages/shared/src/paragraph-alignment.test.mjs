import { describe, expect, test } from "bun:test";
import { getSchema } from "@tiptap/core";
import { history, redo, undo } from "@tiptap/pm/history";
import { EditorState, NodeSelection, TextSelection } from "@tiptap/pm/state";
import { createEdgeEverDocumentExtensions } from "./document-extensions.ts";
import { EdgeEverTextBackgroundColor, EdgeEverTextColor, EdgeEverTextFontSize } from "./text-style.ts";
import * as paragraphFormat from "./paragraph-format.ts";

const schema = getSchema([
  ...createEdgeEverDocumentExtensions({ mathematics: [] }),
  EdgeEverTextColor,
  EdgeEverTextBackgroundColor,
  EdgeEverTextFontSize,
]);
const paragraph = (text, attrs = {}) => schema.nodes.paragraph.create(
  attrs,
  text ? schema.text(text, [schema.marks.bold.create(), schema.marks.textStyle.create({ color: "#123456" })]) : null,
);
const textPosition = (doc, text) => {
  let position;
  doc.descendants((node, pos) => {
    if (node.isTextblock && node.textContent === text) position = pos + 1;
  });
  if (position === undefined) throw new Error(`Missing fixture text: ${text}`);
  return position;
};
const createState = (fromText = "First paragraph", toText = fromText) => {
  const doc = schema.nodes.doc.create(null, [
    paragraph("First paragraph", { lineHeight: "2", lineSpacing: -4, indentLeft: 2, indentRight: 1, firstLineIndent: 1 }),
    paragraph("Second paragraph"),
    schema.nodes.heading.create({ level: 2, headingNumbering: "decimal", collapsed: true }, schema.text("Heading")),
    schema.nodes.bulletList.create(null, [schema.nodes.listItem.create({ indentLeft: 1 }, [
      paragraph("Nested paragraph"),
      schema.nodes.orderedList.create({ start: 3 }, [schema.nodes.listItem.create(null, [paragraph("Deep paragraph")])]),
    ])]),
    schema.nodes.blockquote.create({ lineHeight: "1.5" }, [
      paragraph("Quote paragraph"),
      schema.nodes.codeBlock.create({ language: "js" }, schema.text("Quoted code")),
    ]),
    schema.nodes.taskList.create({ numbered: true }, [schema.nodes.taskItem.create({ checked: true, collapsed: true }, [
      paragraph("Task paragraph"),
      schema.nodes.taskList.create(null, [schema.nodes.taskItem.create({ rejected: true }, [paragraph("Deep task")])]),
    ])]),
    schema.nodes.table.create(null, [schema.nodes.tableRow.create(null, [
      schema.nodes.tableCell.create(null, [paragraph("Table paragraph")]),
    ])]),
    schema.nodes.codeBlock.create({ language: "javascript" }, schema.text("const safe = true;")),
    schema.nodes.image.create({ src: "https://example.com/unchanged.png", alt: "Untouched media" }),
    schema.nodes.edgeeverHandwritingCanvas.create(),
    paragraph(""),
  ]);
  doc.check();
  return EditorState.create({
    doc,
    selection: TextSelection.create(doc, textPosition(doc, fromText) + 1, textPosition(doc, toText) + 1),
    plugins: [history()],
  });
};

describe("paragraph alignment", () => {
  test("normalizes only the three supported alignments", () => {
    expect(typeof paragraphFormat.normalizeParagraphAlignment).toBe("function");
    for (const value of ["left", "center", "right"]) {
      expect(paragraphFormat.normalizeParagraphAlignment(value)).toBe(value);
    }
    for (const value of [null, undefined, "", "justify", "start", "LEFT", " center ", "left; color: red", 0, {}, []]) {
      expect(paragraphFormat.normalizeParagraphAlignment(value)).toBeNull();
    }
  });

  test("paragraphs and headings round-trip alignment through JSON and HTML schema rules", () => {
    for (const name of ["paragraph", "heading"]) {
      const type = schema.nodes[name];
      const plain = type.create(null, schema.text("Plain"));
      expect(plain.attrs.textAlign).toBeNull();
      expect(type.spec.toDOM(plain)[1].style ?? "").not.toContain("text-align");
      const rule = type.spec.parseDOM.find((candidate) => candidate.tag === (name === "paragraph" ? "p" : "h2"));
      for (const textAlign of ["left", "center", "right"]) {
        const node = type.create({ textAlign, lineHeight: "2", lineSpacing: -4 }, schema.text("Aligned"));
        const html = type.spec.toDOM(node);
        expect(html[0]).toBe(name === "paragraph" ? "p" : "h1");
        expect(html[1].style).toContain(`text-align: ${textAlign} !important`);
        expect(html[1].style).toContain("line-height: max(0.5em, calc(2 * 1em + -4px)) !important");
        expect(schema.nodeFromJSON(JSON.parse(JSON.stringify(node.toJSON()))).eq(node)).toBe(true);
        const parsed = type.create(rule.getAttrs({ style: { textAlign }, dataset: {}, getAttribute: () => null }));
        expect(parsed.attrs.textAlign).toBe(textAlign);
      }
      for (const textAlign of ["", "justify", "start", "left; color: red", "center !important", {}, null]) {
        expect(type.create(rule.getAttrs({ style: { textAlign }, dataset: {}, getAttribute: () => null })).attrs.textAlign).toBeNull();
        const unsafe = type.create({ textAlign }, schema.text("Untrusted JSON"));
        expect(type.spec.toDOM(unsafe)[1].style ?? "").not.toContain("text-align");
      }
    }
    for (const name of ["blockquote", "listItem", "taskItem", "codeBlock", "image", "table", "edgeeverHandwritingCanvas"]) {
      expect(schema.nodes[name].spec.attrs?.textAlign).toBeUndefined();
    }
  });

  test("a text selection aligns only its paragraph without changing content or selection", () => {
    const state = createState("Second paragraph");
    const selected = textPosition(state.doc, "Second paragraph");
    const ranged = state.apply(state.tr.setSelection(TextSelection.create(state.doc, selected + 2, selected + 5)));
    const expected = structuredClone(ranged.doc.toJSON());
    expected.content[1].attrs.textAlign = "center";
    let next;
    expect(typeof paragraphFormat.updateParagraphAlignment).toBe("function");
    expect(paragraphFormat.updateParagraphAlignment(ranged, (tr) => { next = ranged.apply(tr); }, "center")).toBe(true);
    expect(next.doc.toJSON()).toEqual(expected);
    expect(next.selection.eq(ranged.selection)).toBe(true);
    expect(ranged.doc.child(1).attrs.textAlign).toBeNull();
    expect(paragraphFormat.updateParagraphAlignment(next, () => { throw new Error("Unexpected update"); }, "center")).toBe(false);
    next.doc.check();
  });

  test("an empty selection aligns the whole note including nested paragraphs but not code or media", () => {
    const state = createState("Deep task");
    const original = structuredClone(state.doc.toJSON());
    for (const alignment of ["left", "center", "right"]) {
      const expected = structuredClone(original);
      const align = (node) => {
        if (node.type === "paragraph" || node.type === "heading") node.attrs.textAlign = alignment;
        node.content?.forEach(align);
      };
      align(expected);
      let next;
      expect(paragraphFormat.updateParagraphAlignment(state, undefined, alignment)).toBe(true);
      expect(paragraphFormat.updateParagraphAlignment(state, (tr) => { next = state.apply(tr); }, alignment)).toBe(true);
      expect(next.doc.toJSON()).toEqual(expected);
      expect(next.selection.eq(state.selection)).toBe(true);
      expect(state.doc.toJSON()).toEqual(original);
      expect(paragraphFormat.updateParagraphAlignment(next, () => { throw new Error("Unexpected update"); }, alignment)).toBe(false);
      next.doc.check();
    }
  });

  test("invalid command values are rejected rather than clearing or persisting alignment", () => {
    let state = createState();
    paragraphFormat.updateParagraphAlignment(state, (tr) => { state = state.apply(tr); }, "center");
    const original = structuredClone(state.doc.toJSON());
    let dispatches = 0;
    for (const value of [undefined, "", "justify", "start", "LEFT", " center ", "left; color: red", 0, false, {}, []]) {
      expect(paragraphFormat.updateParagraphAlignment(state, () => { dispatches += 1; }, value)).toBe(false);
      expect(paragraphFormat.updateParagraphAlignment(state, undefined, value)).toBe(false);
      expect(state.doc.toJSON()).toEqual(original);
    }
    expect(dispatches).toBe(0);
  });

  test("alignment preserves explicit marks for future typing", () => {
    const initial = createState("First paragraph");
    const marks = [schema.marks.textStyle.create({ color: "#654321" }), schema.marks.italic.create()];
    const state = initial.apply(initial.tr.setStoredMarks(marks));
    const original = structuredClone(state.doc.toJSON());
    let next;
    expect(paragraphFormat.updateParagraphAlignment(state, (tr) => { next = state.apply(tr); }, "right")).toBe(true);
    expect(next.storedMarks?.map((mark) => mark.toJSON())).toEqual(marks.map((mark) => mark.toJSON()));
    expect(next.selection.eq(state.selection)).toBe(true);
    expect(state.doc.toJSON()).toEqual(original);
    const typed = next.apply(next.tr.insertText("X"));
    const insertion = typed.doc.nodeAt(state.selection.from);
    expect(insertion.text).toBe("X");
    expect(insertion.marks.map((mark) => mark.toJSON())).toEqual(marks.map((mark) => mark.toJSON()));
  });

  test("a selected heading keeps its node selection after formatting", () => {
    const initial = createState();
    const headingPosition = textPosition(initial.doc, "Heading") - 1;
    const state = initial.apply(initial.tr.setSelection(NodeSelection.create(initial.doc, headingPosition)));
    const expected = structuredClone(state.doc.toJSON());
    expected.content[2].attrs.textAlign = "left";
    let next;
    expect(paragraphFormat.updateParagraphAlignment(state, (tr) => { next = state.apply(tr); }, "left")).toBe(true);
    expect(next.selection.toJSON()).toEqual(state.selection.toJSON());
    expect(next.doc.toJSON()).toEqual(expected);
  });

  test("a reversed selection formats intersecting nested paragraphs only", () => {
    const initial = createState();
    const state = initial.apply(initial.tr.setSelection(TextSelection.create(
      initial.doc,
      textPosition(initial.doc, "Deep paragraph") + 4,
      textPosition(initial.doc, "Nested paragraph") + 2,
    )));
    const expected = structuredClone(state.doc.toJSON());
    const item = expected.content[3].content[0];
    item.content[0].attrs.textAlign = "center";
    item.content[1].content[0].content[0].attrs.textAlign = "center";
    let next;
    expect(paragraphFormat.updateParagraphAlignment(state, (tr) => { next = state.apply(tr); }, "center")).toBe(true);
    expect(next.doc.toJSON()).toEqual(expected);
    expect(next.selection.toJSON()).toEqual(state.selection.toJSON());
    next.doc.check();
  });

  test("explicit ranges override the caret and respect block boundaries", () => {
    const state = createState("Deep task");
    const range = { from: 1, to: textPosition(state.doc, "Heading") - 1 };
    const expected = structuredClone(state.doc.toJSON());
    expected.content[0].attrs.textAlign = "right";
    expected.content[1].attrs.textAlign = "right";
    let next;
    expect(paragraphFormat.updateParagraphAlignment(state, (tr) => { next = state.apply(tr); }, "right", range)).toBe(true);
    expect(next.doc.toJSON()).toEqual(expected);
    expect(next.selection.toJSON()).toEqual(state.selection.toJSON());
    const point = textPosition(state.doc, "Deep paragraph");
    const localExpected = structuredClone(state.doc.toJSON());
    localExpected.content[3].content[0].content[1].content[0].content[0].attrs.textAlign = "left";
    expect(paragraphFormat.updateParagraphAlignment(state, (tr) => { next = state.apply(tr); }, "left", { from: point, to: point })).toBe(true);
    expect(next.doc.toJSON()).toEqual(localExpected);
    expect(next.selection.toJSON()).toEqual(state.selection.toJSON());
  });

  test("null resets the selection or whole note without clearing other formatting", () => {
    const original = createState();
    let state = original;
    paragraphFormat.updateParagraphAlignment(state, (tr) => { state = state.apply(tr); }, "right");
    const second = textPosition(state.doc, "Second paragraph");
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, second + 1, second + 4)));
    const selection = state.selection.toJSON();
    const expected = structuredClone(state.doc.toJSON());
    expected.content[1].attrs.textAlign = null;
    expect(paragraphFormat.updateParagraphAlignment(state, (tr) => { state = state.apply(tr); }, null)).toBe(true);
    expect(state.doc.toJSON()).toEqual(expected);
    expect(state.selection.toJSON()).toEqual(selection);
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 2)));
    expect(paragraphFormat.updateParagraphAlignment(state, (tr) => { state = state.apply(tr); }, null)).toBe(true);
    expect(state.doc.toJSON()).toEqual(original.doc.toJSON());
    expect(state.selection.toJSON()).toEqual(original.selection.toJSON());
    expect(paragraphFormat.updateParagraphAlignment(state, () => { throw new Error("Unexpected reset"); }, null)).toBe(false);
  });

  test("one undo restores alignment and selection, and redo reapplies it", () => {
    const caret = createState("Deep task");
    const textRange = createState("Second paragraph", "Heading");
    const heading = caret.apply(caret.tr.setSelection(NodeSelection.create(caret.doc, textPosition(caret.doc, "Heading") - 1)));
    for (const state of [caret, textRange, heading]) {
      let next;
      let dispatches = 0;
      expect(paragraphFormat.updateParagraphAlignment(state, (tr) => { dispatches += 1; next = state.apply(tr); }, "center")).toBe(true);
      expect(dispatches).toBe(1);
      let restored;
      expect(undo(next, (tr) => { restored = next.apply(tr); })).toBe(true);
      expect(restored.doc.toJSON()).toEqual(state.doc.toJSON());
      expect(restored.selection.toJSON()).toEqual(state.selection.toJSON());
      let reapplied;
      expect(redo(restored, (tr) => { reapplied = restored.apply(tr); })).toBe(true);
      expect(reapplied.doc.toJSON()).toEqual(next.doc.toJSON());
      expect(reapplied.selection.toJSON()).toEqual(next.selection.toJSON());
    }
  });

  test("ranges containing only code or a media node do not dispatch", () => {
    const initial = createState();
    const code = textPosition(initial.doc, "const safe = true;");
    const codeState = initial.apply(initial.tr.setSelection(TextSelection.create(initial.doc, code + 1, code + 4)));
    let mediaPosition;
    initial.doc.descendants((node, position) => { if (node.type.name === "image") mediaPosition = position; });
    const mediaState = initial.apply(initial.tr.setSelection(NodeSelection.create(initial.doc, mediaPosition)));
    for (const state of [codeState, mediaState]) {
      expect(paragraphFormat.updateParagraphAlignment(state, () => { throw new Error("Unexpected update"); }, "left")).toBe(false);
      expect(state.doc.toJSON()).toEqual(initial.doc.toJSON());
    }
  });
});
