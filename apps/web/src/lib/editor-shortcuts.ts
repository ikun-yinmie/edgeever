import { TextSelection, type EditorState, type Transaction } from "@tiptap/pm/state";
import type { Editor } from "@tiptap/core";
import { wrapInList } from "@tiptap/pm/schema-list";

const TAB_DELEGATED_NODE_TYPES = new Set([
  "listItem",
  "taskItem",
  "tableCell",
  "tableHeader",
]);

const hasDelegatedTabAncestor = (state: EditorState, position: number) => {
  const resolved = state.doc.resolve(position);
  for (let depth = resolved.depth; depth >= 0; depth -= 1) {
    if (TAB_DELEGATED_NODE_TYPES.has(resolved.node(depth).type.name)) {
      return true;
    }
  }
  return false;
};

/**
 * True when the caret sits inside a list item. Tab there is structural, so an
 * unhandled Tab must be swallowed instead of moving focus out of the editor.
 * Table cells stay out of this so their own Tab navigation keeps working.
 */
export const isSelectionInsideListItem = (state: EditorState) => {
  const resolved = state.doc.resolve(state.selection.from);
  for (let depth = resolved.depth; depth > 0; depth -= 1) {
    const name = resolved.node(depth).type.name;
    if (name === "listItem" || name === "taskItem") return true;
    if (name === "tableCell" || name === "tableHeader") return false;
  }
  return false;
};

const selectedTextBlockStarts = (state: EditorState) => {
  const { from, to } = state.selection;
  const starts: number[] = [];
  const rangeEnd = Math.max(from, to - 1);

  state.doc.nodesBetween(from, rangeEnd, (node, position) => {
    if (!node.isTextblock) {
      return true;
    }
    starts.push(position + 1);
    return false;
  });

  return starts;
};

/**
 * Handles Tab as text indentation while leaving structural contexts to
 * Tiptap's list and table keymaps.
 */
export const applyPlainTextTab = (
  state: EditorState,
  dispatch: ((transaction: Transaction) => void) | undefined,
  shiftKey = false,
) => {
  const { selection } = state;
  if (
    !selection.$from.parent.isTextblock
    || !selection.$to.parent.isTextblock
    || hasDelegatedTabAncestor(state, selection.from)
    || hasDelegatedTabAncestor(state, selection.to)
  ) {
    return false;
  }

  if (!dispatch) {
    return true;
  }

  if (selection.empty) {
    if (!shiftKey) {
      dispatch(state.tr.insertText("\t", selection.from));
      return true;
    }

    const blockStart = selection.$from.start();
    const precedingCharacter = selection.from > blockStart
      ? state.doc.textBetween(selection.from - 1, selection.from)
      : "";
    if (precedingCharacter === "\t") {
      dispatch(state.tr.delete(selection.from - 1, selection.from));
      return true;
    }

    if (state.doc.textBetween(blockStart, blockStart + 1) === "\t") {
      dispatch(state.tr.delete(blockStart, blockStart + 1));
    }
    return true;
  }

  const blockStarts = selectedTextBlockStarts(state);
  if (blockStarts.some((position) => hasDelegatedTabAncestor(state, position))) {
    return false;
  }

  const transaction = state.tr;
  for (const position of blockStarts.reverse()) {
    if (shiftKey) {
      if (state.doc.textBetween(position, position + 1) === "\t") {
        transaction.delete(position, position + 1);
      }
    } else {
      transaction.insertText("\t", position);
    }
  }
  dispatch(transaction);
  return true;
};

/**
 * Removes the marker from a newly-created empty list item while preserving
 * its visual/content indentation inside the previous item. Typing a list
 * marker in the resulting paragraph then creates a nested list, matching
 * Typora's Backspace workflow.
 */
