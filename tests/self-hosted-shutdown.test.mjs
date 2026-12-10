// Real self-hosted entry, real Bun sockets/SQLite, deterministic boundary gates.
// The child-only preload observes native lifecycle stages; import wrappers wrap
// the real HTTP/collaboration entry points without replacing their behavior.
import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { spawn } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import * as encoding from "lib0/encoding";
import * as syncProtocol from "y-protocols/sync";
import { tiptapJsonToYjsUpdate } from "../apps/api/src/collab-seed.ts";

const projectRoot = resolve(import.meta.dir, "..");
const STARTUP_TIMEOUT_MS = 45_000;
const SHUTDOWN_TIMEOUT_MS = 15_000;
const textDoc = (text) => ({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] });

const preload = String.raw`
import { Database } from "bun:sqlite";
import { appendFileSync } from "node:fs";
let server;
const held = new Set();
const gates = new Map();
const stage = (name, extra = {}) => {
  const event = { stage: name, pendingWebSockets: server?.pendingWebSockets ?? 0,
    pendingRequests: server?.pendingRequests ?? 0, ...extra };
  appendFileSync(process.env.SHUTDOWN_TRACE_FILE, JSON.stringify(event) + "\n");
  process.send?.(event);
  if (name === "sqlite-closed" && !held.has("background")) process.channel?.unref();
};
const checkpoint = async (name) => {
  stage(name + "-enter");
  if (held.has(name)) await new Promise((resolve) => gates.set(name, resolve));
};
let finishStream;
process.on("message", async ({ action, name, id }) => {
  if (action === "arm") held.add(name);
  if (action === "release") {
    held.delete(name);
    gates.get(name)?.();
    gates.delete(name);
    if (name === "stream") await finishStream?.();
  }
  stage("ack-" + id);
});
process.on("SIGTERM", () => stage("signal"));
// Keep the observation channel alive through the continuation. An unresolved
// native stop promise alone need not keep Bun 1.3.14 alive.
const exec = Database.prototype.exec;
Database.prototype.exec = function (sql, ...args) {
  const result = exec.call(this, sql, ...args);
  if (sql === "PRAGMA wal_checkpoint(TRUNCATE)") stage("sqlite-checkpoint");
  return result;
};
const close = Database.prototype.close;
Database.prototype.close = function (...args) {
  const result = close.apply(this, args);
  stage("sqlite-closed");
  return result;
};
const serve = Bun.serve;
Bun.serve = function (options) {
  const handlers = options.websocket;
  const native = serve.call(Bun, { ...options, websocket: {
    ...handlers,
    open(ws) {
      const result = handlers.open(ws);
      stage("ws-open");
      return result;
    },
    message(ws, message) {
      const result = handlers.message(ws, message);
      stage("ws-message");
      return result;
    },
    async close(ws) {
      await checkpoint("close");
      await handlers.close(ws);
      stage("ws-close-done");
    },
  } });
  server = native;
  return new Proxy(native, { get(target, key) {
    if (key === "stop") return async (...args) => {
      stage("stop-before");
      const result = await target.stop(...args);
      stage("stop-after");
      return result;
    };
    const value = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  } });
};
const probeWrite = async (env, value) => {
  await env.storage.db.prepare("CREATE TABLE IF NOT EXISTS shutdown_probe (value TEXT NOT NULL)").run();
  await env.storage.db.prepare("INSERT INTO shutdown_probe (value) VALUES (?)").bind(value).run();
  stage("http-persisted", { value });
};
globalThis.__selfHostedShutdownTest = {
  stage,
  async fetch(original, request, env, context) {
    const path = new URL(request.url).pathname;
    if (path.endsWith("/collab-session")) await checkpoint("auth");
    if (path === "/api/__shutdown-test__/idle") return new Response("idle");
    if (path === "/api/__shutdown-test__/new") {
      stage("new-http-work");
      return new Response("must not run during shutdown");
    }
    if (path === "/api/__shutdown-test__/pending") {
      await checkpoint("http");
      await probeWrite(env, "pending-handler");
      return new Response("pending-handler-complete");
    }
    if (path === "/api/__shutdown-test__/background") {
      context.waitUntil((async () => {
        await checkpoint("background");
        await probeWrite(env, "accepted-background");
      })());
      return new Response("background-accepted");
    }
    if (path === "/api/__shutdown-test__/stream") {
      return new Response(new ReadableStream({ start(controller) {
        controller.enqueue(new TextEncoder().encode("stream-start\n"));
        finishStream = async () => {
          await probeWrite(env, "pending-stream");
          controller.enqueue(new TextEncoder().encode("stream-end\n"));
          controller.close();
          stage("stream-ended");
        };
        stage("stream-started");
      } }));
    }
    return original(request, env, context);
  },
};
`;

