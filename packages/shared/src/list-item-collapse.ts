import { Extension } from "@tiptap/core";
import { Plugin, TextSelection } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { resolveHeadingCollapseLabels } from "./heading-collapse";
import { toggleTaskItemCollapseAtSelection } from "./list-shortcuts";

const STYLE_ID = "edgeever-list-collapse-styles";
const CSS = `
.edgeever-list-item-title { position: relative; }
[data-edgeever-list-hidden="true"] { display: none !important; }
.edgeever-list-collapse-toggle {
  position: absolute; left: -2.6rem; top: .2em;
  display: inline-flex; align-items: center; justify-content: center;
  width: 1.15rem; height: 1.15rem; margin: 0; padding: 0;
  border: 0; border-radius: .25rem; background: transparent;
  color: #94a3b8; cursor: pointer; user-select: none;
}
.edgeever-list-collapse-toggle:hover { background: rgba(148,163,184,.2); }
.edgeever-list-collapse-toggle:focus-visible { outline: 2px solid #16a06e; outline-offset: 1px; }
.edgeever-list-collapse-toggle svg { pointer-events: none; transform: rotate(90deg); }
.edgeever-list-collapse-toggle[aria-expanded="false"] svg { transform: rotate(0deg); }
`;

/** Keep native li/p DOM and numbering; decorate only the item's own child blocks. */
export const ListItemCollapse = Extension.create({
  name: "edgeeverListCollapse",
  priority: 110,
  addKeyboardShortcuts() {
    return {
      Enter: () => this.editor.commands.command(({ state, dispatch }) => {
        const { $from, $to } = state.selection;
        const item = $from.node(-1);
        if (!$from.sameParent($to) || $from.parent.type.name !== "paragraph"
          || item?.type.name !== "listItem" || item.attrs.collapsed !== true
          || item.childCount <= 1 || $from.index($from.depth - 1) !== 0) return false;
        if (!dispatch) return true;
        // Native splitListItem moves trailing children to the new sibling.
        // A folded title must instead keep that hidden subtree on its parent.
        const remaining = $from.parent.content.cut($to.parentOffset);
        const sibling = item.type.create({ ...item.attrs, collapsed: false }, $from.parent.type.create($from.parent.attrs, remaining));
        const tr = state.tr.delete(state.selection.from, $from.end());
        const siblingPos = tr.mapping.map($from.after($from.depth - 1));
        tr.insert(siblingPos, sibling);
        tr.setSelection(TextSelection.create(tr.doc, siblingPos + 2));
        dispatch(tr.scrollIntoView());
        return true;
      }),
    };
  },
  onBeforeCreate() {
    if (typeof document === "undefined" || document.getElementById(STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = CSS;
    document.head.appendChild(style);
  },
  addProseMirrorPlugins() {
    const editor = this.editor;
    return [new Plugin({
      props: {
        decorations(state) {
          if (!editor.isEditable) return DecorationSet.empty;
          const decorations: Decoration[] = [];
          const labels = resolveHeadingCollapseLabels();
          state.doc.descendants((node, pos) => {
            if (node.type.name !== "listItem" || node.childCount <= 1 || node.firstChild?.type.name !== "paragraph") return;
            const collapsed = node.attrs.collapsed === true;
            const title = node.firstChild;
            decorations.push(Decoration.node(pos + 1, pos + 1 + title.nodeSize, { class: "edgeever-list-item-title" }));
            decorations.push(Decoration.widget(pos + 2, (view, getPos) => {
              const button = document.createElement("button");
              button.type = "button";
              button.className = "edgeever-list-collapse-toggle";
              button.contentEditable = "false";
              button.setAttribute("aria-label", collapsed ? labels.expand : labels.collapse);
              button.setAttribute("aria-expanded", String(!collapsed));
              const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
              icon.setAttribute("width", "14");
              icon.setAttribute("height", "14");
              icon.setAttribute("viewBox", "0 0 24 24");
              icon.setAttribute("fill", "none");
              icon.setAttribute("stroke", "currentColor");
              icon.setAttribute("stroke-width", "2.2");
              icon.setAttribute("aria-hidden", "true");
              const path = document.createElementNS(icon.namespaceURI, "path");
              path.setAttribute("d", "m9 18 6-6-6-6");
              icon.appendChild(path);
              button.appendChild(icon);
              button.addEventListener("mousedown", event => event.preventDefault());
              button.addEventListener("keydown", event => {
                if (event.key === "Enter" || event.key === " ") event.stopPropagation();
              });
              button.addEventListener("click", event => {
                event.preventDefault();
                event.stopPropagation();
                const position = getPos();
                if (typeof position === "number" && editor.isEditable) toggleTaskItemCollapseAtSelection(view.state, view.dispatch, position - 2);
              });
              return button;
            }, {
              side: -1,
              ignoreSelection: true,
              stopEvent: () => true,
              key: JSON.stringify([pos, collapsed, labels.collapse, labels.expand]),
            }));
            if (collapsed) {
              let childPos = pos + 1 + title.nodeSize;
              for (let index = 1; index < node.childCount; index += 1) {
                const child = node.child(index);
                decorations.push(Decoration.node(childPos, childPos + child.nodeSize, { "data-edgeever-list-hidden": "true" }));
                childPos += child.nodeSize;
              }
            }
          });
          return DecorationSet.create(state.doc, decorations);
        },
      },
    })];
  },
});
