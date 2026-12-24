import { describe, expect, test } from "bun:test";
import { getSchema } from "@tiptap/core";
import { history, undo } from "@tiptap/pm/history";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { createEdgeEverDocumentExtensions } from "./document-extensions.ts";
import { handleConsecutiveListEnter, sinkListItemPreservingAttrs, splitTaskItemWithoutInheritedMarks, toggleTaskItemCollapseAtSelection, addChildTaskItemAtSelection } from "./list-shortcuts.ts";

const schema = getSchema(createEdgeEverDocumentExtensions({ mathematics: [] }));
const paragraph = (text = "", marks = []) => schema.nodes.paragraph.create(
  null,
  text ? schema.text(text, marks) : null,
);
const task = (text, attrs = {}, children = [], marks = []) => schema.nodes.taskItem.create(
  attrs,
  [paragraph(text, marks), ...children],
);
const taskList = (items) => schema.nodes.taskList.create({ numbered: true }, items);
const nearestTaskItem = ($pos) => {
  for (let depth = $pos.depth; depth > 0; depth -= 1) {
    if ($pos.node(depth).type.name === "taskItem") return $pos.node(depth);
  }
  throw new Error("no taskItem around the selection");
};
// Walks out to the nearest taskItem ancestor that owns a taskList child
// (i.e. the parent whose sub-list the caret sits in).
const enclosingParentTaskItem = ($pos) => {
  for (let depth = $pos.depth; depth > 0; depth -= 1) {
    const node = $pos.node(depth);
    if (node.type.name === "taskItem") {
      let hasList = false;
      node.forEach((child) => { if (child.type.name === "taskList") hasList = true; });
      if (hasList) return node;
    }
  }
  throw new Error("no parent taskItem around the selection");
};

const createState = ({ title = "Parent", nested = false, attrs = {}, marks = [] } = {}) => {
  const parent = task(title, { collapsed: true, ...attrs }, [
    taskList([
      task("Child", { checked: true }, [taskList([task("Grandchild", { rejected: true })])]),
    ]),
    paragraph("Child details"),
  ], marks);
  const list = taskList([parent, task("Following sibling")]);
  const doc = schema.nodes.doc.create(null, nested ? taskList([task("Outer parent", {}, [list])]) : list);
  let cursor;
  doc.descendants((node, pos) => {
    if (node === parent) cursor = pos + 2 + title.length;
  });
  return EditorState.create({ doc, selection: TextSelection.create(doc, cursor), plugins: [history()] });
};

const enter = (state) => {
  let next = state;
  const dispatch = (transaction) => { next = state.apply(transaction); };
  const handled = handleConsecutiveListEnter(state, dispatch)
    || splitTaskItemWithoutInheritedMarks(state, dispatch);
  expect(handled).toBe(true);
  next.doc.check();
  return next;
};

