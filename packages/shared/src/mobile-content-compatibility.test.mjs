import { describe, expect, test } from "bun:test";
import {
  UNSUPPORTED_BLOCK_NODE_TYPE,
  UNSUPPORTED_INLINE_NODE_TYPE,
  UNSUPPORTED_MARK_TYPE,
  prepareNativeEditorContent,
  restoreNativeEditorContent,
} from "./mobile-content-compatibility.ts";
import { docToMarkdown, markdownToDoc } from "./content.ts";
import {
  HANDWRITING_CANVAS_NODE_TYPE,
  createHandwritingCanvasAttributes,
} from "./handwriting.ts";

const futureDocument = {
  type: "doc",
  content: [
    {
      type: "edgeeverThemeBlock",
      attrs: { kind: "warning", futureOption: true },
      content: [{
        type: "paragraph",
        content: [{ type: "text", text: "保留主题块正文" }],
      }],
    },
    {
      type: "paragraph",
      content: [
        {
          type: "text",
          text: "带格式文本",
          marks: [
            { type: "futureComment", attrs: { threadId: "thread-1" } },
            { type: "bold" },
          ],
        },
        {
          type: "futureMention",
          attrs: { userId: "user-1", label: "小明" },
        },
      ],
    },
  ],
};

describe("native editor unknown-content compatibility", () => {
  test("replaces unknown block, inline node, and mark with schema-safe placeholders", () => {
    const prepared = prepareNativeEditorContent(futureDocument, "zh-CN");

    expect(prepared.content[0]).toMatchObject({
      type: UNSUPPORTED_BLOCK_NODE_TYPE,
      attrs: {
        originalType: "edgeeverThemeBlock",
        displayLabel: "暂不支持的内容：edgeeverThemeBlock",
      },
    });
    expect(prepared.content[1]?.content?.[0]).toMatchObject({
      type: "text",
      marks: [
        { type: "bold" },
        { type: UNSUPPORTED_MARK_TYPE },
      ],
    });
    expect(prepared.content[1]?.content?.[1]).toMatchObject({
      type: UNSUPPORTED_INLINE_NODE_TYPE,
      attrs: { originalType: "futureMention" },
    });
  });

  test("restores the original JSON exactly before persistence", () => {
    expect(restoreNativeEditorContent(prepareNativeEditorContent(futureDocument)))
      .toEqual(futureDocument);
  });

  test("keeps image galleries native on Android and iOS", () => {
    const galleryDocument = {
      type: "doc",
      content: [{
        type: "edgeeverImageGallery",
        attrs: { layout: "auto" },
        content: [
          { type: "image", attrs: { src: "/one.png" } },
          { type: "image", attrs: { src: "/two.png" } },
        ],
      }],
    };

    expect(prepareNativeEditorContent(galleryDocument)).toEqual(galleryDocument);
    expect(restoreNativeEditorContent(prepareNativeEditorContent(galleryDocument)))
      .toEqual(galleryDocument);
  });

  test("keeps handwriting canvas IDs, pressure, and stroke JSON native through edit/save and Markdown", () => {
    const attrs = createHandwritingCanvasAttributes([{
      id: "pen-stroke",
      points: [
        { x: 10.25, y: 20.5, pressure: 0 },
        { x: 512, y: 256, pressure: 0.35 },
        { x: 1024, y: 512, pressure: 1 },
      ],
      color: "#16a06e",
      width: 4.5,
    }]);
    const canvas = { type: HANDWRITING_CANVAS_NODE_TYPE, attrs };
    const handwritingDocument = { type: "doc", content: [canvas] };
    const originalJson = JSON.stringify(handwritingDocument);
    for (const locale of ["zh-CN", "en-US", "ja"]) {
      const prepared = prepareNativeEditorContent(handwritingDocument, locale);
      expect(prepared).toEqual(handwritingDocument);
      expect(restoreNativeEditorContent(prepared)).toEqual(handwritingDocument);
      expect(markdownToDoc(docToMarkdown(prepared))).toEqual(handwritingDocument);
      // Clearing the native atom is persisted as an empty canvas, not restored
      // from a stale unsupported-content snapshot on save.
      const cleared = { type: "doc", content: [{ ...canvas, attrs: { ...attrs, strokesJson: "[]" } }] };
      expect(restoreNativeEditorContent(cleared)).toEqual(cleared);
    }
    const nested = { type: "doc", content: [{ type: "blockquote", content: [canvas] }] };
    expect(restoreNativeEditorContent(prepareNativeEditorContent(nested))).toEqual(nested);
    expect(JSON.stringify(handwritingDocument)).toBe(originalJson);
  });

  test("keeps Markdown generation alive by projecting unknown content to text", () => {
    const markdown = docToMarkdown(futureDocument);
    expect(markdown).toContain("保留主题块正文");
    expect(markdown).toContain("带格式文本");
    expect(markdown).toContain("Unsupported content: futureMention");
  });
});
