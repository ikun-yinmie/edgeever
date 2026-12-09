import { afterEach, describe, expect, test } from "bun:test";
import { getSchema } from "@tiptap/core";
import {
  createDefaultDiagramDocument,
  createEdgeEverDocumentExtensions,
  docToMarkdown,
  diagramFallbackMarkdown,
  FILE_ATTACHMENT_NODE_TYPE,
  markdownToDoc,
  PDF_ATTACHMENT_NODE_TYPE,
  serializeDiagramDocument,
} from "@edgeever/shared";
import { buildPublicShareExportContent } from "./public-share-export.ts";
import { serializeNoteDocumentForPrint } from "./note-print.ts";

// Exercise the real ProseMirror DOMSerializer, without mounting React or
// replacing the production serialization module with a suite-global mock.
const escapeText = (value) => String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
class TestFragment {
  nodeType = 11;
  childNodes = [];
  appendChild(child) {
    if (child.nodeType === 11) this.childNodes.push(...child.childNodes);
    else this.childNodes.push(child);
    return child;
  }
  get innerHTML() { return this.childNodes.map((child) => child.outerHTML).join(""); }
}
class TestElement extends TestFragment {
  nodeType = 1;
  attributes = new Map();
  constructor(tagName) { super(); this.tagName = tagName; }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  setAttributeNS(_namespace, name, value) { this.setAttribute(name, value); }
  get outerHTML() {
    const attrs = [...this.attributes].map(([name, value]) => ` ${name}="${escapeText(value).replaceAll('"', "&quot;")}"`).join("");
    const open = `<${this.tagName}${attrs}>`;
    return ["img", "br", "hr", "input"].includes(this.tagName) ? open : `${open}${this.innerHTML}</${this.tagName}>`;
  }
}
const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
afterEach(() => {
  if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
  else delete globalThis.window;
});
const readyEditor = () => {
  globalThis.window = {
    document: {
      createElement: (tag) => new TestElement(tag),
      createElementNS: (_namespace, tag) => new TestElement(tag),
      createDocumentFragment: () => new TestFragment(),
      createTextNode: (text) => ({ nodeType: 3, outerHTML: escapeText(text) }),
    },
    location: { href: "https://notes.example/share/source-token", origin: "https://notes.example" },
  };
  return {
    isDestroyed: false,
    schema: getSchema(createEdgeEverDocumentExtensions({ mathematics: [] })),
    getJSON: () => { throw new Error("Export must use the resolved public document, not stale editor state"); },
  };
};
const shareOf = (contentJson, contentMarkdown = "private raw Markdown must not be exported") => ({
  title: "Public note",
  contentJson,
  contentMarkdown,
  tags: [],
  updatedAt: "2026-01-01T00:00:00.000Z",
  memoShareTokens: { memo_target: "target-token" },
});

