import { describe, expect, test } from "bun:test";
import { isInlineOpenableResource, toInlineResourceUrl } from "./resource-open.ts";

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
});
