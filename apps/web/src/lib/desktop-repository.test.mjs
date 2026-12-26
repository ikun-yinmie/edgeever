import { afterAll, describe, expect, test } from "bun:test";

let lastRequest = null;
const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");

// Must be installed before importing modules that read `window` at load time.
globalThis.window = {
  location: { hostname: "notes.example.com", origin: "https://notes.example.com" },
  dispatchEvent: () => true,
  edgeeverDesktop: {
    isAvailable: true,
    getSessionToken: () => "",
    listStagedResources: async () => [],
    sidecarRequest: async (method, params) => {
      lastRequest = { method, params };
      if (method === "memo.get") {
        if (params.memoId === "memo_shared" || params.memoId === "memo_live") {
          // Group-shared notes live in the author's workspace and are never
          // mirrored into the local sidecar database.
          throw new Error("Memo not found");
        }
        return {
          memo: {
            id: params.memoId,
            contentJson: {
              type: "doc",
              content: [{
                type: "image",
                attrs: { alt: "screenshot.webp", src: "edgeever-staged://stage_dead" },
              }],
            },
            contentMarkdown: "![screenshot.webp](edgeever-staged://stage_dead)\n\n",
          },
        };
      }
      if (method === "shared.snapshot.get") {
        if (params.memoId !== "memo_shared") throw new Error("No snapshot");
        return {
          memo: {
            id: "memo_shared",
            contentJson: { type: "doc", content: [{ type: "paragraph" }] },
            contentMarkdown: "",
          },
          groupName: "研发",
        };
      }
      if (method === "resource.list") {
        return {
          resources: [{
            id: "res_shot",
            memoId: "memo_shot",
            kind: "image",
            filename: "screenshot.webp",
            url: "/api/v1/resources/res_shot/blob",
          }],
          summary: { totalCount: 1, totalBytes: 1, imageCount: 1, attachmentCount: 0 },
        };
      }
      if (method === "memo.update") {
        return { memo: { ...params, id: params.memoId, contentHash: "next-hash" } };
      }
      return { memos: [], totalCount: 0, nextCursor: null };
    },
  },
};

afterAll(() => {
  if (originalWindow) {
    Object.defineProperty(globalThis, "window", originalWindow);
  } else {
    delete globalThis.window;
  }
});

const { createDesktopRepository } = await import("./desktop-repository.ts");
const { MEMO_SEARCH_WORD_GLOB_CLASS } = await import("@edgeever/shared");

describe("desktop repository notebook filters", () => {
  test("uses the notebook subtree without also restricting results to the parent", async () => {
    await createDesktopRepository().listMemos({
      notebookId: "parent",
      notebookIds: ["parent", "child"],
    });

    expect(lastRequest).toEqual({
      method: "memo.list",
      params: {
        notebookId: null,
        notebookIds: ["parent", "child"],
      },
    });
  });

  test("forwards the selected tag to the sidecar list query", async () => {
    await createDesktopRepository().listMemos({ tag: "AI-RSS" });

    expect(lastRequest).toEqual({
      method: "memo.list",
      params: {
        notebookId: null,
        tag: "AI-RSS",
      },
    });
  });

  test("forwards every search flag, including explicit false values, to the sidecar", async () => {
    await createDesktopRepository().listMemos({
      q: "Memo-42",
      searchId: true,
      searchTitle: false,
      searchContent: true,
      searchTags: false,
      caseSensitive: false,
      wholeWord: true,
    });

    expect(lastRequest).toEqual({
      method: "memo.list",
      params: {
        notebookId: null,
        q: "Memo-42",
        searchId: true,
        searchTitle: false,
        searchContent: true,
        searchTags: false,
        caseSensitive: false,
        wholeWord: true,
        wordCharacterGlobClass: MEMO_SEARCH_WORD_GLOB_CLASS,
      },
    });
  });

  test("forwards tag search and paginated tag listing to the sidecar", async () => {
    await createDesktopRepository().listMemos({
      q: "alpha",
      searchId: false,
      searchTitle: false,
      searchContent: false,
      searchTags: true,
    });
    expect(lastRequest).toEqual({
      method: "memo.list",
      params: {
        notebookId: null,
        q: "alpha",
        searchId: false,
        searchTitle: false,
        searchContent: false,
        searchTags: true,
      },
    });

    await createDesktopRepository().listTags({ query: "alp", limit: 20, offset: 40 });
    expect(lastRequest).toEqual({
      method: "tag.list",
      params: { query: "alp", limit: 20, offset: 40 },
    });
  });
});

