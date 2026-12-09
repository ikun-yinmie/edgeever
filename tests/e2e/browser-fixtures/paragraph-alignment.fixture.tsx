import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { Editor, type JSONContent } from "@tiptap/core";
import { createEdgeEverDocumentExtensions } from "../../../packages/shared/src/document-extensions";
import { EdgeEverTextBackgroundColor, EdgeEverTextColor, EdgeEverTextFontSize } from "../../../packages/shared/src/text-style";
import { docToMarkdown, markdownToDoc, type TiptapDoc } from "../../../packages/shared/src/content";
import { EditorParagraphFormatMenu } from "../../../apps/web/src/components/EditorParagraphFormatMenu";
import i18n from "../../../apps/web/src/i18n";

export type FixtureDocument = JSONContent & { type: "doc"; content: JSONContent[] };
export type FixtureSnapshot = {
  json: FixtureDocument;
  text: string;
  selection: { from: number; to: number; empty: boolean };
  storedMarks: JSONContent["marks"] | null;
};
export type FixtureOptions = {
  content?: FixtureDocument | string;
  readOnly?: boolean;
  editable?: boolean;
  dark?: boolean;
};
export type ParagraphFixture = {
  mount: (options?: FixtureOptions) => Promise<FixtureSnapshot>;
  snapshot: () => FixtureSnapshot;
  selectBlocks: (first: number, last?: number, fromOffset?: number, toOffset?: number) => FixtureSnapshot;
  setMode: (options: { readOnly?: boolean; editable?: boolean }) => void;
  roundTrip: (format: "markdown" | "html") => Promise<{ source: string; snapshot: FixtureSnapshot }>;
  clicks: Array<{ name: string; trusted: boolean }>;
};

declare global {
  interface Window { paragraphFixture: ParagraphFixture }
}

const text = (value: string, marks?: JSONContent["marks"]): JSONContent => ({
  type: "text", text: value, ...(marks ? { marks } : {}),
});
const paragraph = (value: string): JSONContent => ({ type: "paragraph", content: [text(value)] });

// The first label has mixed inline formatting. Alignment must wrap the entire
// label once, not apply a separate fixed-width box to each bold/color fragment.
const richDocument = (): FixtureDocument => ({
  type: "doc",
  content: [
    { type: "heading", attrs: { level: 2 }, content: [text("费用报销")] },
    {
      type: "paragraph", attrs: { lineHeight: "1.75", lineSpacing: 3 },
      content: [
        text("发票", [{ type: "bold" }, { type: "textStyle", attrs: { color: "#b91c1c" } }]),
        text("总额", [{ type: "bold" }]),
        text(": 565.54"),
      ],
    },
    { type: "paragraph", content: [text("补助", [{ type: "textStyle", attrs: { color: "#0369a1" } }]), text("：")] },
    paragraph("税: 0.00: 保留第二个冒号"),
    paragraph("正文没有分隔符，保持原文。"),
    {
      type: "codeBlock", attrs: { language: "text", meta: null },
      content: [text("发票总额: 999\n补助: 100")],
    },
    { type: "image", attrs: { src: "/fixture-image.svg", alt: "Alignment media sentinel", title: "保留媒体" } },
    paragraph("末尾备注保持不变"),
  ],
});

const root = createRoot(document.querySelector("#toolbar")!);
let editor: Editor;
let readOnly = false;
let dark = false;
const clicks: ParagraphFixture["clicks"] = [];

const renderMenu = () => flushSync(() => root.render(
  <EditorParagraphFormatMenu editor={editor} readOnly={readOnly} />,
));

const snapshot = (): FixtureSnapshot => ({
  json: editor.getJSON() as FixtureDocument,
  text: editor.getText({ blockSeparator: "\n" }),
  selection: { from: editor.state.selection.from, to: editor.state.selection.to, empty: editor.state.selection.empty },
  storedMarks: editor.state.storedMarks?.map((mark) => mark.toJSON()) ?? null,
});

const mount = async (options: FixtureOptions = {}): Promise<FixtureSnapshot> => {
  await i18n.changeLanguage("zh-CN");
  flushSync(() => root.render(null));
  editor?.destroy();
  document.querySelector("#editor")!.replaceChildren();
  readOnly = options.readOnly ?? false;
  dark = options.dark ?? false;
  document.documentElement.classList.toggle("dark", dark);
  clicks.length = 0;
  await new Promise<void>((resolve) => {
    editor = new Editor({
      element: document.querySelector("#editor") as HTMLElement,
      extensions: [
        ...createEdgeEverDocumentExtensions({ mathematics: [] }),
        // These are the same production color/font attribute extensions appended
        // by EditorPane. Omitting Color would silently drop the seeded color.
        EdgeEverTextColor, EdgeEverTextBackgroundColor, EdgeEverTextFontSize,
      ],
      content: options.content ?? richDocument(),
      editable: options.editable ?? !readOnly,
      onCreate: () => resolve(),
    });
  });
  renderMenu();
  document.documentElement.dataset.fixtureReady = "true";
  return snapshot();
};

window.paragraphFixture = {
  mount, snapshot, clicks,
  // Only set up a real ProseMirror TextSelection. All formatting under test is
  // activated by trusted Playwright input against the production menu, never by
  // invoking a proposed alignment command or a fixture implementation of it.
  selectBlocks(first, last = first, fromOffset = 0, toOffset) {
    const blocks: Array<{ position: number; node: typeof editor.state.doc }> = [];
    editor.state.doc.forEach((node, position) => blocks.push({ node, position }));
    const fromBlock = blocks[first];
    const toBlock = blocks[last];
    if (!fromBlock?.node.isTextblock || !toBlock?.node.isTextblock) throw new Error("Select textblock indexes only");
    const from = fromBlock.position + 1 + fromOffset;
    const to = toBlock.position + 1 + (toOffset ?? toBlock.node.content.size);
    editor.commands.setTextSelection({ from, to });
    editor.view.focus();
    return snapshot();
  },
  setMode(options) {
    if (options.readOnly !== undefined) readOnly = options.readOnly;
    if (options.editable !== undefined) editor.setEditable(options.editable);
    renderMenu();
  },
  async roundTrip(format) {
    const source = format === "markdown"
      ? docToMarkdown(editor.getJSON() as TiptapDoc)
      : editor.getHTML();
    const content = format === "markdown" ? markdownToDoc(source) as FixtureDocument : source;
    const state = await mount({ content, readOnly, editable: editor.isEditable, dark });
    return { source, snapshot: state };
  },
};

document.addEventListener("click", (event) => {
  const control = (event.target as Element).closest('button, [role="menuitem"], [role="menuitemradio"]');
  if (control) clicks.push({ name: control.textContent?.trim() || control.getAttribute("aria-label") || "", trusted: event.isTrusted });
});

void mount();