describe("Enter on collapsed task items", () => {
  for (const nested of [false, true]) {
    test(`creates a ${nested ? "nested" : "root"} sibling while keeping hidden descendants on the collapsed parent`, () => {
      const state = createState({ nested });
      const originalParent = state.selection.$from.node(-1);
      const originalFollowing = state.selection.$from.node(-2).lastChild;
      const depth = state.selection.$from.depth;
      const next = enter(state);
      const list = next.selection.$from.node(-2);

      expect(next.selection.$from.depth).toBe(depth);
      expect(next.selection.$from.index(depth - 2)).toBe(1);
      expect(next.selection.$from.parentOffset).toBe(0);
      expect(list.attrs.numbered).toBe(true);
      expect(list.childCount).toBe(3);
      expect(list.firstChild.eq(originalParent)).toBe(true);
      expect(list.lastChild.eq(originalFollowing)).toBe(true);
      expect(list.child(1).eq(task(""))).toBe(true);

      let restored;
      expect(undo(next, (transaction) => { restored = next.apply(transaction); })).toBe(true);
      expect(restored.doc.eq(state.doc)).toBe(true);
      expect(restored.selection.eq(state.selection)).toBe(true);
    });
  }

  test("creates a sibling even when the collapsed task title is empty", () => {
    const state = createState({ title: "" });
    const originalParent = state.doc.firstChild.firstChild;
    const next = enter(state);
    expect(next.doc.firstChild.childCount).toBe(3);
    expect(next.doc.firstChild.firstChild.eq(originalParent)).toBe(true);
    expect(next.selection.$from.node(-1).eq(task(""))).toBe(true);
  });

  for (const attrs of [{ checked: true }, { rejected: true }]) {
    test(`new siblings reset ${Object.keys(attrs)[0]} and inline formatting`, () => {
      const marks = [schema.marks.bold.create(), schema.marks.textStyle.create({ color: "#ff0000" })];
      const state = createState({ attrs, marks });
      const next = enter(state);
      expect(next.doc.firstChild.firstChild.eq(state.doc.firstChild.firstChild)).toBe(true);
      expect(next.selection.$from.node(-1).attrs).toMatchObject({ checked: false, rejected: false, collapsed: false });
      expect(next.storedMarks).toEqual([]);
      const typed = next.apply(next.tr.insertText("New task"));
      expect(typed.selection.$from.node(-1).eq(task("New task"))).toBe(true);
    });
  }

  test.each([
    [3, 3, "Par", "ent"],
    [2, 4, "Pa", "nt"],
  ])("splits the visible title at %i..%i without moving hidden children", (from, to, before, after) => {
    let state = createState({ marks: [schema.marks.bold.create()] });
    const start = state.selection.$from.start();
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, start + from, start + to)));
    const originalParent = state.doc.firstChild.firstChild;
    const next = enter(state);
    const parent = next.doc.firstChild.firstChild;
    expect(parent.firstChild.textContent).toBe(before);
    expect(parent.attrs).toEqual(originalParent.attrs);
    expect(parent.content.cut(parent.firstChild.nodeSize).eq(originalParent.content.cut(originalParent.firstChild.nodeSize))).toBe(true);
    expect(next.selection.$from.node(-1).eq(task(after))).toBe(true);
    expect(next.selection.$from.parentOffset).toBe(0);
  });

  for (const nested of [false, true]) {
    test(`Enter at the very start of a ${nested ? "nested " : ""}task title inserts an empty sibling above and keeps its children`, () => {
      const state = createState({ nested });
      const originalParent = nearestTaskItem(state.selection.$from);
      const titleStart = state.selection.$from.start();
      const atStart = state.apply(state.tr.setSelection(TextSelection.create(state.doc, titleStart)));
      const next = enter(atStart);
      const list = nearestTaskItem(next.selection.$from) && next.selection.$from.node(-2);
      // The cursor sits in the new empty task above the original one.
      const empty = nearestTaskItem(next.selection.$from);
      expect(empty.eq(task(""))).toBe(true);
      expect(empty.attrs).toMatchObject({ checked: false, collapsed: false });
      expect(next.selection.$from.parentOffset).toBe(0);
      expect(next.storedMarks).toEqual([]);
      expect(list.type.name).toBe("taskList");
      expect(list.childCount).toBe(atStart.selection.$from.node(-2).childCount + 1);
      expect(list.firstChild.eq(empty)).toBe(true);
      expect(list.child(1).eq(originalParent)).toBe(true);
      expect(list.child(1).firstChild.textContent).toBe("Parent");
      expect(list.child(1).content.cut(list.child(1).firstChild.nodeSize)
        .eq(originalParent.content.cut(originalParent.firstChild.nodeSize))).toBe(true);
      expect(list.lastChild.textContent).toBe("Following sibling");
      next.doc.check();
    });
  }

  test("command availability does not dispatch or mutate the document", () => {
    const state = createState();
    const originalDoc = state.doc.toJSON();
    expect(splitTaskItemWithoutInheritedMarks(state, undefined)).toBe(true);
    expect(state.doc.toJSON()).toEqual(originalDoc);
  });

  test("expanded task items keep their existing descendants when splitting the title", () => {
    const state = createState({ attrs: { collapsed: false } });
    const previous = state.doc.firstChild.firstChild;
    const next = enter(state);
    const list = next.doc.firstChild;
    // Expanded + title end: Enter inserts the first child before the kept descendants (see below).
    expect(list.childCount).toBe(2);
    expect(list.firstChild.firstChild.eq(previous.firstChild)).toBe(true);
    expect(list.lastChild.eq(state.doc.firstChild.lastChild)).toBe(true);
    expect(list.firstChild.child(1).childCount).toBe(previous.child(1).childCount + 1);
  });

  describe("Enter at the end of an expanded parent title", () => {
    const expandedState = ({ nested = false, subListLast = false, cursorAtEnd = true } = {}) => {
      const children = subListLast
        ? [paragraph("Child details"), taskList([task("Child", { checked: true })])]
        : [taskList([task("Child", { checked: true }, [taskList([task("Grandchild")])])]), paragraph("Child details")];
      const parent = task("Parent", { collapsed: false }, children);
      const list = taskList([parent, task("Following sibling")]);
      const doc = schema.nodes.doc.create(null, nested ? taskList([task("Outer", {}, [list])]) : list);
      let cursor;
      doc.descendants((node, pos) => { if (node === parent) cursor = pos + 2 + (cursorAtEnd ? "Parent".length : 3); });
      return EditorState.create({ doc, selection: TextSelection.create(doc, cursor), plugins: [history()] });
    };

    for (const nested of [false, true]) {
      test(`prepends a child task before the existing children instead of a ${nested ? "nested " : ""}sibling`, () => {
        const state = expandedState({ nested });
        const parentBefore = nearestTaskItem(state.selection.$from);
        const depth = state.selection.$from.depth;
        const next = enter(state);
        const parent = enclosingParentTaskItem(next.selection.$from);

        expect(next.selection.$from.depth).toBe(depth + 2);
        expect(next.selection.$from.parentOffset).toBe(0);
        expect(next.selection.$from.node(-1).eq(task(""))).toBe(true);
        expect(next.selection.$from.node(-1).attrs).toMatchObject({ checked: false, collapsed: false });
        expect(next.selection.$from.index(next.selection.$from.depth - 2)).toBe(0);
        expect(next.storedMarks).toEqual([]);
        // Existing children and their subtrees stay unchanged and in order;
        // only a new first child is inserted into the existing sub-list.
        expect(parent.childCount).toBe(parentBefore.childCount);
        parent.content.forEach((child, _offset, index) => {
          const before = parentBefore.child(index);
          if (index === 1) {
            expect(child.childCount).toBe(before.childCount + 1);
            expect(child.type === before.type).toBe(true);
            expect(child.attrs).toEqual(before.attrs);
            for (let i = 0; i < before.childCount; i += 1) expect(child.child(i + 1).eq(before.child(i))).toBe(true);
          } else {
            expect(child.eq(before)).toBe(true);
          }
        });
        expect(parent.child(1).firstChild.eq(task(""))).toBe(true);
        expect(nearestTaskItem(next.selection.$from)).toBe(parent.child(1).firstChild);
        next.doc.check();

        const typed = next.apply(next.tr.insertText("New child"));
        expect(nearestTaskItem(typed.selection.$from).eq(task("New child"))).toBe(true);
        expect(typed.selection.$from.node(-1).eq(task("New child"))).toBe(true);

        let restored;
        expect(undo(next, (transaction) => { restored = next.apply(transaction); })).toBe(true);
        expect(restored.doc.eq(state.doc)).toBe(true);
        expect(restored.selection.eq(state.selection)).toBe(true);
      });
    }

    test("prepends before existing children even when a trailing paragraph follows them", () => {
      const state = expandedState();
      const next = enter(state);
      const parent = enclosingParentTaskItem(next.selection.$from);
      expect(parent.child(1).type.name).toBe("taskList");
      expect(parent.child(1).childCount).toBe(2);
      expect(parent.child(1).firstChild.eq(task(""))).toBe(true);
      expect(parent.child(1).lastChild.eq(nearestTaskItem(state.selection.$from).child(1).firstChild)).toBe(true);
      expect(parent.child(2).type.name).toBe("paragraph");
      expect(parent.child(2).textContent).toBe("Child details");
      expect(next.selection.$from.node(-2)).toBe(parent.child(1));
    });

    test("prepends before existing children when the sub-list is the last block", () => {
      const state = expandedState({ subListLast: true });
      const next = enter(state);
      const parent = enclosingParentTaskItem(next.selection.$from);
      expect(parent.child(1).textContent).toBe("Child details");
      expect(parent.child(2).type.name).toBe("taskList");
      expect(parent.child(2).childCount).toBe(2);
      expect(parent.child(2).firstChild.eq(task(""))).toBe(true);
      expect(parent.child(2).lastChild.eq(nearestTaskItem(state.selection.$from).child(2).firstChild)).toBe(true);
    });

    test("mid-title and collapsed-title Enters keep creating siblings", () => {
      const mid = expandedState({ cursorAtEnd: false });
      const midNext = enter(mid);
      expect(midNext.selection.$from.depth).toBe(mid.selection.$from.depth);
      expect(midNext.selection.$from.node(-1).eq(task("ent"))).toBe(true);
      expect(midNext.doc.firstChild.childCount).toBe(3);

      const collapsed = createState({ attrs: { collapsed: true } });
      const collapsedNext = enter(collapsed);
      expect(collapsedNext.selection.$from.depth).toBe(collapsed.selection.$from.depth);
      expect(collapsedNext.doc.firstChild.childCount).toBe(3);
    });

    test("command availability does not dispatch or mutate the document", () => {
      const state = expandedState();
      const original = state.doc.toJSON();
      expect(splitTaskItemWithoutInheritedMarks(state, undefined)).toBe(true);
      expect(state.doc.toJSON()).toEqual(original);
    });
  });

  test("consecutive Enter on an empty last child still creates a sub-content paragraph", () => {
    const state = createState({ attrs: { collapsed: false } });
    const originalParent = state.doc.firstChild.firstChild;
    const originalSibling = state.doc.firstChild.lastChild;
    // This empty child follows an existing child, as if Enter was pressed at
    // that child's title end; inserting from the parent now uses the first slot.
    const emptyChild = task("");
    const parent = originalParent.copy(originalParent.content.replaceChild(1,
      originalParent.child(1).copy(originalParent.child(1).content.addToEnd(emptyChild)),
    ));
    const doc = schema.nodes.doc.create(null, taskList([parent, originalSibling]));
    let cursor;
    doc.descendants((node, pos) => { if (node === emptyChild) cursor = pos + 2; });
    const fresh = EditorState.create({ doc, selection: TextSelection.create(doc, cursor), plugins: [history()] });
    let subContent;
    expect(handleConsecutiveListEnter(fresh, (transaction) => {
      subContent = fresh.apply(transaction);
    })).toBe(true);

    expect(subContent.doc.firstChild.childCount).toBe(2);
    const updatedParent = subContent.doc.firstChild.firstChild;
    expect(updatedParent.attrs.collapsed).toBe(false);
    expect(updatedParent.firstChild.eq(originalParent.firstChild)).toBe(true);
    const subList = updatedParent.child(1);
    expect(subList.childCount).toBe(originalParent.child(1).childCount);
    const mergedChild = subList.lastChild;
    expect(mergedChild.firstChild.textContent).toBe("Child");
    expect(mergedChild.child(1).type.name).toBe("paragraph");
    expect(mergedChild.child(1).content.size).toBe(0);
    expect(mergedChild.child(2).eq(originalParent.child(1).lastChild.child(1))).toBe(true);
    expect(updatedParent.child(2).eq(originalParent.child(2))).toBe(true);
    expect(subContent.doc.firstChild.lastChild.eq(originalSibling)).toBe(true);
    expect(subContent.selection.$from.parent).toBe(mergedChild.child(1));
    expect(subContent.selection.$from.parentOffset).toBe(0);
    subContent.doc.check();

    let restored;
    expect(undo(subContent, (transaction) => { restored = subContent.apply(transaction); })).toBe(true);
    expect(restored.doc.eq(fresh.doc)).toBe(true);
  });

  test("Tab expands a collapsed parent when sinking a new sibling task into it", () => {
    const state = createState();
    const { doc, selection } = enter(state);
    const createdSibling = EditorState.create({ doc, selection, plugins: [history()] });
    let next;

    expect(sinkListItemPreservingAttrs(createdSibling, (transaction) => {
      next = createdSibling.apply(transaction);
    })).toBe(true);

    const originalParent = doc.firstChild.firstChild;
    const parent = next.doc.firstChild.firstChild;
    expect(parent.attrs).toEqual({ ...originalParent.attrs, collapsed: false });
    expect(parent.content.cut(0, originalParent.content.size).eq(originalParent.content)).toBe(true);
    expect(parent.lastChild.attrs.numbered).toBe(true);
    expect(parent.lastChild.firstChild.eq(task(""))).toBe(true);
    expect(next.selection.$from.node(-1)).toBe(parent.lastChild.firstChild);
    expect(next.doc.firstChild.child(1).eq(doc.firstChild.lastChild)).toBe(true);
    next.doc.check();

    let restored;
    expect(undo(next, (transaction) => { restored = next.apply(transaction); })).toBe(true);
    expect(restored.doc.eq(doc)).toBe(true);
    expect(restored.selection.eq(selection)).toBe(true);
  });
});

