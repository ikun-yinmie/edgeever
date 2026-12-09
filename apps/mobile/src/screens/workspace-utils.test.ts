import { describe, expect, test } from "bun:test";
import type { MemoSummary, Notebook } from "@edgeever/shared";
import {
  filterCollapsedNotebookOptions,
  formatMemoDetailDate,
  flattenNotebooks,
  getNotebookAncestorIds,
  getNotebookParentIdSet,
  getResolvedMobileLocale,
  getTextSearchMatches,
  isEnglishMobileLocale,
  markdownToLocalText,
  parseTags,
  sortMemoSummaries,
} from "./workspace-utils";

const notebook = (id: string, parentId: string | null, sortOrder: number): Notebook => ({
  id,
  parentId,
  name: id,
  slug: id,
  icon: null,
  color: null,
  sortOrder,
  memoCount: 0,
  lastMemoUpdatedAt: null,
  createdAt: "2026-08-01T00:00:00.000Z",
  updatedAt: "2026-08-01T00:00:00.000Z",
});

const memoSummary = ({
  id,
  title,
  excerpt = "",
  createdAt,
  updatedAt,
  isPinned = false,
}: {
  id: string;
  title: string | null;
  excerpt?: string;
  createdAt: string;
  updatedAt: string;
  isPinned?: boolean;
}): MemoSummary => ({
  id,
  notebookId: "notebook",
  title,
  excerpt,
  tags: [],
  isPinned,
  isArchived: false,
  isDeleted: false,
  revision: 1,
  createdAt,
  updatedAt,
  deletedAt: null,
});

const sortDate = (day: number) => `2026-01-${String(day).padStart(2, "0")}T00:00:00.000Z`;

const memoSortRows = [
  memoSummary({ id: "memo_p2", title: "alpha pin", isPinned: true, createdAt: sortDate(1), updatedAt: sortDate(3) }),
  memoSummary({ id: "memo_p1", title: "Zulu pin", isPinned: true, createdAt: sortDate(2), updatedAt: sortDate(3) }),
  memoSummary({ id: "memo_c", title: null, excerpt: "alpha", createdAt: sortDate(2), updatedAt: sortDate(3) }),
  memoSummary({ id: "memo_b", title: "ALPHA", createdAt: sortDate(2), updatedAt: sortDate(3) }),
  memoSummary({ id: "memo_a", title: " alpha ", createdAt: sortDate(2), updatedAt: sortDate(1) }),
  memoSummary({ id: "memo_d", title: null, excerpt: "beta", createdAt: sortDate(3), updatedAt: sortDate(2) }),
  memoSummary({ id: "memo_e", title: "Beta", createdAt: sortDate(4), updatedAt: sortDate(2) }),
  memoSummary({ id: "memo_f", title: " ", excerpt: "Fallback", createdAt: sortDate(1), updatedAt: sortDate(4) }),
];

const expectedMemoOrders: Array<["updated-desc" | "updated-asc" | "created-desc" | "created-asc" | "title-asc" | "title-desc", string[]]> = [
  ["updated-desc", ["memo_p2", "memo_p1", "memo_f", "memo_c", "memo_b", "memo_e", "memo_d", "memo_a"]],
  ["updated-asc", ["memo_p2", "memo_p1", "memo_a", "memo_e", "memo_d", "memo_c", "memo_b", "memo_f"]],
  ["created-desc", ["memo_p1", "memo_p2", "memo_e", "memo_d", "memo_c", "memo_b", "memo_a", "memo_f"]],
  ["created-asc", ["memo_p2", "memo_p1", "memo_f", "memo_c", "memo_b", "memo_a", "memo_d", "memo_e"]],
  ["title-asc", ["memo_p2", "memo_p1", "memo_f", "memo_a", "memo_b", "memo_e", "memo_c", "memo_d"]],
  ["title-desc", ["memo_p1", "memo_p2", "memo_c", "memo_d", "memo_e", "memo_b", "memo_a", "memo_f"]],
];