describe("desktop repository memo saves", () => {
  test("serializes rich content to Markdown before sending it to the sidecar", async () => {
    await createDesktopRepository().updateMemo(
      { id: "memo-1", revision: 2, contentHash: "base-hash" },
      {
        title: "Rich note",
        contentJson: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "富文本正文" }] }] },
        tags: [],
      },
    );

    expect(lastRequest.method).toBe("memo.update");
    expect(lastRequest.params.contentMarkdown).toContain("富文本正文");
  });

  test("rewrites a dead staged screenshot URL before saving the memo", async () => {
    await createDesktopRepository().updateMemo(
      { id: "memo_shot", revision: 1, contentHash: "base-hash" },
      {
        title: "截图",
        contentJson: {
          type: "doc",
          content: [{
            type: "image",
            attrs: { alt: "screenshot.webp", src: "edgeever-staged://stage_dead" },
          }],
        },
        contentMarkdown: "![screenshot.webp](edgeever-staged://stage_dead)\n\n",
        tags: [],
      },
    );

    expect(lastRequest.method).toBe("memo.update");
    expect(lastRequest.params.contentMarkdown).toContain("/api/v1/resources/res_shot/blob");
    expect(lastRequest.params.contentMarkdown).not.toContain("edgeever-staged://");
    expect(lastRequest.params.contentJson.content[0].attrs.src).toBe("/api/v1/resources/res_shot/blob");
  });
});

describe("desktop repository memo status", () => {
  test.each(["in_progress", "completed", "cancelled", null])("persists %s through the local RPC and defers sync", async (status) => {
    const previousBridge = globalThis.window.edgeeverDesktop;
    const previousDispatch = globalThis.window.dispatchEvent;
    const calls = [];
    const events = [];
    const memo = {
      id: "memo_status",
      status,
      contentJson: { type: "doc", content: [{ type: "paragraph" }] },
      contentMarkdown: "body",
    };
    globalThis.window.edgeeverDesktop = {
      isAvailable: true,
      sidecarRequest: async (method, params) => {
        calls.push({ method, params });
        return { memo };
      },
    };
    globalThis.window.dispatchEvent = (event) => { events.push(event.type); return true; };
    try {
      const result = await createDesktopRepository().setMemoStatus("memo_status", status);
      expect(calls).toEqual([{ method: "memo.setStatus", params: { memoId: "memo_status", status } }]);
      expect(result.id).toBe("memo_status");
      expect(result.status).toBe(status);
      expect(result.contentMarkdown).toBe("body");
      expect(events).toEqual(["edgeever:sync-queue-deferred"]);
    } finally {
      globalThis.window.edgeeverDesktop = previousBridge;
      globalThis.window.dispatchEvent = previousDispatch;
    }
  });
});

describe("desktop repository memo reads", () => {
  test("rewrites a dead staged screenshot URL when opening the memo", async () => {
    const result = await createDesktopRepository().getMemo("memo_shot");
    expect(result.memo.contentMarkdown).toContain("edgeever-resource://resource/res_shot");
    expect(result.memo.contentMarkdown).not.toContain("edgeever-staged://");
    expect(result.memo.contentJson.content[0].attrs.src).toBe("edgeever-resource://resource/res_shot");
  });

  test("serves a shared snapshot as a marked read-only memo when the mirror misses", async () => {
    const result = await createDesktopRepository().getMemo("memo_shared");
    expect(result.memo.id).toBe("memo_shared");
    expect(result.memo.snapshot).toEqual({ groupName: "研发" });
    expect(lastRequest.method).toBe("shared.snapshot.get");
  });

  test("falls back to the live API when neither mirror nor snapshot has the note", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => new Response(JSON.stringify({
      memo: {
        id: "memo_live",
        contentJson: { type: "doc", content: [{ type: "paragraph" }] },
        contentMarkdown: "live",
      },
    }), { headers: { "content-type": "application/json" } });
    try {
      const result = await createDesktopRepository().getMemo("memo_live");
      expect(result.memo.id).toBe("memo_live");
      expect(result.memo.snapshot ?? null).toBe(null);
      expect(lastRequest.method).toBe("shared.snapshot.get");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
