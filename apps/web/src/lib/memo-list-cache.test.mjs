import { afterEach, describe, expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import { Database } from "bun:sqlite";
import { tmpdir } from "node:os";
import { listMemos } from "../../../api/src/memo-list-service.ts";
import { createSelfHostedStorageAdapter } from "../../../api/src/self-hosted-storage-adapter.ts";
import { remapMemoIdsInLists, updateMemoSummaryInLists } from "./memo-list-cache.ts";

const clients = [];
afterEach(() => {
  for (const client of clients.splice(0)) client.clear();
});

const memo = (id, overrides = {}) => ({
  id, notebookId: "inbox", title: "Alpha", excerpt: `Excerpt ${id}`, tags: [],
  theme: null, status: null, isPinned: false, isArchived: false, isDeleted: false,
  revision: 1, createdAt: "2026-08-01T00:00:00.000Z", updatedAt: "2026-08-01T00:00:00.000Z", deletedAt: null,
  ...overrides,
});

// Execute the real API service and SQLite ORDER BY, not a JS reimplementation.
const apiOrder = async (rows, sort, trash = false) => {
  const sqlite = new Database(":memory:");
  try {
    sqlite.exec(`
      CREATE TABLE memos (
        id TEXT PRIMARY KEY, workspace_id TEXT, notebook_id TEXT, title TEXT, excerpt TEXT,
        tags_json TEXT, theme TEXT, status TEXT, is_pinned INTEGER, is_archived INTEGER,
        is_deleted INTEGER, created_at TEXT, updated_at TEXT, deleted_at TEXT
      );
      CREATE TABLE memo_contents (memo_id TEXT PRIMARY KEY, revision INTEGER, content_text TEXT, content_markdown TEXT);
    `);
    for (const row of rows) {
      sqlite.query("INSERT INTO memos VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
        row.id, "sort-workspace", row.notebookId, row.title, row.excerpt, JSON.stringify(row.tags),
        row.theme, row.status, Number(row.isPinned), Number(row.isArchived), Number(row.isDeleted),
        row.createdAt, row.updatedAt, row.deletedAt,
      );
      sqlite.query("INSERT INTO memo_contents VALUES (?, ?, ?, ?)").run(row.id, row.revision, row.excerpt, row.excerpt);
    }
    const database = createSelfHostedStorageAdapter(sqlite, tmpdir()).db;
    return (await listMemos(database, { workspaceId: "sort-workspace", sort, includeTrash: trash, limit: 200 })).memos;
  } finally {
    sqlite.close();
  }
};

const seedCache = (sort, pages, { trash = false, total = pages.flat().length, search = "", filter = "all", notebookId = null } = {}) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  clients.push(client);
  const key = ["memos", trash ? "trash" : "notebook", notebookId, search, filter, sort];
  const data = {
    pages: pages.map((memos, index) => ({ memos, totalCount: total, nextCursor: index < pages.length - 1 ? `opaque-page-${index}` : null })),
    pageParams: pages.map((_, index) => index === 0 ? undefined : `opaque-page-${index - 1}`),
  };
  client.setQueryData(key, data);
  return { client, key, data, read: () => client.getQueryData(key) };
};

const ids = (rows) => rows.map((row) => row.id);
const cachedIds = (cache) => ids(cache.read().pages.flatMap((page) => page.memos));
const sortModes = ["updated-desc", "updated-asc", "created-desc", "created-asc", "title-asc", "title-desc"];

describe("optimistic memo list sorting", () => {
  test.each(sortModes)("%s edits keep API order across cached pages", async (sort) => {
    const rows = [
      memo("memo_old", { title: "Alpha" }),
      memo("memo_new", { title: "Bravo", updatedAt: "2026-08-03T00:00:00.000Z", createdAt: "2026-08-03T00:00:00.000Z" }),
      memo("memo_pinned", { title: "Zulu", isPinned: true, updatedAt: "2026-08-04T00:00:00.000Z", createdAt: "2026-08-04T00:00:00.000Z" }),
    ];
    const initial = await apiOrder(rows, sort);
    const cache = seedCache(sort, [initial.slice(0, 2), initial.slice(2)]);
    const edited = {
      ...rows[0], revision: 2,
      ...(sort.startsWith("updated-") ? { updatedAt: "2026-08-02T00:00:00.000Z" } : {}),
      ...(sort.startsWith("created-") ? { createdAt: "2026-08-02T00:00:00.000Z" } : {}),
      ...(sort.startsWith("title-") ? { title: "Charlie" } : {}),
    };
    updateMemoSummaryInLists(cache.client, edited);
    const expected = await apiOrder(rows.map((row) => row.id === edited.id ? edited : row), sort);
    expect(cachedIds(cache)).toEqual(ids(expected));
    expect(cache.read().pages.map((page) => page.totalCount)).toEqual([3, 3]);
    expect(cache.read().pages.map((page) => page.nextCursor)).toEqual(cache.data.pages.map((page) => page.nextCursor));
    expect(cache.read().pageParams).toEqual(cache.data.pageParams);
  });

  test.each(sortModes)("%s insertion keeps global order and totals across cached pages", async (sort) => {
    const rows = [
      memo("memo_a", { title: "Alpha", createdAt: "2026-08-01", updatedAt: "2026-08-01" }),
      memo("memo_b", { title: "Bravo", createdAt: "2026-08-02", updatedAt: "2026-08-02" }),
      memo("memo_p", { title: "Zulu", isPinned: true, createdAt: "2026-08-04", updatedAt: "2026-08-04" }),
    ];
    const initial = await apiOrder(rows, sort);
    const cache = seedCache(sort, [initial.slice(0, 2), initial.slice(2)]);
    const inserted = memo("memo_new", { title: "Charlie", createdAt: "2026-08-03", updatedAt: "2026-08-03" });
    updateMemoSummaryInLists(cache.client, inserted);
    expect(cachedIds(cache)).toEqual(ids(await apiOrder([...rows, inserted], sort)));
    expect(cache.read().pages.map((page) => page.totalCount)).toEqual([4, 4]);
    expect(cache.read().pages.map((page) => page.nextCursor)).toEqual(cache.data.pages.map((page) => page.nextCursor));
    expect(cache.read().pageParams).toEqual(cache.data.pageParams);
  });

  test("trash summaries preserve deletion order regardless of active sort", async () => {
    const rows = [
      memo("memo_a", { isDeleted: true, deletedAt: "2026-08-01T00:00:00.000Z" }),
      memo("memo_b", { isDeleted: true, deletedAt: "2026-08-03T00:00:00.000Z" }),
      memo("memo_c", { isDeleted: true, deletedAt: "2026-08-02T00:00:00.000Z" }),
    ];
    const initial = await apiOrder(rows, "title-asc", true);
    const cache = seedCache("title-asc", [initial.slice(0, 2), initial.slice(2)], { trash: true });
    const edited = { ...rows[0], title: "Omega", deletedAt: "2026-08-04T00:00:00.000Z", revision: 2 };
    updateMemoSummaryInLists(cache.client, edited);
    expect(cachedIds(cache)).toEqual(ids(await apiOrder(rows.map((row) => row.id === edited.id ? edited : row), "title-asc", true)));
  });
});
