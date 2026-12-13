import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { Editor, type JSONContent } from "@tiptap/core";
import { EditorContent, useEditorState } from "@tiptap/react";
import { I18nextProvider } from "react-i18next";
import { EditorToolbar } from "../../../apps/web/src/components/EditorToolbar";
import { EditorBlockDragHandle } from "../../../apps/web/src/components/editor/EditorBlockDragHandle";
import { CollapsibleTaskItem } from "../../../apps/web/src/components/editor/CollapsibleTaskItem";
import { TooltipProvider } from "../../../apps/web/src/components/ui/tooltip";
import { ThemeProvider } from "../../../apps/web/src/components/ThemeProvider";
import i18n from "../../../apps/web/src/i18n";
import { createEdgeEverDocumentExtensions } from "../../../packages/shared/src/document-extensions";
import {
  applyPlainTextTab,
  handleConsecutiveListEnter,
  insertListItemChildParagraph,
  isSelectionInsideListItem,
  preserveEmptyListIndentOnBackspace,
  sinkListItemPreservingAttrs,
  splitTaskItemWithoutInheritedMarks,
  toggleTaskItemCollapseAtSelection,
  wrapIndentedParagraphInList,
} from "../../../apps/web/src/lib/editor-shortcuts";

export type OrdinaryListType = "orderedList" | "bulletList";
export type MixedListInputEvent = { type: string; key?: string; region: string; trusted: boolean };

export type MixedListSnapshot = {
  json: JSONContent;
  selection: Record<string, unknown>;
  text: string;
};

export type MixedListFixture = {
  editor: Editor;
  snapshot: () => MixedListSnapshot;
  selectText: (text: string, start?: number, end?: number) => MixedListSnapshot;
  seed: (listType: OrdinaryListType, scenario: "fold" | "keyboard") => MixedListSnapshot;
  inputEvents: MixedListInputEvent[];
  editorKeys: MixedListInputEvent[];
  clearInputEvents: () => void;
};

declare global {
  interface Window { mixedListFixture: MixedListFixture }
}

const paragraph = (text: string): JSONContent => ({ type: "paragraph", content: [{ type: "text", text }] });
const markedParagraph = (text: string, mark: string): JSONContent => ({
  type: "paragraph", content: [{ type: "text", text, marks: [{ type: mark }] }],
});
const task = (text: string, children: JSONContent[] = []): JSONContent => ({
  type: "taskItem", attrs: { checked: false, rejected: false, collapsed: false },
  content: [markedParagraph(text, "italic"), ...children],
});
const taskList = (children: JSONContent[], numbered = false): JSONContent => ({
  type: "taskList", attrs: { numbered }, content: children,
});
const ordinaryItem = (text: string, children: JSONContent[] = []): JSONContent => ({
  type: "listItem", content: [markedParagraph(text, "bold"), ...children],
});
const content: JSONContent = {
  type: "doc",
  content: [
    paragraph("Before mixed lists"),
    {
      type: "orderedList",
      content: [
        {
          type: "listItem",
          content: [
            paragraph("Ordinary parent"),
            {
              type: "taskList", attrs: { numbered: false },
              content: [{ type: "taskItem", content: [paragraph("Existing child task")] }],
            },
          ],
        },
        { type: "listItem", content: [paragraph("Ordinary sibling")] },
      ],
    },
    paragraph("After mixed lists"),
  ],
};

const inputEvents: MixedListInputEvent[] = [];
const editorKeys: MixedListInputEvent[] = [];
const eventRegion = (target: EventTarget | null) => {
  const element = target instanceof Element ? target : null;
  return element?.closest(".edgeever-list-collapse-toggle") ? "fold"
    : element?.closest(".edgeever-block-drag-handle") ? "handle"
    : element?.closest("#toolbar") ? "toolbar"
    : element?.closest(".ProseMirror") ? "editor" : "other";
};
for (const type of ["pointerdown", "click", "keydown", "beforeinput"]) {
  document.addEventListener(type, event => {
    const region = eventRegion(event.target);
    if (region !== "other") inputEvents.push({
      type, region, trusted: event.isTrusted,
      ...(event instanceof KeyboardEvent ? { key: event.key } : {}),
    });
  }, true);
}

