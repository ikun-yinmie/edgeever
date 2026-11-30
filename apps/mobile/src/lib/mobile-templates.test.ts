import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { markdownToDoc, HANDWRITING_CANVAS_NODE_TYPE } from "@edgeever/shared";
import {
  createMobileCanvasNoteSeed,
  createMemoSeedHasContent,
  mobileTemplateToCreateSeed,
  toMobileSelectableTemplate,
} from "./mobile-templates";

describe("mobile-templates", () => {
  test("creates an independent page canvas with a paragraph for returning to text", () => {
    const seed = createMobileCanvasNoteSeed("画布笔记");
    expect(seed.title).toBe("画布笔记");
    expect(seed.tagsText).toBe("");
    expect(seed.contentJson.content).toEqual([
      { type: HANDWRITING_CANVAS_NODE_TYPE, attrs: expect.objectContaining({ layout: "page", strokesJson: "[]" }) },
      { type: "paragraph" },
    ]);
    expect(markdownToDoc(seed.contentMarkdown).content[0]).toMatchObject(seed.contentJson.content[0]);
    expect(createMobileCanvasNoteSeed("Canvas note").contentJson.content[0].attrs?.id)
      .not.toBe(seed.contentJson.content[0].attrs?.id);
  });

  test("wires the Android create-choice sheet to the explicit seed without changing blank creation", () => {
    const workspace = readFileSync(new URL("../screens/WorkspaceScreen.tsx", import.meta.url), "utf8");
    const picker = readFileSync(new URL("../components/MobileTemplatePicker.tsx", import.meta.url), "utf8");
    const editor = readFileSync(new URL("../screens/WorkspaceEditors.tsx", import.meta.url), "utf8");
    expect(picker).toContain('translate("画布笔记")');
    expect(picker).toContain("onCanvas();");
    expect(workspace).toContain('onCanvas={() => openCreateMemo(createMobileCanvasNoteSeed(translate("画布笔记")))}');
    expect(workspace).toContain("onBlank={() => openCreateMemo()}");
    expect(editor).toContain('("contentJson" in initialDraft ? initialDraft.contentJson : undefined) ?? markdownToDoc(markdown)');
  });
  test("maps a persisted template to a selectable row", () => {
    const selectableSaved = toMobileSelectableTemplate(
      {
        id: "tpl_1",
        name: "我的周报",
        description: "团队周报",
        title: "【周报】",
        contentJson: { type: "doc", content: [] },
        contentMarkdown: "## 本周",
        tags: ["work", "weekly"],
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    );
    expect(selectableSaved.title).toBe("【周报】");
    expect(mobileTemplateToCreateSeed(selectableSaved)).toEqual({
      title: "【周报】",
      contentMarkdown: "## 本周",
      tagsText: "work, weekly",
    });
  });

  test("detects whether a seed has user content", () => {
    expect(createMemoSeedHasContent({ title: "", contentMarkdown: "", tagsText: "" })).toBe(false);
    expect(createMemoSeedHasContent({ title: "a", contentMarkdown: "", tagsText: "" })).toBe(true);
    expect(createMemoSeedHasContent({ title: "", contentMarkdown: "x", tagsText: "" })).toBe(true);
    expect(createMemoSeedHasContent({ title: "", contentMarkdown: "", tagsText: "tag" })).toBe(true);
  });
});
