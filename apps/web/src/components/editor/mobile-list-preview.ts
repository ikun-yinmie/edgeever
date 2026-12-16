import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { resolveHeadingCollapseLabels } from "@edgeever/shared";
import { createToggleIcon } from "./list-collapse-toggle";

export const mobileListPreviewKey = new PluginKey<ReadonlySet<number>>("mobileListPreview");

const listToggle = (pos: number, collapsed: boolean, label: string) =>
  Decoration.widget(pos + 2, view => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "edgeever-list-collapse-toggle";
    button.contentEditable = "false";
    button.setAttribute("aria-label", label);
    button.setAttribute("aria-expanded", String(!collapsed));
    button.appendChild(createToggleIcon());
    button.addEventListener("mousedown", event => event.preventDefault());
    button.addEventListener("click", event => {
      event.preventDefault();
      event.stopPropagation();
      view.dispatch(view.state.tr.setMeta(mobileListPreviewKey, [pos]));
    });
    return button;
  }, { side: -1, ignoreSelection: true, stopEvent: () => true, key: `preview-${pos}-${collapsed}-${label}` });

// Reader taps invert the saved flags for this view only. Replacing the document
// invalidates the positions, including when the editor is reused for another note.
export const createMobileListPreview = () => new Plugin<ReadonlySet<number>>({
  key: mobileListPreviewKey,
  state: {
    init: () => new Set<number>(),
    apply(tr, previous) {
      if (tr.docChanged) return new Set<number>();
      const positions: number[] | undefined = tr.getMeta(mobileListPreviewKey);
      if (!positions) return previous;
      const next = new Set(previous);
      for (const pos of positions) {
        if (!next.delete(pos)) next.add(pos);
      }
      return next;
    },
  },
  props: {
    decorations(state) {
      const toggles = mobileListPreviewKey.getState(state);
      if (!toggles) return DecorationSet.empty;
      const decorations: Decoration[] = [];
      const labels = resolveHeadingCollapseLabels();
      state.doc.descendants((node, pos) => {
        if (node.childCount <= 1 || (node.type.name !== "taskItem" && node.type.name !== "listItem")) return;
        const collapsed = (node.attrs.collapsed === true) !== toggles.has(pos);
        if (node.type.name === "taskItem") {
          decorations.push(Decoration.node(pos, pos + node.nodeSize,
            { "data-mobile-task-collapsed": String(collapsed) }, { mobileTaskCollapsed: collapsed }));
          return;
        }
        const title = node.firstChild;
        if (title?.type.name !== "paragraph") return;
        decorations.push(Decoration.node(pos + 1, pos + 1 + title.nodeSize, { class: "edgeever-list-item-title" }));
        decorations.push(listToggle(pos, collapsed, collapsed ? labels.expand : labels.collapse));
        if (collapsed) {
          node.forEach((child, offset, index) => {
            if (index === 0) return;
            const from = pos + 1 + offset;
            decorations.push(Decoration.node(from, from + child.nodeSize, { "data-edgeever-list-hidden": "true" }));
          });
        }
      });
      return DecorationSet.create(state.doc, decorations);
    },
  },
});