const editor = new Editor({
  extensions: createEdgeEverDocumentExtensions({
    mathematics: [],
    taskItem: CollapsibleTaskItem.configure({ nested: true }),
  }),
  content,
  editorProps: {
    attributes: { class: "edgeever-note-rich-editor prose prose-slate max-w-none focus:outline-none min-h-[240px] lg:min-h-[180px]" },
    handleDOMEvents: {
      keydown: (view, event) => view.composing || event.isComposing || event.keyCode === 229,
    },
    // Mirror EditorPane's production list-key ordering. Widget stopEvent owns
    // button keys; do not add a fixture-only button-target interception here.
    handleKeyDown: (view, event) => {
      if (!view.editable || view.composing || event.isComposing || event.keyCode === 229) return false;
      editorKeys.push({ type: event.type, key: event.key, region: eventRegion(event.target), trusted: event.isTrusted });
      const { selection } = view.state;
      if (event.key === "Backspace" && preserveEmptyListIndentOnBackspace(view.state, view.dispatch)) {
        event.preventDefault();
        return true;
      }
      if (event.key === "Enter" && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
        if (handleConsecutiveListEnter(view.state, view.dispatch)
          || splitTaskItemWithoutInheritedMarks(view.state, view.dispatch)) {
          event.preventDefault();
          return true;
        }
      }
      if (event.key === "Enter" && event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey
        && insertListItemChildParagraph(view.state, view.dispatch)) {
        event.preventDefault();
        return true;
      }
      if (event.key === "Tab") {
        if (selection.$from.parent.type.spec.code) return false;
        if (!event.shiftKey && (wrapIndentedParagraphInList(view.state, view.dispatch)
          || sinkListItemPreservingAttrs(view.state, view.dispatch))) {
          event.preventDefault();
          return true;
        }
        if (applyPlainTextTab(view.state, view.dispatch, event.shiftKey) || isSelectionInsideListItem(view.state)) {
          event.preventDefault();
          return true;
        }
      }
      if ((event.ctrlKey || event.metaKey) && event.altKey && !event.shiftKey && event.key.toLowerCase() === "t"
        && toggleTaskItemCollapseAtSelection(view.state, view.dispatch)) {
        event.preventDefault();
        return true;
      }
      return false;
    },
  },
});

const snapshot = (): MixedListSnapshot => ({
  json: editor.getJSON(),
  selection: editor.state.selection.toJSON(),
  text: editor.getText({ blockSeparator: "\n" }),
});

const selectText = (value: string, start = value.length, end = start): MixedListSnapshot => {
  let textPosition: number | undefined;
  editor.state.doc.descendants((node, position) => {
    if (textPosition === undefined && node.isTextblock && node.textContent === value) textPosition = position + 1;
  });
  if (textPosition === undefined) throw new Error(`Could not find fixture text: ${value}`);
  editor.commands.setTextSelection({ from: textPosition + start, to: textPosition + end });
  editor.view.focus();
  return snapshot();
};

const seed = (listType: OrdinaryListType, scenario: "fold" | "keyboard"): MixedListSnapshot => {
  const parentChildren = scenario === "fold" ? [
    taskList([
      task("Existing child task", [taskList([task("Grandchild task")])]),
      task("Second child task"),
    ], true),
    markedParagraph("Parent details", "strike"),
  ] : [];
  const siblingChildren = scenario === "fold" ? [taskList([task("Sibling child task")])] : [];
  editor.chain().setContent({
    type: "doc", content: [
      markedParagraph("Before mixed lists", "italic"),
      {
        type: listType,
        ...(listType === "orderedList" ? { attrs: { start: 4 } } : {}),
        content: [
          ordinaryItem("Previous sibling"),
          ordinaryItem("Ordinary parent", parentChildren),
          ordinaryItem("Ordinary sibling", siblingChildren),
        ],
      },
      markedParagraph("After mixed lists", "code"),
    ],
  }).command(({ tr }) => { tr.setMeta("addToHistory", false); return true; }).run();
  inputEvents.length = 0;
  editorKeys.length = 0;
  return snapshot();
};

const MountedFixture = () => {
  useEditorState({ editor, selector: ({ editor: current }) => current.state.selection.from });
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

void i18n.changeLanguage("en-US");
flushSync(() => createRoot(document.querySelector("#app")!).render(<MountedFixture />));
window.mixedListFixture = {
  editor, snapshot, selectText, seed, inputEvents, editorKeys,
  clearInputEvents: () => { inputEvents.length = 0; editorKeys.length = 0; },
};
document.documentElement.dataset.fixtureReady = "true";