export const preserveEmptyListIndentOnBackspace = (
  state: EditorState,
  dispatch: ((transaction: Transaction) => void) | undefined,
) => {
  const { selection } = state;
  if (
    !selection.empty
    || selection.$from.parent.type.name !== "paragraph"
    || selection.$from.parent.content.size !== 0
    || selection.$from.parentOffset !== 0
  ) {
    return false;
  }

  let listItemDepth = -1;
  for (let depth = selection.$from.depth - 1; depth > 0; depth -= 1) {
    const nodeName = selection.$from.node(depth).type.name;
    if (nodeName === "listItem" || nodeName === "taskItem") {
      listItemDepth = depth;
      break;
    }
  }

  if (listItemDepth < 1) {
    return false;
  }

  const listDepth = listItemDepth - 1;
  const itemIndex = selection.$from.index(listDepth);
  const currentItem = selection.$from.node(listItemDepth);
  const list = selection.$from.node(listDepth);
  if (
    itemIndex === 0
    || currentItem.childCount !== 1
    || currentItem.firstChild !== selection.$from.parent
  ) {
    return false;
  }

  const previousItem = list.child(itemIndex - 1);
  if (previousItem.type !== currentItem.type) {
    return false;
  }

  if (!dispatch) {
    return true;
  }

  const currentItemStart = selection.$from.before(listItemDepth);
  const previousItemStart = currentItemStart - previousItem.nodeSize;
  const mergedItem = previousItem.copy(previousItem.content.append(currentItem.content));
  const transaction = state.tr.replaceWith(
    previousItemStart,
    currentItemStart + currentItem.nodeSize,
    mergedItem,
  );
  if (previousItem.attrs.collapsed === true) {
    transaction.setNodeAttribute(previousItemStart, "collapsed", false);
  }
  const paragraphCursor = previousItemStart + previousItem.content.size + 2;
  transaction.setSelection(TextSelection.create(transaction.doc, paragraphCursor));
  dispatch(transaction.scrollIntoView());
  return true;
};

/**
 * Turns only the selected direct paragraph(s) below a list item's title into
 * a nested list. wrapInList keeps surrounding images, attachments and existing
 * child lists on the same parent; their presence must not redirect Tab into
 * sinking the entire parent task.
 */
export const wrapIndentedParagraphInList = (
  state: EditorState,
  dispatch: ((transaction: Transaction) => void) | undefined,
  requestedListType?: string,
  requestedListAttributes?: Record<string, unknown>,
) => {
  const { selection } = state;
  if (
    selection.$from.parent.type.name !== "paragraph"
    || selection.$to.parent.type.name !== "paragraph"
  ) {
    return false;
  }

  let listItemDepth = -1;
  for (let depth = selection.$from.depth - 1; depth > 0; depth -= 1) {
    const nodeName = selection.$from.node(depth).type.name;
    if (nodeName === "listItem" || nodeName === "taskItem") {
      listItemDepth = depth;
      break;
    }
  }

  if (
    listItemDepth < 1
    || selection.$to.depth <= listItemDepth
    || selection.$from.before(listItemDepth) !== selection.$to.before(listItemDepth)
    || selection.$from.index(listItemDepth) === 0
    || selection.$from.blockRange(selection.$to)?.depth !== listItemDepth
  ) {
    return false;
  }

  const parentList = selection.$from.node(listItemDepth - 1);
  const listTypeName = requestedListType ?? parentList.type.name;
  const listType = state.schema.nodes[listTypeName];
  if (!listType) return false;
  const listAttrs = listTypeName === parentList.type.name
    ? { ...parentList.attrs, ...requestedListAttributes }
    : requestedListAttributes;
  return Boolean(wrapInList(listType, listAttrs)(state, dispatch));
};

export const nearestListDepth = ($pos: EditorState["selection"]["$from"]) => {
  for (let depth = $pos.depth; depth > 0; depth -= 1) {
    if (["bulletList", "orderedList", "taskList"].includes($pos.node(depth).type.name)) return depth;
  }
  return 0;
};

// The stock list toggle can lift an ordinary row into its ancestor checklist.
// Split only the selected rows, keeping both surrounding lists at this depth.
export const convertNestedRowsToTasks = (editor: Editor, numbered: boolean) => {
  const { state, view } = editor;
  const { selection, schema } = state;
  const { $from, $to } = selection;
  const depth = nearestListDepth($from);
  if (!depth || !(selection instanceof TextSelection) || nearestListDepth($to) !== depth
    || $from.before(depth) !== $to.before(depth)) return;
  const list = $from.node(depth);
  if (!["orderedList", "bulletList"].includes(list.type.name)) return;
  const first = $from.index(depth);
  const last = $to.index(depth);
  // A row touched only at its first or last text position stays in its list.
  const startsAtPreviousRow = last > first && $from.pos === $from.end(depth + 1) - 1;
  const endsAtNextRow = last > first && $to.pos === $to.start(depth + 1) + 1;
  const start = startsAtPreviousRow ? first + 1 : first;
  const end = endsAtNextRow ? last : last + 1;
  if (start >= end) return;
  const rows = [];
  for (let i = start; i < end; i += 1) {
    const row = list.child(i);
    if (!schema.nodes.taskItem.validContent(row.content)) return;
    rows.push(schema.nodes.taskItem.create({ collapsed: row.attrs.collapsed === true }, row.content, row.marks));
  }
  const replacement = [schema.nodes.taskList.create({ numbered }, rows)];
  const contentStart = $from.start(depth);
  if (start > 0) {
    const cut = startsAtPreviousRow ? $from.after(depth + 1) : $from.before(depth + 1);
    replacement.unshift(list.cut(0, cut - contentStart));
  }
  if (end < list.childCount) {
    const cut = endsAtNextRow ? $to.before(depth + 1) : $to.after(depth + 1);
    const trailing = list.cut(cut - contentStart);
    replacement.push(list.type.name === "orderedList"
      ? list.type.create({ ...list.attrs, start: Number(list.attrs.start) + end }, trailing.content, list.marks)
      : trailing);
  }
  const tr = state.tr.replaceWith($from.before(depth), $from.after(depth), replacement);
  // Rows retain their size. Each split adds two delimiters before later endpoints.
  const mapEndpoint = (pos: number) => {
    if (startsAtPreviousRow && pos === selection.from) return pos;
    return pos + (start > 0 ? 2 : 0) + (endsAtNextRow && pos === selection.to ? 2 : 0);
  };
  tr.setSelection(TextSelection.create(tr.doc, mapEndpoint(selection.anchor), mapEndpoint(selection.head)));
  if (state.storedMarks) tr.setStoredMarks(state.storedMarks);
  view.dispatch(tr.scrollIntoView());
};

