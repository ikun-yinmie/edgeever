import { describe, expect, test } from "bun:test";
import { Editor, getSchema } from "@tiptap/core";
import { history, undo } from "@tiptap/pm/history";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { createEdgeEverDocumentExtensions } from "./document-extensions.ts";
import { docToMarkdown, markdownToDoc } from "./content.ts";
import { addChildTaskItemAtSelection, sinkListItemPreservingAttrs, toggleTaskItemCollapseAtSelection } from "./list-shortcuts.ts";
import { ListItemCollapse } from "./list-item-collapse.ts";

const paragraph = (text = "") => ({ type: "paragraph", ...(text ? { content: [{ type: "text", text }] } : {}) });
const item = (text) => ({ type: "listItem", content: [paragraph(text)] });

for (const listType of ["orderedList", "bulletList"]) {
  describe(`${listType} with child todos`, () => {
    test("Markdown save and parse keep child todos and following siblings in one list", () => {
      const schema = getSchema(createEdgeEverDocumentExtensions({ mathematics: [] }));
      const markdown = listType === "orderedList"
        ? "4. **Parent**\n   - [x] Child\n5. Following"
        : "- **Parent**\n  - [x] Child\n- Following";
      const doc = schema.nodeFromJSON(markdownToDoc(markdown));
      const restored = schema.nodeFromJSON(markdownToDoc(docToMarkdown(doc.toJSON())));
      expect(restored.eq(doc)).toBe(true);
      expect(restored.childCount).toBe(1);
      expect(restored.firstChild.childCount).toBe(2);
      expect(restored.firstChild.firstChild.child(1).type.name).toBe("taskList");
      expect(restored.firstChild.firstChild.child(1).firstChild.attrs.checked).toBe(true);
      expect(restored.firstChild.firstChild.firstChild.firstChild.marks[0].type.name).toBe("bold");
    });

    for (const selectedCount of [1, 2]) {
      test(`Tab moves only ${selectedCount} selected leading todo(s), preserving existing child trees and unselected following tasks`, () => {
        const schema = getSchema(createEdgeEverDocumentExtensions({ mathematics: [] }));
        const doc = schema.nodeFromJSON({ type: "doc", content: [
          { type: listType, content: [{ type: "listItem", attrs: { collapsed: true }, content: [
            paragraph("Parent"), { type: "taskList", content: [{ type: "taskItem", attrs: { checked: true }, content: [paragraph("Existing")] }] },
            { type: "image", attrs: { src: "data:image/png;base64,AA==" } },
          ] }] },
          { type: "taskList", attrs: { numbered: true }, content: ["First", "Second", "Unselected"].map(text => ({ type: "taskItem", content: [
            { type: "paragraph", content: [{ type: "text", text, marks: [{ type: "bold" }] }] },
            { type: "taskList", content: [{ type: "taskItem", content: [paragraph(`${text} descendant`)] }] },
          ] })) },
          { type: listType, content: [item("Following")] },
        ] });
        const positions = {};
        doc.descendants((node, pos) => { if (node.isTextblock) positions[node.textContent] = pos + 1; });
        const selection = TextSelection.create(doc, positions.First, selectedCount === 1 ? positions.First + 2 : positions.Second + 2);
        let state = EditorState.create({ doc, selection, plugins: [history()] });
        expect(sinkListItemPreservingAttrs(state, tr => { state = state.apply(tr); })).toBe(true);
        state.doc.check();
        expect(state.doc.childCount).toBe(3);
        const parent = state.doc.firstChild.firstChild;
        expect(parent.attrs.collapsed).toBe(false);
        for (let index = 0; index < 3; index++) expect(parent.child(index).eq(doc.firstChild.firstChild.child(index))).toBe(true);
        expect(parent.lastChild.attrs.numbered).toBe(true);
        expect(parent.lastChild.childCount).toBe(selectedCount);
        for (let index = 0; index < selectedCount; index++) expect(parent.lastChild.child(index).eq(doc.child(1).child(index))).toBe(true);
        expect(state.doc.child(1).childCount).toBe(doc.child(1).childCount - selectedCount);
        expect(state.doc.child(1).lastChild.eq(doc.child(1).lastChild)).toBe(true);
        expect(state.doc.lastChild.eq(doc.lastChild)).toBe(true);
        expect(state.selection.$from.parent.textContent).toBe("First");
        expect(undo(state, tr => { state = state.apply(tr); })).toBe(true);
        expect(state.doc.eq(doc)).toBe(true);
        expect(state.selection.eq(selection)).toBe(true);
      });
    }

    test("folding an ordinary parent hides only its own children and restores a hidden caret", () => {
      const schema = getSchema(createEdgeEverDocumentExtensions({ mathematics: [] }));
      const doc = schema.nodeFromJSON({ type: "doc", content: [{ type: listType, content: [
        { type: "listItem", content: [paragraph("Parent"), { type: "taskList", content: [{ type: "taskItem", content: [paragraph("Child")] }] }] },
        item("Following"),
      ] }] });
      let childCursor;
      doc.descendants((node, pos) => { if (node.isTextblock && node.textContent === "Child") childCursor = pos + 2; });
      let state = EditorState.create({ doc, selection: TextSelection.create(doc, childCursor), plugins: [history()] });
      const before = state.doc.firstChild.firstChild;
      expect(toggleTaskItemCollapseAtSelection(state, undefined, 1)).toBe(true);
      expect(state.doc.eq(doc)).toBe(true);
      expect(toggleTaskItemCollapseAtSelection(state, tr => { state = state.apply(tr); }, 1)).toBe(true);
      expect(state.doc.firstChild.firstChild.attrs.collapsed).toBe(true);
      expect(state.doc.firstChild.firstChild.content.eq(before.content)).toBe(true);
      expect(state.doc.firstChild.lastChild.eq(doc.firstChild.lastChild)).toBe(true);
      expect(state.selection.$from.parent.textContent).toBe("Parent");
      expect(state.selection.$from.parentOffset).toBe("Parent".length);
      expect(toggleTaskItemCollapseAtSelection(state, tr => { state = state.apply(tr); })).toBe(true);
      expect(state.doc.eq(doc)).toBe(true);
    });

    test("the production editor decorates folded ordinary child blocks without replacing native list nodes", () => {
      const editor = new Editor({
        extensions: createEdgeEverDocumentExtensions({ mathematics: [] }),
        content: { type: "doc", content: [{ type: listType, content: [
          { type: "listItem", attrs: { collapsed: true }, content: [paragraph("Parent"), { type: "taskList", content: [{ type: "taskItem", content: [paragraph("Child")] }] }, paragraph("Details")] }, item("Following"),
        ] }] },
      });
      try {
        const before = editor.state.doc;
        const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
        // Other DOM-less suites can leave a partial navigator fixture behind.
        // Supply this test's complete platform contract without leaking it.
        Object.defineProperty(globalThis, "navigator", {
          configurable: true, value: { userAgent: "Bun test", platform: "Linux" },
        });
        let decorations;
        try {
          decorations = editor.extensionManager.plugins.flatMap(plugin => plugin.props.decorations?.(editor.state)?.find() ?? []);
        } finally {
          if (previousNavigator) Object.defineProperty(globalThis, "navigator", previousNavigator);
          else delete globalThis.navigator;
        }
        const hidden = decorations.filter(decoration => decoration.type.attrs?.["data-edgeever-list-hidden"] === "true");
        const parent = before.firstChild.firstChild;
        const from = 2 + parent.firstChild.nodeSize;
        expect(hidden.map(decoration => decoration.from)).toEqual([from, from + parent.child(1).nodeSize]);
        expect(editor.state.doc.eq(before)).toBe(true);
      } finally {
        editor.destroy();
      }
    });

    test("Enter on a folded ordinary parent keeps descendants on that parent instead of transferring them to the sibling", () => {
      const editor = new Editor({
        extensions: createEdgeEverDocumentExtensions({ mathematics: [] }),
        content: { type: "doc", content: [{ type: listType, content: [
          { type: "listItem", attrs: { collapsed: true }, content: [paragraph("Parent"), { type: "taskList", content: [{ type: "taskItem", content: [paragraph("Child")] }] }] }, item("Following"),
        ] }] },
      });
      try {
        const original = editor.state.doc;
        editor.commands.setTextSelection(9);
        const shortcut = ListItemCollapse.config.addKeyboardShortcuts?.call({ editor });
        const handled = shortcut?.Enter?.() || editor.commands.splitListItem("listItem");
        expect(handled).toBe(true);
        const list = editor.state.doc.firstChild;
        expect(list.childCount).toBe(3);
        expect(list.firstChild.eq(original.firstChild.firstChild)).toBe(true);
        expect(list.child(1).childCount).toBe(1);
        expect(list.child(1).firstChild.content.size).toBe(0);
        expect(list.child(1).attrs.collapsed).toBe(false);
        expect(list.lastChild.eq(original.firstChild.lastChild)).toBe(true);
        expect(editor.state.selection.$from.parentOffset).toBe(0);
      } finally {
        editor.destroy();
      }
    });

    test("adding a child expands a collapsed ordinary parent without changing its existing children", () => {
      const schema = getSchema(createEdgeEverDocumentExtensions({ mathematics: [] }));
      const doc = schema.nodeFromJSON({ type: "doc", content: [{ type: listType, content: [
        { type: "listItem", attrs: { collapsed: true }, content: [paragraph("Parent"), { type: "taskList", content: [{ type: "taskItem", content: [paragraph("Child")] }] }, paragraph("Details")] },
        item("Following"),
      ] }] });
      let state = EditorState.create({ doc, selection: TextSelection.create(doc, 5), plugins: [history()] });
      expect(addChildTaskItemAtSelection(state, tr => { state = state.apply(tr); })).toBe(true);
      const parent = state.doc.firstChild.firstChild;
      expect(parent.attrs.collapsed).toBe(false);
      expect(parent.firstChild.eq(doc.firstChild.firstChild.firstChild)).toBe(true);
      expect(parent.child(1).child(1).eq(doc.firstChild.firstChild.child(1).firstChild)).toBe(true);
      expect(parent.lastChild.eq(doc.firstChild.firstChild.lastChild)).toBe(true);
      expect(state.doc.firstChild.lastChild.eq(doc.firstChild.lastChild)).toBe(true);
      expect(state.selection.$from.parent.content.size).toBe(0);
      expect(undo(state, tr => { state = state.apply(tr); })).toBe(true);
      expect(state.doc.eq(doc)).toBe(true);
    });

    test("Tab in a nested ordinary list changes that inner level, not an outer task-list ancestor", () => {
      const schema = getSchema(createEdgeEverDocumentExtensions({ mathematics: [] }));
      const doc = schema.nodeFromJSON({ type: "doc", content: [
        { type: listType, content: [item("Outer previous")] },
        { type: "taskList", content: [{ type: "taskItem", content: [paragraph("Outer task"), {
          type: listType, content: [item("Inner previous"), item("Inner selected")],
        }] }] },
      ] });
      let selectedPosition;
      doc.descendants((node, pos) => { if (node.textContent === "Inner selected") selectedPosition = pos + 1; });
      let state = EditorState.create({ doc, selection: TextSelection.create(doc, selectedPosition), plugins: [history()] });
      expect(sinkListItemPreservingAttrs(state, tr => { state = state.apply(tr); })).toBe(true);
      state.doc.check();
      expect(state.doc.childCount).toBe(2);
      const outerTasks = state.doc.child(1);
      expect(outerTasks.type.name).toBe("taskList");
      expect(outerTasks.firstChild.firstChild.textContent).toBe("Outer task");
      const inner = outerTasks.firstChild.child(1);
      expect(inner.childCount).toBe(1);
      expect(inner.firstChild.firstChild.textContent).toBe("Inner previous");
      expect(inner.firstChild.child(1).firstChild.firstChild.textContent).toBe("Inner selected");
      expect(state.selection.$from.parent.textContent).toBe("Inner selected");
    });

    test("Tab into a collapsed ordinary parent expands it before placing the selected sibling", () => {
      const schema = getSchema(createEdgeEverDocumentExtensions({ mathematics: [] }));
      const doc = schema.nodeFromJSON({ type: "doc", content: [{ type: listType, content: [
        { type: "listItem", attrs: { collapsed: true }, content: [paragraph("Parent"), {
          type: "taskList", content: [{ type: "taskItem", content: [paragraph("Existing todo")] }],
        }] }, item("Selected sibling"),
      ] }] });
      let selectedPosition;
      doc.descendants((node, pos) => { if (node.textContent === "Selected sibling") selectedPosition = pos + 1; });
      let state = EditorState.create({ doc, selection: TextSelection.create(doc, selectedPosition), plugins: [history()] });
      expect(sinkListItemPreservingAttrs(state, tr => { state = state.apply(tr); })).toBe(true);
      state.doc.check();
      const list = state.doc.firstChild;
      expect(list.childCount).toBe(1);
      const parent = list.firstChild;
      expect(parent.attrs.collapsed).toBe(false);
      expect(parent.firstChild.textContent).toBe("Parent");
      expect(parent.child(1).type.name).toBe("taskList");
      expect(parent.child(1).childCount).toBe(1);
      expect(parent.child(1).firstChild.textContent).toBe("Existing todo");
      expect(parent.child(2).type.name).toBe(listType);
      expect(parent.child(2).firstChild.textContent).toBe("Selected sibling");
      expect(state.selection.$from.parent.textContent).toBe("Selected sibling");
    });

    test("Enter, toggle todo, then Tab keeps the todo under its preceding parent and rejoins following numbering", () => {
      const editor = new Editor({
        extensions: createEdgeEverDocumentExtensions({ mathematics: [] }),
        content: { type: "doc", content: [
          { type: listType, ...(listType === "orderedList" ? { attrs: { start: 4 } } : {}), content: [item("Previous"), item("Parent"), item("Following")] },
          paragraph("Outside"),
        ] },
      });
      try {
        editor.state.doc.descendants((node, pos) => {
          if (node.type.name === "paragraph" && node.textContent === "Parent") editor.commands.setTextSelection(pos + 1 + node.content.size);
        });
        const original = editor.state.doc;
        expect(editor.commands.splitListItem("listItem")).toBe(true);
        expect(editor.commands.toggleTaskList()).toBe(true);
        editor.view.dispatch(editor.state.tr.insertText("Child todo"));
        const beforeIndent = editor.state.doc;
        const beforeSelection = editor.state.selection;
        const childList = beforeIndent.child(1);
        const parentBefore = original.firstChild.child(1);
        // Headless TipTap does not install view plugins; run the real Tab
        // transaction against a history-enabled state at this seam.
        let state = EditorState.create({ doc: beforeIndent, selection: beforeSelection, plugins: [history()] });
        expect(sinkListItemPreservingAttrs(state, undefined)).toBe(true);
        expect(state.doc.eq(beforeIndent)).toBe(true);
        expect(sinkListItemPreservingAttrs(state, tr => { state = state.apply(tr); })).toBe(true);
        state.doc.check();
        expect(state.doc.childCount).toBe(2);
        const list = state.doc.firstChild;
        expect(list.attrs).toEqual(original.firstChild.attrs);
        expect(list.childCount).toBe(3);
        expect(list.firstChild.eq(original.firstChild.firstChild)).toBe(true);
        expect(list.lastChild.eq(original.firstChild.lastChild)).toBe(true);
        expect(list.child(1).firstChild.eq(parentBefore.firstChild)).toBe(true);
        expect(list.child(1).child(1).eq(childList)).toBe(true);
        expect(state.doc.lastChild.eq(original.lastChild)).toBe(true);
        expect(state.selection.$from.parent.textContent).toBe("Child todo");
        expect(state.selection.$from.parentOffset).toBe("Child todo".length);
        expect(state.selection.$from.node(-3).type.name).toBe("listItem");
        expect(undo(state, tr => { state = state.apply(tr); })).toBe(true);
        expect(state.doc.eq(beforeIndent)).toBe(true);
        expect(state.selection.eq(beforeSelection)).toBe(true);
      } finally {
        editor.destroy();
      }
    });
  });
}
