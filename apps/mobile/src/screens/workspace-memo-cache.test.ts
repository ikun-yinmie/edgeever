import { describe, expect, test } from "bun:test";
import type { ListMemosResponse } from "@edgeever/client";
import type { MemoDetail } from "@edgeever/shared";
import { QueryClient, type InfiniteData } from "@tanstack/react-query";
import { applyOptimisticMemoToCache, createOptimisticMemo, memoMatchesListQuery } from "./workspace-memo-cache";

const memo: MemoDetail = {
  id: "memo_1",
  notebookId: "notebook_1",
  title: "Original",
  excerpt: "Original body",
  contentJson: { type: "doc", content: [] },
  contentMarkdown: "Original body",
  contentText: "Original body",
  tags: [],
  isPinned: false,
  isArchived: false,
  isDeleted: false,
  createdAt: "2026-08-01T00:00:00.000Z",
  updatedAt: "2026-08-01T00:00:00.000Z",
  deletedAt: null,
  revision: 1,
  sourceMemoIds: [],
  mergeSourceCount: 0,
  mergedIntoMemoId: null,
  contentHash: "hash_1",
};

describe("mobile workspace memo cache", () => {
  test("optimistic created-asc updates reflow loaded pages with pins first and descending ID ties", () => {
    const queryClient = new QueryClient();
    const queryKey = ["mobile", "memos", "notebook", "all", "all", "created-asc", [], null, "paged-v3"];
    const rows: MemoDetail[] = [
      { ...memo, id: "pinned", isPinned: true, createdAt: "2026-08-03T00:00:00.000Z" },
      { ...memo, id: "older", createdAt: "2026-08-01T00:00:00.000Z" },
      { ...memo, id: "tie-z", createdAt: "2026-08-02T00:00:00.000Z" },
      { ...memo, id: "tie-a", createdAt: "2026-08-02T00:00:00.000Z" },
    ];
    const data: InfiniteData<ListMemosResponse, number> = {
      pages: [
        { memos: rows.slice(0, 2), totalCount: rows.length, nextCursor: "2" },
        { memos: rows.slice(2), totalCount: rows.length, nextCursor: null },
      ],
      pageParams: [0, 2],
    };
    const before = structuredClone(data);
    queryClient.setQueryData(queryKey, data);
    const edited = { ...rows[3], title: "Edited offline", updatedAt: "2026-08-09T00:00:00.000Z" };

    applyOptimisticMemoToCache(queryClient, rows[3], edited);

    const result = queryClient.getQueryData<typeof data>(queryKey)!;
    expect(result.pages.map((page) => page.memos.map((item) => item.id))).toEqual([
      ["pinned", "older"], ["tie-z", "tie-a"],
    ]);
    expect(result.pages.map((page) => [page.totalCount, page.nextCursor])).toEqual([[4, "2"], [4, null]]);
    expect(result.pageParams).toEqual([0, 2]);
    expect(result.pages[1].memos[1]).toMatchObject(edited);
    expect(data).toEqual(before);
    queryClient.clear();
  });

  test("builds a complete optimistic memo without mutating the source", () => {
    const optimistic = createOptimisticMemo(memo, {
      contentMarkdown: "# Updated\n\nBody",
      isPinned: true,
      tags: ["updated"],
      title: "Updated",
    });

    expect(optimistic).toMatchObject({
      title: "Updated",
      contentText: "Updated Body",
      excerpt: "Updated Body",
      isPinned: true,
      tags: ["updated"],
    });
    expect(memo.title).toBe("Original");
  });

  test("matches the active list view, notebook, and filter contract", () => {
    expect(memoMatchesListQuery(memo, ["mobile", "memos", "notebook", "all", "all", "updated-desc", []])).toBe(true);
    expect(memoMatchesListQuery(memo, ["mobile", "memos", "trash", "all", "all", "updated-desc", []])).toBe(false);
    expect(memoMatchesListQuery(memo, ["mobile", "memos", "notebook", "notebook_2", "all", "updated-desc", ["notebook_2"]])).toBe(false);
    expect(memoMatchesListQuery(memo, ["mobile", "memos", "notebook", "all", "tagged", "updated-desc", []])).toBe(false);
  });

  test("matches one exact tag without depending on case", () => {
    const taggedMemo = { ...memo, tags: ["Project Alpha", "Work"] };
    const query = (tag: string) => ["mobile", "memos", "notebook", "all", "all", "updated-desc", [], tag];

    expect(memoMatchesListQuery(taggedMemo, query("project alpha"))).toBe(true);
    expect(memoMatchesListQuery(taggedMemo, query("project"))).toBe(false);
    expect(memoMatchesListQuery(taggedMemo, query("homework"))).toBe(false);
  });
});
