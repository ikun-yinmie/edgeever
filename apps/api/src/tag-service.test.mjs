import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { tmpdir } from "node:os";
import { createSelfHostedStorageAdapter } from "./self-hosted-storage-adapter.ts";
import { listTagSummaryPage } from "./tag-service.ts";

const createDatabase = () => {
  const sqlite = new Database(":memory:");
  sqlite.exec(`
    CREATE TABLE memos (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL,
      is_deleted INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE memo_tags (
      memo_id TEXT NOT NULL,
      workspace_id TEXT NOT NULL,
      name TEXT NOT NULL,
      normalized_name TEXT NOT NULL
    );
  `);
  return { sqlite, database: createSelfHostedStorageAdapter(sqlite, tmpdir()).db };
};

describe("tag summary pages", () => {
  test("filters tags and returns stable offsets with the total count", async () => {
    const { sqlite, database } = createDatabase();
    try {
      sqlite.query("INSERT INTO memos VALUES (?, ?, 0, ?)").run("memo-1", "ws-1", "2026-01-01");
      sqlite.query("INSERT INTO memos VALUES (?, ?, 0, ?)").run("memo-2", "ws-1", "2026-01-02");
      sqlite.query("INSERT INTO memo_tags VALUES (?, ?, ?, ?)").run("memo-1", "ws-1", "Alpha Project", "alpha project");
      sqlite.query("INSERT INTO memo_tags VALUES (?, ?, ?, ?)").run("memo-2", "ws-1", "Alpha Todo", "alpha todo");

      const first = await listTagSummaryPage(database, "ws-1", { query: "alp", limit: 1 });
      const second = await listTagSummaryPage(database, "ws-1", { query: "alp", limit: 1, offset: first.nextOffset ?? 0 });

      expect(first).toMatchObject({
        tags: [{ name: "Alpha Project", memoCount: 1 }],
        totalCount: 2,
        nextOffset: 1,
      });
      expect(second).toMatchObject({
        tags: [{ name: "Alpha Todo", memoCount: 1 }],
        totalCount: 2,
        nextOffset: null,
      });
    } finally {
      sqlite.close();
    }
  });
});
