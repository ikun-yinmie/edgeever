import { TextSelection, type EditorState, type Transaction } from "@tiptap/pm/state";
import { wrapInList } from "@tiptap/pm/schema-list";
import { Fragment, Slice, type Node as ProseMirrorNode } from "@tiptap/pm/model";
import { ReplaceAroundStep, canJoin, canSplit } from "@tiptap/pm/transform";
import { closeHistory } from "@tiptap/pm/history";

/**
 * Consecutive Enter behavior for list items (both taskItem and listItem):
 * 1. When on an empty list item (itemIndex > 0):
 *    Pressing Enter removes the item's marker and merges it into the previous
 *    item as a sub-content paragraph (making the previous item collapsible,
 *    ready for sub-items/images/sub-text).
 * 2. When on an empty sub-paragraph inside a list item (indexInItem > 0):
 *    Pressing Enter removes the empty sub-paragraph and exits the list to a
 *    new root paragraph.
 */
export const handleConsecutiveListEnter = (
  state: EditorState,
  dispatch: ((transaction: Transaction) => void) | undefined,
): boolean => {
  const { selection } = state;
  if (
    !selection.empty
    || !selection.$from.parent.isTextblock
    || selection.$from.parent.type.spec.code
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
  const indexInItem = selection.$from.index(listItemDepth);
  const currentItem = selection.$from.node(listItemDepth);
  const list = selection.$from.node(listDepth);
  const itemIndex = selection.$from.index(listDepth);

  // Case 2: On an empty sub-paragraph inside an item that already has children:
  if (indexInItem > 0) {
    if (!dispatch) return true;
    const paraStart = selection.$from.before();
    const paraEnd = selection.$from.after();
    let tr = state.tr.delete(paraStart, paraEnd);
    const listEnd = tr.mapping.map(selection.$from.after(listDepth));
    const paragraphNode = state.schema.nodes.paragraph.create();
    tr = tr.insert(listEnd, paragraphNode);
    tr.setSelection(TextSelection.create(tr.doc, listEnd + 1));
    dispatch(tr.scrollIntoView());
    return true;
  }

  // Never merge an empty task title that still owns descendants.
  if (itemIndex > 0 && (currentItem.type.name !== "taskItem" || currentItem.childCount === 1)) {
    const previousItem = list.child(itemIndex - 1);
    if (previousItem.type !== currentItem.type) {
      return false;
    }
    if (!dispatch) return true;

    const currentItemStart = selection.$from.before(listItemDepth);
    const previousItemStart = currentItemStart - previousItem.nodeSize;
    const updatedAttrs = previousItem.attrs.collapsed
      ? { ...previousItem.attrs, collapsed: false }
      : previousItem.attrs;
    const insertionOffset = previousItem.type.name === "taskItem" && previousItem.attrs.collapsed !== true
      ? previousItem.firstChild!.nodeSize
      : previousItem.content.size;
    const mergedItem = previousItem.type.create(
      updatedAttrs,
      previousItem.content.cut(0, insertionOffset)
        .append(currentItem.content)
        .append(previousItem.content.cut(insertionOffset)),
    );
    const transaction = state.tr.replaceWith(
      previousItemStart,
      currentItemStart + currentItem.nodeSize,
      mergedItem,
    );
    const paragraphCursor = previousItemStart + insertionOffset + 2;
    transaction.setSelection(TextSelection.create(transaction.doc, paragraphCursor));
    dispatch(transaction.scrollIntoView());
    return true;
  }

  return false;
};

/**
 * Inserts a sub-paragraph inside the current list item (or task item),
 * making the item collapsible and allowing attachments/images/sub-text
 * without creating a new task item checkbox.
 * Bound to Shift+Enter.
 */
export const insertListItemChildParagraph = (
  state: EditorState,
  dispatch: ((transaction: Transaction) => void) | undefined,
): boolean => {
  const { selection } = state;
  if (!selection.empty || !selection.$from.parent.isTextblock || selection.$from.parent.type.spec.code) {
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

  if (!dispatch) {
    return true;
  }

  const listItemNode = selection.$from.node(listItemDepth);
  const listItemPos = selection.$from.before(listItemDepth);
  let tr = state.tr;

  if (listItemNode.attrs.collapsed) {
    tr.setNodeMarkup(listItemPos, undefined, {
      ...listItemNode.attrs,
      collapsed: false,
    });
  }

  tr = tr.split(selection.from, 1);
  dispatch(tr.scrollIntoView());
  return true;
};

const sinkSelectedBlocksIntoTask = (
  state: EditorState,
  dispatch: ((transaction: Transaction) => void) | undefined,
): boolean => {
  const { selection } = state;
  if (selection.empty) return false;
  const range = selection.$from.blockRange(selection.$to);
  if (!range || range.startIndex === 0) return false;
  const previous = range.parent.child(range.startIndex - 1);
  if (previous.type.name !== "taskList" || previous.lastChild?.type.name !== "taskItem") return false;

  const parent = previous.lastChild;
  const blocks = state.doc.slice(range.start, range.end).content;
  if (!parent.canReplace(parent.childCount, parent.childCount, blocks)) return false;
  if (!dispatch) return true;

  const expandedParent = parent.type.create({ ...parent.attrs, collapsed: false }, parent.content, parent.marks);
  const list = previous.copy(previous.content.replaceChild(previous.childCount - 1, expandedParent));
  const tr = state.tr.step(new ReplaceAroundStep(
    range.start - previous.nodeSize,
    range.end,
    range.start,
    range.end,
    new Slice(Fragment.from(list), 0, 0),
    list.nodeSize - 2,
  ));
  dispatch(tr.scrollIntoView());
  return true;
};

/** Tab can also nest the first todo(s) after an ordinary list into its last item. */
const sinkTasksIntoPreviousList = (
  state: EditorState,
  dispatch: ((transaction: Transaction) => void) | undefined,
): boolean => {
  const { $from, $to } = state.selection;
  const range = $from.blockRange($to, (node) => node.type.name === "taskList");
  if (!range || range.startIndex !== 0) return false;
  // A taskList ancestor is not necessarily the list being indented: the
  // selection can be inside an ordinary list owned by one of its tasks.
  for (const $position of [$from, $to]) {
    for (let depth = $position.depth; depth > 0; depth -= 1) {
      if (!["taskList", "bulletList", "orderedList"].includes($position.node(depth).type.name)) continue;
      if (depth !== range.depth) return false;
      break;
    }
  }
  const listPos = $from.before(range.depth);
  const previousList = state.doc.resolve(listPos).nodeBefore;
  if (!previousList || !["bulletList", "orderedList"].includes(previousList.type.name)) return false;
  const parent = previousList.lastChild;
  if (!parent || parent.type.name !== "listItem"
    || !parent.canReplaceWith(parent.childCount, parent.childCount, range.parent.type)) return false;
  if (!dispatch) return true;

  const tr = closeHistory(state.tr);
  // Split off unselected following tasks before moving the selected prefix.
  // Native steps map selections, marks and bookmarks through both operations.
  if (range.endIndex < range.parent.childCount) tr.split(range.end, 1);
  const tasks = tr.doc.nodeAt(listPos)!;
  const expandedParent = parent.attrs.collapsed === true
    ? parent.type.create({ ...parent.attrs, collapsed: false }, parent.content, parent.marks)
    : parent;
  const list = previousList.copy(previousList.content.replaceChild(previousList.childCount - 1, expandedParent));
  const previousPos = listPos - previousList.nodeSize;
  tr.step(new ReplaceAroundStep(
    previousPos, listPos + tasks.nodeSize, listPos, listPos + tasks.nodeSize,
    new Slice(Fragment.from(list), 0, 0), list.nodeSize - 2,
  ));
  const afterList = previousPos + list.nodeSize + tasks.nodeSize;
  const following = tr.doc.nodeAt(afterList);
  // Converting the middle item to a todo split its original list in two.
  // Join only matching lists once the intervening todos have been indented.
  if (following?.sameMarkup(previousList) && canJoin(tr.doc, afterList)) tr.join(afterList);
  dispatch(tr.scrollIntoView());
  return true;
};

/** Sinks list items without losing list attributes or selected block content. */
export const sinkListItemPreservingAttrs = (
  state: EditorState,
  dispatch: ((transaction: Transaction) => void) | undefined,
): boolean => {
  if (sinkTasksIntoPreviousList(state, dispatch)) return true;
  if (sinkSelectedBlocksIntoTask(state, dispatch)) return true;
  let listItemDepth = -1;
  for (let depth = state.selection.$from.depth; depth > 0; depth -= 1) {
    const name = state.selection.$from.node(depth).type.name;
    if (name === "listItem" || name === "taskItem") {
      listItemDepth = depth;
      break;
    }
  }
  if (listItemDepth < 1) return false;

  const itemType = state.selection.$from.node(listItemDepth).type;
  const { $from, $to } = state.selection;
  const range = $from.blockRange($to, (node) => node.childCount > 0 && node.firstChild?.type === itemType);
  if (!range) return false;
  const startIndex = range.startIndex;
  if (startIndex === 0) return false;
  const parent = range.parent;
  const nodeBefore = parent.child(startIndex - 1);
  if (nodeBefore.type !== itemType) return false;

  const currentItem = parent.child(startIndex);
  if (
    itemType.name === "taskItem"
    && state.selection.empty
    && currentItem.childCount === 1
    && currentItem.firstChild?.content.size === 0
    && nodeBefore.childCount > 1
    && nodeBefore.attrs.collapsed !== true
  ) {
    if (!dispatch) return true;
    const titleSize = nodeBefore.firstChild!.nodeSize;
    const hasLeadingList = nodeBefore.child(1).type === parent.type;
    const content = hasLeadingList ? nodeBefore.content : nodeBefore.content.cut(0, titleSize)
      .append(Fragment.from(parent.type.create(parent.attrs)))
      .append(nodeBefore.content.cut(titleSize));
    const tr = state.tr.step(new ReplaceAroundStep(
      range.start - nodeBefore.nodeSize,
      range.end,
      range.start,
      range.end,
      new Slice(Fragment.from(nodeBefore.copy(content)), 0, 0),
      titleSize + 2,
    ));
    dispatch(tr.scrollIntoView());
    return true;
  }

  if (dispatch) {
    const nestedBefore = Boolean(nodeBefore.lastChild && nodeBefore.lastChild.type === parent.type);
    const inner = Fragment.from(nestedBefore ? itemType.create() : null);
    const slice = new Slice(
      Fragment.from(itemType.create(null, Fragment.from(parent.type.create(parent.attrs, inner)))),
      nestedBefore ? 3 : 1,
      0,
    );
    const { start: before, end: after } = range;
    const transaction = state.tr;
    if (nodeBefore.attrs.collapsed === true) {
      transaction.setNodeAttribute(before - nodeBefore.nodeSize, "collapsed", false);
    }
    transaction.step(new ReplaceAroundStep(before - (nestedBefore ? 3 : 1), after, before, after, slice, 1, true));
    dispatch(transaction.scrollIntoView());
  }
  return true;
};

/**
 * Toggles an ordinary list item or task item with sub-content.
 * Keep the existing command name for callers on every editor surface.
 */
export const toggleTaskItemCollapseAtSelection = (
  state: EditorState,
  dispatch: ((transaction: Transaction) => void) | undefined,
  position?: number,
): boolean => {
  const { selection } = state;
  let taskItemPos = position ?? -1;
  let taskItemNode: ProseMirrorNode | null = position === undefined ? null : state.doc.nodeAt(position);

  if (position === undefined) {
    for (let depth = selection.$from.depth; depth > 0; depth -= 1) {
      const node = selection.$from.node(depth);
      if (node.type.name === "taskItem" || node.type.name === "listItem") {
        taskItemPos = selection.$from.before(depth);
        taskItemNode = node;
        break;
      }
    }
  }

  if (!taskItemNode || !["taskItem", "listItem"].includes(taskItemNode.type.name) || taskItemPos < 0) {
    return false;
  }

  if (taskItemNode.childCount <= 1) {
    return false;
  }

  if (!dispatch) {
    return true;
  }

  const collapsed = !(taskItemNode.attrs.collapsed === true);
  const tr = state.tr.setNodeMarkup(taskItemPos, undefined, { ...taskItemNode.attrs, collapsed });
  const hiddenFrom = taskItemPos + 1 + taskItemNode.firstChild!.nodeSize;
  const hiddenTo = taskItemPos + taskItemNode.nodeSize - 1;
  if (collapsed && selection.from < hiddenTo && selection.to >= hiddenFrom) {
    tr.setSelection(TextSelection.create(tr.doc, hiddenFrom - 1));
  }
  dispatch(tr.setMeta("addToHistory", false));
  return true;
};

/** Content offset of a list item's child block at `index` (relative to the item's content start). */
const offsetOfChildren = (item: ProseMirrorNode, index: number) => {
  let offset = 0;
  for (let child = 0; child < index; child += 1) offset += item.child(child).nodeSize;
  return offset;
};

/** Add an empty todo below the list item containing the current selection. */
export const addChildTaskItemAtSelection = (
  state: EditorState,
  dispatch: ((transaction: Transaction) => void) | undefined,
): boolean => {
  const { selection, schema } = state;
  if (!selection.empty || selection.$from.parent.type.spec.code) return false;

  let itemDepth = -1;
  for (let depth = selection.$from.depth; depth > 0; depth -= 1) {
    const name = selection.$from.node(depth).type.name;
    if (name === "listItem" || name === "taskItem") {
      itemDepth = depth;
      break;
    }
  }

  const taskListType = schema.nodes.taskList;
  const taskItemType = schema.nodes.taskItem;
  const paragraphType = schema.nodes.paragraph;
  if (itemDepth < 1 || !taskListType || !taskItemType || !paragraphType) return false;

  const item = selection.$from.node(itemDepth);
  if (item.childCount === 0 || item.firstChild?.type !== paragraphType) return false;
  if (!dispatch) return true;

  const itemPos = selection.$from.before(itemDepth);
  let nestedListIndex = -1;
  for (let index = 1; index < item.childCount; index += 1) {
    if (item.child(index).type === taskListType) {
      nestedListIndex = index;
      break;
    }
  }

  const newTask = taskItemType.create({ checked: false, collapsed: false }, paragraphType.create());
  let tr = state.tr;
  if (item.attrs.collapsed === true) {
    tr = tr.setNodeMarkup(itemPos, undefined, { ...item.attrs, collapsed: false });
  }

  let cursor: number;
  if (nestedListIndex >= 0) {
    const nestedList = item.child(nestedListIndex);
    const listPos = itemPos + 1 + offsetOfChildren(item, nestedListIndex);
    const childPos = listPos + 1;
    tr = tr.insert(childPos, newTask);
    cursor = childPos + 2;
    if (nestedList.attrs.numbered === true) {
      tr.setNodeAttribute(listPos, "numbered", true);
    }
  } else {
    const parentList = itemDepth > 1 ? selection.$from.node(itemDepth - 1) : null;
    const listAttrs = parentList?.type === taskListType && parentList.attrs.numbered === true ? { numbered: true } : undefined;
    const nestedList = taskListType.create(listAttrs, newTask);
    const listPos = itemPos + 1 + item.firstChild.nodeSize;
    tr = tr.insert(listPos, nestedList);
    cursor = listPos + 3;
  }

  tr.setSelection(TextSelection.create(tr.doc, cursor));
  tr.setStoredMarks([]);
  dispatch(tr.scrollIntoView());
  return true;
};

/**
 * Splits the current taskItem into a new sibling taskItem while ensuring that:
 * 1. The new taskItem does NOT inherit inline marks (such as textStyle backgroundColor, color, fontSize, bold, italic).
 * 2. tr.setStoredMarks([]) is cleared so that any typing in the new task item begins clean without formatting.
 * 3. Attributes such as checked: false and collapsed: false are reset on the new taskItem.
 * 4. Splitting a task's leading paragraph keeps its existing sub-content on the original item.
 * 5. Enter at the end of an expanded parent's title inserts a child task before its existing children.
 * 6. Enter inside a direct sub-paragraph keeps the new line on the same task (including after inline attachments).
 */
export const splitTaskItemWithoutInheritedMarks = (
  state: EditorState,
  dispatch: ((transaction: Transaction) => void) | undefined,
): boolean => {
  const { selection } = state;
  if (selection.$from.parent.type.spec.code) return false;
  let taskItemDepth = -1;
  for (let depth = selection.$from.depth; depth > 0; depth -= 1) {
    if (selection.$from.node(depth).type.name === "taskItem") {
      taskItemDepth = depth;
      break;
    }
  }
  if (taskItemDepth < 1) return false;

  const taskItem = selection.$from.node(taskItemDepth);
  const inLeadingTitle = selection.$from.depth === taskItemDepth + 1
    && selection.$from.index(taskItemDepth) === 0
    && selection.$from.parent.type === state.schema.nodes.paragraph
    && selection.$from.sameParent(selection.$to);

  if (inLeadingTitle && taskItem.childCount > 1 && taskItem.attrs.collapsed !== true) {
    // Enter at the end of an expanded parent's title inserts an empty first
    // child into the existing sub-list without moving descendants or attachments.
    const subListIndex = taskItem.childCount >= 2 && taskItem.child(1).type.name === "taskList"
      ? 1
      : taskItem.lastChild?.type.name === "taskList" ? taskItem.childCount - 1 : -1;
    if (selection.empty && selection.from === selection.$from.end() && subListIndex >= 0) {
      if (!dispatch) return true;
      const subListPos = selection.$from.before(taskItemDepth) + 1 + offsetOfChildren(taskItem, subListIndex);
      const newChild = taskItem.type.create(
        { checked: false, collapsed: false },
        state.schema.nodes.paragraph.create(),
      );
      const firstChildPos = subListPos + 1;
      const tr = state.tr.insert(firstChildPos, newChild);
      const cursor = firstChildPos + 2;
      tr.setSelection(TextSelection.create(tr.doc, cursor));
      tr.setStoredMarks([]);
      dispatch(tr.scrollIntoView());
      return true;
    }
  }

  // Enter at the very start of a task title must not orphan its children:
  // insert an empty sibling above the task so the title moves down together
  // with its sub-list instead of leaving the children on an empty parent.
  if (
    inLeadingTitle
    && taskItem.childCount > 1
    && selection.empty
    && selection.$from.parentOffset === 0
    && selection.$from.parent.content.size > 0
  ) {
    if (!dispatch) return true;
    const sibling = taskItem.type.create(
      { checked: false, collapsed: false },
      state.schema.nodes.paragraph.create(),
    );
    const itemPos = selection.$from.before(taskItemDepth);
    const tr = state.tr.insert(itemPos, sibling);
    const cursor = itemPos + 2;
    tr.setSelection(TextSelection.create(tr.doc, cursor));
    tr.setStoredMarks([]);
    dispatch(tr.scrollIntoView());
    return true;
  }

  if (inLeadingTitle && taskItem.childCount > 1) {
    if (!dispatch) return true;

    // A title split must not reparent the task's existing descendants.
    const paragraph = selection.$from.parent;
    const remainingTitle = paragraph.content.cut(selection.$to.parentOffset);
    const sibling = taskItem.type.create(
      { checked: false, collapsed: false },
      state.schema.nodes.paragraph.create(null, remainingTitle),
    );
    const tr = state.tr.delete(selection.from, selection.$from.end());
    const siblingPos = tr.mapping.map(selection.$from.after(taskItemDepth));
    tr.insert(siblingPos, sibling);
    const cursor = siblingPos + 2;
    tr.setSelection(TextSelection.create(tr.doc, cursor));
    tr.removeMark(cursor, cursor + remainingTitle.size);
    tr.setStoredMarks([]);
    dispatch(tr.scrollIntoView());
    return true;
  }

  // If the cursor is inside an empty textblock, let consecutive list enter handle it
  if (
    selection.empty
    && selection.$from.parent.isTextblock
    && selection.$from.parent.content.size === 0
  ) {
    return false;
  }

  const taskItemType = selection.$from.node(taskItemDepth).type;
  const paragraphType = state.schema.nodes.paragraph;
  // Only a title split creates a sibling task. Body paragraphs (including
  // inline file/PDF attachments) split in place, so Tab acts on the new line.
  const inSubParagraph = selection.$from.depth === taskItemDepth + 1
    && selection.$from.index(taskItemDepth) > 0
    && selection.$from.parent.type === paragraphType
    && selection.$from.sameParent(selection.$to);
  const splitDepth = inSubParagraph ? 1 : 2;
  const typesAfter = inSubParagraph ? undefined : [
    { type: taskItemType, attrs: { checked: false, collapsed: false } },
    { type: paragraphType, attrs: {} },
  ];

  if (!canSplit(state.tr.doc, selection.from, splitDepth, typesAfter)) {
    return false;
  }

  if (!dispatch) return true;

  const tr = state.tr;
  if (!selection.empty) {
    tr.delete(selection.from, selection.to);
  }

  tr.split(tr.selection.from, splitDepth, typesAfter);

  // Clear stored marks so newly typed characters in the new task item do not inherit previous marks (like background color)
  tr.setStoredMarks([]);

  // If text was split mid-string, clean any marks that were carried over to the new item
  const $newPos = tr.selection.$from;
  const newParent = $newPos.parent;
  if (!inSubParagraph && newParent.isTextblock && newParent.content.size > 0 && state.schema.marks) {
    const parentStart = $newPos.start();
    const parentEnd = $newPos.end();
    for (const markType of Object.values(state.schema.marks)) {
      tr.removeMark(parentStart, parentEnd, markType);
    }
  }

  dispatch(tr.scrollIntoView());
  return true;
};
