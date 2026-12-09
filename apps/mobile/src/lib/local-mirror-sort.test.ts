import { beforeAll, describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import type { MemoDetail } from "@edgeever/shared";
import type { LocalMemoListParams } from "./local-mirror";

// Bundle the real mirror with only the native Expo driver replaced. This keeps
// its schema, writes and list queries running on SQLite without sharing Bun's
// module mocks with the delete/sync-queue tests.
const build = await Bun.build({
  entrypoints: [fileURLToPath(new URL("./local-mirror.ts", import.meta.url))],
  target: "bun",
  plugins: [{
    name: "sqlite-native-driver",
    setup(builder) {
      builder.onResolve({ filter: /^expo-sqlite$/ }, () => ({ path: "driver", namespace: "test-sqlite" }));
      builder.onLoad({ filter: /.*/, namespace: "test-sqlite" }, () => ({
        loader: "js",
        contents: `
          import { Database } from "bun:sqlite";
          const db = new Database(":memory:");
          export const openDatabaseAsync = async () => ({
            execAsync: async (sql) => db.exec(sql),
            runAsync: async (sql, ...binds) => db.query(sql).run(...binds),
            getAllAsync: async (sql, ...binds) => db.query(sql).all(...binds),
            getFirstAsync: async (sql, ...binds) => db.query(sql).get(...binds),
          });
        `,
      }));
    },
  }],
});
if (!build.success) throw new AggregateError(build.logs, "Could not build the mobile mirror fixture");
const { listLocalMemos, upsertLocalMemo } = await import(
  `data:text/javascript;base64,${Buffer.from(await build.outputs[0].text()).toString("base64")}`
) as typeof import("./local-mirror");

const timestamp = (day: number) => `2026-01-${String(day).padStart(2, "0")}T00:00:00.000Z`;
const fixtures = [
  ["a", "alpha", 2, 1, false, 5],
  ["c", "alpha", 2, 3, false, 3],
  ["p-old", "Zulu pin", 1, 3, true, 1],
  ["e", "Zebra", 1, 4, false, 5],
  ["b", "ALPHA", 2, 3, false, 3],
  ["p-new", "alpha pin", 4, 2, true, 2],
  ["d", "beta", 3, 2, false, 4],
  ["f", "Beta", 4, 2, false, 4],
] as const;
const expectedOrders = [
  ["updated-desc", ["p-old", "p-new", "e", "c", "b", "f", "d", "a"]],
  ["updated-asc", ["p-new", "p-old", "a", "f", "d", "c", "b", "e"]],
  ["created-desc", ["p-new", "p-old", "f", "d", "c", "b", "a", "e"]],
  ["created-asc", ["p-old", "p-new", "e", "c", "b", "a", "d", "f"]],
  ["title-asc", ["p-new", "p-old", "c", "b", "a", "f", "d", "e"]],
  ["title-desc", ["p-old", "p-new", "e", "f", "d", "c", "b", "a"]],
] as const;
const trashOrder = ["e", "a", "f", "d", "c", "b", "p-new", "p-old"];

beforeAll(async () => {
  for (const trash of [false, true]) {
    for (const [id, title, created, updated, isPinned, deleted] of fixtures) {
      await upsertLocalMemo(trash ? "sort-trash" : "sort-active", {
        id,
        notebookId: "notebook-sort",
        title,
        excerpt: "",
        tags: ["sort-tag"],
        isPinned,
        isArchived: false,
        isDeleted: trash,
        revision: 1,
        createdAt: timestamp(created),
        updatedAt: timestamp(updated),
        deletedAt: trash ? timestamp(deleted) : null,
        contentJson: { type: "doc", content: [] },
        contentMarkdown: "",
        contentText: "",
        contentHash: id,
        sourceMemoIds: [],
        mergeSourceCount: 0,
        mergedIntoMemoId: null,
      } satisfies MemoDetail);
    }
  }
});

const readPages = async (scope: string, params: LocalMemoListParams) => {
  const ids: string[] = [];
  let offset = 0;
  while (true) {
    const page = await listLocalMemos(scope, { ...params, limit: 3, offset });
    expect(page.totalCount).toBe(fixtures.length);
    expect(page.memos.length).toBeGreaterThan(0);
    ids.push(...page.memos.map((memo) => memo.id));
    if (page.nextCursor === null) break;
    expect(Number(page.nextCursor)).toBe(offset + page.memos.length);
    offset = Number(page.nextCursor);
    expect(offset).toBeLessThan(fixtures.length);
  }
  expect(new Set(ids).size).toBe(fixtures.length);
  return ids;
};

describe("local SQLite memo ordering", () => {
  for (const [sort, expected] of expectedOrders) {
    test(`${sort} keeps pins first with deterministic timestamp/title ties across pages`, async () => {
      expect(await readPages("sort-active", { sort })).toEqual(expected);
    });

    test(`${sort} keeps the same order when exact-tag filtering precedes pagination`, async () => {
      expect(await readPages("sort-active", { sort, tag: "SORT-TAG" })).toEqual(expected);
    });

    test(`trash ignores ${sort} and pins in favor of deletion time and descending IDs`, async () => {
      expect(await readPages("sort-trash", { sort, trash: true })).toEqual(trashOrder);
    });
  }

  test("defaults to newest updated first", async () => {
    expect(await readPages("sort-active", {})).toEqual(expectedOrders[0][1]);
  });
});

describe("local SQLite title fallback", () => {
  test("matches the API default-title key for empty and null titles", async () => {
    const rows = [
      ["t-space", " ", 1],
      ["t-alpha", "Alpha", 2],
      ["t-cjk", "中", 3],
      ["t-empty", "", 4],
      ["t-untitled", null, 5],
    ] as const;
    for (const [id, title, updated] of rows) {
      await upsertLocalMemo("sort-titles", {
        id,
        notebookId: "notebook-sort",
        title,
        excerpt: `Excerpt ${id}`,
        tags: [],
        isPinned: false,
        isArchived: false,
        isDeleted: false,
        revision: 1,
        createdAt: timestamp(1),
        updatedAt: timestamp(updated),
        deletedAt: null,
        contentJson: { type: "doc", content: [] },
        contentMarkdown: "",
        contentText: "",
        contentHash: id,
        sourceMemoIds: [],
        mergeSourceCount: 0,
        mergedIntoMemoId: null,
      } satisfies MemoDetail);
    }

    const result = await listLocalMemos("sort-titles", { sort: "title-asc", limit: 10 });
    expect(result.memos.map((memo) => memo.id)).toEqual([
      "t-space", "t-alpha", "t-cjk", "t-untitled", "t-empty",
    ]);
  });
});
