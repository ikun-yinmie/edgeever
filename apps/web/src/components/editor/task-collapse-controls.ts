import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { TextSelection, type EditorState, type Transaction } from "@tiptap/pm/state";
import { resolveHeadingFolds } from "@edgeever/shared";

export const isCollapsibleTaskItem = (node: ProseMirrorNode | null | undefined): node is ProseMirrorNode =>
  Boolean(node && node.type.name === "taskItem" && node.childCount > 1);

const hiddenRange = (node: ProseMirrorNode, pos: number) => ({
  from: pos + 1 + node.firstChild!.nodeSize,
  to: pos + node.nodeSize - 1,
});

export const collectCollapsibleTaskPositions = (
  doc: ProseMirrorNode,
  range?: { hideFrom: number; hideTo: number },
): number[] => {
  const positions: number[] = [];
  doc.descendants((node, pos) => {
    if (!isCollapsibleTaskItem(node)) {
      return true;
    }
    if (range && (pos < range.hideFrom || pos >= range.hideTo)) {
      return true;
    }
    positions.push(pos);
    return true;
  });
  return positions;
};

export const collectHeadingSectionTaskPositions = (
  doc: ProseMirrorNode,
  headingPos: number,
): number[] => {
  const fold = resolveHeadingFolds(doc).find((candidate) => candidate.pos === headingPos);
  if (!fold?.hasBody) {
    return [];
  }
  const range = { hideFrom: fold.hideFrom, hideTo: fold.hideTo };
  return collectCollapsibleTaskPositions(doc, range);
};

export type TaskCollapseSummary = {
  positions: number[];
  total: number;
  collapsed: number;
  allCollapsed: boolean;
};

export const summarizeTaskCollapse = (
  doc: ProseMirrorNode,
  positions: readonly number[] = collectCollapsibleTaskPositions(doc),
): TaskCollapseSummary => {
  const collapsed = positions.filter((pos) => doc.nodeAt(pos)?.attrs.collapsed === true).length;
  return {
    positions: [...positions],
    total: positions.length,
    collapsed,
    allCollapsed: positions.length > 0 && collapsed === positions.length,
  };
};

export const setTaskCollapseAtPositions = (
  state: EditorState,
  dispatch: ((transaction: Transaction) => void) | undefined,
  positions: readonly number[],
  collapsed: boolean,
): boolean => {
  const { doc, selection } = state;
  let tr: Transaction | null = null;
  let movedSelection: number | null = null;
  for (const pos of positions) {
    const node = doc.nodeAt(pos);
    if (!isCollapsibleTaskItem(node) || (node.attrs.collapsed === true) === collapsed) {
      continue;
    }
    tr ??= state.tr;
    tr.setNodeAttribute(pos, "collapsed", collapsed);
    if (collapsed) {
      const hidden = hiddenRange(node, pos);
      if (selection.from < hidden.to && selection.to > hidden.from) {
        movedSelection = hidden.from - 1;
      }
    }
  }
  if (!tr) {
    return false;
  }
  if (!dispatch) {
    return true;
  }
  if (movedSelection !== null) {
    tr.setSelection(TextSelection.create(tr.doc, movedSelection));
  }
  // Folding is a view convenience, not an editable change: keep it out of undo.
  dispatch(tr.setMeta("addToHistory", false));
  return true;
};

export const setTaskCollapseInRange = (
  state: EditorState,
  dispatch: ((transaction: Transaction) => void) | undefined,
  range: { hideFrom: number; hideTo: number },
  collapsed: boolean,
): boolean => setTaskCollapseAtPositions(
  state,
  dispatch,
  collectCollapsibleTaskPositions(state.doc, range),
  collapsed,
);

export const toggleHeadingSectionTasksCollapsed = (
  state: EditorState,
  dispatch: ((transaction: Transaction) => void) | undefined,
  headingPos: number,
): boolean => {
  const positions = collectHeadingSectionTaskPositions(state.doc, headingPos);
  if (positions.length === 0) {
    return false;
  }
  const { allCollapsed } = summarizeTaskCollapse(state.doc, positions);
  return setTaskCollapseAtPositions(state, dispatch, positions, !allCollapsed);
};

export const toggleAllTaskItemsCollapsed = (
  state: EditorState,
  dispatch: ((transaction: Transaction) => void) | undefined,
): boolean => {
  const { positions, total, allCollapsed } = summarizeTaskCollapse(state.doc);
  if (total === 0) {
    return false;
  }
  return setTaskCollapseAtPositions(state, dispatch, positions, !allCollapsed);
};
