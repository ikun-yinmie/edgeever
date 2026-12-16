import type { Decoration as ListDecoration } from "@tiptap/pm/view";

// Android and iOS install separate copies of ProseMirror. Bind the extension
// to the host's runtime so a standalone iOS bundle needs no Expo dependencies.
type ListRuntime = Pick<typeof import("@edgeever/shared"),
  "EdgeEverTaskItem" | "resolveHeadingCollapseLabels" | "toggleTaskItemCollapseAtSelection" | "splitTaskItemWithoutInheritedMarks">
  & Pick<typeof import("@tiptap/pm/state"), "Plugin" | "PluginKey">
  & Pick<typeof import("@tiptap/pm/view"), "Decoration" | "DecorationSet">;

// Reserve room inside the title. The left gutter is occupied by the checkbox
// or list marker and can be clipped by the WebView's scroll container.
export const NATIVE_LIST_COLLAPSE_CSS = `
.ProseMirror p.edgeever-list-item-title {
  position: relative;
  min-height: 36px;
  padding-right: 40px;
}
.ProseMirror .edgeever-list-collapse-toggle {
  position: absolute;
  top: 0;
  right: 0;
  left: auto;
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  padding: 0;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: inherit;
  cursor: pointer;
  touch-action: manipulation;
  user-select: none;
}
.ProseMirror .edgeever-list-collapse-toggle:empty::before {
  content: "";
  width: 7px;
  height: 7px;
  border: solid currentColor;
  border-width: 0 2px 2px 0;
  transform: rotate(45deg);
}
.ProseMirror .edgeever-list-collapse-toggle[aria-expanded="false"]:empty::before { transform: rotate(-45deg); }
.ProseMirror .edgeever-list-collapse-toggle:active { background: rgba(148,163,184,.2); }
`;

export const createNativeTaskItem = (
  { EdgeEverTaskItem, resolveHeadingCollapseLabels, toggleTaskItemCollapseAtSelection, splitTaskItemWithoutInheritedMarks,
    Plugin, PluginKey, Decoration, DecorationSet }: ListRuntime,
) => EdgeEverTaskItem.extend({
  addKeyboardShortcuts() {
    const shortcuts = this.parent?.();
    return {
      ...shortcuts,
      "Mod-Alt-t": () => this.editor.isEditable && this.editor.commands.command(({ state, dispatch }) =>
        toggleTaskItemCollapseAtSelection(state, dispatch)),
      Enter: (props) => {
        const { $from } = this.editor.state.selection;
        const item = $from.node(-1);
        if (item?.type.name === "taskItem" && item.childCount > 1 && $from.index($from.depth - 1) === 0) {
          // A standard split moves the hidden subtree to the new sibling.
          return this.editor.commands.command(({ state, dispatch }) => splitTaskItemWithoutInheritedMarks(state, dispatch));
        }
        return shortcuts?.Enter?.(props) ?? false;
      },
    };
  },
  addProseMirrorPlugins() {
    const editor = this.editor;
    const key = new PluginKey<ReadonlySet<number>>("nativeListCollapse");
    // Viewer gestures invert the saved flag for this document only. A new
    // document invalidates positions and never inherits the previous folds.
    return [...(this.parent?.() ?? []), new Plugin<ReadonlySet<number>>({
      key,
      state: {
        init: () => new Set<number>(),
        apply(tr, previous) {
          if (tr.docChanged || editor.isEditable) return new Set<number>();
          const at = tr.getMeta(key);
          if (typeof at !== "number") return previous;
          const toggles = new Set(previous);
          if (!toggles.delete(at)) toggles.add(at);
          return toggles;
        },
      },
      props: {
        decorations(state) {
          const editable = editor.isEditable;
          const toggles = editable ? undefined : key.getState(state);
          const decorations: ListDecoration[] = [];
          const labels = resolveHeadingCollapseLabels();
          state.doc.descendants((node, pos) => {
            const title = node.firstChild;
            // Shared ListItemCollapse already decorates ordinary lists during editing.
            if (node.type.name !== "taskItem" && (editable || node.type.name !== "listItem")) return;
            if (node.childCount <= 1 || title?.type.name !== "paragraph") return;
            const collapsed = (node.attrs.collapsed === true) !== Boolean(toggles?.has(pos));
            const label = collapsed ? labels.expand : labels.collapse;
            decorations.push(Decoration.node(pos + 1, pos + 1 + title.nodeSize, { class: "edgeever-list-item-title" }));
            decorations.push(Decoration.widget(pos + 2, (view, getPos) => {
              const button = document.createElement("button");
              button.type = "button";
              button.contentEditable = "false";
              button.className = "edgeever-list-collapse-toggle";
              button.setAttribute("aria-label", label);
              button.setAttribute("aria-expanded", String(!collapsed));
              button.addEventListener("mousedown", event => event.preventDefault());
              button.addEventListener("click", event => {
                event.preventDefault();
                event.stopPropagation();
                const at = getPos();
                if (typeof at !== "number") return;
                if (editor.isEditable) {
                  toggleTaskItemCollapseAtSelection(view.state, view.dispatch, at - 2);
                } else {
                  view.dispatch(view.state.tr.setMeta(key, at - 2));
                }
              });
              return button;
            }, { side: -1, ignoreSelection: true, stopEvent: () => true, key: `native-${pos}-${collapsed}-${label}` }));
            if (collapsed) {
              node.forEach((child, offset, index) => {
                if (!index) return;
                const from = pos + 1 + offset;
                decorations.push(Decoration.node(from, from + child.nodeSize, { "data-edgeever-list-hidden": "true" }));
              });
            }
          });
          return DecorationSet.create(state.doc, decorations);
        },
      },
    })];
  },
}).configure({ nested: true });
