import type { MemoSummary } from "@edgeever/shared";
import { compareMemoSortText, sortMemos, type PinnedMemoSortMode } from "./app-helpers";

export type PinnedMemoDropSide = "before" | "after";
export type PinnedMemoDrop = { memoId: string; side: PinnedMemoDropSide };
export const PINNED_MEMO_DRAG_MIME = "application/x-edgeever-pinned-memo-order";

type Rank = readonly [createdAt: string, memoId: string];
type Memo = Pick<MemoSummary, "id" | "title" | "createdAt" | "updatedAt" | "isPinned">;
export type PinnedMemoOrder = ReadonlyMap<string, Rank>;

export const PINNED_MEMO_SORT_MODES: readonly PinnedMemoSortMode[] = [
  "drag", "updated-desc", "updated-asc", "created-desc", "created-asc", "title-asc", "title-desc",
];
export const isPinnedMemoSortMode = (value: unknown): value is PinnedMemoSortMode =>
  typeof value === "string" && (PINNED_MEMO_SORT_MODES as readonly string[]).includes(value);
export const pinnedMemoSortStorageKey = (scope: string) => `edgeever.pinned-memo-sort:${scope}`;

export const readPinnedMemoSortMode = (key: string): PinnedMemoSortMode => {
  try {
    const value = window.localStorage.getItem(key);
    return isPinnedMemoSortMode(value) ? value : "drag";
  } catch {
    return "drag";
  }
};

export const writePinnedMemoSortMode = (key: string, mode: PinnedMemoSortMode) => {
  try {
    if (mode === "drag") window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, mode);
  } catch {
    // Keep the selected mode in React state for the current session.
  }
};

// The repository paginates pins using the regular sort. Finish loading that
// group before displaying it so changing the regular sort can't swap which
// pins are present on the first page. Keep the repository's own cursor.
export const loadMemoListPageWithPins = async (
  loadPage: (cursor: string | null) => Promise<{ memos: MemoSummary[]; nextCursor: string | null; totalCount: number }>,
  cursor: string | null,
) => {
  const first = await loadPage(cursor);
  if (cursor !== null) return first;
  let page = first;
  let memos: MemoSummary[] | undefined;
  while (page.nextCursor && page.memos.at(-1)?.isPinned) {
    const nextCursor = page.nextCursor;
    page = await loadPage(nextCursor);
    memos ??= [...first.memos];
    for (const memo of page.memos) memos.push(memo);
    if (page.nextCursor === nextCursor) break;
  }
  return memos ? { ...first, memos, nextCursor: page.nextCursor } : first;
};

const rankOf = (memo: Memo, order: PinnedMemoOrder): Rank =>
  order.get(memo.id) ?? [memo.createdAt, memo.id];

export const applyPinnedMemoOrder = <T extends Memo>(
  memos: T[],
  order: PinnedMemoOrder,
  sortMode: PinnedMemoSortMode = "drag",
): T[] => {
  const pinned: T[] = [];
  const unpinned: T[] = [];
  for (const memo of memos) {
    (memo.isPinned ? pinned : unpinned).push(memo);
  }
  if (pinned.length === 0) return memos;

  if (sortMode === "drag") {
    pinned.sort((a, b) => {
      const [aDate, aId] = rankOf(a, order);
      const [bDate, bId] = rankOf(b, order);
      return compareMemoSortText(bDate, aDate)
        || compareMemoSortText(bId, aId)
        || compareMemoSortText(b.id, a.id);
    });
    return [...pinned, ...unpinned];
  }

  // Same comparator as the regular list so title folding, default-title fallback and ID ties stay in parity.
  return [...sortMemos(pinned, sortMode, false), ...unpinned];
};

// Redistribute the existing positions of the affected visible pins. A note
// hidden by search, a notebook filter or pagination keeps its own position.
export const movePinnedMemo = (
  memos: Memo[],
  order: PinnedMemoOrder,
  sourceId: string,
  drop: PinnedMemoDrop,
): PinnedMemoOrder => {
  if (sourceId === drop.memoId) return order;
  const pinned = applyPinnedMemoOrder(memos.filter((memo) => memo.isPinned), order);
  const source = pinned.findIndex((memo) => memo.id === sourceId);
  const target = pinned.findIndex((memo) => memo.id === drop.memoId);
  if (source < 0 || target < 0) return order;

  const insertion = target + Number(drop.side === "after") - Number(source < target);
  if (insertion === source) return order;
  const reordered = [...pinned];
  const [moved] = reordered.splice(source, 1);
  reordered.splice(insertion, 0, moved!);

  const next = new Map(order);
  for (let index = Math.min(source, insertion); index <= Math.max(source, insertion); index++) {
    const memo = reordered[index]!;
    const rank = rankOf(pinned[index]!, order);
    if (rank[0] === memo.createdAt && rank[1] === memo.id) next.delete(memo.id);
    else next.set(memo.id, rank);
  }
  return next;
};

export const remapPinnedMemoOrder = (
  order: PinnedMemoOrder,
  mappings: ReadonlyMap<string, string>,
): PinnedMemoOrder => {
  let changed = false;
  const next = new Map<string, Rank>();
  for (const [id, [date, rankId]] of order) {
    const nextId = mappings.get(id) ?? id;
    const nextRankId = mappings.get(rankId) ?? rankId;
    if (nextId !== id || nextRankId !== rankId) changed = true;
    next.set(nextId, [date, nextRankId]);
  }
  return changed ? next : order;
};

export const pinnedMemoOrderStorageKey = (scope: string) => `edgeever.pinned-memo-order:${scope}`;

export const readPinnedMemoOrder = (key: string): PinnedMemoOrder => {
  const order = new Map<string, Rank>();
  try {
    const entries: unknown = JSON.parse(window.localStorage.getItem(key) ?? "[]");
    if (Array.isArray(entries)) {
      for (const entry of entries) {
        if (Array.isArray(entry) && typeof entry[0] === "string"
          && Array.isArray(entry[1]) && typeof entry[1][0] === "string" && typeof entry[1][1] === "string") {
          order.set(entry[0], [entry[1][0], entry[1][1]]);
        }
      }
    }
  } catch {
    // The default order is usable even if local storage is unavailable.
  }
  return order;
};

export const writePinnedMemoOrder = (key: string, order: PinnedMemoOrder) => {
  try {
    if (order.size === 0) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, JSON.stringify([...order]));
  } catch {
    // Keep the order in React state for the current session.
  }
};
