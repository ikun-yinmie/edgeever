import type { QueryClient } from "@tanstack/react-query";
import { type MemoSummary, type Notebook } from "@edgeever/shared";
import { compareMemoSortText, sortMemos, type MemoSortMode } from "./app-helpers";

type ListNotebooksQueryData = { notebooks: Notebook[] };

export type MemoListQueryData = {
  pages: Array<{
    memos: MemoSummary[];
    totalCount: number;
    nextCursor: string | null;
  }>;
  pageParams: unknown[];
};

const memoMatchesFilter = (memo: MemoSummary, filterMode: unknown) => {
  if (filterMode === "tagged") {
    return memo.tags.length > 0;
  }

  if (filterMode === "untagged") {
    return memo.tags.length === 0;
  }

  if (filterMode === "pinned") {
    return memo.isPinned;
  }

  if (filterMode === "no-status") {
    return memo.status == null;
  }

  if (filterMode === "in_progress" || filterMode === "completed" || filterMode === "cancelled") {
    return memo.status === filterMode;
  }

  return true;
};

const memoMatchesStaticListConstraints = (memo: MemoSummary, queryKey: readonly unknown[]) => {
  const [, view, notebookId, , filterMode] = queryKey;
  const notebookIds = Array.isArray(queryKey[6]) ? queryKey[6] : [];
  const tag = typeof queryKey[7] === "string" ? queryKey[7].trim().toLocaleLowerCase() : "";
  const memoView = view === "trash" ? "trash" : "notebook";

  if ((memoView === "trash") !== memo.isDeleted) {
    return false;
  }

  if (
    memoView === "notebook" &&
    typeof notebookId === "string" &&
    notebookId &&
    !(notebookIds.length > 0 ? notebookIds.includes(memo.notebookId) : memo.notebookId === notebookId)
  ) {
    return false;
  }

  if (tag && !memo.tags.some((memoTag) => memoTag.toLocaleLowerCase() === tag)) {
    return false;
  }

  return memoMatchesFilter(memo, filterMode);
};

const hasSearchConstraint = (queryKey: readonly unknown[]) =>
  typeof queryKey[3] === "string" && queryKey[3].trim().length > 0;

const sortMemoSummariesForList = (memos: MemoSummary[], queryKey: readonly unknown[]) => {
  if (queryKey[1] === "trash") {
    return [...memos].sort((left, right) =>
      compareMemoSortText(right.deletedAt ?? "", left.deletedAt ?? "") || compareMemoSortText(right.id, left.id),
    );
  }
  return sortMemos(memos, queryKey[5] as MemoSortMode);
};

const deduplicateMemoSummaries = (memos: MemoSummary[]) => {
  const uniqueMemos = new Map<string, MemoSummary>();

  for (const memo of memos) {
    uniqueMemos.set(memo.id, memo);
  }

  return Array.from(uniqueMemos.values());
};

const reflowMemoListPages = (
  current: MemoListQueryData,
  memos: MemoSummary[],
  totalCount: number,
  firstPageSize?: number,
) => {
  let offset = 0;

  return {
    ...current,
    pages: current.pages.map((page, index) => {
      const pageSize = index === 0 && firstPageSize !== undefined ? firstPageSize : page.memos.length;
      const nextPageMemos = memos.slice(offset, offset + pageSize);
      offset += pageSize;

      return {
        ...page,
        memos: nextPageMemos,
        totalCount,
      };
    }),
  };
};

export const remapMemoIdsInLists = (
  queryClient: QueryClient,
  memoIdMappings: ReadonlyMap<string, string>,
) => {
  if (memoIdMappings.size === 0) {
    return;
  }

  for (const [queryKey, current] of queryClient.getQueriesData<MemoListQueryData>({ queryKey: ["memos"] })) {
    if (!current) {
      continue;
    }

    const flatMemos = current.pages.flatMap((page) => page.memos);
    let changed = false;
    const remappedMemos = flatMemos.map((memo) => {
      const nextId = memoIdMappings.get(memo.id);
      if (!nextId || nextId === memo.id) {
        return memo;
      }

      changed = true;
      return { ...memo, id: nextId };
    });

    if (!changed) {
      continue;
    }

    const nextMemos = deduplicateMemoSummaries(remappedMemos);
    const removed = remappedMemos.length - nextMemos.length;
    const currentTotalCount = current.pages[0]?.totalCount ?? flatMemos.length;
    const totalCount = Math.max(nextMemos.length, currentTotalCount - removed);

    queryClient.setQueryData(
      queryKey,
      reflowMemoListPages(current, sortMemoSummariesForList(nextMemos, queryKey), totalCount),
    );
  }
};

export const updateMemoSummaryInLists = (queryClient: QueryClient, summary: MemoSummary) => {
  // A note shared through a group keeps its author's notebook id. It must not
  // gain entries in the viewer's personal lists — only the group share shows it.
  const ownNotebookIds = new Set(
    (queryClient.getQueryData<ListNotebooksQueryData>(["notebooks"])?.notebooks ?? []).map((notebook) => notebook.id),
  );
  if (ownNotebookIds.size > 0 && !ownNotebookIds.has(summary.notebookId)) {
    return;
  }

  for (const [queryKey, current] of queryClient.getQueriesData<MemoListQueryData>({ queryKey: ["memos"] })) {
    if (!current) {
      continue;
    }

    const flatMemos = current.pages.flatMap((page) => page.memos);
    const memoExists = flatMemos.some((item) => item.id === summary.id);
    const matchesStaticConstraints = memoMatchesStaticListConstraints(summary, queryKey);
    const currentTotalCount = current.pages[0]?.totalCount ?? flatMemos.length;

    if (memoExists) {
      const nextMemos = matchesStaticConstraints
        ? deduplicateMemoSummaries(flatMemos.map((item) => (item.id === summary.id ? { ...item, ...summary } : item)))
        : deduplicateMemoSummaries(flatMemos.filter((item) => item.id !== summary.id));
      const totalCount = matchesStaticConstraints ? currentTotalCount : Math.max(0, currentTotalCount - 1);

      queryClient.setQueryData(queryKey, reflowMemoListPages(current, sortMemoSummariesForList(nextMemos, queryKey), totalCount));
      continue;
    }

    // A summary does not contain the complete note body, so it cannot reliably
    // decide whether a newly seen note matches a server-side full-text search.
    if (!matchesStaticConstraints || hasSearchConstraint(queryKey)) {
      continue;
    }

    const firstPage = current.pages[0];
    const nextMemos = sortMemoSummariesForList(deduplicateMemoSummaries([summary, ...flatMemos]), queryKey);
    const totalCount = currentTotalCount + 1;
    if (firstPage) {
      queryClient.setQueryData(queryKey, reflowMemoListPages(current, nextMemos, totalCount, firstPage.memos.length + 1));
    } else {
      queryClient.setQueryData(queryKey, { ...current, pages: [{ memos: nextMemos, totalCount, nextCursor: null }] });
    }
  }
};
