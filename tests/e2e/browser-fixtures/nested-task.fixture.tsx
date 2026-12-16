import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { Editor, type JSONContent } from "@tiptap/core";
import { EditorContent, useEditorState } from "@tiptap/react";
import { I18nextProvider } from "react-i18next";
import { EditorBlockDragHandle } from "../../../apps/web/src/components/editor/EditorBlockDragHandle";
import { ResizableImage } from "../../../apps/web/src/components/editor/ResizableImage";
import { CollapsibleTaskItem } from "../../../apps/web/src/components/editor/CollapsibleTaskItem";
import { EditorToolbar } from "../../../apps/web/src/components/EditorToolbar";
import { TooltipProvider } from "../../../apps/web/src/components/ui/tooltip";
import { EdgeEverCodeBlock } from "../../../apps/web/src/lib/code-block";
import { ThemeProvider } from "../../../apps/web/src/components/ThemeProvider";
import i18n from "../../../apps/web/src/i18n";
import { createEdgeEverDocumentExtensions } from "../../../packages/shared/src/document-extensions";

export type NestedTaskSnapshot = {
  json: JSONContent;
  selection: Record<string, unknown>;
  text: string;
};

export type NestedTaskFixture = {
  editor: Editor;
  snapshot: () => NestedTaskSnapshot;
  selectText: (text: string, start?: number, end?: number) => NestedTaskSnapshot;
  renderToolbar: () => void;
};

declare global {
  interface Window { nestedTaskFixture: NestedTaskFixture }
}

const paragraph = (text: string): JSONContent => ({ type: "paragraph", content: [{ type: "text", text }] });
const task = (text: string, children: JSONContent[] = []): JSONContent => ({
  type: "taskItem", attrs: { checked: false, rejected: false, collapsed: false },
  content: [paragraph(text), ...children],
});
const taskList = (children: JSONContent[], numbered = false): JSONContent => ({
  type: "taskList", attrs: { numbered }, content: children,
});

const content: JSONContent = {
  type: "doc",
  content: [
    paragraph("Paragraph start is clickable"),
    { type: "codeBlock", attrs: { language: "text", meta: null }, content: [{ type: "text", text: "const front = true;\nconsole.log(front);" }] },
    { type: "bulletList", content: [{ type: "listItem", content: [paragraph("Bullet parent")] }] },
    { type: "orderedList", content: [{ type: "listItem", content: [paragraph("Ordered parent")] }] },
    taskList([
      task("Numbered parent", [taskList([
        task("Numbered child", [taskList([task("Numbered grandchild")], true)]),
      ], true)]),
      task("Task with code", [{ type: "codeBlock", attrs: { language: "text", meta: null }, content: [{ type: "text", text: "nested code" }] }]),
    ], true),
  ],
};

let editor: Editor;
const app = createRoot(document.querySelector("#app")!);

const MountedFixture = () => {
  // EditorPane refreshes its toolbar on transactions, including attribute-only
  // list-style changes that leave the selection at the same document position.
  useEditorState({ editor, selector: ({ transactionNumber }) => transactionNumber });
  return (
    <I18nextProvider i18n={i18n}>
      <ThemeProvider>
        <TooltipProvider>
          <div id="toolbar"><EditorToolbar editor={editor} readOnly={false} /></div>
          <article className="edgeever-editor">
            <EditorBlockDragHandle editor={editor} />
            <EditorContent editor={editor} />
          </article>
        </TooltipProvider>
      </ThemeProvider>
    </I18nextProvider>
  );
};

const renderToolbar = () => flushSync(() => app.render(<MountedFixture />));

const snapshot = (): NestedTaskSnapshot => ({
  json: editor.getJSON(),
  selection: editor.state.selection.toJSON(),
  text: editor.getText({ blockSeparator: "\n" }),
});

const selectText = (value: string, start = value.length, end = start): NestedTaskSnapshot => {
  let textPosition: number | undefined;
  editor.state.doc.descendants((node, position) => {
    if (textPosition === undefined && node.isTextblock && node.textContent === value) textPosition = position + 1;
  });
  if (textPosition === undefined) throw new Error(`Could not find fixture text: ${value}`);
  editor.commands.setTextSelection({ from: textPosition + start, to: textPosition + end });
  editor.view.focus();
  return snapshot();
};

editor = new Editor({
  extensions: createEdgeEverDocumentExtensions({
    mathematics: [], codeBlock: EdgeEverCodeBlock,
    image: ResizableImage.configure({ allowBase64: false, inline: false }),
    taskItem: CollapsibleTaskItem.configure({ nested: true }),
  }),
  content,
});

void i18n.changeLanguage("en-US");
flushSync(() => app.render(<MountedFixture />));
window.nestedTaskFixture = { editor, snapshot, selectText, renderToolbar };
document.documentElement.dataset.fixtureReady = "true";