export {
  addChildTaskItemAtSelection,
  handleConsecutiveListEnter,
  insertListItemChildParagraph,
  sinkListItemPreservingAttrs,
  splitTaskItemWithoutInheritedMarks,
  toggleTaskItemCollapseAtSelection,
} from "@edgeever/shared";

/** Keep a partial heading selection isolated from the surrounding paragraph. */
export const setHeadingWithSelectionBoundary = (editor: Editor, level: 1 | 2 | 3 | 4 | 5 | 6) => {
  const { state } = editor;
  const { selection } = state;
  if (selection.empty || selection.$from.parent !== selection.$to.parent || !selection.$from.parent.isTextblock) {
    return editor.chain().focus().setHeading({ level }).run();
  }

  const parent = selection.$from.parent;
  const parentStart = selection.$from.start();
  const fromOffset = selection.from - parentStart;
  const toOffset = selection.to - parentStart;
  if (fromOffset <= 0 && toOffset >= parent.content.size) {
    return editor.chain().focus().setHeading({ level }).run();
  }

  const before = parent.cut(0, fromOffset).content;
  const selected = parent.cut(fromOffset, toOffset).content;
  const after = parent.cut(toOffset).content;
  const paragraph = state.schema.nodes.paragraph;
  const heading = state.schema.nodes.heading;
  if (!paragraph || !heading || selected.size === 0) return false;

  const nodes = [];
  if (before.size) nodes.push(paragraph.create(parent.attrs, before));
  nodes.push(heading.create({ ...parent.attrs, level }, selected));
  if (after.size) nodes.push(paragraph.create(parent.attrs, after));
  const blockFrom = selection.$from.before();
  const blockTo = blockFrom + parent.nodeSize;
  const transaction = state.tr.replaceWith(blockFrom, blockTo, nodes);
  editor.view.dispatch(transaction.scrollIntoView());
  return true;
};

export const saveAndSyncEditor = async ({
  hasUnsavedChanges,
  save,
  sync,
}: {
  hasUnsavedChanges: boolean;
  save: () => Promise<unknown>;
  sync: () => Promise<unknown>;
}) => {
  if (hasUnsavedChanges) {
    await save();
  }

  await sync();
};

export const getAiSlashCommandStart = ({
  caretPosition,
  insertedText,
  textBefore,
}: {
  caretPosition: number;
  insertedText: string;
  textBefore: string;
}) => {
  if (insertedText.toLowerCase() !== "i" || !/(?:^|\s)\/a$/i.test(textBefore)) {
    return null;
  }

  return caretPosition - 2;
};

export const shouldOpenAiFromSpace = ({
  altKey,
  ctrlKey,
  isComposing,
  isEmptyParagraph,
  key,
  keyCode,
  metaKey,
  repeat,
  selectionEmpty,
  shiftKey,
}: {
  altKey: boolean;
  ctrlKey: boolean;
  isComposing: boolean;
  isEmptyParagraph: boolean;
  key: string;
  keyCode: number;
  metaKey: boolean;
  repeat: boolean;
  selectionEmpty: boolean;
  shiftKey: boolean;
}) => key === " "
  && !altKey
  && !ctrlKey
  && !metaKey
  && !shiftKey
  && !repeat
  && !isComposing
  && keyCode !== 229
  && selectionEmpty
  && isEmptyParagraph;
