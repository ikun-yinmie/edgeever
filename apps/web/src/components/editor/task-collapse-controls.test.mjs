import { describe, expect, test } from "bun:test";
import { getSchema } from "@tiptap/core";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import {
  createEdgeEverDocumentExtensions,
  createHeadingCollapsePlugin,
  getCollapsedHeadingPositions,
  resolveCollapsibleHeadingPositions,
  resolveHeadingFolds,
  setAllHeadingsCollapsed,
  toggleAllHeadingsCollapsed,
} from "@edgeever/shared";
import {
  collectCollapsibleTaskPositions,
  collectHeadingSectionTaskPositions,
  isCollapsibleTaskItem,
  setTaskCollapseAtPositions,
  summarizeTaskCollapse,
  toggleAllTaskItemsCollapsed,
  toggleHeadingSectionTasksCollapsed,
} from "./task-collapse-controls.ts";

const schema = getSchema(createEdgeEverDocumentExtensions({ mathematics: [] }));

const text = (value) => ({ type: "text", text: value });
const paragraph = (value) => ({ type: "paragraph", content: value ? [text(value)] : [] });
const taskItem = (value, children = [], attrs = {}) => ({
  type: "taskItem",
  attrs,
  content: [paragraph(value), ...children],
});
const taskList = (items, attrs = {}) => ({ type: "taskList", attrs, content: items });
const heading = (level, value) => ({ type: "heading", attrs: { level }, content: [text(value)] });

const subTasks = (prefix) => taskList([
  taskItem(`${prefix} child`, [], { checked: false }),
]);

const docJson = {
  type: "doc",
  content: [
    heading(1, "Section A"),
    taskList([
      taskItem("A parent", [subTasks("A")]),
      taskItem("A leaf"),
    ]),
    heading(1, "Section B"),
    taskList([
      taskItem("B parent", [taskList([
        taskItem("B child", [taskList([taskItem("B grandchild")])]),
      ])]),
    ]),
    paragraph("Tail"),
  ],
};

const buildState = (selectionTarget) => {
  const doc = schema.nodeFromJSON(docJson);
  let selectionPos = 1;
  if (selectionTarget) {
    doc.descendants((node, pos) => {
      if (selectionPos === 1 && node.isText && node.text === selectionTarget) {
        selectionPos = pos + 2;
      }
    });
  }
  return EditorState.create({
    doc,
    selection: TextSelection.create(doc, selectionPos),
    plugins: [createHeadingCollapsePlugin()],
  });
};

const headingPositions = (doc) => resolveHeadingFolds(doc).map((fold) => fold.pos);

const applyCommand = (state, command) => {
  let next = state;
  command(state, (transaction) => { next = state.apply(transaction); });
  return next;
};

