import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { enUS } from "../i18n/resources/en-US";
import { zhCN } from "../i18n/resources/zh-CN";
import { ja } from "../i18n/resources/ja";

const editorSource = readFileSync(new URL("./EditorPane.tsx", import.meta.url), "utf8");
const diagramSource = readFileSync(new URL("./DiagramEditorPane.tsx", import.meta.url), "utf8");

describe("arithmetic hints in the text-note editor", () => {
  test("wires an opt-in view-only extension and its note-scoped controller into the reused editor", () => {
    expect(editorSource).toContain('import { ArithmeticHints } from "./editor/ArithmeticHints"');
    expect(editorSource).toMatch(/extensions:\s*\[[\s\S]*?\bArithmeticHints,/);
    expect(editorSource).toContain("useEditorArithmeticHints({");
    expect(editorSource).toMatch(/useEditorArithmeticHints\(\{[\s\S]*?memoId: memo\?\.id \?\? null/);
    expect(editorSource).toMatch(/useEditorArithmeticHints\(\{[\s\S]*?hydratedMemoId: hydratedEditorMemoId/);
    expect(editorSource).toContain('resultLabel: t("arithmeticHints.resultLabel")');
    expect(editorSource).toContain("<ArithmeticHintsMenuItem");
    expect(diagramSource).not.toContain("ArithmeticHints");
  });

  test("explains that the per-note choice is local and only applies to rich text in every web locale", () => {
    for (const [locale, resources] of [["en-US", enUS], ["zh-CN", zhCN], ["ja", ja]]) {
      expect(resources.arithmeticHints?.label, locale).toBeTruthy();
      expect(resources.arithmeticHints?.description, locale).toBeTruthy();
    }
    expect(enUS.arithmeticHints.description).toMatch(/this device/);
    expect(enUS.arithmeticHints.description).toMatch(/rich text/i);
    expect(zhCN.arithmeticHints.description).toContain("本机");
    expect(zhCN.arithmeticHints.description).toContain("富文本");
  });
});