const startFixture = async () => {
  const directory = await mkdtemp(join(tmpdir(), "edgeever-shutdown-"));
  const bundleRoot = join(directory, "bundle");
  await mkdir(join(bundleRoot, "scripts"), { recursive: true });
  await symlink(join(projectRoot, "migrations"), join(bundleRoot, "migrations"), "dir");
  const entry = join(bundleRoot, "scripts", "self-hosted-server.mjs");
  const sourceFile = join(projectRoot, "scripts", "self-hosted-server.mjs");
  const wrappers = new Map([
    ["../apps/api/src/index.ts", ["http.mjs", `
      import { fetchEdgeEverApp as original } from ${JSON.stringify(pathToFileURL(join(projectRoot, "apps/api/src/index.ts")).href)};
      export const fetchEdgeEverApp = (...args) => globalThis.__selfHostedShutdownTest.fetch(original, ...args);
    `]],
    ["../apps/api/src/memo-collaboration-service.ts", ["collaboration.mjs", `
      import { createMemoCollaborationService as original } from ${JSON.stringify(pathToFileURL(join(projectRoot, "apps/api/src/memo-collaboration-service.ts")).href)};
      export const createMemoCollaborationService = (...args) => {
        const service = original(...args);
        const shutdown = service.shutdown;
        service.shutdown = async () => {
          globalThis.__selfHostedShutdownTest.stage("collaboration-before");
          await shutdown();
          globalThis.__selfHostedShutdownTest.stage("collaboration-after");
        };
        return service;
      };
    `]],
  ]);
  for (const [name, content] of wrappers.values()) await writeFile(join(directory, name), content);
  // Relocate imports only. The handlers/coordinator are the current production
  // source, with no injected shutdown implementation or test-only product hook.
  const source = await readFile(sourceFile, "utf8");
  await writeFile(entry, source.replace(/"(\.\.?\/[^"\n]+\.m?[jt]s)"/g, (_, specifier) => {
    const wrapper = wrappers.get(specifier);
    return JSON.stringify(pathToFileURL(wrapper ? join(directory, wrapper[0]) : resolve(projectRoot, "scripts", specifier)).href);
  }));
  const preloadFile = join(directory, "preload.mjs");
  await writeFile(preloadFile, preload);
  const portProbe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("ok") });
  const port = portProbe.port;
  await portProbe.stop();
  const traceFile = join(directory, "trace.jsonl");
  await writeFile(traceFile, "");
  const data = join(directory, "data");
  const child = spawn(process.execPath, ["--preload", preloadFile, entry], {
    cwd: bundleRoot,
    env: {
      PATH: process.env.PATH, HOME: directory, TMPDIR: tmpdir(), LANG: "C.UTF-8", TZ: "UTC",
      EDGE_EVER_DATA_DIR: data, EDGE_EVER_WEB_DIR: join(directory, "web"),
      EDGE_EVER_HOST: "127.0.0.1", EDGE_EVER_PORT: String(port),
      EDGE_EVER_AUTH_PASSWORD: "shutdown-regression-password", SHUTDOWN_TRACE_FILE: traceFile,
    },
    stdio: ["ignore", "pipe", "pipe", "ipc"],
  });
  const events = [];
  const waiters = new Set();
  let log = "";
  let commandId = 0;
  let signaled = false;
  const inspect = (chunk) => { log += String(chunk); for (const check of waiters) check(); };
  child.stdout.on("data", inspect);
  child.stderr.on("data", inspect);
  child.on("message", (message) => { events.push(message); for (const check of waiters) check(); });
  const exited = new Promise((resolvePromise) => child.once("exit", (code, signal) => {
    for (const check of waiters) check();
    resolvePromise({ code, signal });
  }));
  const until = (predicate, timeout = 8_000) => new Promise((resolvePromise, reject) => {
    const check = () => {
      const value = predicate();
      if (value) { clearTimeout(timer); waiters.delete(check); resolvePromise(value); }
    };
    const timer = setTimeout(() => { waiters.delete(check); reject(new Error(`fixture wait failed:\n${JSON.stringify(events)}\n${log}`)); }, timeout);
    waiters.add(check);
    check();
  });
  await until(() => log.includes("[self-hosted] listening on "), STARTUP_TIMEOUT_MS);
  const control = async (action, name) => {
    const id = ++commandId;
    child.send({ action, name, id });
    await until(() => events.find((event) => event.stage === `ack-${id}`));
  };
  return {
    url: `http://127.0.0.1:${port}`, data, events,
    stage: (name) => until(() => events.find((event) => event.stage === name)),
    control,
    async signal() {
      signaled = true;
      child.kill("SIGTERM");
      await until(() => events.find((event) => event.stage === "signal"));
    },
    async stopped() {
      let timer;
      const result = await Promise.race([exited, new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`server did not stop:\n${log}`)), SHUTDOWN_TIMEOUT_MS);
      })]).finally(() => clearTimeout(timer));
      expect(result).toEqual({ code: 0, signal: null });
      expect(log).toContain("[self-hosted] shutdown complete");
      const stages = events.map((event) => event.stage);
      // Native stop-after is diagnostic only: Bun 1.3.14 leaks its WebSocket
      // counter after a server close and never resolves that promise. Require
      // the real coordinator continuation and persistence/close stages instead.
      const expected = ["stop-before", "collaboration-before", "collaboration-after", "sqlite-checkpoint", "sqlite-closed"];
      let previous = -1;
      for (const name of expected) {
        const index = stages.indexOf(name);
        expect(index).toBeGreaterThan(previous);
        previous = index;
      }
      expect(stages.filter((name) => name === "ws-close-done")).toHaveLength(stages.filter((name) => name === "ws-open").length);
    },
    async cleanup() {
      if (child.connected) {
        for (const name of ["close", "auth", "http", "stream", "background"]) child.send({ action: "release", name, id: ++commandId });
      }
      if (!signaled && child.exitCode === null) child.kill("SIGTERM");
      // Failure cleanup never forces successful termination. The regression
      // runner's private PID namespace owns any child stranded by a failing RED.
      child.stdout.destroy();
      child.stderr.destroy();
      if (child.connected) child.disconnect();
      child.unref();
      if (process.env.SHUTDOWN_TEST_ARTIFACT_DIR) {
        await copyFile(traceFile, join(process.env.SHUTDOWN_TEST_ARTIFACT_DIR, `${basename(directory)}-trace.jsonl`));
      }
      if (child.exitCode !== null) await rm(directory, { recursive: true, force: true });
    },
  };
};