describe("mobile workspace utilities", () => {
  test("sorts all memo modes with pinned-first groups, exact ties, and no input mutation", () => {
    const original = structuredClone(memoSortRows);
    for (const [sort, expectedIds] of expectedMemoOrders) {
      expect(sortMemoSummaries(memoSortRows, sort).map(({ id }) => id), sort).toEqual(expectedIds);
    }
    expect(sortMemoSummaries(memoSortRows, "unknown").map(({ id }) => id)).toEqual(expectedMemoOrders[0][1]);
    expect(memoSortRows).toEqual(original);
  });

  test("trash ignores the selected sort and pin flags in favor of deletion time and ID descending", () => {
    const trashed = memoSortRows.map((memo, index) => ({
      ...memo,
      isDeleted: true,
      deletedAt: sortDate(index % 3 + 1),
    }));
    for (const [sort] of expectedMemoOrders) {
      expect(sortMemoSummaries(trashed, sort).map(({ id }) => id), sort).toEqual([
        "memo_d", "memo_c", "memo_p1", "memo_f", "memo_a", "memo_p2", "memo_e", "memo_b",
      ]);
    }
  });

  test("matches SQLite ASCII-only title and binary ID comparison", () => {
    const timestamp = sortDate(1);
    const titleOrder = sortMemoSummaries([
      memoSummary({ id: "supplementary", title: "𐀀", createdAt: timestamp, updatedAt: timestamp }),
      memoSummary({ id: "accent-lower", title: "éclair", createdAt: timestamp, updatedAt: timestamp }),
      memoSummary({ id: "private-use", title: "\uE000", createdAt: timestamp, updatedAt: timestamp }),
      memoSummary({ id: "accent-upper", title: "ÉCLAIR", createdAt: timestamp, updatedAt: timestamp }),
    ], "title-asc");
    expect(titleOrder.map(({ id }) => id)).toEqual(["accent-upper", "accent-lower", "private-use", "supplementary"]);

    const idOrder = sortMemoSummaries([
      memoSummary({ id: "a-9", title: "same", createdAt: timestamp, updatedAt: timestamp }),
      memoSummary({ id: "a99", title: "same", createdAt: timestamp, updatedAt: timestamp }),
      memoSummary({ id: "aA9", title: "same", createdAt: timestamp, updatedAt: timestamp }),
      memoSummary({ id: "a_9", title: "same", createdAt: timestamp, updatedAt: timestamp }),
    ], "updated-desc");
    expect(idOrder.map(({ id }) => id)).toEqual(["a_9", "aA9", "a99", "a-9"]);
  });

  test("flattens, sorts, and collapses notebook trees", () => {
    const notebooks = [notebook("child", "root", 20), notebook("root", null, 10), notebook("sibling", null, 30)];
    const options = flattenNotebooks(notebooks);

    expect(options.map(({ notebook: item, depth }) => [item.id, depth])).toEqual([
      ["root", 0],
      ["child", 1],
      ["sibling", 0],
    ]);
    expect(filterCollapsedNotebookOptions(options, new Set(["root"])).map(({ notebook: item }) => item.id)).toEqual([
      "root",
      "sibling",
    ]);
    expect(getNotebookParentIdSet(notebooks)).toEqual(new Set(["root"]));
    expect(getNotebookAncestorIds(notebooks, "child")).toEqual(new Set(["root"]));
  });

  test("normalizes tags, markdown preview text, and search matches", () => {
    expect(parseTags(" one，two, one\nthree ")).toEqual(["one", "two", "three"]);
    expect(markdownToLocalText("## Hello [EdgeEver](https://edgeever.org) ![logo](logo.png)")).toBe("Hello EdgeEver");
    expect(getTextSearchMatches("One one none", "one")).toEqual([
      { start: 0, end: 3 },
      { start: 4, end: 7 },
      { start: 9, end: 12 },
    ]);
  });

  test("formats historical memo details with a year and handles invalid timestamps", () => {
    expect(formatMemoDetailDate("2010-08-30T12:34:00.000Z", "en-US")).toContain("2010");
    expect(formatMemoDetailDate("not-a-date", "zh-CN")).toBe("");
  });

  test("treats explicit locale preferences as the resolved UI locale", () => {
    expect(getResolvedMobileLocale("zh-CN")).toBe("zh-CN");
    expect(getResolvedMobileLocale("en-US")).toBe("en-US");
    expect(isEnglishMobileLocale("zh-CN")).toBe(false);
    expect(isEnglishMobileLocale("en-US")).toBe(true);
  });

  test("resolves Japanese system languages to Japanese and unmatched languages to English", () => {
    const original = Intl.DateTimeFormat.prototype.resolvedOptions;
    const withLocale = (locale: string) => {
      Intl.DateTimeFormat.prototype.resolvedOptions = function resolvedOptions() {
        return { ...original.call(this), locale };
      };
    };
    try {
      withLocale("ja-JP");
      expect(getResolvedMobileLocale("system")).toBe("ja");
      expect(isEnglishMobileLocale("system")).toBe(true);
      withLocale("fr-FR");
      expect(getResolvedMobileLocale("system")).toBe("en-US");
      expect(isEnglishMobileLocale("system")).toBe(true);
    } finally {
      Intl.DateTimeFormat.prototype.resolvedOptions = original;
    }
  });
});