describe("task collapse controls", () => {
  test("only task items with sub-content are collapsible", () => {
    const doc = schema.nodeFromJSON(docJson);
    const positions = collectCollapsibleTaskPositions(doc);
    expect(positions.length).toBe(3);
    for (const pos of positions) {
      expect(isCollapsibleTaskItem(doc.nodeAt(pos))).toBe(true);
    }
    const leafPos = positions.length;
    const leaf = doc.nodeAt(leafPos) ?? null;
    expect(isCollapsibleTaskItem(leaf)).toBe(false);
  });

  test("collects collapsible tasks for one heading section only", () => {
    const doc = schema.nodeFromJSON(docJson);
    const [sectionA, sectionB] = headingPositions(doc);
    const aPositions = collectHeadingSectionTaskPositions(doc, sectionA);
    const bPositions = collectHeadingSectionTaskPositions(doc, sectionB);
    expect(aPositions.length).toBe(1);
    expect(bPositions.length).toBe(2);
    const all = collectCollapsibleTaskPositions(doc);
    expect([...aPositions, ...bPositions].sort((left, right) => left - right)).toEqual(all);
  });

  test("toggles the todo master of a single heading without touching other sections", () => {
    const initial = buildState();
    const [sectionA, sectionB] = headingPositions(initial.doc);
    const afterCollapse = applyCommand(initial, (state, dispatch) => {
      expect(toggleHeadingSectionTasksCollapsed(state, dispatch, sectionA)).toBe(true);
    });
    expect(summarizeTaskCollapse(afterCollapse.doc, collectHeadingSectionTaskPositions(afterCollapse.doc, sectionA)).allCollapsed).toBe(true);
    expect(summarizeTaskCollapse(afterCollapse.doc, collectHeadingSectionTaskPositions(afterCollapse.doc, sectionB)).collapsed).toBe(0);
    expect(afterCollapse.doc.content.size).toBe(initial.doc.content.size);

    const afterExpand = applyCommand(afterCollapse, (state, dispatch) => {
      expect(toggleHeadingSectionTasksCollapsed(state, dispatch, sectionA)).toBe(true);
    });
    expect(summarizeTaskCollapse(afterExpand.doc, collectHeadingSectionTaskPositions(afterExpand.doc, sectionA)).collapsed).toBe(0);
  });

  test("toggles every collapsible task in the note", () => {
    const initial = buildState();
    const collapsed = applyCommand(initial, (state, dispatch) => {
      expect(toggleAllTaskItemsCollapsed(state, dispatch)).toBe(true);
    });
    const summary = summarizeTaskCollapse(collapsed.doc);
    expect(summary.collapsed).toBe(summary.total);
    expect(summary.allCollapsed).toBe(true);

    const expanded = applyCommand(collapsed, (state, dispatch) => {
      expect(toggleAllTaskItemsCollapsed(state, dispatch)).toBe(true);
    });
    expect(summarizeTaskCollapse(expanded.doc).collapsed).toBe(0);
  });

  test("moving a caret inside a folded task keeps it on the task title", () => {
    const initial = buildState("B grandchild");
    const collapsed = applyCommand(initial, (state, dispatch) => {
      expect(toggleAllTaskItemsCollapsed(state, dispatch)).toBe(true);
    });
    const hiddenFold = resolveHeadingFolds(collapsed.doc)
      .map((fold) => initial.doc.nodeAt(fold.pos) && fold)
      .at(0);
    expect(hiddenFold).toBeTruthy();
    const position = collapsed.selection.from;
    const ancestors = [];
    collapsed.doc.descendants((node, pos) => {
      if (node.type.name === "taskItem" && node.childCount > 1 && pos < position && position < pos + node.nodeSize) {
        ancestors.push({ pos, node });
      }
      return true;
    });
    expect(ancestors.length).toBeGreaterThan(0);
    const innermost = ancestors.at(-1);
    expect(position).toBe(innermost.pos + 1 + innermost.node.firstChild.nodeSize - 1);
  });

  test("command availability does not mutate the document", () => {
    const initial = buildState();
    const before = initial.doc.toJSON();
    expect(toggleAllTaskItemsCollapsed(initial, undefined)).toBe(true);
    expect(setTaskCollapseAtPositions(initial, undefined, collectCollapsibleTaskPositions(initial.doc), true)).toBe(true);
    expect(initial.doc.toJSON()).toEqual(before);
  });
});

describe("heading collapse master controls", () => {
  test("collapses and expands every heading with a body", () => {
    const initial = buildState();
    const positions = resolveCollapsibleHeadingPositions(initial.doc);
    expect(positions.length).toBe(2);

    const collapsed = applyCommand(initial, (state, dispatch) => {
      expect(toggleAllHeadingsCollapsed(state, dispatch)).toBe(true);
    });
    expect(getCollapsedHeadingPositions(collapsed)).toEqual(positions);

    const expanded = applyCommand(collapsed, (state, dispatch) => {
      expect(toggleAllHeadingsCollapsed(state, dispatch)).toBe(true);
    });
    expect(getCollapsedHeadingPositions(expanded)).toEqual([]);
  });

  test("collapsing all headings moves a caret inside a section onto its heading", () => {
    const initial = buildState("B grandchild");
    const collapsed = applyCommand(initial, (state, dispatch) => {
      expect(setAllHeadingsCollapsed(state, dispatch, true)).toBe(true);
    });
    const sectionFold = resolveHeadingFolds(collapsed.doc)
      .find((fold) => collapsed.selection.from < fold.hideTo)
      .pos;
    const fold = resolveHeadingFolds(collapsed.doc).find((candidate) => candidate.pos === sectionFold);
    expect(fold).toBeTruthy();
    expect(collapsed.selection.from).toBeLessThan(fold.hideFrom);
    expect(getCollapsedHeadingPositions(collapsed)).toEqual(resolveCollapsibleHeadingPositions(initial.doc));
  });
});