const seedMemo = async (fixture) => {
  const login = await fetch(`${fixture.url}/api/v1/auth/login`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "admin", password: "shutdown-regression-password", deviceId: "self-hosted-shutdown-test-browser", clientKind: "web", clientPlatform: "linux" }),
  });
  expect(login.status).toBe(200);
  const cookie = login.headers.get("set-cookie").split(";")[0];
  await login.text();
  const headers = { "content-type": "application/json", cookie };
  const notebookResponse = await fetch(`${fixture.url}/api/v1/notebooks`, {
    method: "POST", headers, body: JSON.stringify({ name: "Shutdown" }),
  });
  expect(notebookResponse.status).toBe(201);
  const { notebook } = await notebookResponse.json();
  const response = await fetch(`${fixture.url}/api/v1/memos`, {
    method: "POST", headers, body: JSON.stringify({ title: "Shutdown", notebookId: notebook.id }),
  });
  expect(response.status).toBe(201);
  const { memo } = await response.json();
  return { cookie, id: memo.id };
};

const openSocket = (fixture, memo) => {
  const socket = new WebSocket(`${fixture.url.replace("http", "ws")}/api/v1/memos/${memo.id}/collab-ws`, { headers: { cookie: memo.cookie } });
  const opened = new Promise((resolvePromise, reject) => {
    socket.addEventListener("open", resolvePromise, { once: true });
    socket.addEventListener("error", () => reject(new Error("socket refused")), { once: true });
  });
  const closed = new Promise((resolvePromise) => socket.addEventListener("close", resolvePromise, { once: true }));
  return { socket, opened, closed };
};

const sendEdit = async (fixture, socket, marker) => {
  const before = fixture.events.filter((event) => event.stage === "ws-message").length;
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, 0);
  syncProtocol.writeUpdate(encoder, tiptapJsonToYjsUpdate(textDoc(marker)));
  socket.send(encoding.toUint8Array(encoder));
  // The event follows the real room.receive(), not the client's local echo.
  while (fixture.events.filter((event) => event.stage === "ws-message").length === before) {
    await fixture.control("snapshot", "edit-accepted");
  }
};