describe("public share export content", () => {
  test.each([
    [PDF_ATTACHMENT_NODE_TYPE, "Visible PDF.pdf", "res_pdf"],
    [FILE_ATTACHMENT_NODE_TYPE, "Visible archive.zip", "res_archive"],
  ])("renders the actual %s node as a visible public attachment link", (type, label, resourceId) => {
    const share = shareOf({ type: "doc", content: [{ type: "paragraph", content: [
      { type, attrs: { url: `/api/v1/resources/${resourceId}/blob`, label } },
    ] }] });
    const before = structuredClone(share);
    const result = buildPublicShareExportContent(share, "source-token", readyEditor());
    const href = `https://notes.example/api/public/shares/source-token/resources/${resourceId}/blob`;
    expect(result.bodyHtml).toMatch(new RegExp(`<a\\b[^>]*>${label.replaceAll(".", "\\.")}</a>`));
    expect(result.bodyHtml).toContain(`href="${href}"`);
    expect(result.bodyHtml).not.toContain("/api/v1/resources/");
    expect(result.markdown).toBe(`[${label}](${href})`);
    expect(share).toEqual(before);
  });

  test.each([PDF_ATTACHMENT_NODE_TYPE, FILE_ATTACHMENT_NODE_TYPE])("escapes %s labels at the real DOMSerializer boundary without changing Markdown", (type) => {
    const label = 'Visible <img src=x onerror="alert(1)"> & "quoted" attachment';
    const url = "https://files.example/download?part=1&name=attachment";
    const share = shareOf({ type: "doc", content: [{ type: "paragraph", content: [
      { type, attrs: { url, label }, marks: [{ type: "bold" }] },
    ] }] });
    const result = buildPublicShareExportContent(share, "source-token", readyEditor());
    expect(result.bodyHtml).toContain('Visible &lt;img src=x onerror="alert(1)"&gt; &amp; "quoted" attachment');
    expect(result.bodyHtml).toContain('href="https://files.example/download?part=1&amp;name=attachment"');
    expect(result.bodyHtml).toContain("<strong>");
    expect(result.bodyHtml).not.toContain("<img");
    expect(result.markdown).toBe(docToMarkdown(share.contentJson));
  });

  test.each([PDF_ATTACHMENT_NODE_TYPE, FILE_ATTACHMENT_NODE_TYPE])("leaves %s labels visible without making unsafe or invalid URLs clickable", (type) => {
    for (const url of [
      "javascript:alert(1)", "JaVaScRiPt:alert(1)", "java\nscript:alert(1)", "\u0000javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>", "vbscript:msgbox(1)", "file:///private/attachment.zip",
      "edgeever-staged://private/attachment.zip", "http://[invalid", "", "   ", null,
    ]) {
      const label = "Visible unsafe attachment";
      const result = buildPublicShareExportContent(shareOf({ type: "doc", content: [{ type: "paragraph", content: [
        { type, attrs: { url, label }, marks: [{ type: "link", attrs: { href: "javascript:alert(2)" } }] },
      ] }] }), "source-token", readyEditor());
      expect(result.bodyHtml).toBe(`<p>${label}</p>`);
    }
  });

  test.each([
    ["https://old.example/api/v1/resources/res_legacy/blob?download=1", "https://notes.example/api/public/shares/source-token/resources/res_legacy/blob"],
    ["edgeever-resource://account/res_desktop", "https://notes.example/api/public/shares/source-token/resources/res_desktop/blob"],
    ["/api/public/shares/source-token/resources/res_public/blob", "https://notes.example/api/public/shares/source-token/resources/res_public/blob"],
    ["https://files.example/attachment.zip", "https://files.example/attachment.zip"],
    ["http://files.example/attachment.zip", "http://files.example/attachment.zip"],
  ])("keeps portable attachment URLs for %s", (url, href) => {
    for (const type of [PDF_ATTACHMENT_NODE_TYPE, FILE_ATTACHMENT_NODE_TYPE]) {
      const result = buildPublicShareExportContent(shareOf({ type: "doc", content: [{ type: "paragraph", content: [
        { type, attrs: { url, label: "Visible attachment" } },
      ] }] }), "source-token", readyEditor());
      expect(result.bodyHtml).toContain(`href="${href}"`);
      expect(result.bodyHtml).toMatch(/<a\b[^>]*>Visible attachment<\/a>/);
      expect(result.markdown).toBe(`[Visible attachment](${href})`);
    }
  });

  test.each([
    [PDF_ATTACHMENT_NODE_TYPE, { label: "", filename: "Named & safe.pdf" }, "Named &amp; safe.pdf"],
    [FILE_ATTACHMENT_NODE_TYPE, { label: " ", filename: "Named & safe.zip" }, "Named &amp; safe.zip"],
    [PDF_ATTACHMENT_NODE_TYPE, { label: "", filename: "" }, "PDF"],
    [FILE_ATTACHMENT_NODE_TYPE, { label: null, filename: null }, "Attachment"],
  ])("keeps %s visible when its label is empty (%j)", (type, attrs, text) => {
    const result = buildPublicShareExportContent(shareOf({ type: "doc", content: [{ type: "paragraph", content: [
      { type, attrs: { ...attrs, url: "" } },
    ] }] }), "source-token", readyEditor());
    expect(result.bodyHtml).toBe(`<p>${text}</p>`);
  });

  test("projects nested attachments without changing generic serialization or surrounding content", () => {
    const document = { type: "doc", content: [{ type: "bulletList", content: [{ type: "listItem", content: [
      { type: "paragraph", content: [
        { type: "text", text: "Before ", marks: [{ type: "italic" }] },
        { type: PDF_ATTACHMENT_NODE_TYPE, attrs: { label: "Nested PDF", url: "https://files.example/nested.pdf" } },
        { type: "text", text: " after", marks: [{ type: "bold" }] },
        { type: "hardBreak" },
        { type: FILE_ATTACHMENT_NODE_TYPE, attrs: { label: "Nested file", url: "https://files.example/nested.zip" } },
      ] },
    ] }] }] };
    const editor = readyEditor();
    const generic = serializeNoteDocumentForPrint(editor, document);
    const result = buildPublicShareExportContent(shareOf(document), "source-token", editor);
    expect(result.bodyHtml).toStartWith("<ul><li><p><em>Before </em>");
    expect(result.bodyHtml).toContain('<a target="_blank" rel="noopener noreferrer nofollow" href="https://files.example/nested.pdf">Nested PDF</a>');
    expect(result.bodyHtml).toContain("<strong> after</strong><br>");
    expect(result.bodyHtml).toMatch(/>Nested file<\/a><\/p><\/li><\/ul>$/);
    expect(result.markdown).toBe(docToMarkdown(document));
    expect(serializeNoteDocumentForPrint(editor, document)).toBe(generic);
    expect(generic).toContain('class="edgeever-pdf-attachment"></span>');
    expect(generic).toContain('class="edgeever-file-attachment"></span>');
  });

  test("serializes the audience document and keeps resources and note links public in HTML and Markdown", () => {
    const share = shareOf({
      type: "doc",
      content: [
        { type: "image", attrs: { src: "/api/v1/resources/res_image/blob", alt: "Shared image" } },
        { type: "paragraph", content: [
          { type: "text", text: "Visible & safe " },
          { type: "text", text: "Shared note", marks: [{ type: "link", attrs: { href: "#memo=memo_target" } }] },
          { type: "text", text: " Attachment", marks: [{ type: "link", attrs: { href: "/api/v1/resources/res_file/blob" } }] },
        ] },
      ],
    });
    const before = structuredClone(share);
    const result = buildPublicShareExportContent(share, "source-token", readyEditor());
    expect(result.bodyHtml).toContain("Visible &amp; safe");
    expect(result.markdown).toContain("Visible &amp; safe");
    for (const content of [result.bodyHtml, result.markdown]) {
      expect(content).toContain("/api/public/shares/source-token/resources/res_image/blob");
      expect(content).toContain("/api/public/shares/source-token/resources/res_file/blob");
      expect(content).toContain("/share/source-token/linked/memo_target");
      expect(content).not.toContain("/api/v1/resources/");
      expect(content).not.toContain("private raw Markdown");
    }
    expect(share).toEqual(before);
  });

  test("makes public export URLs absolute and rewrites legacy absolute or desktop resource URLs", () => {
    const share = shareOf({ type: "doc", content: [
      { type: "image", attrs: { src: "https://notes.example/api/v1/resources/res_absolute/blob?download=1", alt: "Absolute" } },
      { type: "image", attrs: { src: "edgeever-resource://account/res_desktop", alt: "Desktop" } },
      { type: "paragraph", content: [
        { type: "text", text: "Linked", marks: [{ type: "link", attrs: { href: "#memo=memo_target" } }] },
        { type: "text", text: "External", marks: [{ type: "link", attrs: { href: "https://example.org/docs" } }] },
      ] },
    ] });
    const result = buildPublicShareExportContent(share, "source-token", readyEditor());
    for (const content of [result.bodyHtml, result.markdown]) {
      expect(content).toContain("https://notes.example/api/public/shares/source-token/resources/res_absolute/blob");
      expect(content).toContain("https://notes.example/api/public/shares/source-token/resources/res_desktop/blob");
      expect(content).toContain("https://notes.example/share/source-token/linked/memo_target");
      expect(content).toContain("https://example.org/docs");
      expect(content).not.toContain("/api/v1/resources/");
      expect(content).not.toContain("edgeever-resource://");
    }
  });

  test("keeps the server-filtered code-block placeholder instead of downloading the original Markdown", () => {
    const share = shareOf({ type: "doc", content: [
      { type: "codeBlock", attrs: { language: "html" }, content: [{ type: "text", text: "This block was not shared by the author" }] },
    ] }, "```html\n<p>PRIVATE ORIGINAL BLOCK</p>\n```");
    const result = buildPublicShareExportContent(share, "source-token", readyEditor());
    for (const content of [result.bodyHtml, result.markdown]) {
      expect(content).toContain("This block was not shared by the author");
      expect(content).not.toContain("PRIVATE ORIGINAL BLOCK");
    }
  });

  test("does not fall back to raw Markdown before the rich-text editor is ready", () => {
    const share = shareOf({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Public" }] }] });
    expect(() => buildPublicShareExportContent(share, "source-token", null)).toThrow("not ready");
    const editor = readyEditor();
    editor.isDestroyed = true;
    expect(() => buildPublicShareExportContent(share, "source-token", editor)).toThrow("not ready");
  });

  test.each(["mind-map", "flowchart", "architecture"])("exports a %s diagram as SVG and portable Mermaid without an editor", (kind) => {
    const diagram = createDefaultDiagramDocument(kind);
    const share = shareOf(markdownToDoc(diagramFallbackMarkdown(diagram)), serializeDiagramDocument(diagram));
    const result = buildPublicShareExportContent(share, "source-token", null);
    expect(result.bodyHtml).toContain("<svg");
    expect(result.bodyHtml).toContain("</svg>");
    expect(result.bodyHtml).toContain(diagram.nodes[0].label);
    expect(result.markdown).toContain("```mermaid");
    expect(result.markdown).toContain(diagram.nodes[0].label);
    expect(result.bodyHtml).not.toContain("edgeever-diagram-v1");
    expect(result.markdown).not.toContain("edgeever-diagram-v1");
  });
});