describe("task hierarchy and selected content", () => {
  for (const nested of [false, true]) {
    test(`Tab sinks a fresh sibling before existing ${nested ? "nested " : ""}children without making them grandchildren`, () => {
      // A sibling created from a collapsed title (or by Tab-out) sits right after
      // an expanded parent; Tab must tuck it into the parent's sub-list head.
      const state = createState({ nested, attrs: { collapsed: false } });
      const originalParent = state.selection.$from.node(-1);
      const originalFollowing = state.selection.$from.node(-2).lastChild;
      const innerList = taskList([originalParent, task(""), originalFollowing]);
      const doc = nested
        ? schema.nodes.doc.create(null, taskList([task("Outer", {}, [innerList])]))
        : schema.nodes.doc.create(null, innerList);
      let freshPos;
      doc.descendants((node, pos) => { if (node.textContent === "" && node.type.name === "taskItem" && node.childCount === 1) freshPos = pos + 2; });
      const current = EditorState.create({ doc, selection: TextSelection.create(doc, freshPos), plugins: [history()] });
      let next;
      expect(sinkListItemPreservingAttrs(current, undefined)).toBe(true);
      expect(sinkListItemPreservingAttrs(current, tr => { next = current.apply(tr); })).toBe(true);
      const parent = next.selection.$from.node(-3);
      const children = parent.child(1);
      expect(parent.firstChild.eq(originalParent.firstChild)).toBe(true);
      expect(parent.attrs).toEqual(originalParent.attrs);
      expect(children.attrs.numbered).toBe(true);
      expect(children.firstChild.eq(task(""))).toBe(true);
      expect(children.child(1).eq(originalParent.child(1).firstChild)).toBe(true);
      expect(parent.child(2).eq(originalParent.child(2))).toBe(true);
      expect(next.selection.$from.node(-1)).toBe(children.firstChild);
      expect(next.selection.$from.parentOffset).toBe(0);
      next.doc.check();
      let restored;
      expect(undo(next, tr => { restored = next.apply(tr); })).toBe(true);
      expect(restored.doc.eq(doc)).toBe(true);
    });
  }

  test("an empty expanded task with descendants gains a child instead of merging into its previous sibling", () => {
    const state = createState({ title: "", attrs: { collapsed: false } });
    const previous = task("Before");
    const parent = state.doc.firstChild.firstChild;
    const doc = schema.nodes.doc.create(null, taskList([previous, parent, state.doc.firstChild.lastChild]));
    const current = EditorState.create({ doc, selection: TextSelection.create(doc, previous.nodeSize + 3) });
    expect(handleConsecutiveListEnter(current, undefined)).toBe(false);
    const next = enter(current);
    expect(next.doc.firstChild.childCount).toBe(3);
    expect(next.doc.firstChild.child(0).eq(previous)).toBe(true);
    // The empty title is kept as-is; only a first child task is inserted.
    expect(next.doc.firstChild.child(1).firstChild.eq(parent.firstChild)).toBe(true);
    expect(next.doc.firstChild.child(1).child(1).childCount).toBe(parent.child(1).childCount + 1);
    expect(next.selection.$from.node(-1).eq(task(""))).toBe(true);
  });

  for (const collapsed of [false, true]) {
    test(`Tab moves selected blocks under the preceding task (collapsed: ${collapsed})`, () => {
      const parent = task("Parent", { collapsed, checked: true }, [taskList([task("Existing child")])]);
      const first = paragraph("Selected first", [schema.marks.bold.create()]);
      const second = paragraph("Selected second");
      const following = paragraph("Unselected");
      const list = taskList([parent]);
      const doc = schema.nodes.doc.create(null, [list, first, second, following]);
      const from = list.nodeSize + 2;
      const to = list.nodeSize + first.nodeSize + second.nodeSize - 2;
      const state = EditorState.create({ doc, selection: TextSelection.create(doc, from, to), plugins: [history()] });
      let next;
      expect(sinkListItemPreservingAttrs(state, undefined)).toBe(true);
      expect(sinkListItemPreservingAttrs(state, tr => { next = state.apply(tr); })).toBe(true);
      const updated = next.doc.firstChild.firstChild;
      expect(next.doc.childCount).toBe(2);
      expect(next.doc.lastChild.eq(following)).toBe(true);
      expect(updated.attrs).toEqual({ ...parent.attrs, collapsed: false });
      expect(updated.child(1).eq(parent.child(1))).toBe(true);
      expect(updated.child(2).eq(first)).toBe(true);
      expect(updated.child(3).eq(second)).toBe(true);
      expect(next.doc.textBetween(next.selection.from, next.selection.to)).toBe(doc.textBetween(from, to));
      next.doc.check();
      let restored;
      expect(undo(next, tr => { restored = next.apply(tr); })).toBe(true);
      expect(restored.doc.eq(doc)).toBe(true);
      expect(restored.selection.eq(state.selection)).toBe(true);
    });
  }

  test("Tab moves a selected group of tasks together with their existing subtrees", () => {
    const first = task("First", { rejected: true }, [taskList([task("Grandchild")])]);
    const second = task("Second", { checked: true });
    const following = task("Following");
    const parent = task("Parent");
    const doc = schema.nodes.doc.create(null, taskList([parent, first, second, following]));
    const from = parent.nodeSize + 3;
    const to = parent.nodeSize + first.nodeSize + second.firstChild.nodeSize + 1;
    const state = EditorState.create({ doc, selection: TextSelection.create(doc, from, to) });
    let next;
    expect(sinkListItemPreservingAttrs(state, tr => { next = state.apply(tr); })).toBe(true);
    expect(next.doc.firstChild.childCount).toBe(2);
    expect(next.doc.firstChild.lastChild.eq(following)).toBe(true);
    const children = next.doc.firstChild.firstChild.lastChild;
    expect(children.attrs.numbered).toBe(true);
    expect(children.childCount).toBe(2);
    expect(children.firstChild.eq(first)).toBe(true);
    expect(children.lastChild.eq(second)).toBe(true);
    next.doc.check();
  });

  test("ordinary paragraphs with no preceding task remain outside task indentation", () => {
    const doc = schema.nodes.doc.create(null, [paragraph("Before"), paragraph("Selected")]);
    const state = EditorState.create({ doc, selection: TextSelection.create(doc, 10, 14) });
    expect(sinkListItemPreservingAttrs(state, undefined)).toBe(false);
  });
});

