import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { registerResourceRoutes } from "./resource-routes.ts";

const resourceRow = {
  id: "res_1",
  memo_id: "memo_1",
  original_memo_id: null,
  bucket_name: "resources",
  object_key: "resource-key",
  storage_config_id: "builtin",
  kind: "attachment",
  mime_type: "application/pdf",
  filename: "report.pdf",
  byte_size: 256,
  sha256: "checksum",
  width: null,
  height: null,
  created_at: "2026-08-08T00:00:00.000Z",
  updated_at: "2026-08-08T00:00:00.000Z",
  memo_title: "Report",
  memo_excerpt: "Quarterly report",
  memo_is_deleted: 0,
};

const agentAuth = {
  kind: "agent",
  actorType: "agent",
  actorId: "token_1",
  username: "automation",
  displayName: null,
  scopes: ["read:resources"],
  workspaceId: "ws_1",
  role: "member",
};

const createEnvironment = () => ({
  storage: {
    db: {
      prepare: (sql) => ({
        first: async () => null,
        bind: () => ({
          all: async () => ({ results: sql.includes("ORDER BY r.created_at") ? [resourceRow] : [] }),
          first: async () => sql.includes("COUNT(*)") ? {
            total_count: 1,
            total_bytes: 256,
            image_count: 0,
            attachment_count: 1,
          } : null,
        }),
      }),
      batch: async () => [],
    },
    resources: {},
  },
});

const createApp = (auth = agentAuth, getResourceRow = async () => null, overrides = {}) => {
  const app = new Hono();
  app.onError((error, context) => context.json({ error: { message: error.message } }, 500));
  app.use("/api/v1/*", async (context, next) => {
    context.set("auth", auth);
    await next();
  });
  registerResourceRoutes(app, {
    clampNumber: (value, min, max) => Math.min(Math.max(value, min), max),
    createAttachmentResource: async () => { throw new Error("Unexpected upload"); },
    createImageResource: async () => { throw new Error("Unexpected upload"); },
    getMemoDetail: async () => null,
    getResourceRow,
    resolveSharedResourceRow: async () => null,
    initiateResourceUpload: async () => { throw new Error("Unexpected multipart initialization"); },
    uploadResourcePart: async () => { throw new Error("Unexpected multipart part"); },
    completeResourceUpload: async () => { throw new Error("Unexpected multipart completion"); },
    abortResourceUpload: async () => { throw new Error("Unexpected multipart abort"); },
    replaceResourceContent: async () => { throw new Error("Unexpected resource replacement"); },
    ...overrides,
  });
  return app;
};

