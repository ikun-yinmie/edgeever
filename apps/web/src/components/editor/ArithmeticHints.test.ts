// @ts-expect-error Bun provides this runtime test module; it is not part of the web app type set.
import { describe, expect, test } from "bun:test";
import { Mark, getSchema, type JSONContent } from "@tiptap/core";
import Image from "@tiptap/extension-image";
import StarterKit from "@tiptap/starter-kit";
import { EditorState, TextSelection, type Plugin } from "@tiptap/pm/state";
import { history, undo } from "@tiptap/pm/history";
import { evaluateSimpleArithmetic } from "../../lib/simple-arithmetic.ts";
import {
  ARITHMETIC_HINTS_PLUGIN_KEY,
  ArithmeticHints,
  createArithmeticHintsPlugin,
} from "./ArithmeticHints.ts";

const EdgeEverTestCode = Mark.create({ name: "edgeeverTestCode", code: true });
const schema = getSchema([
  StarterKit,
  Image.configure({ inline: true }),
  EdgeEverTestCode,
  ArithmeticHints,
]);
const paragraph = (text: string): JSONContent => ({
  type: "paragraph",
  content: [{ type: "text", text }],
});
const documentWith = (...content: JSONContent[]): JSONContent => ({ type: "doc", content });
const createState = (content: JSONContent, enabled = false, withHistory = false) => {
  const doc = schema.nodeFromJSON(content);
  const plugins: Plugin[] = [createArithmeticHintsPlugin({ enabled, resultLabel: "计算结果" })];
  if (withHistory) plugins.push(history());
  return EditorState.create({ schema, doc, plugins });
};
const setEnabled = (state: EditorState, enabled: boolean) => state.apply(
  state.tr.setMeta(ARITHMETIC_HINTS_PLUGIN_KEY, { enabled }),
);
const pluginState = (state: EditorState) => ARITHMETIC_HINTS_PLUGIN_KEY.getState(state)!;
const hintResults = (state: EditorState) => pluginState(state).decorations
  .find()
  .map((decoration) => decoration.spec.result as string);

