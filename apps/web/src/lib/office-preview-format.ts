export const OFFICE_PREVIEW_PAGE_PATH = "/office-preview.html";

export type OfficePreviewKind = "spreadsheet" | "document";

const RESOURCE_BLOB_PATH_PATTERN = /\/api\/v1\/resources\/[^/]+\/blob$/;

const SPREADSHEET_MIME_TYPES = new Set([
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-excel",
  "application/vnd.ms-excel.sheet.macroenabled.12",
  "application/vnd.ms-excel.sheet.binary.macroenabled.12",
  "application/vnd.oasis.opendocument.spreadsheet",
]);

const SPREADSHEET_EXTENSIONS = new Set(["xlsx", "xls", "xlsm", "xlsb", "ods"]);

const DOCUMENT_MIME_TYPES = new Set([
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
]);

const DOCUMENT_EXTENSIONS = new Set(["docx"]);

const normalizeMimeType = (mimeType: string | null | undefined) =>
  mimeType?.split(";")[0]?.trim().toLowerCase() ?? "";

const filenameExtension = (filename: string | null | undefined) => {
  const clean = filename?.trim().toLowerCase().split(/[?#]/)[0] ?? "";
  return /\.([a-z0-9]+)$/.exec(clean)?.[1] ?? "";
};

/**
 * Which formats the web office preview page can render in a new tab.
 * Legacy binary `.doc` is intentionally excluded: no browser parser exists.
 */
export const resolveOfficePreviewKind = (
  mimeType: string | null | undefined,
  filename: string | null | undefined,
): OfficePreviewKind | null => {
  const mime = normalizeMimeType(mimeType);
  const extension = filenameExtension(filename);
  if (SPREADSHEET_EXTENSIONS.has(extension) || SPREADSHEET_MIME_TYPES.has(mime)) return "spreadsheet";
  if (DOCUMENT_EXTENSIONS.has(extension) || DOCUMENT_MIME_TYPES.has(mime)) return "document";
  return null;
};

/**
 * Build the standalone preview page URL for a resource blob. Returns null for
 * non-resource URLs or formats the preview page cannot render.
 */
export const toOfficePreviewUrl = (
  url: string,
  filename: string | null | undefined,
): string | null => {
  if (!url || !resolveOfficePreviewKind(null, filename)) return null;
  if (/^(?:edgeever-resource:|edgeever-staged:|blob:|data:)/.test(url)) return null;
  try {
    const parsed = new URL(url, "http://edgeever.local");
    if (!RESOURCE_BLOB_PATH_PATTERN.test(parsed.pathname)) return null;
    const source = /^(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(url)
      ? parsed.toString()
      : `${parsed.pathname}${parsed.search}${parsed.hash}`;
    const params = new URLSearchParams();
    params.set("src", source);
    params.set("name", filename?.trim() ?? "");
    return `${OFFICE_PREVIEW_PAGE_PATH}?${params.toString()}`;
  } catch {
    return null;
  }
};
