import { isPdfAttachment, resolvePlayableMediaMimeType } from "@edgeever/shared";

export const RESOURCE_DISPOSITION_QUERY_PARAM = "disposition";
export const RESOURCE_INLINE_DISPOSITION = "inline";
export { OFFICE_PREVIEW_PAGE_PATH, resolveOfficePreviewKind, toOfficePreviewUrl, type OfficePreviewKind } from "./office-preview-format";

const RESOURCE_BLOB_PATH_PATTERN = /\/api\/v1\/resources\/[^/]+\/blob$/;

const INLINE_TEXT_MIME_TYPES = new Set([
  "text/plain",
  "text/markdown",
  "text/csv",
  "application/json",
]);

const INLINE_TEXT_EXTENSIONS = new Set(["txt", "log", "md", "markdown", "csv", "json"]);

const INLINE_IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "gif", "webp", "avif", "bmp", "ico"]);

const normalizeMimeType = (mimeType: string | null | undefined) =>
  mimeType?.split(";")[0]?.trim().toLowerCase() ?? "";

const filenameExtension = (filename: string | null | undefined) => {
  const clean = filename?.trim().toLowerCase().split(/[?#]/)[0] ?? "";
  return /\.([a-z0-9]+)$/.exec(clean)?.[1] ?? "";
};

/**
 * Whether the browser can render this attachment directly in a new tab.
 * Mirrors the API's inline whitelist: PDFs, images (except SVG), audio/video,
 * and plain text formats. HTML, SVG, office documents and archives stay
 * downloads.
 */
export const isInlineOpenableResource = (
  mimeType: string | null | undefined,
  filename: string | null | undefined,
): boolean => {
  const mime = normalizeMimeType(mimeType);
  const extension = filenameExtension(filename);
  if (extension === "svg" || mime.includes("svg")) return false;

  if (mime && mime !== "application/octet-stream") {
    if (INLINE_TEXT_MIME_TYPES.has(mime)) return true;
    if (
      mime === "application/pdf"
      || mime.startsWith("image/")
      || mime.startsWith("audio/")
      || mime.startsWith("video/")
    ) return true;
    return false;
  }

  if (INLINE_TEXT_EXTENSIONS.has(extension)) return true;
  if (isPdfAttachment(null, filename)) return true;
  if (INLINE_IMAGE_EXTENSIONS.has(extension)) return true;
  return Boolean(resolvePlayableMediaMimeType(null, filename));
};

/**
 * Add `?disposition=inline` to an API resource blob URL. Non-resource URLs
 * (native desktop protocols, blob:, data:, external links) are returned as-is.
 */
export const toInlineResourceUrl = (url: string): string => {
  if (!url) return url;
  if (/^(?:edgeever-resource:|edgeever-staged:|blob:|data:)/.test(url)) return url;
  const isAbsolute = /^(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(url);
  try {
    const parsed = new URL(url, "http://edgeever.local");
    if (!RESOURCE_BLOB_PATH_PATTERN.test(parsed.pathname)) return url;
    parsed.searchParams.set(RESOURCE_DISPOSITION_QUERY_PARAM, RESOURCE_INLINE_DISPOSITION);
    return isAbsolute ? parsed.toString() : `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return url;
  }
};