describe("task folding selection and history", () => {
  test("collapsing a task moves a hidden child caret to the parent title", () => {
    let state = createState({ attrs: { collapsed: false } });
    let childPosition;
    state.doc.descendants((node, position) => {
      if (node.type.name === "paragraph" && node.textContent === "Child") childPosition = position + 2;
    });
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, childPosition)));
    let next;
    expect(toggleTaskItemCollapseAtSelection(state, tr => { next = state.apply(tr); }, 1)).toBe(true);
    expect(next.doc.firstChild.firstChild.attrs.collapsed).toBe(true);
    expect(next.selection.$from.parent.textContent).toBe("Parent");
    expect(next.selection.$from.parentOffset).toBe("Parent".length);
    next.doc.check();
  });

  test("undoing typing does not undo a manually collapsed task", () => {
    const state = createState({ attrs: { collapsed: false } });
    const typed = state.apply(state.tr.insertText(" added"));
    let collapsed;
    expect(toggleTaskItemCollapseAtSelection(typed, tr => { collapsed = typed.apply(tr); })).toBe(true);
    let restored;
    expect(undo(collapsed, tr => { restored = collapsed.apply(tr); })).toBe(true);
    expect(restored.doc.firstChild.firstChild.attrs.collapsed).toBe(true);
    expect(restored.doc.firstChild.firstChild.firstChild.textContent).toBe("Parent");
  });

  test("folding a different task does not move an unrelated caret", () => {
    const state = createState({ attrs: { collapsed: false } });
    const following = state.doc.firstChild.lastChild;
    const cursor = state.doc.content.size - following.nodeSize + 3;
    const current = state.apply(state.tr.setSelection(TextSelection.create(state.doc, cursor)));
    let next;
    expect(toggleTaskItemCollapseAtSelection(current, tr => { next = current.apply(tr); }, 1)).toBe(true);
    expect(next.selection.eq(current.selection)).toBe(true);
  });
});

