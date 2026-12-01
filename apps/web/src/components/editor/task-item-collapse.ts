import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

export const hasTaskItemSubContent = (childCount: number) => childCount > 1;

export const isTaskItemCollapsed = (collapsed: unknown) => collapsed === true;

export const resolveRenderedTaskItemCollapse = ({
  childCount,
  collapsed,
  editable,
}: {
  childCount: number;
  collapsed: unknown;
  editable: boolean;
}) => editable && hasTaskItemSubContent(childCount) && isTaskItemCollapsed(collapsed);

const hasSubtasks = (node: ProseMirrorNode) => {
  let found = false;
  node.forEach(child => { if (child.type.name === "taskList") found = true; });
  return found;
};

/** Insert ahead of the parent's attachments without moving them into the child. */
export const insertTaskItemFirstChild = (
  state: EditorState,
  dispatch: ((transaction: Transaction) => void) | undefined,
  taskPos: number,
) => {
  if (!Number.isInteger(taskPos) || taskPos < 0 || taskPos >= state.doc.content.size) return false;
  const parent = state.doc.nodeAt(taskPos);
  if (!parent || parent.type.name !== "taskItem" || parent.attrs.collapsed === true
    || !hasTaskItemSubContent(parent.childCount) || hasSubtasks(parent)) return false;
  const child = state.schema.nodes.taskItem.createAndFill();
  const list = child && state.schema.nodes.taskList.create(null, child);
  if (!list || !parent.canReplaceWith(1, 1, list.type)) return false;
  if (!dispatch) return true;
  const position = taskPos + 1 + parent.firstChild!.nodeSize;
  const tr = state.tr.insert(position, list);
  tr.setSelection(TextSelection.create(tr.doc, position + 3));
  tr.setStoredMarks([]);
  dispatch(tr.scrollIntoView());
  return true;
};

/** An editor-only entry: merely expanding a task must never create saved tasks. */
export const createTaskItemSubtaskPlugin = ({
  isEditable,
  label,
}: {
  isEditable: () => boolean;
  label: () => string;
}) => new Plugin({
  key: new PluginKey("edgeeverTaskItemSubtask"),
  props: {
    decorations: (state) => {
      if (!isEditable()) return DecorationSet.empty;
      const entries: Decoration[] = [];
      state.doc.descendants((node, pos) => {
        if (node.type.name !== "taskItem") return;
        if (isTaskItemCollapsed(node.attrs.collapsed)) return false;
        if (!hasTaskItemSubContent(node.childCount)) return;
        if (hasSubtasks(node)) return;
        entries.push(Decoration.widget(pos + 1 + node.firstChild!.nodeSize, (view, getPos) => {
          const button = view.dom.ownerDocument.createElement("button");
          button.type = "button";
          button.className = "edgeever-task-add-child";
          button.contentEditable = "false";
          button.textContent = label();
          button.addEventListener("mousedown", event => event.preventDefault());
          button.addEventListener("click", event => {
            event.preventDefault();
            if (!isEditable() || !view.editable || view.isDestroyed) return;
            const position = getPos();
            if (typeof position !== "number") return;
            const $pos = view.state.doc.resolve(position);
            if ($pos.parent.type.name !== "taskItem") return;
            if (insertTaskItemFirstChild(view.state, tr => view.dispatch(tr), $pos.before())) view.focus();
          });
          return button;
        }, { side: -1, ignoreSelection: true, stopEvent: () => true }));
      });
      return DecorationSet.create(state.doc, entries);
    },
  },
});
