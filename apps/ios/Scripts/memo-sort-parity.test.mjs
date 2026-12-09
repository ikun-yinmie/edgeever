import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { readFile } from "node:fs/promises";

const models = await readFile(new URL("../EdgeEver/Data/Models/Models.swift", import.meta.url), "utf8");
const mirror = await readFile(new URL("../EdgeEver/Data/Database/LocalMirrorRepository.swift", import.meta.url), "utf8");
const appDatabase = await readFile(new URL("../EdgeEver/Data/Database/AppDatabase.swift", import.meta.url), "utf8");
const actions = await readFile(new URL("../EdgeEver/Features/Workspace/ListActionsSheet.swift", import.meta.url), "utf8");
const mobileUI = await readFile(new URL("../EdgeEver/DesignSystem/MobileUI.swift", import.meta.url), "utf8");

const sorts = [
  ["updated-desc", "updatedDesc", "最近更新", "Recently updated", "updated_at DESC"],
  ["updated-asc", "updatedAsc", "最早更新", "Oldest updated", "updated_at ASC"],
  ["created-desc", "createdDesc", "最近创建", "Recently created", "created_at DESC"],
  ["created-asc", "createdAsc", "最早创建", "Oldest created", "created_at ASC"],
  ["title-asc", "titleAsc", "标题 A-Z", "Title A-Z", "title ASC"],
  ["title-desc", "titleDesc", "标题 Z-A", "Title Z-A", "title DESC"],
];
const timestamp = (day) => `2026-01-${String(day).padStart(2, "0")}T00:00:00.000Z`;
const fixtures = [
  ["memo_p2", "alpha pin", "", 1, 1, 3],
  ["memo_p1", "Zulu pin", "", 1, 2, 3],
  ["memo_c", null, "alpha", 0, 2, 3],
  ["memo_b", "ALPHA", "", 0, 2, 3],
  ["memo_a", " alpha ", "", 0, 2, 1],
  ["memo_d", null, "beta", 0, 3, 2],
  ["memo_e", "Beta", "", 0, 4, 2],
  ["memo_f", " ", "Fallback", 0, 1, 4],
];
const expected = {
  "updated-desc": ["memo_p2", "memo_p1", "memo_f", "memo_c", "memo_b", "memo_e", "memo_d", "memo_a"],
  "updated-asc": ["memo_p2", "memo_p1", "memo_a", "memo_e", "memo_d", "memo_c", "memo_b", "memo_f"],
  "created-desc": ["memo_p1", "memo_p2", "memo_e", "memo_d", "memo_c", "memo_b", "memo_a", "memo_f"],
  "created-asc": ["memo_p2", "memo_p1", "memo_f", "memo_c", "memo_b", "memo_a", "memo_d", "memo_e"],
  "title-asc": ["memo_p2", "memo_p1", "memo_f", "memo_a", "memo_b", "memo_e", "memo_c", "memo_d"],
  "title-desc": ["memo_p1", "memo_p2", "memo_c", "memo_d", "memo_e", "memo_b", "memo_a", "memo_f"],
};

const extractOrderBy = (caseName) => {
  const escaped = caseName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return mirror.match(new RegExp(`case \\.${escaped}:\\s*orderBy = "([^"]+)"`))?.[1];
};
const createDatabase = () => {
  const database = new Database(":memory:");
  database.exec(`CREATE TABLE mobile_memos (
    id TEXT NOT NULL, title TEXT NOT NULL, is_pinned INTEGER NOT NULL,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT,
    data_json TEXT NOT NULL
  )`);
  const insert = database.query("INSERT INTO mobile_memos VALUES (?, ?, ?, ?, ?, ?, ?)");
  for (const [id, title, excerpt, pinned, created, updated] of fixtures) {
    insert.run(id, title ?? "", pinned, timestamp(created), timestamp(updated), null, JSON.stringify({ title, excerpt }));
  }
  return database;
};

const sortEnumCases = () => {
  const body = models.match(/enum MemoSortMode: String, CaseIterable, Sendable \{([\s\S]*?)\n\}/)?.[1] ?? "";
  return [...body.matchAll(/^\s*case (\w+) = "([^"]+)"/gm)].map(([, name, raw]) => [raw, name]);
};

