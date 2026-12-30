import { describe, expect, test } from "bun:test";
import {
  applyPinnedMemoOrder,
  loadMemoListPageWithPins,
  movePinnedMemo,
  pinnedMemoOrderStorageKey,
  readPinnedMemoOrder,
  remapPinnedMemoOrder,
  writePinnedMemoOrder,
} from "./pinned-memo-order";
import { sortMemos } from "./app-helpers";

const memo = (id, title, isPinned, createdDay, updatedDay) => ({
  id, title, isPinned,
  createdAt: `2026-08-0${createdDay}T00:00:00.000Z`,
  updatedAt: `2026-08-0${updatedDay}T00:00:00.000Z`,
});
const a = memo("a", "Alpha", true, 5, 1);
const b = memo("b", "Zulu", true, 4, 5);
const c = memo("c", "Bravo", true, 3, 2);
const d = memo("d", "Delta", false, 1, 4);
const e = memo("e", "Echo", false, 2, 3);
const memos = [a, b, c, d, e];
const ids = (memos) => memos.map((memo) => memo.id);
const emptyOrder = new Map();

describe("pinned memo order", () => {
  test.each(["updated-desc", "updated-asc", "created-desc", "created-asc", "title-asc", "title-desc"])(
    "keeps pins independent of %s and preserves regular memo order",
    (sortMode) => {
      const regular = sortMemos(memos, sortMode);
      const regularIds = ids(regular.filter((memo) => !memo.isPinned));
      expect(ids(applyPinnedMemoOrder(regular, emptyOrder))).toEqual(["a", "b", "c", ...regularIds]);
      const order = movePinnedMemo(memos, emptyOrder, "c", { memoId: "a", side: "before" });
      const edited = regular.map((memo) => memo.id === "c" ? { ...memo, title: "Aardvark", updatedAt: "2026-09-01" } : memo);
      expect(ids(applyPinnedMemoOrder(edited, order))).toEqual(["c", "a", "b", ...regularIds]);
    },
  );

  test("preserves the rank of pins hidden by a filter", () => {
    const filtered = [a, c, d];
    const order = movePinnedMemo(filtered, emptyOrder, "a", { memoId: "c", side: "after" });
    expect(ids(applyPinnedMemoOrder(filtered, order))).toEqual(["c", "a", "d"]);
    expect(ids(applyPinnedMemoOrder(memos, order))).toEqual(["c", "b", "a", "d", "e"]);
    expect(order.has("b")).toBe(false);
  });

  test("ignores invalid drops and drops that would leave the list unchanged", () => {
    for (const [source, target, side] of [
      ["a", "d", "before"], ["d", "a", "after"], ["c", "missing", "after"],
      ["a", "a", "after"], ["a", "b", "before"], ["b", "a", "after"],
    ]) {
      expect(movePinnedMemo(memos, emptyOrder, source, { memoId: target, side })).toBe(emptyOrder);
    }
  });

  test("keeps an edited order when a locally created pin receives its synced ID", () => {
    const datedA = { ...a, createdAt: b.createdAt };
    const order = movePinnedMemo([datedA, b, c], emptyOrder, "c", { memoId: "b", side: "before" });
    const remapped = remapPinnedMemoOrder(order, new Map([["b", "bb"], ["c", "cc"]]));
    expect(ids(applyPinnedMemoOrder([{ ...b, id: "bb" }, datedA, { ...c, id: "cc" }], remapped))).toEqual(["cc", "bb", "a"]);
  });

  test("stores manual positions per workspace and recovers from invalid data", () => {
    const previousWindow = globalThis.window;
    const storage = new Map();
    globalThis.window = { localStorage: {
      setItem: (key, value) => storage.set(key, value),
      getItem: (key) => storage.get(key) ?? null,
      removeItem: (key) => storage.delete(key),
    } };
    try {
      const account = pinnedMemoOrderStorageKey("account");
      const otherAccount = pinnedMemoOrderStorageKey("another-account");
      const order = movePinnedMemo(memos, emptyOrder, "a", { memoId: "c", side: "after" });
      writePinnedMemoOrder(account, order);
      expect(ids(applyPinnedMemoOrder(memos, readPinnedMemoOrder(account)))).toEqual(["b", "c", "a", "d", "e"]);
      expect(readPinnedMemoOrder(otherAccount)).toEqual(emptyOrder);
      storage.set(account, "invalid json");
      expect(readPinnedMemoOrder(account)).toEqual(emptyOrder);
      writePinnedMemoOrder(account, emptyOrder);
      expect(storage.has(account)).toBe(false);
    } finally {
      if (previousWindow === undefined) delete globalThis.window;
      else globalThis.window = previousWindow;
    }
  });
});

describe("memo list pagination with pins", () => {
  test.each([["2", "4"], ["opaque-2", "opaque-4"]])(
    "loads all the initial pins and keeps the next cursor (%s)",
    async (secondCursor, thirdCursor) => {
      const pages = new Map([
        [null, { memos: [b, c], nextCursor: secondCursor, totalCount: 5 }],
        [secondCursor, { memos: [a, d], nextCursor: thirdCursor, totalCount: 5 }],
        [thirdCursor, { memos: [e], nextCursor: null, totalCount: 5 }],
      ]);
      const requested = [];
      const loadPage = async (cursor) => { requested.push(cursor); return pages.get(cursor); };
      expect(await loadMemoListPageWithPins(loadPage, null)).toEqual({
        memos: [b, c, a, d], nextCursor: thirdCursor, totalCount: 5,
      });
      expect(requested).toEqual([null, secondCursor]);
      expect(await loadMemoListPageWithPins(loadPage, thirdCursor)).toEqual(pages.get(thirdCursor));
      expect(requested).toEqual([null, secondCursor, thirdCursor]);
    },
  );
});
