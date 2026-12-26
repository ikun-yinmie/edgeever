export type OfficeSheetCell = {
  text: string;
  rowSpan: number;
  colSpan: number;
  numeric: boolean;
};

export type OfficeSheetGrid = {
  name: string;
  columns: string[];
  rows: OfficeSheetCell[][];
  totalRows: number;
  totalCols: number;
  truncated: boolean;
};

export type OfficeWorkbookGrid = {
  sheets: OfficeSheetGrid[];
};

export type DocxConversion = {
  html: string;
  messages: string[];
};

/** Huge sheets are clipped so a 100k-row export cannot freeze the tab. */
export const OFFICE_PREVIEW_ROW_LIMIT = 500;
export const OFFICE_PREVIEW_COL_LIMIT = 60;
const OFFICE_PREVIEW_CELL_LIMIT = 30_000;

const cellKey = (row: number, col: number) => `${row},${col}`;

const cellText = (
  XLSX: typeof import("xlsx"),
  cell: import("xlsx").CellObject | undefined,
): string => {
  if (!cell) return "";
  if (typeof cell.w === "string" && cell.w.length > 0) return cell.w;
  if (cell.v === undefined || cell.v === null) return "";
  try {
    return XLSX.utils.format_cell(cell);
  } catch {
    return String(cell.v);
  }
};

export const parseWorkbook = async (data: ArrayBuffer): Promise<OfficeWorkbookGrid> => {
  const XLSX = await import("xlsx");
  const workbook = XLSX.read(data, { type: "array" });
  const sheets = workbook.SheetNames.map((name): OfficeSheetGrid => {
    const sheet = workbook.Sheets[name];
    const ref = sheet?.["!ref"];
    if (!sheet || !ref) {
      return { name, columns: [], rows: [], totalRows: 0, totalCols: 0, truncated: false };
    }

    const range = XLSX.utils.decode_range(ref);
    const totalRows = range.e.r - range.s.r + 1;
    const totalCols = range.e.c - range.s.c + 1;
    const rowCount = Math.min(totalRows, OFFICE_PREVIEW_ROW_LIMIT);
    const colCount = Math.min(
      totalCols,
      OFFICE_PREVIEW_COL_LIMIT,
      Math.max(1, Math.floor(OFFICE_PREVIEW_CELL_LIMIT / Math.max(1, rowCount))),
    );
    const lastRow = range.s.r + rowCount - 1;
    const lastCol = range.s.c + colCount - 1;

    const merges = sheet["!merges"] ?? [];
    const anchorMerges = new Map<string, { rowSpan: number; colSpan: number }>();
    const covered = new Set<string>();
    for (const merge of merges) {
      const startRow = Math.max(merge.s.r, range.s.r);
      const startCol = Math.max(merge.s.c, range.s.c);
      const endRow = Math.min(merge.e.r, lastRow);
      const endCol = Math.min(merge.e.c, lastCol);
      if (endRow < startRow || endCol < startCol) continue;
      anchorMerges.set(cellKey(startRow, startCol), {
        rowSpan: endRow - startRow + 1,
        colSpan: endCol - startCol + 1,
      });
      for (let row = startRow; row <= endRow; row += 1) {
        for (let col = startCol; col <= endCol; col += 1) {
          if (row === startRow && col === startCol) continue;
          covered.add(cellKey(row, col));
        }
      }
    }

    const rows: OfficeSheetCell[][] = [];
    for (let row = range.s.r; row <= lastRow; row += 1) {
      const cells: OfficeSheetCell[] = [];
      for (let col = range.s.c; col <= lastCol; col += 1) {
        const key = cellKey(row, col);
        if (covered.has(key)) continue;
        const cell = sheet[XLSX.utils.encode_cell({ r: row, c: col })];
        const merge = anchorMerges.get(key);
        cells.push({
          text: cellText(XLSX, cell),
          rowSpan: merge?.rowSpan ?? 1,
          colSpan: merge?.colSpan ?? 1,
          numeric: cell?.t === "n",
        });
      }
      rows.push(cells);
    }

    const columns = Array.from({ length: colCount }, (_, index) =>
      XLSX.utils.encode_col(range.s.c + index),
    );

    return {
      name,
      columns,
      rows,
      totalRows,
      totalCols,
      truncated: rowCount < totalRows || colCount < totalCols,
    };
  });
  return { sheets };
};

type MammothModule = {
  convertToHtml: (input: { arrayBuffer: ArrayBuffer }) => Promise<{
    value: string;
    messages: Array<{ message: string }>;
  }>;
};

let linkHookInstalled = false;

export const convertDocxToHtml = async (data: ArrayBuffer): Promise<DocxConversion> => {
  const [mammothModule, domPurifyModule] = await Promise.all([
    import("mammoth"),
    import("dompurify"),
  ]);
  const mammoth = ((mammothModule as unknown as { default?: MammothModule }).default
    ?? (mammothModule as unknown as MammothModule));
  const DOMPurify = domPurifyModule.default;
  if (!linkHookInstalled) {
    DOMPurify.addHook("afterSanitizeAttributes", (node) => {
      if (node.nodeName === "A") {
        node.setAttribute("target", "_blank");
        node.setAttribute("rel", "noopener noreferrer");
      }
    });
    linkHookInstalled = true;
  }
  const result = await mammoth.convertToHtml({ arrayBuffer: data });
  const html = DOMPurify.sanitize(result.value, {
    USE_PROFILES: { html: true },
  });
  return {
    html,
    messages: result.messages.map((message) => message.message).filter(Boolean),
  };
};
