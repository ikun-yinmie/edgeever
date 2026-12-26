import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { tmpdir } from "node:os";
import { createDefaultDiagramDocument, DEFAULT_MEMO_TITLE, serializeDiagramDocument } from "@edgeever/shared";
import { listMemos, mapMemoSummary, toFtsQuery } from "./memo-list-service.ts";
import { createSelfHostedStorageAdapter } from "./self-hosted-storage-adapter.ts";

const memoRow = (id, overrides = {}) => ({
  id,
  notebook_id: "nb_1",
  title: `Memo ${id}`,
  excerpt: `Excerpt ${id}`,
  content_text: `Body ${id}`,
  content_markdown: `Body ${id}`,
  tags_json: "[]",
  is_pinned: 0,
  is_archived: 0,
  is_deleted: 0,
  created_at: `2026-08-0${id.slice(-1)}T00:00:00.000Z`,
  updated_at: `2026-08-0${id.slice(-1)}T01:00:00.000Z`,
  deleted_at: null,
  revision: 1,
  ...overrides,
});

const createDatabase = ({ rows = [], totalCount = rows.length } = {}) => {
  const calls = [];
  return {
    calls,
    prepare: (sql) => ({
      bind: (...parameters) => {
        const call = { sql, parameters };
        calls.push(call);
        return {
          all: async () => ({ results: rows }),
          first: async () => ({ count: totalCount }),
        };
      },
    }),
  };
};