const actionSheetSortRows = () => [...actions.matchAll(
  /optionRow\(\s*active: store\.sort == \.(\w+),\s*icon: nil,\s*label: env\.preferences\.t\("([^"]+)", en: "([^"]+)"\)\s*\)\s*\{\s*store\.sort = \.(\w+)\s*store\.reload\(env: env\)/g,
)].map(([, active, label, english, selected]) => [active, label, english, selected]);

describe("native iOS memo-sort parity source checks", () => {
  test("the native sort enum contains all six exact API identifiers", () => {
    expect(sortEnumCases()).toEqual(sorts.map(([raw, name]) => [raw, name]));
  });

  test.each(sorts)("%s orders the real local SQLite rows to match the shared contract", (raw, caseName) => {
    const orderBy = extractOrderBy(caseName);
    expect(orderBy, `${caseName} SQL arm`).toBeDefined();
    const database = createDatabase();
    try {
      const ids = database.query(`SELECT id FROM mobile_memos ORDER BY ${orderBy}`).all().map(({ id }) => id);
      expect(ids).toEqual(expected[raw]);
    } finally {
      database.close();
    }
  });

  for (const [raw, caseName] of sorts.filter(([raw]) => raw.startsWith("title-"))) {
    for (const paginated of [true, false]) {
      test(`${raw} ${paginated ? "paged" : "tag-filter"} SQL tolerates corrupt cached JSON`, () => {
        const orderBy = extractOrderBy(caseName);
        expect(orderBy, `${caseName} SQL arm`).toBeDefined();
        const tableSQL = appDatabase.match(/CREATE TABLE mobile_memos \([\s\S]*?\);/)?.[0];
        expect(tableSQL, "real native mirror schema").toBeDefined();
        const queryTemplate = [...mirror.matchAll(/sql: "([^"]+)"/g)].map(([, sql]) => sql).find((sql) =>
          sql.startsWith("SELECT data_json FROM mobile_memos WHERE \\(whereSQL) ORDER BY \\(orderBy)")
          && sql.endsWith(" LIMIT ? OFFSET ?") === paginated
        );
        expect(queryTemplate, "real native list SQL").toBeDefined();
        const database = new Database(":memory:");
        try {
          database.exec(tableSQL);
          const insert = database.query(`INSERT INTO mobile_memos
            (scope, id, notebook_id, title, content_text, tags_text, is_pinned, is_deleted,
             created_at, updated_at, deleted_at, data_json)
            VALUES (?, ?, 'nb1', ?, '', 'Work', 0, 0, ?, ?, NULL, ?)`);
          const scope = "ios-sort-corruption";
          const corruptJSON = '{"title":';
          for (const [id, title] of [["valid-a", "Alpha"], ["valid-b", "Beta"], ["corrupt", "Between"]]) {
            const json = id === "corrupt" ? corruptJSON : JSON.stringify({ id, title, tags: ["Work"] });
            insert.run(scope, id, title, timestamp(1), timestamp(2), json);
          }
          const sql = queryTemplate
            .replace("\\(whereSQL)", "scope = ? AND is_deleted = ?")
            .replace("\\(orderBy)", orderBy);
          const args = paginated ? [scope, 0, 10, 0] : [scope, 0];
          let rows = [];
          expect(() => { rows = database.query(sql).all(...args); }).not.toThrow();
          expect(rows).toHaveLength(3);
          expect(rows.some(({ data_json }) => data_json === corruptJSON)).toBe(true);
          // SQL/source evidence only: the native decoder/skip path is covered
          // separately in LocalMirrorTests, not executed by this Bun harness.
          const validIds = rows.filter(({ data_json }) => data_json !== corruptJSON)
            .map(({ data_json }) => JSON.parse(data_json).id);
          expect(validIds).toEqual(raw === "title-asc" ? ["valid-a", "valid-b"] : ["valid-b", "valid-a"]);
        } finally {
          database.close();
        }
      });
    }
  }

  test("the iOS list sheet exposes each localized choice and updates/reloads that mode", () => {
    expect(actionSheetSortRows()).toEqual(sorts.map(([, name, label, english]) => [name, label, english, name]));
  });

  test("created ascending and descending cards display their creation timestamp", () => {
    const body = mobileUI.match(/static func resolve\(for sort: MemoSortMode\) -> Self \{([\s\S]*?)\n    \}/)?.[1] ?? "";
    expect(body).toContain("sort == .createdDesc || sort == .createdAsc ? .createdAt : .updatedAt");
  });

  test("trash SQL remains deletion-time descending then ID descending", () => {
    expect(mirror).toContain('orderBy = "deleted_at DESC, id DESC"');
    const database = createDatabase();
    try {
      database.exec("UPDATE mobile_memos SET deleted_at = '2026-02-01T00:00:00.000Z' WHERE id IN ('memo_p2', 'memo_a')");
      const trashIds = database.query("SELECT id FROM mobile_memos WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC, id DESC").all().map(({ id }) => id);
      expect(trashIds).toEqual(["memo_p2", "memo_a"]);
    } finally {
      database.close();
    }
  });
});
