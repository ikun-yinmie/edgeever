import { describe, expect, test } from "bun:test";
import { flattenExtensions, getSchema } from "@tiptap/core";
import { MarkdownManager } from "@tiptap/markdown";
import StarterKit from "@tiptap/starter-kit";
import { TableKit } from "@tiptap/extension-table";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { createEdgeEverDocumentExtensions } from "./document-extensions.ts";
import { docToMarkdown, markdownToDoc } from "./index.ts";
import { updateParagraphAlignment } from "./paragraph-format.ts";
import { updateLabelAlignment } from "./label-alignment.ts";
import { EdgeEverTextBackgroundColor, EdgeEverTextColor, EdgeEverTextFontSize } from "./text-style.ts";

const schema = getSchema([
  ...createEdgeEverDocumentExtensions({ mathematics: [] }),
  EdgeEverTextColor,
  EdgeEverTextBackgroundColor,
  EdgeEverTextFontSize,
]);
const roundTrip = (doc) => schema.nodeFromJSON(markdownToDoc(docToMarkdown(doc.toJSON())));
const marker = (alignment) => `[edgeever:align:v1:${alignment}]`;
const paragraph = (text, textAlign = null) => schema.node("paragraph", { textAlign }, schema.text(text));
const stock = flattenExtensions([StarterKit]);
const legacy = new MarkdownManager({
  extensions: createEdgeEverDocumentExtensions({ mathematics: [] }).map((extension) =>
    extension.name === "tableKit" ? TableKit : ["paragraph", "heading", "listItem"].includes(extension.name)
      ? stock.find((node) => node.name === extension.name)
      : extension,
  ),
});