const createSqliteDatabase = (rows) => {
  const sqlite = new Database(":memory:");
  sqlite.exec(`
    CREATE TABLE memos (
      id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, notebook_id TEXT NOT NULL,
      title TEXT, excerpt TEXT NOT NULL, tags_json TEXT NOT NULL,
      theme TEXT, status TEXT, is_pinned INTEGER NOT NULL, is_archived INTEGER NOT NULL,
      is_deleted INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      deleted_at TEXT
    );
    CREATE TABLE memo_contents (
      memo_id TEXT PRIMARY KEY, revision INTEGER NOT NULL,
      content_text TEXT NOT NULL, content_markdown TEXT NOT NULL
    );
    CREATE VIRTUAL TABLE memos_fts USING fts5(memo_id UNINDEXED, title, content_text, tags);
  `);
  sqlite.transaction(() => {
    for (const row of rows) {
      sqlite.query(`INSERT INTO memos VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        row.id, row.workspace_id ?? "ws_1", row.notebook_id, row.title, row.excerpt, row.tags_json,
        row.theme ?? null, row.status ?? null, row.is_pinned, row.is_archived, row.is_deleted,
        row.created_at, row.updated_at, row.deleted_at,
      );
      const content = `searchable --- ${row.content_text}`;
      sqlite.query("INSERT INTO memo_contents VALUES (?, ?, ?, ?)").run(
        row.id, row.revision, content, row.content_markdown,
      );
      sqlite.query("INSERT INTO memos_fts VALUES (?, ?, ?, ?)").run(
        row.id, row.title, content, row.tags_json,
      );
    }
  })();
  return { sqlite, database: createSelfHostedStorageAdapter(sqlite, tmpdir()).db };
};

const sortRows = [
  ["memo_4", "Alpha", 0, "03", "02"],
  ["memo_p1", "ALPHA", 1, "01", "01"],
  ["memo_6", "", 0, "05", "05"],
  ["memo_2", "alpha", 0, "01", "03"],
  ["memo_p3", "Zulu", 1, "03", "02"],
  ["memo_1", "Zulu", 0, "04", "01"],
  ["memo_7", null, 0, "05", "05"],
  ["memo_5", "bravo", 0, "02", "04"],
  ["memo_p2", "Alpha", 1, "01", "01"],
  ["memo_3", "ALPHA", 0, "02", "02"],
].map(([id, title, is_pinned, createdDay, updatedDay]) => memoRow(id, {
  title,
  is_pinned,
  created_at: `2026-08-${createdDay}T00:00:00.000Z`,
  updated_at: `2026-08-${updatedDay}T01:00:00.000Z`,
}));

const sortCases = [
  ["updated-desc", ["memo_p3", "memo_p2", "memo_p1", "memo_7", "memo_6", "memo_5", "memo_2", "memo_4", "memo_3", "memo_1"]],
  ["updated-asc", ["memo_p2", "memo_p1", "memo_p3", "memo_1", "memo_4", "memo_3", "memo_2", "memo_5", "memo_7", "memo_6"]],
  ["created-desc", ["memo_p3", "memo_p2", "memo_p1", "memo_7", "memo_6", "memo_1", "memo_4", "memo_5", "memo_3", "memo_2"]],
  ["created-asc", ["memo_p2", "memo_p1", "memo_p3", "memo_2", "memo_5", "memo_3", "memo_4", "memo_1", "memo_7", "memo_6"]],
  ["title-asc", ["memo_p2", "memo_p1", "memo_p3", "memo_2", "memo_4", "memo_3", "memo_5", "memo_1", "memo_7", "memo_6"]],
  ["title-desc", ["memo_p3", "memo_p2", "memo_p1", "memo_7", "memo_6", "memo_1", "memo_5", "memo_2", "memo_4", "memo_3"]],
];

const decodeCursor = (cursor) => JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));

const expectPages = async (database, input, expectedIds, rows, limit = 1) => {
  const seenIds = [];
  let cursor;
  for (let offset = 0; offset < expectedIds.length; offset += limit) {
    const page = await listMemos(database, { workspaceId: "ws_1", ...input, limit, cursor });
    const pageIds = page.memos.map((memo) => memo.id);
    expect(pageIds).toEqual(expectedIds.slice(offset, offset + limit));
    expect(page.totalCount).toBe(expectedIds.length);
    seenIds.push(...pageIds);
    cursor = page.nextCursor;
    if (offset + limit >= expectedIds.length) {
      expect(cursor).toBeNull();
    } else {
      expect(cursor).toBeString();
      const position = decodeCursor(cursor);
      const lastRow = rows.find((row) => row.id === pageIds.at(-1));
      expect(position.sort).toBe(input.sort);
      expect(position.id).toBe(lastRow.id);
      if (input.includeTrash) {
        expect(position.deletedAt).toBe(lastRow.deleted_at);
        expect(position.pinned).toBeUndefined();
      } else {
        expect(position.pinned).toBe(lastRow.is_pinned);
        if (input.sort.startsWith("created-")) expect(position.createdAt).toBe(lastRow.created_at);
        else {
          expect(position.updatedAt).toBe(lastRow.updated_at);
          if (input.sort.startsWith("title-")) {
            expect(position.title).toBe((lastRow.title || DEFAULT_MEMO_TITLE).toLocaleLowerCase());
          }
        }
      }
    }
  }
  expect(seenIds).toEqual(expectedIds);
  expect(new Set(seenIds).size).toBe(expectedIds.length);
};

describe("memo list sorting", () => {
  for (const [sort, expectedIds] of sortCases) {
    test(`${sort} keeps pins first with deterministic ties`, async () => {
      const { sqlite, database } = createSqliteDatabase(sortRows);
      try {
        const result = await listMemos(database, { workspaceId: "ws_1", sort });
        expect(result.memos.map((memo) => memo.id)).toEqual(expectedIds);
        expect(result.totalCount).toBe(sortRows.length);
        expect(result.nextCursor).toBeNull();
      } finally {
        sqlite.close();
      }
    });

    test.each([
      ["unfiltered", undefined, 1],
      ["FTS search", "searchable", 2],
      ["LIKE search", "---", 3],
    ])(`${sort} paginates %s results without omissions or duplicates`, async (_name, query, limit) => {
      const { sqlite, database } = createSqliteDatabase(sortRows);
      try {
        await expectPages(database, { sort, query }, expectedIds, sortRows, limit);
      } finally {
        sqlite.close();
      }
    });

    test(`${sort} preserves trash deletion ordering instead of pin or sort ordering`, async () => {
      const rows = [
        memoRow("memo_1", { is_deleted: 1, is_pinned: 1, deleted_at: "2026-08-01T00:00:00.000Z" }),
        memoRow("memo_2", { is_deleted: 1, deleted_at: "2026-08-02T00:00:00.000Z" }),
        memoRow("memo_3", { is_deleted: 1, deleted_at: "2026-08-02T00:00:00.000Z" }),
      ];
      const { sqlite, database } = createSqliteDatabase(rows);
      try {
        await expectPages(database, { sort, includeTrash: true }, ["memo_3", "memo_2", "memo_1"], rows);
      } finally {
        sqlite.close();
      }
    });
  }

  for (const [sort, expectedIds] of [
    ["title-asc", ["memo_1", "memo_2", "memo_3", "memo_4"]],
    ["title-desc", ["memo_4", "memo_3", "memo_2", "memo_1"]],
  ]) {
    test.each([undefined, "searchable", "---"])(`${sort} cursors preserve SQL title ordering for spaces and non-ASCII case with query %p`, async (query) => {
      const rows = [
        memoRow("memo_1", { title: " ALPHA " }),
        memoRow("memo_2", { title: "alpha" }),
        memoRow("memo_3", { title: "ÉCLAIR" }),
        memoRow("memo_4", { title: "éclair" }),
      ];
      const { sqlite, database } = createSqliteDatabase(rows);
      try {
        let cursor;
        for (const expectedId of expectedIds) {
          const page = await listMemos(database, { workspaceId: "ws_1", sort, query, limit: 1, cursor });
          expect(page.memos.map((memo) => memo.id)).toEqual([expectedId]);
          expect(page.totalCount).toBe(rows.length);
          cursor = page.nextCursor;
        }
        expect(cursor).toBeNull();
      } finally {
        sqlite.close();
      }
    });
  }

  test.each([
    undefined, "", "unknown", "updated-ASC", "created-asc ", " title-desc", null, 42, {},
  ])("defaults malformed or unknown sort %p to updated-desc", async (sort) => {
    const { sqlite, database } = createSqliteDatabase(sortRows);
    try {
      const expectedIds = sortCases[0][1];
      const first = await listMemos(database, { workspaceId: "ws_1", sort, limit: 2 });
      expect(first.memos.map((memo) => memo.id)).toEqual(expectedIds.slice(0, 2));
      expect(decodeCursor(first.nextCursor).sort).toBe("updated-desc");
      const second = await listMemos(database, { workspaceId: "ws_1", sort, limit: 2, cursor: first.nextCursor });
      expect(second.memos.map((memo) => memo.id)).toEqual(expectedIds.slice(2, 4));
    } finally {
      sqlite.close();
    }
  });

  test.each([
    ["updated-asc", "updated-desc"],
    ["created-asc", "created-desc"],
    ["title-desc", "title-asc"],
  ])("ignores an opposite-direction cursor when selecting %s", async (sort, previousSort) => {
    const { sqlite, database } = createSqliteDatabase(sortRows);
    try {
      const previous = await listMemos(database, { workspaceId: "ws_1", sort: previousSort, limit: 1 });
      const expectedIds = sortCases.find(([mode]) => mode === sort)[1];
      const result = await listMemos(database, { workspaceId: "ws_1", sort, limit: 2, cursor: previous.nextCursor });
      expect(result.memos.map((memo) => memo.id)).toEqual(expectedIds.slice(0, 2));
      expect(decodeCursor(result.nextCursor).sort).toBe(sort);
    } finally {
      sqlite.close();
    }
  });
});

describe("memo list service", () => {
  test("identifies diagram notes without exposing their source as the note type", () => {
    const content_markdown = serializeDiagramDocument(createDefaultDiagramDocument("architecture"));

    expect(mapMemoSummary(memoRow("memo_1", { content_markdown })).diagramKind).toBe("architecture");
    expect(mapMemoSummary(memoRow("memo_2")).diagramKind).toBeNull();
  });

  test("paginates with an opaque cursor and reuses its sort position", async () => {
    const firstDatabase = createDatabase({
      rows: [memoRow("memo_1"), memoRow("memo_2"), memoRow("memo_3")],
      totalCount: 3,
    });
    const first = await listMemos(firstDatabase, {
      workspaceId: "ws_1",
      limit: 2,
    });

    expect(first.memos.map((memo) => memo.id)).toEqual(["memo_1", "memo_2"]);
    expect(first.totalCount).toBe(3);
    expect(first.nextCursor).toBeString();

    const secondDatabase = createDatabase({ rows: [memoRow("memo_3")] });
    await listMemos(secondDatabase, {
      workspaceId: "ws_1",
      limit: 2,
      cursor: first.nextCursor,
    });
    const pageQuery = secondDatabase.calls.find((call) => call.sql.includes("SELECT m.id"));
    expect(pageQuery.sql).toContain("m.updated_at < ?");
    expect(pageQuery.parameters).toContain("memo_2");
    expect(pageQuery.parameters.at(-1)).toBe(3);
  });

  test("applies descendant, trash, and tag filters to page and count queries", async () => {
    const database = createDatabase();
    await listMemos(database, {
      workspaceId: "ws_1",
      notebookId: "nb_parent",
      includeNotebookDescendants: true,
      includeTrash: true,
      filter: "tagged",
      sort: "title-asc",
    });

    expect(database.calls).toHaveLength(2);
    for (const call of database.calls) {
      expect(call.sql).toContain("WITH RECURSIVE descendants");
      expect(call.sql).toContain("m.is_deleted = 1");
      expect(call.sql).toContain("m.tags_json <> '[]'");
      expect(call.parameters.slice(0, 4)).toEqual(["ws_1", "ws_1", "nb_parent", "ws_1"]);
    }
  });

  test("filters by one exact tag in page and count queries", async () => {
    const database = createDatabase();
    await listMemos(database, {
      workspaceId: "ws_1",
      tag: "Demo",
    });

    expect(database.calls).toHaveLength(2);
    for (const call of database.calls) {
      expect(call.sql).toContain("FROM memo_tags mt");
      expect(call.sql).toContain("mt.normalized_name = LOWER(?)");
      expect(call.parameters.filter((value) => value === "ws_1").length).toBeGreaterThanOrEqual(2);
      expect(call.parameters).toContain("Demo");
      expect(call.sql).not.toContain("m.tags_json LIKE");
    }
  });

  test.each([
    ["in_progress", "m.status = ?", "in_progress"],
    ["completed", "m.status = ?", "completed"],
    ["cancelled", "m.status = ?", "cancelled"],
    ["no-status", "m.status IS NULL", null],
  ])("applies the %s status filter to both page and count queries", async (filter, condition, bindValue) => {
    const database = createDatabase();
    await listMemos(database, { workspaceId: "ws_1", filter });

    expect(database.calls).toHaveLength(2);
    for (const call of database.calls) {
      expect(call.sql).toContain(condition);
      if (bindValue) expect(call.parameters).toContain(bindValue);
    }
  });

  test("combines FTS and escaped LIKE search for normal text", async () => {
    const database = createDatabase();
    await listMemos(database, {
      workspaceId: "ws_1",
      query: "hello 100%",
    });

    expect(toFtsQuery("hello 100%")).toBe('"hello" "100"');
    expect(database.calls[0].sql).toContain("memos_fts MATCH ?");
    expect(database.calls[0].parameters.slice(0, 4)).toEqual([
      '"hello" "100"',
      "%hello 100\\%%",
      "%hello 100\\%%",
      "%hello 100\\%%",
    ]);
  });

  test("falls back to LIKE when a query has no FTS tokens", async () => {
    const database = createDatabase();
    await listMemos(database, {
      workspaceId: "ws_1",
      query: "---",
    });

    expect(database.calls[0].sql).not.toContain("memos_fts MATCH");
    expect(database.calls[0].sql).toContain("m.title LIKE ?");
    expect(database.calls[0].parameters).toContain("%---%");
  });

  test("searches note IDs and honors title/content field selection", async () => {
    const rows = [
      memoRow("memo_id-only-token", { title: "Unrelated title", content_text: "Unrelated body" }),
      memoRow("memo_title-only", { title: "title-only-token", content_text: "Other text" }),
      memoRow("memo_body-only", { title: "Other title", content_text: "body-only-token" }),
    ];
    const { sqlite, database } = createSqliteDatabase(rows);
    try {
      const idMatches = await listMemos(database, {
        workspaceId: "ws_1", query: "id-only-token",
        searchId: true, searchTitle: false, searchContent: false,
      });
      const titleMatches = await listMemos(database, {
        workspaceId: "ws_1", query: "title-only-token",
        searchId: false, searchTitle: true, searchContent: false,
      });
      const bodyMatches = await listMemos(database, {
        workspaceId: "ws_1", query: "body-only-token",
        searchId: false, searchTitle: false, searchContent: true,
      });
      const excludedTitleMatches = await listMemos(database, {
        workspaceId: "ws_1", query: "title-only-token",
        searchId: false, searchTitle: false, searchContent: true,
      });

      expect(idMatches.memos.map((memo) => memo.id)).toEqual(["memo_id-only-token"]);
      expect(titleMatches.memos.map((memo) => memo.id)).toEqual(["memo_title-only"]);
      expect(bodyMatches.memos.map((memo) => memo.id)).toEqual(["memo_body-only"]);
      expect(excludedTitleMatches.memos).toEqual([]);
    } finally {
      sqlite.close();
    }
  });

  test("searches note tags when the tag field is selected", async () => {
    const rows = [
      memoRow("memo_tag", { title: "Unrelated title", content_text: "Unrelated body", tags_json: JSON.stringify(["Project Alpha"]) }),
      memoRow("memo_title", { title: "Project Alpha", content_text: "Other", tags_json: "[]" }),
      memoRow("memo_body", { title: "Other", content_text: "Project Alpha", tags_json: "[]" }),
    ];
    const { sqlite, database } = createSqliteDatabase(rows);
    try {
      const tagMatches = await listMemos(database, {
        workspaceId: "ws_1", query: "alpha",
        searchId: false, searchTitle: false, searchContent: false, searchTags: true,
      });

      expect(tagMatches.memos.map((memo) => memo.id)).toEqual(["memo_tag"]);
    } finally {
      sqlite.close();
    }
  });

  test("defaults to title and content when match options omit field flags", async () => {
    const rows = [
      memoRow("memo_title", { title: "Needle in title", content_text: "Other" }),
      memoRow("memo_content", { title: "Other title", content_text: "Needle in body" }),
      memoRow("memo_Needle", { title: "Other title", content_text: "Other" }),
    ];
    const { sqlite, database } = createSqliteDatabase(rows);
    try {
      const result = await listMemos(database, {
        workspaceId: "ws_1", query: "Needle", caseSensitive: true,
      });

      expect(result.memos.map((memo) => memo.id).sort()).toEqual(["memo_content", "memo_title"]);
    } finally {
      sqlite.close();
    }
  });

  test("treats a partial field mask as explicit and does not search omitted fields", async () => {
    const { sqlite, database } = createSqliteDatabase([
      memoRow("memo_title", { title: "title-token", content_text: "Other" }),
      memoRow("memo_content", { title: "Other", content_text: "content-token" }),
    ]);
    try {
      const titleMatches = await listMemos(database, {
        workspaceId: "ws_1", query: "title-token", searchTitle: true,
      });
      const omittedContentMatches = await listMemos(database, {
        workspaceId: "ws_1", query: "content-token", searchTitle: true,
      });

      expect(titleMatches.memos.map((memo) => memo.id)).toEqual(["memo_title"]);
      expect(omittedContentMatches.memos).toEqual([]);
    } finally {
      sqlite.close();
    }
  });

  test("finds later whole-word phrases after an earlier overlapping boundary miss", async () => {
    const { sqlite, database } = createSqliteDatabase([
      memoRow("memo_overlap", { title: "xa a a", content_text: "Other" }),
    ]);
    try {
      const result = await listMemos(database, {
        workspaceId: "ws_1", query: "a a", searchTitle: true, wholeWord: true,
      });

      expect(result.memos.map((memo) => memo.id)).toEqual(["memo_overlap"]);
    } finally {
      sqlite.close();
    }
  });

  test("treats GLOB metacharacters as literals in case-insensitive contains search", async () => {
    const { sqlite, database } = createSqliteDatabase([
      memoRow("memo-literal", { title: "literal * character", content_text: "Other" }),
      memoRow("memo-wildcard", { title: "literal x character", content_text: "Other" }),
    ]);
    try {
      const result = await listMemos(database, {
        workspaceId: "ws_1", query: "*", searchTitle: true, searchContent: false,
        caseSensitive: false, wholeWord: false,
      });
      expect(result.memos.map((memo) => memo.id)).toEqual(["memo-literal"]);
    } finally {
      sqlite.close();
    }
  });

  test("matches Unicode case variants and literal whole-word boundaries", async () => {
    const rows = [
      memoRow("memo_accent_upper", { title: "Éclair", content_text: "Unrelated" }),
      memoRow("memo_sharp_s_upper", { title: "ẞeta", content_text: "Unrelated" }),
      memoRow("memo_final_sigma", { title: "ςigma", content_text: "Unrelated" }),
      memoRow("memo_kelvin", { title: "Kelvin", content_text: "Unrelated" }),
      memoRow("memo_accent_lower", { title: "éclair", content_text: "Unrelated" }),
      memoRow("memo_cat_accent", { title: "caté", content_text: "Unrelated" }),
      memoRow("memo_cjk_inside", { title: "我的笔记本", content_text: "Unrelated" }),
      memoRow("memo_cafe_combining", { title: "cafe\u0301", content_text: "Unrelated" }),
      memoRow("memo_hyphenated", { title: "foo-bar", content_text: "Unrelated" }),
      memoRow("memo_spaced", { title: "foo bar", content_text: "Unrelated" }),
      memoRow("memo_supplementary", { title: "foo𐐀", content_text: "Unrelated" }),
      memoRow("memo_identifier", { title: "Unrelated", content_text: "Unrelated" }),
    ];
    rows[11].id = "memo-123";
    const { sqlite, database } = createSqliteDatabase(rows);
    try {
      const accentMatches = await listMemos(database, {
        workspaceId: "ws_1", query: "é",
        searchId: false, searchTitle: true, searchContent: false,
        caseSensitive: false, wholeWord: false,
      });
      const sharpSMatches = await listMemos(database, {
        workspaceId: "ws_1", query: "ß", searchId: false, searchTitle: true, searchContent: false,
        caseSensitive: false, wholeWord: false,
      });
      const sigmaMatches = await listMemos(database, {
        workspaceId: "ws_1", query: "Σ", searchId: false, searchTitle: true, searchContent: false,
        caseSensitive: false, wholeWord: false,
      });
      const kelvinMatches = await listMemos(database, {
        workspaceId: "ws_1", query: "k", searchId: false, searchTitle: true, searchContent: false,
        caseSensitive: false, wholeWord: false,
      });
      const accentedWordMatches = await listMemos(database, {
        workspaceId: "ws_1", query: "cat",
        searchId: false, searchTitle: true, searchContent: false,
        caseSensitive: true, wholeWord: true,
      });
      const cjkWholeWordMatches = await listMemos(database, {
        workspaceId: "ws_1", query: "笔记",
        searchId: false, searchTitle: true, searchContent: false,
        caseSensitive: false, wholeWord: true,
      });
      const combiningMarkMatches = await listMemos(database, {
        workspaceId: "ws_1", query: "cafe",
        searchId: false, searchTitle: true, searchContent: false,
        caseSensitive: false, wholeWord: true,
      });
      const punctuationMatches = await listMemos(database, {
        workspaceId: "ws_1", query: "foo-bar",
        searchId: false, searchTitle: true, searchContent: false,
        caseSensitive: false, wholeWord: true,
      });
      const supplementaryMatches = await listMemos(database, {
        workspaceId: "ws_1", query: "foo",
        searchId: false, searchTitle: true, searchContent: false,
        caseSensitive: false, wholeWord: true,
      });
      const partialIdMatches = await listMemos(database, {
        workspaceId: "ws_1", query: "memo",
        searchId: true, searchTitle: false, searchContent: false,
        caseSensitive: false, wholeWord: true,
      });

      expect(accentMatches.memos.map((memo) => memo.id).sort()).toEqual([
        "memo_accent_lower", "memo_accent_upper", "memo_cat_accent",
      ].sort());
      expect(sharpSMatches.memos.map((memo) => memo.id)).toContain("memo_sharp_s_upper");
      expect(sigmaMatches.memos.map((memo) => memo.id)).toContain("memo_final_sigma");
      expect(kelvinMatches.memos.map((memo) => memo.id)).toContain("memo_kelvin");
      expect(accentedWordMatches.memos).toEqual([]);
      expect(cjkWholeWordMatches.memos).toEqual([]);
      expect(combiningMarkMatches.memos).toEqual([]);
      expect(punctuationMatches.memos.map((memo) => memo.id)).toEqual(["memo_hyphenated"]);
      expect(supplementaryMatches.memos.map((memo) => memo.id).sort()).toEqual(["memo_hyphenated", "memo_spaced"]);
      expect(partialIdMatches.memos.map((memo) => memo.id)).toEqual(["memo-123"]);
    } finally {
      sqlite.close();
    }
  });
});