const assertPersisted = (fixture, id, marker) => {
  const database = new Database(join(fixture.data, "edgeever.sqlite"));
  try {
    expect(database.query("SELECT content_json FROM memo_contents WHERE memo_id = ?").get(id).content_json).toContain(marker);
  } finally { database.close(); }
};

for (const closing of [false, true]) {
  test(`shutdown drains an ${closing ? "already-closing" : "active"} socket before native stop and SQLite close`, async () => {
    const fixture = await startFixture();
    let editor;
    try {
      const memo = await seedMemo(fixture);
      editor = openSocket(fixture, memo);
      await editor.opened;
      await fixture.stage("ws-open");
      const marker = closing ? "accepted-closing-edit" : "accepted-active-edit";
      await sendEdit(fixture, editor.socket, marker);
      await fixture.control("arm", "close");
      if (closing) {
        editor.socket.close();
        await fixture.stage("close-enter");
      }
      await fixture.signal();
      await fixture.control("snapshot", "shutdown-started");
      expect(fixture.events.some((event) => event.stage === "stop-before")).toBe(false);
      await fixture.stage("close-enter");
      expect(fixture.events.some((event) => event.stage === "sqlite-closed")).toBe(false);
      await fixture.control("release", "close");
      await editor.closed;
      await fixture.stopped();
      expect(fixture.events.findIndex((event) => event.stage === "ws-close-done"))
        .toBeLessThan(fixture.events.findIndex((event) => event.stage === "stop-before"));
      assertPersisted(fixture, memo.id, marker);
    } finally {
      editor?.socket.close();
      await fixture.cleanup();
    }
  }, 90_000);
}

test("shutdown refuses new HTTP/upgrades and an upgrade whose authorization was already pending", async () => {
  const fixture = await startFixture();
  let editor;
  let pending;
  let late;
  try {
    const memo = await seedMemo(fixture);
    editor = openSocket(fixture, memo);
    await editor.opened;
    await fixture.control("arm", "close");
    await fixture.control("arm", "auth");
    const authCount = fixture.events.filter((event) => event.stage === "auth-enter").length;
    pending = openSocket(fixture, memo);
    const refusedPending = pending.opened.then(() => "opened", () => "refused");
    while (fixture.events.filter((event) => event.stage === "auth-enter").length === authCount) {
      await fixture.control("snapshot", "pending-auth");
    }
    await fixture.signal();
    await fixture.stage("close-enter");
    const response = await fetch(`${fixture.url}/api/__shutdown-test__/new`);
    expect(response.status).toBe(503);
    expect(response.headers.get("connection")).toBe("close");
    await response.text();
    expect(fixture.events.some((event) => event.stage === "new-http-work")).toBe(false);
    late = openSocket(fixture, memo);
    expect(await late.opened.then(() => "opened", () => "refused")).toBe("refused");
    await fixture.control("release", "auth");
    expect(await refusedPending).toBe("refused");
    expect(fixture.events.filter((event) => event.stage === "ws-open")).toHaveLength(1);
    await fixture.control("release", "close");
    await fixture.stopped();
  } finally {
    editor?.socket.close(); pending?.socket.close(); late?.socket.close();
    await fixture.cleanup();
  }
}, 90_000);

test("an idle HTTP keepalive does not prevent shutdown continuation", async () => {
  const fixture = await startFixture();
  let socket;
  try {
    socket = connect(Number(new URL(fixture.url).port), "127.0.0.1");
    await new Promise((resolvePromise, reject) => {
      let response = "";
      socket.on("error", reject);
      socket.on("data", (chunk) => { response += chunk; if (response.includes("idle")) resolvePromise(); });
      socket.on("connect", () => socket.write("GET /api/__shutdown-test__/idle HTTP/1.1\r\nHost: localhost\r\nConnection: keep-alive\r\n\r\n"));
    });
    expect(socket.destroyed).toBe(false);
    await fixture.signal();
    await fixture.stopped();
    expect(fixture.events.some((event) => event.stage === "stop-after")).toBe(true);
    expect(fixture.events.findIndex((event) => event.stage === "stop-after"))
      .toBeLessThan(fixture.events.findIndex((event) => event.stage === "collaboration-before"));
    expect(fixture.events.find((event) => event.stage === "stop-before").pendingRequests).toBe(0);
  } finally { socket?.destroy(); await fixture.cleanup(); }
}, 90_000);