describe("resource route contracts", () => {
  test("returns mapped resources and aggregate storage usage", async () => {
    const response = await createApp().request(
      "/api/v1/resources?limit=9999",
      {},
      createEnvironment(),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      resources: [{
        id: "res_1",
        memoId: "memo_1",
        filename: "report.pdf",
        memoTitle: "Report",
      }],
      summary: {
        totalCount: 1,
        totalBytes: 256,
        imageCount: 0,
        attachmentCount: 1,
      },
    });
  });

  test("enforces write scope before parsing an upload", async () => {
    const response = await createApp().request(
      "/api/v1/memos/memo_1/resources",
      { method: "POST" },
      createEnvironment(),
    );

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: { code: "forbidden" } });
  });

  test("replaces resource content with an explicit optimistic-concurrency baseline", async () => {
    let replacement;
    const form = new FormData();
    form.append("file", new File(["scene"], "drawing.excalidraw", { type: "application/vnd.excalidraw+json" }));
    form.append("expectedContentHash", "checksum");
    form.append("mimeType", "application/vnd.excalidraw+json");
    form.append("filename", "drawing.excalidraw");
    const response = await createApp(
      { ...agentAuth, scopes: ["write:resources"] },
      async () => resourceRow,
      {
        replaceResourceContent: async (_context, input) => {
          replacement = input;
          return { ...resourceRow, sha256: "next-checksum", byte_size: 5 };
        },
      },
    ).request(
      "/api/v1/resources/res_1/blob",
      { method: "PUT", body: form },
      createEnvironment(),
    );

    expect(response.status).toBe(200);
    expect(replacement).toMatchObject({
      resourceId: "res_1",
      expectedContentHash: "checksum",
      filename: "drawing.excalidraw",
      mimeType: "application/vnd.excalidraw+json",
    });
    expect(new TextDecoder().decode(replacement.bytes)).toBe("scene");
    expect(await response.json()).toMatchObject({ resource: { id: "res_1", sha256: "next-checksum" } });
  });

  test("initializes a bounded multipart upload after memo authorization", async () => {
    let input;
    const response = await createApp(
      { ...agentAuth, scopes: ["write:resources"] },
      async () => null,
      {
        getMemoDetail: async () => ({ id: "memo_1" }),
        initiateResourceUpload: async (_context, value) => {
          input = value;
          return {
            id: "upload_1",
            resourceId: "res_1",
            partSize: 8 * 1024 * 1024,
            partCount: 2,
            byteSize: 9 * 1024 * 1024,
            expiresAt: "2026-09-01T00:00:00.000Z",
          };
        },
      },
    ).request(
      "/api/v1/memos/memo_1/resource-uploads",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          filename: "archive.zip",
          mimeType: "application/zip",
          byteSize: 9 * 1024 * 1024,
        }),
      },
      createEnvironment(),
    );

    expect(response.status).toBe(201);
    expect(input).toEqual({
      memoId: "memo_1",
      filename: "archive.zip",
      mimeType: "application/zip",
      byteSize: 9 * 1024 * 1024,
    });
    expect(await response.json()).toMatchObject({ upload: { id: "upload_1", partCount: 2 } });
  });

  test("streams an exact-sized upload part to the multipart service", async () => {
    let streamed = "";
    const response = await createApp(
      { ...agentAuth, scopes: ["write:resources"] },
      async () => null,
      {
        uploadResourcePart: async (_context, uploadId, partNumber, body, byteSize) => {
          streamed = await new Response(body).text();
          expect({ uploadId, partNumber, byteSize }).toEqual({ uploadId: "upload_1", partNumber: 2, byteSize: 4 });
          return { partNumber, byteSize };
        },
      },
    ).request(
      "/api/v1/resource-uploads/upload_1/parts/2",
      {
        method: "PUT",
        headers: { "Content-Type": "application/octet-stream", "Content-Length": "4" },
        body: "part",
      },
      createEnvironment(),
    );

    expect(response.status).toBe(200);
    expect(streamed).toBe("part");
  });

  test("serves PDF attachments with UTF-8 filenames inline using an ASCII-safe header", async () => {
    const environment = createEnvironment();
    environment.storage.resources = {
      get: async () => ({
        body: new Blob([new Uint8Array(256)]).stream(),
        size: 256,
        writeHttpMetadata: () => {},
      }),
    };
    const response = await createApp(agentAuth, async () => ({
      ...resourceRow,
      filename: "季度报告.pdf",
      storage_config_id: null,
    })).request(
      "/api/v1/resources/res_1/blob",
      {},
      environment,
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("application/pdf");
    expect(response.headers.get("Content-Disposition")).toBe(
      "inline; filename=\"download.pdf\"; filename*=UTF-8''%E5%AD%A3%E5%BA%A6%E6%8A%A5%E5%91%8A.pdf",
    );
    expect(response.headers.get("Accept-Ranges")).toBe("bytes");
  });

  test("serves a validated PDF byte range without reading the whole object", async () => {
    const environment = createEnvironment();
    let requestedOptions;
    environment.storage.resources = {
      get: async (_key, options) => {
        requestedOptions = options;
        return {
          body: new Blob([new TextEncoder().encode("2345")]).stream(),
          size: 256,
          range: { offset: 2, length: 4 },
          writeHttpMetadata: () => {},
        };
      },
    };
    const response = await createApp(agentAuth, async () => ({ ...resourceRow, storage_config_id: null })).request(
      "/api/v1/resources/res_1/blob",
      { headers: { Range: "bytes=2-5" } },
      environment,
    );

    expect(requestedOptions).toEqual({ range: { offset: 2, length: 4 } });
    expect(response.status).toBe(206);
    expect(response.headers.get("Content-Range")).toBe("bytes 2-5/256");
    expect(response.headers.get("Content-Length")).toBe("4");
    expect(await response.text()).toBe("2345");
  });

  test("serves a plain-text attachment inline when disposition=inline is requested", async () => {
    const environment = createEnvironment();
    environment.storage.resources = {
      get: async () => ({
        body: new Blob([new TextEncoder().encode("brief payload")]).stream(),
        size: 13,
        writeHttpMetadata: () => {},
      }),
    };
    const response = await createApp(agentAuth, async () => ({
      ...resourceRow,
      kind: "attachment",
      mime_type: "text/plain",
      filename: "brief.txt",
      byte_size: 13,
      storage_config_id: null,
    })).request(
      "/api/v1/resources/res_1/blob?disposition=inline",
      {},
      environment,
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("text/plain; charset=utf-8");
    expect(response.headers.get("Content-Disposition")).toStartWith('inline; filename="brief.txt"');
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(response.headers.get("Accept-Ranges")).toBe("bytes");
    expect(await response.text()).toBe("brief payload");
  });

  test("serves text attachments with UTF-8 charsets and keeps range support", async () => {
    for (const [mimeType, filename, expectedType] of [
      ["text/markdown", "notes.md", "text/markdown; charset=utf-8"],
      ["text/csv", "rows.csv", "text/csv; charset=utf-8"],
      ["application/json", "payload.json", "application/json; charset=utf-8"],
    ]) {
      const environment = createEnvironment();
      environment.storage.resources = {
        get: async (_key, options) => ({
          body: new Blob([new TextEncoder().encode("2345")]).stream(),
          size: 13,
          range: options?.range ? { offset: options.range.offset, length: options.range.length } : undefined,
          writeHttpMetadata: () => {},
        }),
      };
      const response = await createApp(agentAuth, async () => ({
        ...resourceRow,
        kind: "attachment",
        mime_type: mimeType,
        filename,
        byte_size: 13,
        storage_config_id: null,
      })).request(
        "/api/v1/resources/res_1/blob?disposition=inline",
        { headers: { Range: "bytes=2-5" } },
        environment,
      );

      expect(response.status).toBe(206);
      expect(response.headers.get("Content-Type")).toBe(expectedType);
      expect(response.headers.get("Content-Disposition")).toStartWith("inline;");
      expect(response.headers.get("Content-Range")).toBe("bytes 2-5/13");
      expect(await response.text()).toBe("2345");
    }
  });

  test("keeps text attachments as downloads unless inline is requested", async () => {
    const environment = createEnvironment();
    environment.storage.resources = {
      get: async () => ({
        body: new Blob([new TextEncoder().encode("brief payload")]).stream(),
        size: 13,
        writeHttpMetadata: () => {},
      }),
    };
    const response = await createApp(agentAuth, async () => ({
      ...resourceRow,
      kind: "attachment",
      mime_type: "text/plain",
      filename: "brief.txt",
      byte_size: 13,
      storage_config_id: null,
    })).request(
      "/api/v1/resources/res_1/blob",
      {},
      environment,
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Disposition")).toStartWith('attachment; filename="brief.txt"');
  });

  test("never serves HTML, SVG, archives, or office documents inline on request", async () => {
    for (const [mimeType, filename, expectedType] of [
      ["text/html", "page.html", "text/html"],
      ["image/svg+xml", "icon.svg", "image/svg+xml"],
      ["application/zip", "archive.zip", "application/zip"],
      [
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "doc.docx",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      ],
    ]) {
      const environment = createEnvironment();
      environment.storage.resources = {
        get: async () => ({
          body: new Blob([new TextEncoder().encode("payload")]).stream(),
          size: 7,
          writeHttpMetadata: () => {},
        }),
      };
      const response = await createApp(agentAuth, async () => ({
        ...resourceRow,
        kind: "attachment",
        mime_type: mimeType,
        filename,
        byte_size: 7,
        storage_config_id: null,
      })).request(
        "/api/v1/resources/res_1/blob?disposition=inline",
        {},
        environment,
      );

      expect(response.status).toBe(200);
      expect(response.headers.get("Content-Type")).toBe(expectedType);
      expect(response.headers.get("Content-Disposition")).toStartWith("attachment;");
      expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    }
  });

  test("serves a shared note's image to a group member whose own workspace lacks it", async () => {
    const environment = createEnvironment();
    environment.storage.resources = {
      get: async () => ({
        body: new Blob([new Uint8Array(16)]).stream(),
        size: 16,
        writeHttpMetadata: () => {},
      }),
    };
    const userAuth = {
      ...agentAuth,
      kind: "user",
      actorType: "user",
      scopes: ["read:resources"],
    };
    let sharedLookup;
    const response = await createApp(
      userAuth,
      async () => null,
      {
        resolveSharedResourceRow: async (_database, input) => {
          sharedLookup = input;
          return { ...resourceRow, kind: "image", mime_type: "image/png", filename: "image.png", storage_config_id: null };
        },
      },
    ).request(
      "/api/v1/resources/res_1/blob",
      {},
      environment,
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("image/png");
    expect(sharedLookup).toEqual({
      userId: "token_1",
      ownWorkspaceId: "ws_1",
      resourceId: "res_1",
    });
  });

  test("answers 404 for a resource outside the workspace without any share grant", async () => {
    const userAuth = {
      ...agentAuth,
      kind: "user",
      actorType: "user",
      scopes: ["read:resources"],
    };
    const response = await createApp(userAuth, async () => null).request(
      "/api/v1/resources/res_missing/blob",
      {},
      createEnvironment(),
    );

    expect(response.status).toBe(404);
  });

  test("serves filename-detected audio inline with a playable MIME type", async () => {
    const environment = createEnvironment();
    environment.storage.resources = {
      get: async () => ({
        body: new Blob([new Uint8Array(256)]).stream(),
        size: 256,
        writeHttpMetadata: () => {},
      }),
    };
    const response = await createApp(agentAuth, async () => ({
      ...resourceRow,
      filename: "访谈.flac",
      mime_type: "application/octet-stream",
      storage_config_id: null,
    })).request(
      "/api/v1/resources/res_1/blob",
      {},
      environment,
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("audio/flac");
    expect(response.headers.get("Content-Disposition")).toBe(
      "inline; filename=\"download.flac\"; filename*=UTF-8''%E8%AE%BF%E8%B0%88.flac",
    );
    expect(response.headers.get("Accept-Ranges")).toBe("bytes");
  });

  test("serves filename-detected video inline with a playable MIME type", async () => {
    const environment = createEnvironment();
    environment.storage.resources = {
      get: async () => ({
        body: new Blob([new Uint8Array(256)]).stream(),
        size: 256,
        writeHttpMetadata: () => {},
      }),
    };
    const response = await createApp(agentAuth, async () => ({
      ...resourceRow,
      filename: "录屏.mp4",
      mime_type: "application/octet-stream",
      storage_config_id: null,
    })).request(
      "/api/v1/resources/res_1/blob",
      {},
      environment,
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("video/mp4");
    expect(response.headers.get("Content-Disposition")).toBe(
      "inline; filename=\"download.mp4\"; filename*=UTF-8''%E5%BD%95%E5%B1%8F.mp4",
    );
    expect(response.headers.get("Accept-Ranges")).toBe("bytes");
  });

  test("rejects unsatisfiable ranges before object storage is read", async () => {
    const environment = createEnvironment();
    let reads = 0;
    environment.storage.resources = { get: async () => { reads += 1; return null; } };
    const response = await createApp(agentAuth, async () => ({ ...resourceRow, storage_config_id: null })).request(
      "/api/v1/resources/res_1/blob",
      { headers: { Range: "bytes=999-" } },
      environment,
    );

    expect(response.status).toBe(416);
    expect(response.headers.get("Content-Range")).toBe("bytes */256");
    expect(reads).toBe(0);
  });

  test("deletes object bytes before marking the resource deleted", async () => {
    const events = [];
    const environment = createEnvironment();
    environment.storage.resources = {
      delete: async (key) => { events.push(`object:${key}`); },
    };
    environment.storage.db.batch = async () => { events.push("database"); return []; };
    let includeDeleted = false;
    const response = await createApp(
      { ...agentAuth, scopes: ["write:resources"] },
      async (_database, _workspaceId, _resourceId, requestedIncludeDeleted) => {
        includeDeleted = requestedIncludeDeleted;
        return { ...resourceRow, storage_config_id: null, is_deleted: 0 };
      },
    ).request(
      "/api/v1/resources/res_1",
      { method: "DELETE" },
      environment,
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(includeDeleted).toBe(true);
    expect(events).toEqual(["object:resource-key", "database"]);
  });

  test("leaves the database active when object deletion fails so the request can be retried", async () => {
    const environment = createEnvironment();
    let batches = 0;
    environment.storage.resources = {
      delete: async () => { throw new Error("storage unavailable"); },
    };
    environment.storage.db.batch = async () => { batches += 1; return []; };
    const response = await createApp(
      { ...agentAuth, scopes: ["write:resources"] },
      async () => ({ ...resourceRow, storage_config_id: null, is_deleted: 0 }),
    ).request(
      "/api/v1/resources/res_1",
      { method: "DELETE" },
      environment,
    );

    expect(response.status).toBe(500);
    expect(batches).toBe(0);
  });

  test("retries object cleanup for an already deleted resource without duplicating its audit event", async () => {
    const environment = createEnvironment();
    let deletes = 0;
    let batches = 0;
    environment.storage.resources = {
      delete: async () => { deletes += 1; },
    };
    environment.storage.db.batch = async () => { batches += 1; return []; };
    const response = await createApp(
      { ...agentAuth, scopes: ["write:resources"] },
      async () => ({ ...resourceRow, storage_config_id: null, is_deleted: 1 }),
    ).request(
      "/api/v1/resources/res_1",
      { method: "DELETE" },
      environment,
    );

    expect(response.status).toBe(200);
    expect(deletes).toBe(1);
    expect(batches).toBe(0);
  });
});
