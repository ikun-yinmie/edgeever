import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { createUpdateDownloadRouter } from "./update-download-routing.mjs";
import {
  UpdateDownloadPausedError,
  hashFileSha512,
  partialPaths,
  parseContentRange,
  resumeRequestHeaders,
  runResumableUpdateDownload,
} from "./update-resume.mjs";

const sha512Of = (bytes) => createHash("sha512").update(bytes).digest("base64");

const createDirectory = () => mkdtemp(join(tmpdir(), "edgeever-update-test-"));

const streamFrom = (chunks, { status = 200, headers = {}, signal, delayMs = 0, errorOnAbort } = {}) => {
  const stream = new ReadableStream({
    async start(controller) {
      for (const [index, chunk] of chunks.entries()) {
        // Delay only between chunks so a pause can land after the first write.
        if (delayMs > 0 && index > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
        if (signal?.aborted) {
          controller.error(errorOnAbort ?? new Error("aborted"));
          return;
        }
        controller.enqueue(chunk);
      }
      controller.close();
    },
  });
  return new Response(stream, { status, headers });
};

const bytesOf = (text) => new TextEncoder().encode(text);

const runOptions = (directory, overrides = {}) => ({
  url: "http://127.0.0.1/EdgeEver.AppImage",
  version: "2.0.0",
  fileName: "EdgeEver.AppImage",
  directory,
  signal: new AbortController().signal,
  ...overrides,
});

describe("update resume helpers", () => {
  test("parses byte ranges and ignores unusable ones", () => {
    expect(parseContentRange("bytes 100-199/1000")).toEqual({ start: 100, end: 199, total: 1000 });
    expect(parseContentRange("bytes 0-9/*")).toEqual({ start: 0, end: 9, total: null });
    expect(parseContentRange("bytes 10-5/100")).toBeNull();
    expect(parseContentRange("bytes 0-100/100")).toBeNull();
    expect(parseContentRange(null)).toBeNull();
  });

  test("only resumes from a positive offset", () => {
    expect(resumeRequestHeaders(0, "etag")).toEqual({});
    expect(resumeRequestHeaders(128, null)).toEqual({ Range: "bytes=128-" });
    expect(resumeRequestHeaders(128, "\"abc\"")).toEqual({
      Range: "bytes=128-",
      "If-Range": "\"abc\"",
    });
  });

  test("derives a version-scoped part path", () => {
    const paths = partialPaths("/tmp/updates", "2.0.0", "EdgeEver.AppImage");
    expect(paths.dataPath).toBe("/tmp/updates/2.0.0--EdgeEver.AppImage.part");
    expect(paths.metaPath).toBe("/tmp/updates/2.0.0--EdgeEver.AppImage.part.json");
  });
});

describe("resumable update download", () => {
  test("rejects an unbounded oversized mirrored stream before a pause can preserve it", async () => {
    const directory = await createDirectory();
    const controller = new AbortController();
    const body = Buffer.from("safe");
    const { dataPath, metaPath } = partialPaths(directory, "2.0.0", "EdgeEver.AppImage");
    const canceledSizes = [];
    let timer;
    let delivered = 0;
    try {
      const routing = createUpdateDownloadRouter({
        getPreferences: () => ({ downloadSource: "gh-proxy" }),
        fetchImpl: async () => {
          let reads = 0;
          return new Response(new ReadableStream({
            pull(stream) {
              if (reads++ === 0) stream.enqueue(Buffer.alloc(1024 * 1024, 97));
              // No Content-Length or EOF. Pause after the first write/read cycle.
              else timer ??= setTimeout(() => controller.abort(), 0);
            },
            async cancel() { canceledSizes.push(await stat(dataPath).then(({ size }) => size, () => 0)); },
          }, { highWaterMark: 0 }));
        },
      });
      const error = await runResumableUpdateDownload(runOptions(directory, {
        url: "https://github.com/ikun-yinmie/edgeever/releases/download/v2.0.0/EdgeEver.AppImage",
        sha512: sha512Of(body), expectedSize: body.length, routing, signal: controller.signal,
        deliver: async () => { delivered += 1; },
      })).catch((failure) => failure);
      expect(canceledSizes.length).toBeGreaterThan(0);
      expect(Math.max(...canceledSizes)).toBeLessThanOrEqual(body.length);
      expect(await stat(dataPath).catch(() => null)).toBeNull();
      expect(await stat(metaPath).catch(() => null)).toBeNull();
      expect(error.message).toMatch(/exceeds.*size|byte limit/i);
      expect(delivered).toBe(0);
    } finally {
      clearTimeout(timer);
      controller.abort();
      await rm(directory, { recursive: true, force: true });
    }
  });

  test.each([
    ["full", 0, 200, {}],
    ["resumed", 3, 206, { "content-range": "bytes 3-3/4" }],
  ])("rejects an oversized %s Content-Length before reading its body", async (_mode, offset, status, headers) => {
    const directory = await createDirectory();
    const body = Buffer.from("safe");
    const { dataPath, metaPath } = partialPaths(directory, "2.0.0", "EdgeEver.AppImage");
    let reads = 0;
    let canceled = false;
    try {
      if (offset) {
        await writeFile(dataPath, body.subarray(0, offset));
        await writeFile(metaPath, JSON.stringify({ sha512: sha512Of(body), total: body.length }));
      }
      await expect(runResumableUpdateDownload(runOptions(directory, {
        sha512: sha512Of(body), expectedSize: body.length,
        fetchImpl: async (_url, init) => {
          expect(new Headers(init.headers).get("range")).toBe(offset ? `bytes=${offset}-` : null);
          return new Response(new ReadableStream({
            pull(stream) { reads += 1; stream.enqueue(Buffer.alloc(body.length - offset + 1)); stream.close(); },
            cancel() { canceled = true; },
          }, { highWaterMark: 0 }), { status, headers: { ...headers, "content-length": String(body.length - offset + 1) } });
        },
        deliver: async () => { throw new Error("must not deliver an oversized response"); },
      }))).rejects.toThrow(/exceeds.*size|byte limit/i);
      expect(reads).toBe(0);
      expect(canceled).toBe(true);
      expect(await stat(dataPath).catch(() => null)).toBeNull();
      expect(await stat(metaPath).catch(() => null)).toBeNull();
    } finally { await rm(directory, { recursive: true, force: true }); }
  });

  test("discards a resumed stream overrun even when cancellation pauses the update", async () => {
    const directory = await createDirectory();
    const controller = new AbortController();
    const body = Buffer.from("safe");
    const { dataPath, metaPath } = partialPaths(directory, "2.0.0", "EdgeEver.AppImage");
    let sizeAtCancel;
    let timer;
    try {
      await writeFile(dataPath, body.subarray(0, 3));
      await writeFile(metaPath, JSON.stringify({ sha512: sha512Of(body), total: body.length, route: "gh-proxy" }));
      const routing = createUpdateDownloadRouter({
        getPreferences: () => ({ downloadSource: "gh-proxy" }),
        fetchImpl: async (_url, init) => {
          expect(new Headers(init.headers).get("range")).toBe("bytes=3-");
          let reads = 0;
          return new Response(new ReadableStream({
            pull(stream) {
              if (reads++ === 0) stream.enqueue(Buffer.from("e!"));
              else timer = setTimeout(() => controller.abort(), 0);
            },
            async cancel() {
              sizeAtCancel = (await stat(dataPath)).size;
              controller.abort();
            },
          }, { highWaterMark: 0 }), { status: 206, headers: { "content-range": "bytes 3-3/4" } });
        },
      });
      await expect(runResumableUpdateDownload(runOptions(directory, {
        url: "https://github.com/ikun-yinmie/edgeever/releases/download/v2.0.0/EdgeEver.AppImage",
        sha512: sha512Of(body), expectedSize: body.length, routing, signal: controller.signal,
        deliver: async () => { throw new Error("must not deliver"); },
      }))).rejects.toBeInstanceOf(UpdateDownloadPausedError);
      expect(sizeAtCancel).toBe(3);
      expect(await stat(dataPath).catch(() => null)).toBeNull();
      expect(await stat(metaPath).catch(() => null)).toBeNull();
    } finally { clearTimeout(timer); controller.abort(); await rm(directory, { recursive: true, force: true }); }
  });

  test("rejects false ranges and corrupt mirrored bytes before falling back with final integrity", async () => {
    for (const corruptRange of [true, false]) {
      const directory = await createDirectory();
      const url = "https://github.com/ikun-yinmie/edgeever/releases/download/v2.0.0/EdgeEver.AppImage";
      const body = Buffer.from("abcdefghi");
      const calls = [];
      try {
        const routing = createUpdateDownloadRouter({ getPreferences: () => ({ downloadSource: "gh-proxy" }), fetchImpl: async (target) => {
          calls.push(target);
          if (target !== url) return new Response(corruptRange ? body : Buffer.from("tampered!"), { status: 206, headers: { "content-range": `bytes 0-8/${corruptRange ? 99 : 9}` } });
          return new Response(body);
        } });
        let delivered = 0;
        await runResumableUpdateDownload(runOptions(directory, { url, sha512: sha512Of(body), expectedSize: 9, routing, deliver: async () => { delivered += 1; } }));
        expect(delivered).toBe(1);
        expect(calls).toContain(url);
      } finally { await rm(directory, { recursive: true, force: true }); }
    }
  });

  test("requires an integrity digest for routed transfers", async () => {
    const directory = await createDirectory();
    try {
      const routing = createUpdateDownloadRouter({ getPreferences: () => ({ downloadSource: "gh-proxy" }), fetchImpl: async () => new Response("unsigned") });
      await expect(runResumableUpdateDownload(runOptions(directory, { url: "https://github.com/ikun-yinmie/edgeever/releases/download/v2.0.0/EdgeEver.AppImage", routing, deliver: async () => {} }))).rejects.toThrow(/integrity|sha512/i);
    } finally { await rm(directory, { recursive: true, force: true }); }
  });

  test("a user pause during a stalled mirrored body keeps bytes and never tries another route", async () => {
    const directory = await createDirectory();
    const controller = new AbortController();
    const body = Buffer.from("abcdefghi");
    let requests = 0;
    try {
      const routing = createUpdateDownloadRouter({ getPreferences: () => ({ downloadSource: "gh-proxy" }), fetchImpl: async () => {
        requests += 1;
        return new Response(new ReadableStream({ start(stream) { stream.enqueue(body.subarray(0, 3)); } }));
      } });
      const work = runResumableUpdateDownload(runOptions(directory, {
        url: "https://github.com/ikun-yinmie/edgeever/releases/download/v2.0.0/EdgeEver.AppImage",
        sha512: sha512Of(body), expectedSize: 9, routing, signal: controller.signal,
        onProgress: ({ transferred }) => { if (transferred === 3) controller.abort(); },
        deliver: async () => { throw new Error("must not deliver paused file"); },
      }));
      // Progress is throttled, so use a bounded timer to pause a stalled read.
      const timer = setTimeout(() => controller.abort(), 30);
      await expect(work).rejects.toBeInstanceOf(UpdateDownloadPausedError);
      clearTimeout(timer);
      expect(requests).toBe(1);
      expect(await readFile(partialPaths(directory, "2.0.0", "EdgeEver.AppImage").dataPath, "utf8")).toBe("abc");
    } finally { await rm(directory, { recursive: true, force: true }); }
  });

  test("fails over after a broken mirror stream, resumes bytes and scopes If-Range to its route", async () => {
    const directory = await createDirectory();
    const url = "https://github.com/ikun-yinmie/edgeever/releases/download/v2.0.0/EdgeEver.AppImage";
    const body = Buffer.from("abcdefghi");
    const calls = [];
    try {
      const { dataPath, metaPath } = partialPaths(directory, "2.0.0", "EdgeEver.AppImage");
      await writeFile(dataPath, "abc");
      await writeFile(metaPath, JSON.stringify({ sha512: sha512Of(body), total: 9, etag: '"mirror-only"', route: "gh-proxy" }));
      const routing = createUpdateDownloadRouter({
        getPreferences: () => ({ downloadSource: "gh-proxy" }),
        fetchImpl: async (target, init) => {
          calls.push({ target, headers: new Headers(init.headers) });
          if (target.startsWith("https://gh-proxy.com/")) {
            let reads = 0;
            return new Response(new ReadableStream({ pull(controller) {
              if (reads++ === 0) controller.enqueue(Buffer.from("def"));
              else controller.error(new Error("mirror socket closed"));
            } }), { status: 206, headers: { "content-range": "bytes 3-8/9", etag: '"mirror-only"' } });
          }
          if (target === url) throw new Error("canonical blocked");
          return new Response("ghi", { status: 206, headers: { "content-range": "bytes 6-8/9", etag: '"different-route"' } });
        },
      });
      let delivered;
      await runResumableUpdateDownload(runOptions(directory, {
        url, sha512: sha512Of(body), expectedSize: 9, routing,
        fetchImpl: async () => { throw new Error("must use routed updater session"); },
        deliver: async ({ completedPath }) => { delivered = await readFile(completedPath, "utf8"); },
      }));
      expect(delivered).toBe("abcdefghi");
      expect(calls.map(({ target }) => target)).toEqual([`https://gh-proxy.com/${url}`, url, `https://ghproxy.net/${url}`]);
      expect(calls[0].headers.get("if-range")).toBe('"mirror-only"');
      expect(calls[1].headers.get("range")).toBe("bytes=6-");
      expect(calls[1].headers.has("if-range")).toBe(false);
      expect(calls[2].headers.has("if-range")).toBe(false);
    } finally { await rm(directory, { recursive: true, force: true }); }
  });

  test("gives the healthy source a clean retry after a corrupt cross-source prefix fails sha512", async () => {
    const directory = await createDirectory();
    const url = "https://github.com/ikun-yinmie/edgeever/releases/download/v2.0.0/EdgeEver.AppImage";
    const body = Buffer.from("abcdefghi");
    const calls = [];
    let delivered;
    try {
      const routing = createUpdateDownloadRouter({
        getPreferences: () => ({ downloadSource: "gh-proxy" }),
        fetchImpl: async (target, init) => {
          const range = new Headers(init.headers).get("range");
          calls.push({ target, range });
          if (target.startsWith("https://gh-proxy.com/")) {
            let reads = 0;
            return new Response(new ReadableStream({ pull(stream) {
              if (reads++ === 0) stream.enqueue(Buffer.from("XXX"));
              else stream.error(new Error("mirror broke after a corrupt prefix"));
            } }, { highWaterMark: 0 }));
          }
          if (target !== url) return new Response(null, { status: 502 });
          if (range) return new Response(body.subarray(3), { status: 206, headers: { "content-range": "bytes 3-8/9" } });
          return new Response(body);
        },
      });
      await runResumableUpdateDownload(runOptions(directory, {
        url, sha512: sha512Of(body), expectedSize: body.length, routing,
        deliver: async ({ completedPath }) => { delivered = await readFile(completedPath, "utf8"); },
      }));
      expect(delivered).toBe("abcdefghi");
      expect(calls).toEqual([
        { target: `https://gh-proxy.com/${url}`, range: null },
        { target: url, range: "bytes=3-" },
        { target: url, range: null },
      ]);
    } finally { await rm(directory, { recursive: true, force: true }); }
  });

  test("bounds a clean sha512 retry before falling back to the next source", async () => {
    const directory = await createDirectory();
    const url = "https://github.com/ikun-yinmie/edgeever/releases/download/v2.0.0/EdgeEver.AppImage";
    const body = Buffer.from("abcdefghi");
    const calls = [];
    const { dataPath, metaPath } = partialPaths(directory, "2.0.0", "EdgeEver.AppImage");
    let delivered;
    try {
      await writeFile(dataPath, "XXX");
      await writeFile(metaPath, JSON.stringify({ sha512: sha512Of(body), total: body.length, route: "old-mirror" }));
      const routing = createUpdateDownloadRouter({
        getPreferences: () => ({ downloadSource: "gh-proxy" }),
        fetchImpl: async (target, init) => {
          const range = new Headers(init.headers).get("range");
          calls.push({ target, range });
          if (range) return new Response(body.subarray(3), { status: 206, headers: { "content-range": "bytes 3-8/9" } });
          return new Response(target === url ? body : Buffer.from("tampered!"));
        },
      });
      await runResumableUpdateDownload(runOptions(directory, {
        url, sha512: sha512Of(body), expectedSize: body.length, routing,
        deliver: async ({ completedPath }) => { delivered = await readFile(completedPath, "utf8"); },
      }));
      expect(delivered).toBe("abcdefghi");
      expect(calls).toEqual([
        { target: `https://gh-proxy.com/${url}`, range: "bytes=3-" },
        { target: `https://gh-proxy.com/${url}`, range: null },
        { target: url, range: null },
      ]);
    } finally { await rm(directory, { recursive: true, force: true }); }
  });

  test("downloads, verifies sha512, and hands the completed file to the updater", async () => {
    const directory = await createDirectory();
    try {
      const body = bytesOf("edgeever-update-payload");
      const delivered = [];
      const progress = [];
      const result = await runResumableUpdateDownload(runOptions(directory, {
        sha512: sha512Of(body),
        expectedSize: body.byteLength,
        fetchImpl: async (_url, init) => {
          expect(init.headers.Range).toBeUndefined();
          return streamFrom([body.subarray(0, 8), body.subarray(8)], {
            headers: { "content-length": String(body.byteLength), etag: "\"v2\"" },
          });
        },
        onProgress: (value) => progress.push(value),
        deliver: async ({ completedPath, fileName, size }) => {
          delivered.push({ completedPath, fileName, size, bytes: new Uint8Array(await readFile(completedPath)) });
        },
      }));
      expect(result).toEqual({ transferred: body.byteLength, total: body.byteLength });
      expect(delivered).toHaveLength(1);
      expect(delivered[0].fileName).toBe("EdgeEver.AppImage");
      expect(Buffer.from(delivered[0].bytes).toString()).toBe("edgeever-update-payload");
      expect(progress.at(-1)).toEqual({ percent: 100, transferred: body.byteLength, total: body.byteLength });
      const { metaPath } = partialPaths(directory, "2.0.0", "EdgeEver.AppImage");
      expect(await stat(metaPath).catch(() => null)).toBeNull();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test.each(["headers", "body"])("passes the router request budget through a stalled installer %s", async (stage) => {
    const directory = await createDirectory();
    const controller = new AbortController();
    const url = "https://github.com/ikun-yinmie/edgeever/releases/download/v2.0.0/EdgeEver.AppImage";
    const body = Buffer.from("safe");
    const calls = [];
    let work;
    let delivered;
    let timer;
    try {
      const routing = createUpdateDownloadRouter({
        requestTimeoutMs: 20,
        getPreferences: () => ({ downloadSource: "gh-proxy" }),
        fetchImpl: async (target, init) => {
          calls.push({ target, signal: init.signal });
          if (target === url) return new Response(body);
          if (stage === "headers") return new Promise(() => {});
          return new Response(new ReadableStream({ start() {} }));
        },
      });
      work = runResumableUpdateDownload(runOptions(directory, {
        url, sha512: sha512Of(body), expectedSize: body.length, routing, signal: controller.signal,
        deliver: async ({ completedPath }) => { delivered = await readFile(completedPath, "utf8"); },
      }));
      const outcome = await Promise.race([
        work.then(() => "completed"),
        new Promise((resolve) => { timer = setTimeout(() => resolve("still-pending"), 500); }),
      ]);
      expect(outcome).toBe("completed");
      expect(delivered).toBe("safe");
      expect(calls.map(({ target }) => target)).toEqual([`https://gh-proxy.com/${url}`, url]);
      expect(calls[0].signal.aborted).toBe(true);
    } finally {
      clearTimeout(timer);
      controller.abort();
      await work?.catch(() => undefined);
      await rm(directory, { recursive: true, force: true });
    }
  });

  test("aborts a stalled route body before retrying another source", async () => {
    const directory = await createDirectory();
    const userSignal = new AbortController();
    const url = "https://github.com/ikun-yinmie/edgeever/releases/download/v2.0.0/EdgeEver.AppImage";
    const body = Buffer.from("abcdefghi");
    const calls = [];
    let firstRouteCanceled = false;
    try {
      const routing = createUpdateDownloadRouter({
        getPreferences: () => ({ downloadSource: "gh-proxy" }),
        fetchImpl: async (target, init) => {
          calls.push({ target, signal: init.signal, abortedAtRequest: init.signal?.aborted });
          if (!target.startsWith("https://gh-proxy.com/")) {
            expect(firstRouteCanceled).toBe(true);
            expect(calls[0].signal.aborted).toBe(true);
          }
          if (target.startsWith("https://gh-proxy.com/")) {
            return new Response(new ReadableStream({
              start(stream) { stream.enqueue(body.subarray(0, 3)); },
              cancel() { firstRouteCanceled = true; },
            }), { status: 200, headers: { "content-length": "9" } });
          }
          return new Response(body.subarray(3), {
            status: 206,
            headers: { "content-range": "bytes 3-8/9", etag: '"direct"' },
          });
        },
      });
      let delivered;
      const work = runResumableUpdateDownload(runOptions(directory, {
        url, sha512: sha512Of(body), expectedSize: 9, routing, signal: userSignal.signal,
        transferTimeoutMs: 20,
        deliver: async ({ completedPath }) => { delivered = await readFile(completedPath, "utf8"); },
      }));
      const outcome = await Promise.race([
        work.then(() => "completed"),
        new Promise((resolve) => setTimeout(() => resolve("still-pending"), 250)),
      ]);
      expect(outcome).toBe("completed");
      expect(firstRouteCanceled).toBe(true);
      expect(delivered).toBe("abcdefghi");
      expect(calls).toHaveLength(2);
      expect(calls[0].signal.aborted).toBe(true);
      expect(calls[1].target).toBe(url);
      expect(calls[1].abortedAtRequest).toBe(false);
    } finally {
      userSignal.abort();
      await rm(directory, { recursive: true, force: true });
    }
  });

  test("a pause keeps the bytes and the resume continues with a Range request", async () => {
    const directory = await createDirectory();
    try {
      const head = bytesOf("first-half-of-the-update-");
      const tail = bytesOf("second-half");
      const body = new Uint8Array([...head, ...tail]);
      const controller = new AbortController();
      const { dataPath } = partialPaths(directory, "2.0.0", "EdgeEver.AppImage");

      const paused = runResumableUpdateDownload(runOptions(directory, {
        sha512: sha512Of(body),
        expectedSize: body.byteLength,
        signal: controller.signal,
        fetchImpl: async () => streamFrom([head, tail], {
          delayMs: 25,
          signal: controller.signal,
          headers: { "content-length": String(body.byteLength), etag: "\"v2\"" },
        }),
        deliver: async () => {
          throw new Error("a paused download must not deliver");
        },
      })).catch((error) => error);
      await new Promise((resolve) => setTimeout(resolve, 10));
      controller.abort();
      const pausedError = await paused;
      expect(pausedError).toBeInstanceOf(UpdateDownloadPausedError);
      expect((await stat(dataPath)).size).toBe(head.byteLength);

      const seenHeaders = [];
      const delivered = [];
      const result = await runResumableUpdateDownload(runOptions(directory, {
        sha512: sha512Of(body),
        expectedSize: body.byteLength,
        fetchImpl: async (_url, init) => {
          seenHeaders.push(init.headers);
          return streamFrom([tail], {
            status: 206,
            headers: {
              "content-range": `bytes ${head.byteLength}-${body.byteLength - 1}/${body.byteLength}`,
            },
          });
        },
        deliver: async ({ completedPath }) => {
          delivered.push(new Uint8Array(await readFile(completedPath)));
        },
      }));
      expect(seenHeaders[0]).toMatchObject({
        Range: `bytes=${head.byteLength}-`,
        "If-Range": "\"v2\"",
      });
      expect(result.transferred).toBe(body.byteLength);
      expect(Buffer.from(delivered[0]).toString()).toBe("first-half-of-the-update-second-half");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test("restarts from zero when the server ignores the range", async () => {
    const directory = await createDirectory();
    try {
      const head = bytesOf("stale-prefix");
      const body = bytesOf("fresh-payload");
      const { dataPath, metaPath } = partialPaths(directory, "2.0.0", "EdgeEver.AppImage");
      await writeFile(dataPath, head);
      await writeFile(metaPath, JSON.stringify({ sha512: "ignored", total: null }));

      const delivered = [];
      await runResumableUpdateDownload(runOptions(directory, {
        sha512: sha512Of(body),
        expectedSize: body.byteLength,
        fetchImpl: async () => streamFrom([body], {
          status: 200,
          headers: { "content-length": String(body.byteLength) },
        }),
        deliver: async ({ completedPath }) => {
          delivered.push(new Uint8Array(await readFile(completedPath)));
        },
      }));
      expect(Buffer.from(delivered[0]).toString()).toBe("fresh-payload");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test("rejects and removes the part file when sha512 does not match", async () => {
    const directory = await createDirectory();
    try {
      const body = bytesOf("tampered-payload");
      const { dataPath, metaPath } = partialPaths(directory, "2.0.0", "EdgeEver.AppImage");
      await expect(runResumableUpdateDownload(runOptions(directory, {
        sha512: sha512Of(bytesOf("expected-payload")),
        expectedSize: body.byteLength,
        fetchImpl: async () => streamFrom([body], {
          headers: { "content-length": String(body.byteLength) },
        }),
        deliver: async () => {
          throw new Error("a corrupted download must not be delivered");
        },
      }))).rejects.toThrow("sha512");
      expect(await stat(dataPath).catch(() => null)).toBeNull();
      expect(await stat(metaPath).catch(() => null)).toBeNull();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test("hashes files as base64 sha512", async () => {
    const directory = await createDirectory();
    try {
      const path = join(directory, "payload.bin");
      await writeFile(path, bytesOf("hash-me"));
      expect(await hashFileSha512(path)).toBe(sha512Of(bytesOf("hash-me")));
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
