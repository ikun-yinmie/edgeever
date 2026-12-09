import { describe, expect, test } from "bun:test";
import { getSchema } from "@tiptap/core";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { history, undo } from "@tiptap/pm/history";
import * as shared from "./index.ts";

const schema = getSchema(shared.createEdgeEverDocumentExtensions({ mathematics: [] }));
const paragraph = (text, marks = []) => schema.node("paragraph", null, schema.text(text, marks));
const createState = () => {
  const doc = schema.node("doc", null, [
    paragraph("Unchanged introduction"),
    paragraph("发票总额: 565.54", [schema.marks.bold.create()]),
    paragraph("补助："),
    schema.node("codeBlock", null, schema.text("code: unchanged")),
    paragraph("Unchanged ending"),
  ]);
  return EditorState.create({ schema, doc, selection: TextSelection.create(doc, 2) });
};

describe("separator label alignment", () => {
  test("aligns only labels before ASCII and Chinese colons without changing text or existing marks", () => {
    let state = createState();
    const before = state.doc.toJSON();
    const text = state.doc.textContent;
    const changed = shared.updateLabelAlignment?.(state, (tr) => { state = state.apply(tr); }, { separator: ":" }) ?? false;
    expect(changed).toBe(true);
    expect(state.doc.textContent).toBe(text);
    expect(state.doc.child(0).toJSON()).toEqual(before.content[0]);
    expect(state.doc.child(3).toJSON()).toEqual(before.content[3]);
    expect(state.doc.child(4).toJSON()).toEqual(before.content[4]);
    const firstLabel = state.doc.child(1).firstChild;
    const secondLabel = state.doc.child(2).firstChild;
    expect(firstLabel.text).toBe("发票总额");
    expect(secondLabel.text).toBe("补助");
    const firstMark = firstLabel.marks.find((mark) => mark.type.name === "labelAlignment");
    const secondMark = secondLabel.marks.find((mark) => mark.type.name === "labelAlignment");
    expect(firstMark?.attrs.width).toBe(6);
    expect(secondMark?.attrs.width).toBe(6);
    expect(firstLabel.marks.some((mark) => mark.type.name === "bold")).toBe(true);
    expect(state.doc.child(1).lastChild.text).toBe(": 565.54");
    expect(state.doc.child(1).lastChild.marks.map((mark) => mark.type.name)).toEqual(["bold"]);
    expect(state.selection.from).toBe(2);
    expect(state.selection.to).toBe(2);
  });

  test("clears label layout and restores the exact original document", () => {
    let state = createState();
    const before = state.doc.toJSON();
    shared.updateLabelAlignment(state, (tr) => { state = state.apply(tr); });
    expect(shared.clearLabelAlignment?.(state, (tr) => { state = state.apply(tr); }) ?? false).toBe(true);
    expect(state.doc.toJSON()).toEqual(before);
    expect(shared.clearLabelAlignment(state, () => { throw new Error("Unexpected dispatch"); })).toBe(false);
  });

  test("retains label formatting and existing bold through the actual Markdown codec", () => {
    let state = createState();
    shared.updateLabelAlignment(state, (tr) => { state = state.apply(tr); });
    const markdown = shared.docToMarkdown(state.doc.toJSON());
    expect(markdown).toContain('data-label-alignment="6"');
    const restored = schema.nodeFromJSON(shared.markdownToDoc(markdown));
    expect(restored.textContent).toBe(state.doc.textContent);
    expect(restored.child(1).firstChild.marks.find((mark) => mark.type.name === "labelAlignment")?.attrs.width).toBe(6);
    expect(restored.child(1).firstChild.marks.some((mark) => mark.type.name === "bold")).toBe(true);
  });

  test("a saved selection formats complete labels only inside intersecting paragraphs", () => {
    let state = createState();
    const before = state.doc.toJSON();
    const first = state.doc.child(0).nodeSize;
    const second = first + state.doc.child(1).nodeSize;
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, second + 2, second + 3)));
    const range = state.selection.getBookmark().resolve(state.doc);
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 1)));
    expect(shared.updateLabelAlignment(state, (tr) => { state = state.apply(tr); }, {}, range)).toBe(true);
    expect(state.doc.child(1).toJSON()).toEqual(before.content[1]);
    expect(state.doc.child(2).firstChild.marks.find((mark) => mark.type.name === "labelAlignment")?.attrs.width).toBe(3);
    expect(state.selection.from).toBe(1);
    shared.clearLabelAlignment(state, (tr) => { state = state.apply(tr); }, range);
    expect(state.doc.toJSON()).toEqual(before);
  });

  test("handles soft line breaks, custom literal separators and mixed existing marks with one undo", () => {
    const doc = schema.node("doc", null, [schema.node("paragraph", { indentLeft: 2 }, [
      schema.text("费用", [schema.marks.bold.create()]), schema.text("总计 = 8"), schema.node("hardBreak"),
      schema.text("补 助 = 2", [schema.marks.italic.create()]),
    ])]);
    let state = EditorState.create({ schema, doc, plugins: [history()] });
    const before = state.doc.toJSON();
    expect(shared.updateLabelAlignment(state, (tr) => { state = state.apply(tr); }, { separator: "=" })).toBe(true);
    expect(state.doc.textContent).toBe(doc.textContent);
    expect(state.doc.firstChild.attrs.indentLeft).toBe(2);
    const labels = [];
    state.doc.descendants((node) => {
      if (node.isText && node.marks.some((mark) => mark.type.name === "labelAlignment")) labels.push(node.text);
    });
    expect(labels.join("|")).toBe("费用|总计 |补 助 ");
    expect(undo(state, (tr) => { state = state.apply(tr); })).toBe(true);
    expect(state.doc.toJSON()).toEqual(before);
  });

  test("an explicit caret aligns only its hardBreak logical line, preserving other lines and marks", () => {
    const doc = schema.node("doc", null, [
      schema.node("paragraph", { indentLeft: 2 }, [
        schema.text("第一行: 1", [schema.marks.bold.create()]), schema.node("hardBreak"),
        schema.text("补助", [schema.marks.italic.create()]), schema.text(": 2"), schema.node("hardBreak"),
        schema.text("第三行: 3"),
      ]),
      paragraph("其他段落: 4"),
      schema.node("codeBlock", null, schema.text("代码: 5")),
      schema.node("image", { src: "/sentinel.png" }),
    ]);
    let state = EditorState.create({ schema, doc, selection: TextSelection.create(doc, 10), plugins: [history()] });
    const before = structuredClone(doc.toJSON());
    const selection = state.selection.toJSON();
    expect(shared.updateLabelAlignment(state, (tr) => { state = state.apply(tr); }, {}, state.selection)).toBe(true);
    const expected = structuredClone(before);
    expected.content[0].content[2].marks = [
      { type: "labelAlignment", attrs: { width: 3 } }, { type: "italic" },
    ];
    expect(state.doc.toJSON()).toEqual(expected);
    expect(state.selection.toJSON()).toEqual(selection);
    expect(undo(state, (tr) => { state = state.apply(tr); })).toBe(true);
    expect(state.doc.toJSON()).toEqual(before);
  });

  test("clearing a caret removes layout only from its logical line, even without a separator", () => {
    const layout = schema.marks.labelAlignment.create({ width: 6 });
    const doc = schema.node("doc", null, [schema.node("paragraph", null, [
      schema.text("第一行", [layout, schema.marks.bold.create()]), schema.text(": 1"), schema.node("hardBreak"),
      schema.text("无分隔符", [layout, schema.marks.italic.create()]), schema.node("hardBreak"),
      schema.text("第三行", [layout]), schema.text(": 3"),
    ])]);
    let state = EditorState.create({ schema, doc, selection: TextSelection.create(doc, 9), plugins: [history()] });
    const before = structuredClone(doc.toJSON());
    const expected = structuredClone(before);
    expected.content[0].content[3].marks = [{ type: "italic" }];
    expect(shared.clearLabelAlignment(state, (tr) => { state = state.apply(tr); }, state.selection)).toBe(true);
    expect(state.doc.toJSON()).toEqual(expected);
    expect(state.selection.from).toBe(9);
    expect(undo(state, (tr) => { state = state.apply(tr); })).toBe(true);
    expect(state.doc.toJSON()).toEqual(before);
  });

  test("selection boundaries include touched logical lines, not a line or paragraph beginning at to", () => {
    const doc = schema.node("doc", null, [
      schema.node("paragraph", null, [
        schema.text("AA: 1"), schema.node("hardBreak"), schema.text("BB: 2"),
        schema.node("hardBreak"), schema.text("CC: 3"),
      ]), paragraph("DD: 4"),
    ]);
    for (const [from, to, labels] of [
      [8, 9, ["BB"]], [3, 7, ["AA"]], [3, 8, ["AA", "BB"]],
      [7, 7, ["BB"]], [6, 6, ["AA"]], [14, 20, ["CC"]],
      [20, 20, ["DD"]],
    ]) {
      let state = EditorState.create({ schema, doc, selection: TextSelection.create(doc, to, from) });
      const selection = state.selection.toJSON();
      expect(shared.updateLabelAlignment(state, (tr) => { state = state.apply(tr); }, {}, state.selection)).toBe(true);
      const aligned = [];
      state.doc.descendants((node) => {
        if (node.isText && node.marks.some((mark) => mark.type.name === "labelAlignment")) aligned.push(node.text);
      });
      expect(aligned).toEqual(labels);
      expect(state.selection.toJSON()).toEqual(selection);
      expect(shared.clearLabelAlignment(state, (tr) => { state = state.apply(tr); }, state.selection)).toBe(true);
      expect(state.doc.toJSON()).toEqual(doc.toJSON());
    }
  });

  test("scoped label alignment preserves explicit marks for future typing", () => {
    const doc = schema.node("doc", null, [paragraph("标签: 1")]);
    const marks = [schema.marks.bold.create(), schema.marks.italic.create()];
    let state = EditorState.create({ schema, doc, selection: TextSelection.create(doc, 5), storedMarks: marks });
    expect(shared.updateLabelAlignment(state, (tr) => { state = state.apply(tr); }, {}, state.selection)).toBe(true);
    expect(state.storedMarks?.map((mark) => mark.toJSON())).toEqual(marks.map((mark) => mark.toJSON()));
    state = state.apply(state.tr.insertText("X"));
    expect(state.doc.nodeAt(5).marks.map((mark) => mark.toJSON())).toEqual(marks.map((mark) => mark.toJSON()));
  });

  test("invalid widths and delimiters cannot inject styles or make partial edits", () => {
    for (const width of [null, undefined, "", "2em", "4; color:red", NaN, Infinity, 0, -1, 41, {}]) {
      expect(shared.normalizeLabelWidth(width)).toBeNull();
    }
    expect(shared.normalizeLabelWidth("4.5")).toBe(4.5);
    for (const separator of ["", " ", "\n", "long-separator"]) {
      const state = createState();
      expect(shared.updateLabelAlignment(state, () => { throw new Error("Unexpected dispatch"); }, { separator })).toBe(false);
    }
    let state = createState();
    shared.updateLabelAlignment(state, (tr) => { state = state.apply(tr); });
    expect(shared.updateLabelAlignment(state, () => { throw new Error("Unexpected dispatch"); })).toBe(false);
  });

  test("ordinary web addresses are not mistaken for colon labels", () => {
    const doc = schema.node("doc", null, [paragraph("https://example.test/notes"), paragraph("补助: 2")]);
    let state = EditorState.create({ schema, doc });
    shared.updateLabelAlignment(state, (tr) => { state = state.apply(tr); });
    expect(state.doc.firstChild.toJSON()).toEqual(doc.firstChild.toJSON());
    expect(state.doc.lastChild.firstChild.marks.find((mark) => mark.type.name === "labelAlignment")?.attrs.width).toBe(3);
  });
});
