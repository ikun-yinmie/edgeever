import { describe, expect, test } from "bun:test";
import {
  MAX_ATTACHMENT_UPLOAD_BYTES,
  MAX_IMAGE_UPLOAD_BYTES,
  contentDispositionAttachment,
  inferImageExtension,
  mapResourceListItem,
  normalizeFilename,
  replaceResourceContent,
  resolveResourceBlobDisposition,
  resolveResourceInlineContentType,
  validateAttachmentUpload,
  validateImageUpload,
} from "./resource-service.ts";

const resourceRow = {
  id: "res_1",
  memo_id: "memo_1",
  original_memo_id: null,
  bucket_name: "resources",
  object_key: "workspaces/ws/memos/memo_1/res_1",
  storage_config_id: "builtin",
  kind: "image",
  mime_type: "image/png",
  filename: "diagram.png",
  byte_size: 128,
  sha256: "checksum",
  width: 640,
  height: 480,
  created_at: "2026-08-08T00:00:00.000Z",
  updated_at: "2026-08-08T01:00:00.000Z",
  memo_title: "Architecture",
  memo_excerpt: "System overview",
  memo_is_deleted: 0,
};

describe("resource service contracts", () => {
  test("maps storage-only fields out of public resource responses", () => {
    expect(mapResourceListItem(resourceRow)).toEqual({
      id: "res_1",
      memoId: "memo_1",
      originalMemoId: null,
      kind: "image",
      mimeType: "image/png",
      filename: "diagram.png",
      byteSize: 128,
      sha256: "checksum",
      width: 640,
      height: 480,
      createdAt: "2026-08-08T00:00:00.000Z",
      updatedAt: "2026-08-08T01:00:00.000Z",
      url: "/api/v1/resources/res_1/blob",
      memoTitle: "Architecture",
      memoExcerpt: "System overview",
      memoDeleted: false,
    });
  });

  test("normalizes filenames and keeps UTF-8 download names", () => {
    expect(normalizeFilename("  reports/季度\u0000.pdf  ")).toBe("reports-季度.pdf");
    const disposition = contentDispositionAttachment("季度报告 (最终版)'*.pdf");
    expect(disposition).toBe(
      "attachment; filename=\"download.pdf\"; filename*=UTF-8''%E5%AD%A3%E5%BA%A6%E6%8A%A5%E5%91%8A%20%28%E6%9C%80%E7%BB%88%E7%89%88%29%27%2A.pdf",
    );
    expect(new Headers({ "Content-Disposition": disposition }).get("Content-Disposition")).toBe(disposition);
    expect(contentDispositionAttachment("résumé.pdf")).toContain('filename="resume.pdf"');
  });

  test("infers normalized image extensions", () => {
    expect(inferImageExtension("photo.JPEG", "application/octet-stream")).toBe(".jpg");
    expect(inferImageExtension("photo", "image/avif")).toBe(".avif");
  });

  test("only whitelists browser-safe types for inline rendering", () => {
    expect(resolveResourceInlineContentType("application/pdf", "report.pdf")).toBe("application/pdf");
    expect(resolveResourceInlineContentType("image/png", "diagram.png")).toBe("image/png");
    expect(resolveResourceInlineContentType("audio/mpeg", "track.mp3")).toBe("audio/mpeg");
    expect(resolveResourceInlineContentType("video/mp4", "clip.mp4")).toBe("video/mp4");
    expect(resolveResourceInlineContentType("text/plain", "brief.txt")).toBe("text/plain; charset=utf-8");
    expect(resolveResourceInlineContentType("text/markdown", "notes.md")).toBe("text/markdown; charset=utf-8");
    expect(resolveResourceInlineContentType("text/csv", "rows.csv")).toBe("text/csv; charset=utf-8");
    expect(resolveResourceInlineContentType("application/json", "data.json")).toBe("application/json; charset=utf-8");
    expect(resolveResourceInlineContentType("application/octet-stream", "notes.md")).toBe("text/markdown; charset=utf-8");
    expect(resolveResourceInlineContentType("application/octet-stream", "data.csv")).toBe("text/csv; charset=utf-8");
    expect(resolveResourceInlineContentType("application/octet-stream", "payload.json")).toBe("application/json; charset=utf-8");

    expect(resolveResourceInlineContentType("text/html", "page.html")).toBeNull();
    expect(resolveResourceInlineContentType("application/octet-stream", "page.html")).toBeNull();
    expect(resolveResourceInlineContentType("image/svg+xml", "icon.svg")).toBeNull();
    expect(resolveResourceInlineContentType("application/octet-stream", "icon.svg")).toBeNull();
    expect(resolveResourceInlineContentType("image/png", "icon.svg")).toBeNull();
    expect(resolveResourceInlineContentType("application/zip", "archive.zip")).toBeNull();
    expect(resolveResourceInlineContentType(
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "doc.docx",
    )).toBeNull();
  });

  test("requires the inline disposition opt-in for text types but keeps media inline by default", () => {
    expect(resolveResourceBlobDisposition({
      kind: "attachment",
      mimeType: "text/plain",
      filename: "brief.txt",
      requestedDisposition: "inline",
    })).toBe("inline");
    expect(resolveResourceBlobDisposition({
      kind: "attachment",
      mimeType: "text/plain",
      filename: "brief.txt",
    })).toBe("attachment");
    expect(resolveResourceBlobDisposition({
      kind: "attachment",
      mimeType: "text/html",
      filename: "page.html",
      requestedDisposition: "inline",
    })).toBe("attachment");
    expect(resolveResourceBlobDisposition({
      kind: "attachment",
      mimeType: "image/svg+xml",
      filename: "icon.svg",
      requestedDisposition: "inline",
    })).toBe("attachment");
    expect(resolveResourceBlobDisposition({
      kind: "attachment",
      mimeType: "application/zip",
      filename: "archive.zip",
      requestedDisposition: "inline",
    })).toBe("attachment");
    expect(resolveResourceBlobDisposition({
      kind: "attachment",
      mimeType: "application/pdf",
      filename: "report.pdf",
    })).toBe("inline");
    expect(resolveResourceBlobDisposition({
      kind: "image",
      mimeType: "image/png",
      filename: "diagram.png",
    })).toBe("inline");
    expect(resolveResourceBlobDisposition({
      kind: "image",
      mimeType: "image/svg+xml",
      filename: "icon.svg",
    })).toBe("attachment");
    expect(resolveResourceBlobDisposition({
      kind: "image",
      mimeType: "image/png",
      filename: "diagram.png",
      requestedDisposition: "attachment",
    })).toBe("attachment");
  });

  test("enforces upload type and size boundaries", () => {
    expect(() => validateImageUpload("image/png", MAX_IMAGE_UPLOAD_BYTES)).not.toThrow();
    expect(() => validateAttachmentUpload(MAX_ATTACHMENT_UPLOAD_BYTES)).not.toThrow();
    expect(() => validateImageUpload("image/svg+xml", 128)).toThrow();
    expect(() => validateAttachmentUpload(MAX_ATTACHMENT_UPLOAD_BYTES + 1)).toThrow();
  });

  test("replaces bytes through a conditional object-pointer swap", async () => {
    let current = { ...resourceRow, kind: "attachment", mime_type: "application/octet-stream" };
    const stored = [];
    const deleted = [];
    const database = {
      prepare(sql) {
        const statement = {
          bind(...values) {
            return {
              first: async () => {
                if (sql.includes("object_storage_configs")) return {
                  id: "builtin", provider: "builtin", display_name: "Builtin", endpoint: null,
                  region: null, bucket: null, access_key_id: null, secret_access_key_encrypted: null,
                  force_path_style: 0, object_prefix: "", is_active: 1,
                };
                if (sql.includes("FROM resources")) return current;
                return null;
              },
              run: async () => {
                if (sql.startsWith("UPDATE resources") && current.sha256 === values[7]) {
                  current = {
                    ...current,
                    object_key: values[0],
                    mime_type: values[1],
                    filename: values[2],
                    byte_size: values[3],
                    sha256: values[4],
                    width: null,
                    height: null,
                    updated_at: values[5],
                  };
                }
                return { success: true, results: [], meta: {} };
              },
            };
          },
          first: async () => null,
          run: async () => ({ success: true, results: [], meta: {} }),
        };
        return statement;
      },
    };
    const context = {
      get: () => ({ workspaceId: "ws_1" }),
      env: {
        storage: {
          db: database,
          resources: {
            put: async (key, bytes) => stored.push({ key, bytes }),
            delete: async (key) => deleted.push(key),
          },
        },
      },
    };

    const updated = await replaceResourceContent(context, {
      resourceId: "res_1",
      expectedContentHash: "checksum",
      filename: "drawing.excalidraw",
      mimeType: "application/vnd.excalidraw+json",
      bytes: new TextEncoder().encode("scene"),
      actor: { actorType: "agent", actorId: "token_1" },
    });

    expect(updated).toMatchObject({
      id: "res_1",
      filename: "drawing.excalidraw",
      mimeType: "application/vnd.excalidraw+json",
      byteSize: 5,
    });
    expect(stored).toHaveLength(1);
    expect(stored[0].key).not.toBe(resourceRow.object_key);
    expect(deleted).toEqual([resourceRow.object_key]);

    await expect(replaceResourceContent(context, {
      resourceId: "res_1",
      expectedContentHash: "stale",
      filename: "drawing.excalidraw",
      mimeType: "application/vnd.excalidraw+json",
      bytes: new TextEncoder().encode("other"),
      actor: { actorType: "agent", actorId: "token_1" },
    })).rejects.toMatchObject({ code: "resource_conflict", status: 409 });
    expect(stored).toHaveLength(1);
  });
});