describe("adding child tasks from mixed list types", () => {
  const nodeAtPath = (doc, path) => path.reduce((node, index) => node.child(index), doc);
  const positionAtPath = (doc, path) => {
    let node = doc;
    let position = 0;
    path.forEach((index, depth) => {
      for (let sibling = 0; sibling < index; sibling += 1) position += node.child(sibling).nodeSize;
      node = node.child(index);
      if (depth < path.length - 1) position += 1;
    });
    return position;
  };
  const replaceAtPath = (node, path, replace) => {
    if (path.length === 0) return replace(node);
    const [index, ...rest] = path;
    return node.copy(node.content.replaceChild(index, replaceAtPath(node.child(index), rest, replace)));
  };

  test.each(["bulletList", "orderedList", "numberedTaskList"])("adds three nested tasks under a %s item without altering other document content", (listType) => {
    const marks = [schema.marks.bold.create()];
    const rootItem = listType === "numberedTaskList"
      ? task("Root", { checked: true, collapsed: false }, [], marks)
      : schema.nodes.listItem.create(null, [paragraph("Root", marks)]);
    const followingItem = listType === "numberedTaskList"
      ? task("Following sibling", { rejected: true })
      : schema.nodes.listItem.create(null, [paragraph("Following sibling")]);
    const list = listType === "numberedTaskList"
      ? schema.nodes.taskList.create({ numbered: true }, [rootItem, followingItem])
      : schema.nodes[listType].create(null, [rootItem, followingItem]);
    const doc = schema.nodes.doc.create(null, [list, paragraph("Outside the list")]);
    const rootPath = [0, 0];
    const rootPosition = positionAtPath(doc, rootPath);
    let state = EditorState.create({
      doc,
      selection: TextSelection.create(doc, rootPosition + 2 + "Root".length),
      plugins: [history()],
    });
    let parentPath = rootPath;

    for (let depth = 0; depth < 3; depth += 1) {
      const beforeDoc = state.doc.toJSON();
      const beforeSelection = state.selection.toJSON();
      const parentList = nodeAtPath(state.doc, parentPath.slice(0, -1));
      const numbered = parentList.type.name === "taskList" && parentList.attrs.numbered === true;
      const nestedTask = task("", { checked: false, collapsed: false });
      const nestedList = schema.nodes.taskList.create({ numbered }, [nestedTask]);
      const expectedDoc = replaceAtPath(state.doc, parentPath, (current) =>
        current.copy(current.content.addToEnd(nestedList)),
      );
      let next;

      expect(addChildTaskItemAtSelection(state, undefined)).toBe(true);
      expect(state.doc.toJSON()).toEqual(beforeDoc);
      expect(state.selection.toJSON()).toEqual(beforeSelection);
      expect(addChildTaskItemAtSelection(state, (transaction) => { next = state.apply(transaction); })).toBe(true);
      expect(next.doc.toJSON()).toEqual(expectedDoc.toJSON());
      expect(nodeAtPath(next.doc, [...parentPath, 1]).attrs.numbered).toBe(numbered);
      const newTaskPath = [...parentPath, 1, 0];
      const newTask = nodeAtPath(next.doc, newTaskPath);
      expect(newTask.type.name).toBe("taskItem");
      expect(newTask.firstChild.textContent).toBe("");
      expect(next.selection.from).toBe(positionAtPath(next.doc, newTaskPath) + 2);
      expect(next.selection.to).toBe(next.selection.from);
      expect(next.selection.$from.parent.type.name).toBe("paragraph");
      expect(next.selection.$from.parentOffset).toBe(0);
      expect(next.storedMarks).toEqual([]);
      next.doc.check();

      let restored;
      expect(undo(next, (transaction) => { restored = next.apply(transaction); })).toBe(true);
      expect(restored.doc.toJSON()).toEqual(beforeDoc);
      expect(restored.selection.toJSON()).toEqual(beforeSelection);

      state = EditorState.create({ doc: next.doc, selection: next.selection, plugins: [history()] });
      parentPath = newTaskPath;
    }
  });
});