describe("paragraph alignment through the public Markdown codec without a DOM", () => {
  test("persists every heading level with its own alignment", () => {
    const doc = schema.node("doc", null, Array.from({ length: 6 }, (_, index) =>
      schema.node("heading", { level: index + 1, textAlign: ["left", "center", "right"][index % 3] }, schema.text(`Heading ${index + 1}`)),
    ));
    expect(roundTrip(doc).toJSON()).toEqual(doc.toJSON());
  });

  test("persists each explicit paragraph alignment without changing text or neighboring paragraphs", () => {
    expect(typeof document).toBe("undefined");
    expect(typeof window).toBe("undefined");
    for (const textAlign of ["left", "center", "right"]) {
      const doc = schema.node("doc", null, [
        schema.node("paragraph", null, schema.text("Unchanged before")),
        schema.node("paragraph", { textAlign }, schema.text("Aligned paragraph")),
        schema.node("paragraph", null, schema.text("Unchanged after")),
      ]);
      expect(roundTrip(doc).toJSON()).toEqual(doc.toJSON());
    }
  });

  test("retains aligned empty paragraphs and empty headings without merging consecutive blocks", () => {
    const doc = schema.node("doc", null, [
      schema.node("paragraph", { textAlign: "left" }),
      schema.node("heading", { level: 3, textAlign: "right" }),
      schema.node("paragraph", { textAlign: "center" }),
      schema.node("paragraph", { textAlign: "right" }),
      paragraph("After empty blocks"),
    ]);
    expect(roundTrip(doc).toJSON()).toEqual(doc.toJSON());
  });

  test("keeps ordinary Markdown output identical to the stock Paragraph and Heading codecs", () => {
    for (const markdown of [
      "First **bold** paragraph with *italic* and `code`.\n\nSecond paragraph.",
      "# Title\n\n## Subtitle\n\nSetext title\n------------",
      "> Quoted **body**\n>\n> - nested bullet\n>   - deeper bullet",
      "3. numbered\n   - nested\n4. next",
      "- [x] <!-- edgeever:task-status manual --> complete\n  - [ ] pending",
      "| Header | Value |\n| :--- | ---: |\n| body | 42 |",
      "```js\nconst untouched = true;\n```\n\n    indented code",
      "![image](https://example.test/image.png)\n\n[Link](https://example.test)",
    ]) {
      const expected = legacy.parse(markdown);
      expect(markdownToDoc(markdown)).toEqual(expected);
      expect(docToMarkdown(expected)).toBe(legacy.serialize(expected));
    }
  });

  test("recognizes only a complete legal annotation at the unescaped start of a textblock", () => {
    const literalCases = [
      ["[edgeever:align:v1:justify] body", "[edgeever:align:v1:justify] body"],
      ["[edgeever:align:v2:center] body", "[edgeever:align:v2:center] body"],
      ["[edgeever:align:v1:CENTER] body", "[edgeever:align:v1:CENTER] body"],
      ["[edgeever:align:v1:center; color:red] body", "[edgeever:align:v1:center; color:red] body"],
      [`${marker("center")}suffix`, `${marker("center")}suffix`],
      [`${marker("center")}**bold**`, `${marker("center")}bold`],
      [`${marker("center")}\`code\``, `${marker("center")}code`],
      [`${marker("center")}\nbody`, `${marker("center")}\nbody`],
      ["[edgeever:align:v1:center body", "[edgeever:align:v1:center body"],
      [`before ${marker("center")} body`, `before ${marker("center")} body`],
      [`before\n${marker("center")} body`, `before\n${marker("center")} body`],
      [`\\${marker("center")} body`, `${marker("center")} body`],
      [`**${marker("center")} body**`, `${marker("center")} body`],
      [`\`${marker("center")}\` body`, `${marker("center")} body`],
    ];
    for (const [markdown, text] of literalCases) {
      const doc = schema.nodeFromJSON(markdownToDoc(markdown));
      expect(doc.firstChild.attrs.textAlign).toBeNull();
      expect(doc.textContent).toBe(text);
    }
    const doc = schema.nodeFromJSON(markdownToDoc(`${marker("center")} ${marker("right")} body`));
    expect(doc.firstChild.attrs.textAlign).toBe("center");
    expect(doc.textContent).toBe(`${marker("right")} body`);
    expect(roundTrip(doc).toJSON()).toEqual(doc.toJSON());
  });

  test("literal annotation text stays literal after serialization with or without block alignment", () => {
    for (const textAlign of [null, "left", "center", "right"]) {
      const doc = schema.node("doc", null, [schema.node("paragraph", { textAlign }, schema.text(`${marker("right")} literal body`))]);
      expect(roundTrip(doc).toJSON()).toEqual(doc.toJSON());
    }
    for (const textAlign of ["justify", "left; color:red", "CENTER", {}, 1]) {
      expect(docToMarkdown({ type: "doc", content: [{ type: "paragraph", attrs: { textAlign }, content: [{ type: "text", text: "Body" }] }] })).toBe("Body");
    }
  });

  test("does not interpret annotations inside fenced, indented or inline code", () => {
    for (const fence of ["```", "~~~"]) {
      const markdown = `${fence}txt\n${marker("center")} code\n\n${marker("right")} more code\n${fence}`;
      const doc = schema.nodeFromJSON(markdownToDoc(markdown));
      expect(doc.firstChild.type.name).toBe("codeBlock");
      expect(doc.firstChild.textContent).toBe(`${marker("center")} code\n\n${marker("right")} more code`);
      expect(roundTrip(doc).toJSON()).toEqual(doc.toJSON());
    }
    // The existing EdgeEver code codec omits indented code; do not reinterpret
    // those bytes as an aligned paragraph or silently change that baseline.
    const indented = `    ${marker("center")} code`;
    expect(markdownToDoc(indented)).toEqual(legacy.parse(indented));
    const inline = schema.nodeFromJSON(markdownToDoc(`\`${marker("center")} code\``));
    expect(inline.firstChild.attrs.textAlign).toBeNull();
    expect(roundTrip(inline).toJSON()).toEqual(inline.toJSON());
  });

  test("retains alignment in tight nested lists and multiple blockquote paragraphs", () => {
    const doc = schema.node("doc", null, [
      schema.node("bulletList", null, [schema.node("listItem", null, [
        paragraph("Bullet", "center"),
        schema.node("orderedList", { start: 3 }, [schema.node("listItem", null, [paragraph("Nested number", "right")])]),
      ])]),
      schema.node("blockquote", null, [
        paragraph("Quoted first", "left"),
        paragraph("Quoted second", "right"),
        schema.node("heading", { level: 3, textAlign: "center" }, schema.text("Quoted heading")),
      ]),
    ]);
    expect(roundTrip(doc).toJSON()).toEqual(doc.toJSON());
  });

  test("retains alignment in task paragraphs alongside checked, rejected and status-source metadata", () => {
    const doc = schema.node("doc", null, [schema.node("taskList", null, [
      schema.node("taskItem", { checked: true, statusSource: "manual" }, [
        paragraph("Completed", "right"),
        schema.node("taskList", null, [schema.node("taskItem", { rejected: true, statusSource: "auto" }, [paragraph("Nested rejected", "center")])]),
      ]),
      schema.node("taskItem", { checked: false }, [paragraph("Pending", "left")]),
    ])]);
    expect(roundTrip(doc).toJSON()).toEqual(doc.toJSON());
  });

  test("retains formatted table paragraphs without changing GFM cells, column alignment or inline code", () => {
    const doc = schema.nodeFromJSON(markdownToDoc("| Header | Value |\n| :--- | ---: |\n| **body** | `a|b` |"));
    let state = EditorState.create({ doc });
    expect(updateParagraphAlignment(state, (tr) => { state = state.apply(tr); }, "center")).toBe(true);
    expect(roundTrip(state.doc).toJSON()).toEqual(state.doc.toJSON());
    expect(docToMarkdown(state.doc.toJSON())).toMatch(/\n\| :-+ \| -+: \|\n/);
  });

  test("retains separate aligned paragraphs inside loose list and task items", () => {
    const doc = schema.node("doc", null, [
      schema.node("bulletList", null, [schema.node("listItem", null, [
        paragraph("List title", "left"),
        paragraph("List body", "center"),
        schema.node("codeBlock", { language: "txt" }, schema.text(`${marker("right")} literal nested code`)),
        paragraph("List ending", "right"),
      ])]),
      schema.node("taskList", null, [schema.node("taskItem", { statusSource: "manual" }, [
        paragraph("Task title", "center"),
        paragraph("Task body", "right"),
        paragraph("Task ending", "left"),
      ])]),
    ]);
    expect(roundTrip(doc).toJSON()).toEqual(doc.toJSON());
  });

  test("honors existing StarterKit options without duplicate node registrations", () => {
    const extensions = createEdgeEverDocumentExtensions({
      mathematics: [],
      starterKit: {
        paragraph: { HTMLAttributes: { class: "custom-paragraph" } },
        heading: { levels: [2, 3], HTMLAttributes: { class: "custom-heading" } },
        listItem: { HTMLAttributes: { class: "custom-item" } },
      },
      table: { table: { resizable: true } },
    });
    const flattened = flattenExtensions(extensions);
    for (const name of ["paragraph", "heading", "listItem", "table"]) {
      expect(flattened.filter((node) => node.name === name)).toHaveLength(1);
    }
    expect(flattened.find((node) => node.name === "table").options.resizable).toBe(true);

    const configured = getSchema(extensions);
    expect(configured.nodes.paragraph.spec.toDOM(configured.node("paragraph"))[1].class).toBe("custom-paragraph");
    expect(configured.nodes.heading.spec.parseDOM.map((rule) => rule.tag)).toEqual(["h2", "h3"]);
    expect(configured.nodes.listItem.spec.toDOM(configured.node("listItem", null, configured.node("paragraph")))[1].class).toBe("custom-item");
    const disabled = flattenExtensions(createEdgeEverDocumentExtensions({
      mathematics: [],
      starterKit: { paragraph: false, heading: false, listItem: false },
      table: { tableHeader: false },
    }));
    for (const name of ["paragraph", "heading", "listItem", "tableHeader"]) expect(disabled.some((node) => node.name === name)).toBe(false);
  });

  test("the selected formatting commands retain bold, colors and labelAlignment through the public codec", () => {
    const marks = [schema.marks.bold.create(), schema.marks.textStyle.create({ color: "#123456", backgroundColor: "#e0ffee", fontSize: "18px" })];
    const doc = schema.node("doc", null, [
      paragraph("Unchanged before"),
      schema.node("heading", { level: 2 }, [schema.text("费用", marks), schema.text("总额: 42")]),
      schema.node("paragraph", null, [schema.text("补助: 5", marks), schema.node("hardBreak"), schema.text("差旅: 3")]),
      schema.node("codeBlock", { language: "js" }, schema.text(`${marker("right")} untouched code`)),
      paragraph("Unchanged after"),
    ]);
    const from = doc.child(0).nodeSize + 1;
    const to = doc.child(0).nodeSize + doc.child(1).nodeSize + doc.child(2).nodeSize - 1;
    let state = EditorState.create({ doc, selection: TextSelection.create(doc, from, to) });
    expect(updateLabelAlignment(state, (tr) => { state = state.apply(tr); })).toBe(true);
    expect(updateParagraphAlignment(state, (tr) => { state = state.apply(tr); }, "center")).toBe(true);
    const restored = roundTrip(state.doc);
    expect(restored.toJSON()).toEqual(state.doc.toJSON());
    expect(restored.child(0).toJSON()).toEqual(doc.child(0).toJSON());
    expect(restored.child(3).toJSON()).toEqual(doc.child(3).toJSON());
    expect(restored.child(4).toJSON()).toEqual(doc.child(4).toJSON());
  });
});