describe("ArithmeticHints plugin", () => {
  test("leaves the editor schema intact and starts disabled", () => {
    expect(schema.nodes.doc).toBeDefined();
    expect(schema.nodes.paragraph).toBeDefined();
    expect(schema.nodes.codeBlock).toBeDefined();
    expect(schema.nodes.image).toBeDefined();
    expect(schema.marks.bold).toBeDefined();
    expect(schema.marks.code).toBeDefined();
    expect(schema.marks.link).toBeDefined();

    let state = createState(documentWith(paragraph("1+2=")));
    const original = state.doc.toJSON();
    expect(pluginState(state).enabled).toBe(false);
    expect(hintResults(state)).toEqual([]);
    state = setEnabled(state, true);
    expect(pluginState(state).enabled).toBe(true);
    expect(hintResults(state)).toEqual(["3"]);
    expect(state.doc.toJSON()).toEqual(original);
  });

  test("evaluates split-mark text and hard-break lines through the real parser", () => {
    expect(evaluateSimpleArithmetic("1+2")).toBe("3");
    const doc = schema.nodeFromJSON(documentWith({
      type: "paragraph",
      content: [
        { type: "text", text: "1", marks: [{ type: "bold" }] },
        { type: "text", text: "+2=" },
        { type: "hardBreak" },
        { type: "text", text: "3*4＝" },
      ],
    }));
    let hardBreakPosition = -1;
    doc.descendants((node, position) => {
      if (node.type.name === "hardBreak") hardBreakPosition = position;
    });
    const state = setEnabled(createState(doc.toJSON()), true);

    expect(hintResults(state)).toEqual(["3", "12"]);
    expect(pluginState(state).decorations.find()[0]?.from).toBe(hardBreakPosition);
    expect(state.doc.textBetween(0, state.doc.content.size, "\n", "\n")).toBe("1+2=\n3*4＝");
    expect(state.doc.child(0).childCount).toBe(4);
  });

  test("skips code, links, atoms, variables, prose, and unterminated lines", () => {
    const state = setEnabled(createState(documentWith(
      paragraph("x+2="),
      paragraph("subtotal 1+2="),
      paragraph("1+2"),
      {
        type: "paragraph",
        content: [{ type: "text", text: "1+2=", marks: [{ type: "code" }] }],
      },
      {
        type: "paragraph",
        content: [{ type: "text", text: "1+2=", marks: [{ type: "edgeeverTestCode" }] }],
      },
      {
        type: "paragraph",
        content: [{
          type: "text",
          text: "1+2=",
          marks: [{ type: "link", attrs: { href: "https://example.invalid" } }],
        }],
      },
      {
        type: "paragraph",
        content: [
          { type: "text", text: "1+2=" },
          { type: "image", attrs: { src: "/fixture.svg", alt: "" } },
        ],
      },
      { type: "codeBlock", content: [{ type: "text", text: "1+2=" }] },
    )), true);

    expect(hintResults(state)).toEqual([]);
  });

  test("keeps disabled state empty and recomputes only after relevant changes", () => {
    let state = createState(documentWith(paragraph("1+2=")));
    const disabled = pluginState(state);
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 2)));
    expect(pluginState(state)).toBe(disabled);
    expect(hintResults(state)).toEqual([]);

    state = setEnabled(state, true);
    expect(hintResults(state)).toEqual(["3"]);
    const enabled = pluginState(state);
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 3)));
    expect(pluginState(state)).toBe(enabled);

    state = state.apply(state.tr.replaceWith(0, state.doc.content.size, schema.nodeFromJSON(
      documentWith(paragraph("4*5=")),
    )));
    expect(hintResults(state)).toEqual(["20"]);
    state = setEnabled(state, false);
    expect(hintResults(state)).toEqual([]);
    state = state.apply(state.tr.replaceWith(0, state.doc.content.size, schema.nodeFromJSON(
      documentWith(paragraph("6+7=")),
    )));
    expect(hintResults(state)).toEqual([]);
    state = setEnabled(state, true);
    expect(hintResults(state)).toEqual(["13"]);
  });

  test("limits expression length and the number of displayed hints", () => {
    const tooLong = `${"1+".repeat(160)}1=`;
    const doc = documentWith(paragraph(tooLong), ...Array.from({ length: 51 }, () => paragraph("1+1=")));
    const state = setEnabled(createState(doc), true);
    expect(hintResults(state)).toHaveLength(50);
    expect(hintResults(state)).toEqual(Array.from({ length: 50 }, () => "2"));
  });

  test("keeps decorations outside the document and undo history", () => {
    let state = createState(documentWith(paragraph("1+2=")), false, true);
    const original = state.doc.toJSON();
    state = setEnabled(state, true);
    expect(state.doc.toJSON()).toEqual(original);
    expect(hintResults(state)).toEqual(["3"]);

    state = state.apply(state.tr.insertText("0", 4));
    expect(state.doc.textBetween(0, state.doc.content.size)).toBe("1+20=");
    expect(hintResults(state)).toEqual(["21"]);

    let undone = false;
    expect(undo(state, (transaction) => {
      state = state.apply(transaction);
      undone = true;
    })).toBe(true);
    expect(undone).toBe(true);
    expect(state.doc.toJSON()).toEqual(original);
    expect(hintResults(state)).toEqual(["3"]);
  });

  test("supports an enabled initial option and updates the localized result label without changing the document", () => {
    let state = createState(documentWith(paragraph("3+4=")), true);
    const original = state.doc.toJSON();
    expect(pluginState(state).enabled).toBe(true);
    expect(pluginState(state).resultLabel).toBe("计算结果");
    state = state.apply(state.tr.setMeta(ARITHMETIC_HINTS_PLUGIN_KEY, { resultLabel: "Calculation result" }));
    expect(pluginState(state).resultLabel).toBe("Calculation result");
    expect(hintResults(state)).toEqual(["7"]);
    expect(state.doc.toJSON()).toEqual(original);
  });
});
