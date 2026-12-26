export type OfficePreviewLocale = "zh-CN" | "en-US" | "ja";

type PreviewStrings = {
  loading: string;
  errorTitle: string;
  errorDescription: string;
  download: string;
  unsupported: string;
  truncated: (rows: number, cols: number) => string;
  emptySheet: string;
  sheetsLabel: string;
  sheetLabel: (name: string) => string;
};

const LOCALE_STORAGE_KEYS = ["edgeever.locale.preference", "edgeever.locale"] as const;

export const matchOfficePreviewLocale = (value: string | null | undefined): OfficePreviewLocale | null => {
  if (!value) return null;
  const normalized = value.trim().replaceAll("_", "-").toLowerCase();
  if (normalized === "zh" || normalized.startsWith("zh-")) return "zh-CN";
  if (normalized === "en" || normalized.startsWith("en-")) return "en-US";
  if (normalized === "ja" || normalized.startsWith("ja-")) return "ja";
  return null;
};

export const detectOfficePreviewLocale = (
  storedValues: readonly (string | null | undefined)[] = [],
  browserLanguages: readonly (string | null | undefined)[] = [],
): OfficePreviewLocale => {
  for (const stored of storedValues) {
    const matched = matchOfficePreviewLocale(stored);
    if (matched) return matched;
  }
  let sawCandidate = false;
  for (const candidate of browserLanguages) {
    if (!candidate?.trim()) continue;
    sawCandidate = true;
    for (const tag of candidate.split(",").map((part) => part.split(";")[0]?.trim() ?? "")) {
      const matched = matchOfficePreviewLocale(tag);
      if (matched) return matched;
    }
  }
  return sawCandidate ? "en-US" : "zh-CN";
};

export const readOfficePreviewLocale = (): OfficePreviewLocale => {
  let storedValues: Array<string | null> = [];
  try {
    storedValues = LOCALE_STORAGE_KEYS.map((key) => window.localStorage.getItem(key));
  } catch {
    storedValues = [];
  }
  const browserLanguages = typeof navigator === "undefined"
    ? []
    : (navigator.languages?.length ? navigator.languages : [navigator.language]);
  return detectOfficePreviewLocale(storedValues, browserLanguages);
};

export const getOfficePreviewStrings = (locale: OfficePreviewLocale): PreviewStrings => {
  if (locale === "en-US") {
    return {
      loading: "Loading file…",
      errorTitle: "Unable to preview this file",
      errorDescription: "The file could not be loaded. It may have been deleted, you may not have access, or the file may be corrupted.",
      download: "Download original",
      unsupported: "This format cannot be previewed online yet. Download it to view.",
      truncated: (rows, cols) => `This sheet is large; showing the first ${rows} rows and ${cols} columns.`,
      emptySheet: "This sheet is empty.",
      sheetsLabel: "Sheets",
      sheetLabel: (name) => `Sheet: ${name}`,
    };
  }
  if (locale === "ja") {
    return {
      loading: "ファイルを読み込み中…",
      errorTitle: "このファイルをプレビューできません",
      errorDescription: "ファイルを読み込めませんでした。削除されたか、アクセス権がないか、ファイルが破損している可能性があります。",
      download: "元のファイルをダウンロード",
      unsupported: "この形式はオンラインプレビューに未対応です。ダウンロードして確認してください。",
      truncated: (rows, cols) => `表が大きいため、先頭 ${rows} 行・${cols} 列のみ表示しています。`,
      emptySheet: "このシートには内容がありません。",
      sheetsLabel: "シート一覧",
      sheetLabel: (name) => `シート：${name}`,
    };
  }
  return {
    loading: "正在加载文件…",
    errorTitle: "无法预览该文件",
    errorDescription: "文件读取失败，可能已被删除、没有访问权限或文件已损坏。",
    download: "下载原文件",
    unsupported: "暂不支持在线预览此格式，请下载后查看。",
    truncated: (rows, cols) => `表格较大，仅显示前 ${rows} 行、${cols} 列。`,
    emptySheet: "此工作表没有内容。",
    sheetsLabel: "工作表列表",
    sheetLabel: (name) => `工作表：${name}`,
  };
};
