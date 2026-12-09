// @ts-expect-error Bun provides this runtime test module; it is not part of the web app type set.
import { describe, expect, test } from "bun:test";
import { Mark, getSchema, type JSONContent } from "@tiptap/core";
import Image from "@tiptap/extension-image";
import StarterKit from "@tiptap/starter-kit";
import { EditorState, TextSelection, type Plugin } from "@tiptap/pm/state";
import { history, undo } from "@tiptap/pm/history";
import { evaluateSimpleArithmetic } from "../../lib/simple-arithmetic.ts";
import { enUS } from "../../i18n/resources/en-US";
import { zhCN } from "../../i18n/resources/zh-CN";
import { ja } from "../../i18n/resources/ja";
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
  test("explains prefixes and the one-trigger-per-line policy in every web locale", () => {
    expect(zhCN.arithmeticHints.description).toContain("前缀");
    expect(zhCN.arithmeticHints.description).toContain("每行仅一个");
    expect(enUS.arithmeticHints.description).toContain("prefix");
    expect(enUS.arithmeticHints.description).toContain("one = per line");
    expect(ja.arithmeticHints.description).toContain("接頭");
    expect(ja.arithmeticHints.description).toContain("1 行につき = は 1 つ");
  });

  test("does not require colon or space separators in the prefix description", () => {
    expect(zhCN.arithmeticHints.description).not.toContain("用冒号或空格分隔");
    expect(enUS.arithmeticHints.description).not.toContain("(colon or space)");
    expect(ja.arithmeticHints.description).not.toContain("コロンか空白で区切る");
  });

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

  test("evaluates an arithmetic suffix after a colon label without changing the document", () => {
    const state = createState(documentWith(paragraph("合计：1+2=")), true);
    expect(hintResults(state)).toEqual(["3"]);
    expect(state.doc.toJSON()).toEqual(schema.nodeFromJSON(documentWith(paragraph("合计：1+2="))).toJSON());
    expect(pluginState(state).decorations.find()[0]?.from).toBe(8);
  });

  test("accepts a parenthesized prose annotation in a label prefix", () => {
    const text = "合计（含税）：1+2=";
    const state = createState(documentWith(paragraph(text)), true);
    expect(hintResults(state)).toEqual(["3"]);
    expect(state.doc.textContent).toBe(text);
    expect(pluginState(state).decorations.find()[0]?.from).toBe(text.length + 1);
  });

  for (const text of ["￥1+2=", "💰 1+2="]) {
    test(`evaluates arithmetic after a symbol prefix: ${text}`, () => {
      const state = createState(documentWith(paragraph(text)), true);
      expect(hintResults(state)).toEqual(["3"]);
      expect(state.doc.textContent).toBe(text);
      expect(pluginState(state).decorations.find()[0]?.from).toBe(text.length + 1);
    });
  }

  test("accepts arithmetic directly after a CJK prose prefix", () => {
    const text = "合计1+2=";
    const state = createState(documentWith(paragraph(text)), true);
    expect(hintResults(state)).toEqual(["3"]);
    expect(state.doc.textContent).toBe(text);
    expect(pluginState(state).decorations.find()[0]?.from).toBe(text.length + 1);
  });

  test("does not salvage invalid arithmetic or assignments after a label", () => {
    for (const text of ["合计：1/0+2=", "合计：foo(2+3)=", "x=合计：1+2=", "合计：x+1+2=", "合计：1+2=="]) {
      expect(hintResults(createState(documentWith(paragraph(text)), true)), text).toEqual([]);
    }
  });

  test("evaluates an arithmetic suffix separated from a prose label by whitespace", () => {
    for (const [text, result] of [["subtotal 1+2=", "3"], ["费用 (10+2)*3=", "36"]] as const) {
      expect(hintResults(createState(documentWith(paragraph(text)), true))).toEqual([result]);
    }
  });

  test("evaluates an arithmetic suffix after an unambiguous bullet", () => {
    for (const text of ["• 1+2=", "•1+2=", "● 1+2=", "▪ 1+2＝"]) {
      expect(hintResults(createState(documentWith(paragraph(text)), true)), text).toEqual(["3"]);
    }
  });

  test("never retries a shorter suffix inside an invalid calculation", () => {
    for (const text of [
      "subtotal 1/0 + 2=", "subtotal 1/(1/0)+2=", "1e3 +2+3=", "1 + x 2+3=",
      "x + 1+2=", "x 1+2=", "foo(2)=", "foo(2+3)=", "foo (2+3)=",
      "2^3 +1+2=", "2%3 +1+2=", "subtotal 2**3 +1+2=", "合计：2(3+4)=",
    ]) {
      expect(hintResults(createState(documentWith(paragraph(text)), true)), text).toEqual([]);
    }
  });

  test("rejects whitespace-separated named operands and function calls", () => {
    for (const text of ["price + 1+2=", "price - 1+2=", "cost foo (2+3)=", "foo （2+3）="]) {
      expect(hintResults(createState(documentWith(paragraph(text)), true)), text).toEqual([]);
    }
    expect(hintResults(createState(documentWith(paragraph("price: -1+2=")), true))).toEqual(["1"]);
  });

  test("rejects URL-like or arithmetic-bearing prefixes instead of treating them as labels", () => {
    for (const text of [
      "https://example.invalid/sum:1+2=", "//host:1+2=", "/calc?sum:1+2=",
      "www.example.invalid:1+2=", "mailto:1+2=", "data:1+2=", "javascript:1+2=", "file:1+2=",
      "id_12:1+2=", "2026-03-08:1+2=", "1/0:1+2=", "foo(2):1+2=", "2^3:1+2=",
      "foo(bar):1+2=", "foo1+2=", "item_1+2=", "foo^1+2=", "💰1/0+2=", "合计1/0+2=",
      "合计（含2税）：1+2=", "合计（含税：1+2=",
    ]) {
      expect(hintResults(createState(documentWith(paragraph(text)), true)), text).toEqual([]);
    }
  });

  test("does not mistake conventional numeric dates for arithmetic", () => {
    for (const text of ["2026-03-08=", "2026/3/8=", "08/03/2026=", "日期：2026-03-08="]) {
      expect(hintResults(createState(documentWith(paragraph(text)), true)), text).toEqual([]);
    }
    expect(hintResults(createState(documentWith(paragraph("12/3/2=")), true))).toEqual(["2"]);
    expect(hintResults(createState(documentWith(paragraph("1-2-3=")), true))).toEqual(["-4"]);
  });

  test("places a result immediately after the equals sign before trailing whitespace", () => {
    for (const text of ["1+2= \t", "  合计：1+2＝  "]) {
      const state = createState(documentWith(paragraph(text)), true);
      expect(hintResults(state)).toEqual(["3"]);
      expect(pluginState(state).decorations.find()[0]?.from).toBe(text.search(/[=＝]/) + 2);
      expect(state.doc.textContent).toBe(text);
    }
  });

  test("requires exactly one equals sign at the end of each hard-break line", () => {
    for (const text of ["合计：1+2=，费用：3+4=", "1+2=3+4=", "x=1+2=", "1+2＝=", "合计：1+2= text"]) {
      expect(hintResults(createState(documentWith(paragraph(text)), true)), text).toEqual([]);
    }
  });

  test("retains length and complexity limits for prefixed expressions", () => {
    const atLimit = "合计：1+2=".padStart(160, "合");
    expect(hintResults(createState(documentWith(paragraph(atLimit)), true))).toEqual(["3"]);
    expect(hintResults(createState(documentWith(paragraph(`合${atLimit}`)), true))).toEqual([]);
    const deep = `合计：${"(".repeat(31)}1+2${")".repeat(31)}=`;
    expect(hintResults(createState(documentWith(paragraph(deep)), true))).toEqual([]);
    const tooManyOperations = `• ${Array(33).fill("1").join("+")}=`;
    expect(hintResults(createState(documentWith(paragraph(tooManyOperations)), true))).toEqual([]);
    const many = documentWith(...Array.from({ length: 51 }, () => paragraph("合计：1+2=")));
    expect(hintResults(createState(many, true))).toEqual(Array.from({ length: 50 }, () => "3"));
  });

  test("skips unsafe prefixes but resets eligibility after hard breaks", () => {
    for (const marks of [[{ type: "code" }], [{ type: "link", attrs: { href: "https://example.invalid" } }]]) {
      const state = createState(documentWith({
        type: "paragraph",
        content: [
          { type: "text", text: "Total: ", marks },
          { type: "text", text: "1+2=" },
          { type: "hardBreak" },
          { type: "text", text: "费用 ", marks: [{ type: "bold" }] },
          { type: "text", text: "(10+2)*3=" },
        ],
      }), true);
      expect(hintResults(state)).toEqual(["36"]);
    }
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

  test("skips code, links, atoms, variables, and unterminated lines", () => {
    const state = setEnabled(createState(documentWith(
      paragraph("x+2="),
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
