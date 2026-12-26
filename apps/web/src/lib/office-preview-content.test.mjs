import { describe, expect, test } from "bun:test";
import * as XLSX from "xlsx";
import {
  OFFICE_PREVIEW_COL_LIMIT,
  OFFICE_PREVIEW_ROW_LIMIT,
  parseWorkbook,
} from "./office-preview-content.ts";

const workbookBuffer = (sheet, bookType) => {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, "数据");
  return XLSX.write(workbook, { type: "array", bookType });
};

describe("office spreadsheet preview parsing", () => {
  test("parses xlsx cells, number formats, merges and multiple sheets", async () => {
    const sheet = XLSX.utils.aoa_to_sheet([
      ["名称", "金额", "备注"],
      ["A", 1.5, "第一行"],
      ["合并", "", "跨行"],
      ["", "", "尾行"],
    ]);
    sheet.B2 = { t: "n", v: 1.5, z: "0.00" };
    sheet["!merges"] = [
      { s: { r: 2, c: 0 }, e: { r: 3, c: 0 } },
      { s: { r: 1, c: 2 }, e: { r: 1, c: 2 } },
    ];
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, sheet, "数据");
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([["second"]]), "第二页");
    const data = XLSX.write(workbook, { type: "array", bookType: "xlsx" });

    const parsed = await parseWorkbook(data);
    expect(parsed.sheets.map((item) => item.name)).toEqual(["数据", "第二页"]);

    const grid = parsed.sheets[0];
    expect(grid.columns).toEqual(["A", "B", "C"]);
    expect(grid.rows).toHaveLength(4);
    expect(grid.truncated).toBe(false);
    expect(grid.rows[1][1]).toMatchObject({ text: "1.50", numeric: true });
    expect(grid.rows[2][0]).toMatchObject({ text: "合并", rowSpan: 2, colSpan: 1 });
    // The covered cell in row 3 is omitted so HTML colspan/rowspan lays out correctly.
    expect(grid.rows[3].map((cell) => cell.text)).toEqual(["", "尾行"]);
    expect(parsed.sheets[1].rows[0][0].text).toBe("second");
  });

  test("parses legacy binary xls workbooks", async () => {
    const parsed = await parseWorkbook(
      workbookBuffer(XLSX.utils.aoa_to_sheet([["参数", 42]]), "xls"),
    );
    expect(parsed.sheets[0].rows[0].map((cell) => cell.text)).toEqual(["参数", "42"]);
    expect(parsed.sheets[0].rows[0][1].numeric).toBe(true);
  });

  test("clips oversized sheets and reports truncation", async () => {
    const rows = Array.from({ length: OFFICE_PREVIEW_ROW_LIMIT + 5 }, (_, index) =>
      Array.from({ length: 2 }, (_, column) => `${index + 1}-${column + 1}`),
    );
    const parsed = await parseWorkbook(workbookBuffer(XLSX.utils.aoa_to_sheet(rows), "xlsx"));
    const grid = parsed.sheets[0];
    expect(grid.totalRows).toBe(OFFICE_PREVIEW_ROW_LIMIT + 5);
    expect(grid.rows).toHaveLength(OFFICE_PREVIEW_ROW_LIMIT);
    expect(grid.truncated).toBe(true);
  });

  test("handles empty sheets and column limits", async () => {
    const parsed = await parseWorkbook(workbookBuffer(XLSX.utils.aoa_to_sheet([]), "xlsx"));
    expect(parsed.sheets[0]).toMatchObject({ rows: [], columns: [], truncated: false });

    const wide = XLSX.utils.aoa_to_sheet([
      Array.from({ length: OFFICE_PREVIEW_COL_LIMIT + 3 }, (_, index) => `c${index}`),
    ]);
    const wideParsed = await parseWorkbook(workbookBuffer(wide, "xlsx"));
    expect(wideParsed.sheets[0].columns).toHaveLength(OFFICE_PREVIEW_COL_LIMIT);
    expect(wideParsed.sheets[0].truncated).toBe(true);
  });
});
