import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { getSchema } from "@tiptap/core";
import { Schema } from "@tiptap/pm/model";
import { AllSelection, EditorState, TextSelection } from "@tiptap/pm/state";
import { createEdgeEverDocumentExtensions } from "@edgeever/shared";
import { copySelectionAsPlainText } from "./format-painter.ts";

const schema = getSchema(createEdgeEverDocumentExtensions({ mathematics: [] }));
const paragraph = (text = "") => schema.nodes.paragraph.create(null, text ? schema.text(text) : null);
const makeEditor = (doc, from, to) => ({
  state: EditorState.create({
    doc,
    selection: from === undefined ? new AllSelection(doc) : TextSelection.create(doc, from, to),
  }),
});
const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
let writes;

beforeEach(() => {
  writes = [];
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { clipboard: { writeText: async (text) => { writes.push(text); } } },
  });
});

afterEach(() => {
  if (originalNavigator) Object.defineProperty(globalThis, "navigator", originalNavigator);
  else delete globalThis.navigator;
});

describe("copySelectionAsPlainText", () => {
  test("keeps paragraph and CRLF breaks while dropping empty and whitespace-only lines", async () => {
    const doc = schema.nodes.doc.create(null, [
      paragraph("  第一段\t  words  "),
      paragraph(),
      paragraph(" \t\u00a0\u3000 "),
      paragraph("\u00a0第二段\r\n\t final\u3000text  "),
    ]);
    const editor = makeEditor(doc);
    const before = doc.toJSON();
    const selection = editor.state.selection;

    await expect(copySelectionAsPlainText(editor)).resolves.toBe(true);
    expect(writes).toEqual(["第一段 words\n第二段\nfinal text"]);
    expect(editor.state.doc.toJSON()).toEqual(before);
    expect(editor.state.selection.eq(selection)).toBe(true);
  });

  test("keeps one newline between text separated by consecutive soft breaks", async () => {
    const doc = schema.nodes.doc.create(null, schema.nodes.paragraph.create(null, [
      schema.text("Hello"),
      schema.nodes.hardBreak.create(),
      schema.nodes.hardBreak.create(),
      schema.text("world"),
    ]));

    await expect(copySelectionAsPlainText(makeEditor(doc))).resolves.toBe(true);
    expect(writes).toEqual(["Hello\nworld"]);
  });

  test("can still copy as a single line without blank lines or excess whitespace", async () => {
    const doc = schema.nodes.doc.create(null, [
      schema.nodes.paragraph.create(null, [schema.text("  A"), schema.nodes.hardBreak.create(), schema.text("B  ")]),
      paragraph(),
      paragraph("\tC\r\nD\u2028E  "),
    ]);

    await expect(copySelectionAsPlainText(makeEditor(doc), "singleLine")).resolves.toBe(true);
    expect(writes).toEqual(["A B C D E"]);
  });

  test("removes blank lines at the edges of a partial selection", async () => {
    const doc = schema.nodes.doc.create(null, [paragraph("前"), paragraph("选中"), paragraph("后")]);
    const editor = makeEditor(doc, 2, doc.content.size - 2);

    await expect(copySelectionAsPlainText(editor)).resolves.toBe(true);
    expect(writes).toEqual(["选中"]);
  });

  test("copies only the selected range without changing text marks or paragraph spacing", async () => {
    const prefix = "Unselected prefix ";
    const selected = "  English\t 中文  text ";
    const doc = schema.nodes.doc.create(null, schema.nodes.paragraph.create(
      { lineHeight: "2", lineSpacing: 12, indentLeft: 24 },
      [
        schema.text(prefix),
        schema.text(selected, [schema.marks.bold.create(), schema.marks.textStyle.create({ color: "#b91c1c" })]),
        schema.text(" unselected suffix"),
      ],
    ));
    const editor = makeEditor(doc, 1 + prefix.length, 1 + prefix.length + selected.length);
    const before = editor.state;

    await expect(copySelectionAsPlainText(editor)).resolves.toBe(true);
    expect(writes).toEqual(["English 中文 text"]);
    expect(editor.state).toBe(before);
    expect(editor.state.doc.eq(doc)).toBe(true);
  });

  test("copies headings, lists, tasks, table cells and code blocks on separate lines", async () => {
    const item = (text) => schema.nodes.listItem.create(null, paragraph(text));
    const cell = (text) => schema.nodes.tableCell.create(null, paragraph(text));
    const doc = schema.nodes.doc.create(null, [
      schema.nodes.heading.create({ level: 2 }, schema.text("Heading")),
      schema.nodes.bulletList.create(null, [item("First item"), item("Second item")]),
      schema.nodes.taskList.create(null, schema.nodes.taskItem.create({ checked: true }, paragraph("Task text"))),
      schema.nodes.table.create(null, schema.nodes.tableRow.create(null, [cell("Cell one"), cell("Cell two")])),
      schema.nodes.codeBlock.create(null, schema.text("const a = 1;\n\n\tconst b = 2;")),
    ]);
    doc.check();

    await expect(copySelectionAsPlainText(makeEditor(doc))).resolves.toBe(true);
    expect(writes).toEqual(["Heading\nFirst item\nSecond item\nTask text\nCell one\nCell two\nconst a = 1;\nconst b = 2;"]);
  });

  test("keeps Unicode line separators as line breaks and normalizes horizontal spaces", async () => {
    const doc = schema.nodes.doc.create(null, paragraph("\u2002one\u2028two\u2029\u2003three\u202ffour\ufeff"));

    await expect(copySelectionAsPlainText(makeEditor(doc))).resolves.toBe(true);
    expect(writes).toEqual(["one\ntwo\nthree four"]);
  });

  test("preserves existing leaf text serializers while omitting media formatting", async () => {
    const leafSchema = new Schema({
      nodes: schema.spec.nodes.addToEnd("inlineLabel", {
        inline: true,
        group: "inline",
        atom: true,
        leafText: () => " leaf\n label ",
      }),
      marks: schema.spec.marks,
    });
    const doc = leafSchema.nodes.doc.create(null, [
      leafSchema.nodes.paragraph.create(null, [leafSchema.text("Before"), leafSchema.nodes.inlineLabel.create(), leafSchema.text("after")]),
      leafSchema.nodes.image.create({ src: "https://example.test/image.png" }),
    ]);
    doc.check();

    await expect(copySelectionAsPlainText(makeEditor(doc))).resolves.toBe(true);
    expect(writes).toEqual(["Before leaf\nlabel after"]);
  });

  test("does not overwrite the clipboard for a collapsed selection", async () => {
    const doc = schema.nodes.doc.create(null, paragraph("Existing text"));

    await expect(copySelectionAsPlainText(makeEditor(doc, 1, 1))).resolves.toBe(false);
    expect(writes).toEqual([]);
  });

  test.each(["", " \t\r\n\u00a0\u3000 "])("does not overwrite the clipboard for empty or whitespace-only text: %j", async (text) => {
    const doc = schema.nodes.doc.create(null, paragraph(text));

    await expect(copySelectionAsPlainText(makeEditor(doc))).resolves.toBe(false);
    expect(writes).toEqual([]);
  });

  test("reports unavailable clipboard access without changing the document", async () => {
    Object.defineProperty(globalThis, "navigator", { configurable: true, value: {} });
    const doc = schema.nodes.doc.create(null, paragraph("Selected text"));
    const editor = makeEditor(doc);

    await expect(copySelectionAsPlainText(editor)).resolves.toBe(false);
    expect(editor.state.doc.eq(doc)).toBe(true);
  });

  test("reports rejected clipboard writes without changing the document", async () => {
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: { clipboard: { writeText: async () => { throw new Error("Clipboard access denied"); } } },
    });
    const doc = schema.nodes.doc.create(null, paragraph("Selected text"));
    const editor = makeEditor(doc);

    await expect(copySelectionAsPlainText(editor)).resolves.toBe(false);
    expect(editor.state.doc.eq(doc)).toBe(true);
  });
});
