import { describe, expect, test } from "bun:test";
import {
  isInlineOpenableResource,
  resolveOfficePreviewKind,
  toInlineResourceUrl,
  toOfficePreviewUrl,
} from "./resource-open.ts";

describe("resource inline open helpers", () => {
  test("accepts browser-renderable types and rejects risky ones", () => {
    for (const [mimeType, filename] of [
      ["application/pdf", "report.pdf"],
      ["image/png", "diagram.png"],
      ["image/jpeg", "photo.jpg"],
      ["audio/mpeg", "track.mp3"],
      ["video/mp4", "clip.mp4"],
      ["text/plain", "brief.txt"],
      ["text/markdown", "notes.md"],
      ["text/csv", "rows.csv"],
      ["application/json", "data.json"],
      ["text/plain; charset=utf-8", "brief.txt"],
    ]) {
      expect(isInlineOpenableResource(mimeType, filename)).toBe(true);
    }

    for (const [mimeType, filename] of [
      ["text/html", "page.html"],
      ["image/svg+xml", "icon.svg"],
      ["application/zip", "archive.zip"],
      [
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "doc.docx",
      ],
      ["application/octet-stream", "archive.zip"],
      ["application/octet-stream", "page.html"],
      ["application/octet-stream", "icon.svg"],
      ["image/png", "icon.svg"],
    ]) {
      expect(isInlineOpenableResource(mimeType, filename)).toBe(false);
    }
  });

  test("falls back to the filename when the MIME type is missing or generic", () => {
    for (const filename of [
      "brief.txt",
      "notes.md",
      "rows.csv",
      "data.json",
      "report.pdf",
      "diagram.png",
      "track.flac",
      "clip.mp4",
    ]) {
      expect(isInlineOpenableResource("", filename)).toBe(true);
      expect(isInlineOpenableResource("application/octet-stream", filename)).toBe(true);
    }

    for (const filename of ["page.html", "icon.svg", "archive.zip", "doc.docx"]) {
      expect(isInlineOpenableResource("", filename)).toBe(false);
      expect(isInlineOpenableResource("application/octet-stream", filename)).toBe(false);
    }
  });

  test("adds disposition=inline to API resource blob URLs", () => {
    expect(toInlineResourceUrl("/api/v1/resources/res_1/blob"))
      .toBe("/api/v1/resources/res_1/blob?disposition=inline");
    expect(toInlineResourceUrl("/api/v1/resources/res_1/blob?foo=1"))
      .toBe("/api/v1/resources/res_1/blob?foo=1&disposition=inline");
    expect(toInlineResourceUrl("/api/v1/resources/res_1/blob?disposition=attachment"))
      .toBe("/api/v1/resources/res_1/blob?disposition=inline");
    expect(toInlineResourceUrl("/api/v1/resources/res%201/blob#page=2"))
      .toBe("/api/v1/resources/res%201/blob?disposition=inline#page=2");
    expect(toInlineResourceUrl("https://notes.example.com/api/v1/resources/res_1/blob"))
      .toBe("https://notes.example.com/api/v1/resources/res_1/blob?disposition=inline");
  });

  test("leaves non-resource URLs untouched", () => {
    for (const url of [
      "edgeever-resource://resource/res_1",
      "edgeever-staged://stage_1",
      "blob:https://notes.example.com/abc",
      "data:text/plain;base64,aGVsbG8=",
      "https://example.com/files/report.pdf",
      "",
    ]) {
      expect(toInlineResourceUrl(url)).toBe(url);
    }
  });

  test("recognizes office formats for the standalone preview page", () => {
    expect(resolveOfficePreviewKind("", "报表.xlsx")).toBe("spreadsheet");
    expect(resolveOfficePreviewKind("application/vnd.ms-excel", "legacy.xls")).toBe("spreadsheet");
    expect(resolveOfficePreviewKind("application/vnd.ms-excel", "no-extension")).toBe("spreadsheet");
    expect(resolveOfficePreviewKind("application/octet-stream", "macro.xlsm")).toBe("spreadsheet");
    expect(
      resolveOfficePreviewKind(
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "方案",
      ),
    ).toBe("document");
    expect(resolveOfficePreviewKind("", "合同.docx")).toBe("document");

    for (const [mimeType, filename] of [
      ["application/msword", "legacy.doc"],
      ["", "archive.rar"],
      ["application/zip", "pack.zip"],
      ["application/pdf", "report.pdf"],
      ["", "page.html"],
    ]) {
      expect(resolveOfficePreviewKind(mimeType, filename)).toBeNull();
    }
  });

  test("builds the office preview page URL for resource blobs", () => {
    expect(toOfficePreviewUrl("/api/v1/resources/res_1/blob", "报表.xlsx")).toBe(
      "/office-preview.html?src=%2Fapi%2Fv1%2Fresources%2Fres_1%2Fblob&name=%E6%8A%A5%E8%A1%A8.xlsx",
    );
    expect(toOfficePreviewUrl("https://notes.example.com/api/v1/resources/res_1/blob?foo=1", "合同.docx")).toBe(
      "/office-preview.html?src=https%3A%2F%2Fnotes.example.com%2Fapi%2Fv1%2Fresources%2Fres_1%2Fblob%3Ffoo%3D1&name=%E5%90%88%E5%90%8C.docx",
    );
    for (const [url, filename] of [
      ["/api/v1/resources/res_1/blob", "archive.rar"],
      ["/api/v1/resources/res_1/blob", "doc.doc"],
      ["edgeever-resource://resource/res_1", "book.xlsx"],
      ["https://example.com/files/book.xlsx", "book.xlsx"],
      ["/api/v1/resources/res_1/blob", ""],
    ]) {
      expect(toOfficePreviewUrl(url, filename)).toBeNull();
    }
  });
});
