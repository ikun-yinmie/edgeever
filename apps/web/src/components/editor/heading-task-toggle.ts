import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { resolveHeadingFolds } from "@edgeever/shared";
import i18n from "@/i18n";
import { collectHeadingSectionTaskPositions, summarizeTaskCollapse, toggleHeadingSectionTasksCollapsed } from "./task-collapse-controls";

export const headingTaskTogglePluginKey = new PluginKey("edgeeverHeadingTaskToggle");

const createChecklistIcon = (collapsed: boolean) => {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  svg.setAttribute("width", "13");
  svg.setAttribute("height", "13");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2.2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  const paths = [
    "m2 7 2 2 3-3",
    "M10 7h5",
    "m2 17 2 2 3-3",
    "M10 17h5",
    collapsed ? "m18 8 2 2 2-2" : "m18 16 2-2 2 2",
  ];
  for (const d of paths) {
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", d);
    svg.appendChild(path);
  }
  return svg;
};

const createHeadingTaskToggle = ({
  collapsed,
  label,
  onToggle,
}: {
  collapsed: boolean;
  label: string;
  onToggle: () => void;
}) => {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "edgeever-heading-task-toggle";
  button.contentEditable = "false";
  button.setAttribute("data-edgeever-heading-task-toggle", "true");
  button.setAttribute("aria-label", label);
  button.setAttribute("data-tooltip", label);
  button.setAttribute("aria-expanded", String(!collapsed));
  button.setAttribute("data-state", collapsed ? "collapsed" : "expanded");
  button.appendChild(createChecklistIcon(collapsed));
  button.addEventListener("mousedown", (event) => {
    event.preventDefault();
    event.stopPropagation();
  });
  button.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    onToggle();
  });
  button.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    onToggle();
  });
  return button;
};

export const HeadingTaskToggle = Extension.create({
  name: "edgeeverHeadingTaskToggle",
  addProseMirrorPlugins() {
    const editor = this.editor;
    return [new Plugin({
      key: headingTaskTogglePluginKey,
      props: {
        decorations(state) {
          if (!editor.isEditable) {
            return DecorationSet.empty;
          }
          const decorations: Decoration[] = [];
          for (const fold of resolveHeadingFolds(state.doc)) {
            if (!fold.hasBody) {
              continue;
            }
            const positions = collectHeadingSectionTaskPositions(state.doc, fold.pos);
            if (positions.length === 0) {
              continue;
            }
            const { allCollapsed } = summarizeTaskCollapse(state.doc, positions);
            const headingNode = state.doc.nodeAt(fold.pos);
            if (!headingNode) {
              continue;
            }
            const label = i18n.t(allCollapsed ? "editorToolbar.expandHeadingTasks" : "editorToolbar.collapseHeadingTasks");
            decorations.push(Decoration.widget(
              fold.pos + headingNode.nodeSize - 1,
              (view) => createHeadingTaskToggle({
                collapsed: allCollapsed,
                label,
                onToggle: () => {
                  toggleHeadingSectionTasksCollapsed(view.state, view.dispatch, fold.pos);
                },
              }),
              {
                side: 1,
                ignoreSelection: true,
                stopEvent: () => true,
                key: `heading-tasks-${fold.pos}-${allCollapsed}-${positions.length}-${label}`,
              },
            ));
          }
          return DecorationSet.create(state.doc, decorations);
        },
      },
    })];
  },
});