for (const streaming of [false, true]) {
  test(`SQLite stays open until an accepted pending HTTP ${streaming ? "response body" : "handler"} completes`, async () => {
    const fixture = await startFixture();
    try {
      if (!streaming) await fixture.control("arm", "http");
      const responsePromise = fetch(`${fixture.url}/api/__shutdown-test__/${streaming ? "stream" : "pending"}`);
      await fixture.stage(streaming ? "stream-started" : "http-enter");
      let reader;
      let body = "";
      if (streaming) {
        reader = (await responsePromise).body.getReader();
        body += new TextDecoder().decode((await reader.read()).value);
        expect(body).toBe("stream-start\n");
      }
      await fixture.signal();
      const stop = await fixture.stage("stop-before");
      expect(stop.pendingRequests).toBe(1);
      await fixture.control("snapshot", "http-still-pending");
      expect(fixture.events.some((event) => event.stage === "stop-after")).toBe(false);
      expect(fixture.events.some((event) => event.stage === "collaboration-before")).toBe(false);
      expect(fixture.events.some((event) => event.stage === "sqlite-closed")).toBe(false);
      await fixture.control("release", streaming ? "stream" : "http");
      if (streaming) {
        for (;;) {
          const part = await reader.read();
          if (part.done) break;
          body += new TextDecoder().decode(part.value);
        }
        expect(body).toBe("stream-start\nstream-end\n");
      } else {
        expect(await (await responsePromise).text()).toBe("pending-handler-complete");
      }
      await fixture.stopped();
      expect(fixture.events.some((event) => event.stage === "stop-after")).toBe(true);
      expect(fixture.events.findIndex((event) => event.stage === "stop-after"))
        .toBeLessThan(fixture.events.findIndex((event) => event.stage === "collaboration-before"));
      const database = new Database(join(fixture.data, "edgeever.sqlite"));
      try {
        expect(database.query("SELECT value FROM shutdown_probe").all()).toEqual([{ value: streaming ? "pending-stream" : "pending-handler" }]);
      } finally { database.close(); }
    } finally { await fixture.cleanup(); }
  }, 90_000);
}

test("SQLite stays open for an accepted waitUntil task after its HTTP response finishes", async () => {
  const fixture = await startFixture();
  try {
    await fixture.control("arm", "background");
    const response = await fetch(`${fixture.url}/api/__shutdown-test__/background`);
    expect(await response.text()).toBe("background-accepted");
    await fixture.stage("background-enter");
    await fixture.signal();
    await fixture.stage("stop-before");
    await fixture.control("snapshot", "background-still-pending");
    expect(fixture.events.some((event) => event.stage === "sqlite-closed")).toBe(false);
    await fixture.control("release", "background");
    await fixture.stopped();
    const database = new Database(join(fixture.data, "edgeever.sqlite"));
    try { expect(database.query("SELECT value FROM shutdown_probe").all()).toEqual([{ value: "accepted-background" }]); }
    finally { database.close(); }
  } finally { await fixture.cleanup(); }
}, 90_000);

test("an active socket cannot bypass the pending HTTP barrier when native stop has a stale WebSocket count", async () => {
  const fixture = await startFixture();
  let editor;
  try {
    const memo = await seedMemo(fixture);
    editor = openSocket(fixture, memo);
    await editor.opened;
    await fixture.control("arm", "http");
    const response = fetch(`${fixture.url}/api/__shutdown-test__/pending`);
    await fixture.stage("http-enter");
    await fixture.signal();
    await fixture.stage("ws-close-done");
    expect((await fixture.stage("stop-before")).pendingRequests).toBe(1);
    await fixture.control("snapshot", "socket-closed-http-pending");
    expect(fixture.events.some((event) => event.stage === "collaboration-before")).toBe(false);
    expect(fixture.events.some((event) => event.stage === "sqlite-closed")).toBe(false);
    await fixture.control("release", "http");
    expect(await (await response).text()).toBe("pending-handler-complete");
    await editor.closed;
    await fixture.stopped();
    const database = new Database(join(fixture.data, "edgeever.sqlite"));
    try { expect(database.query("SELECT value FROM shutdown_probe").all()).toEqual([{ value: "pending-handler" }]); }
    finally { database.close(); }
  } finally { editor?.socket.close(); await fixture.cleanup(); }
}, 90_000);
