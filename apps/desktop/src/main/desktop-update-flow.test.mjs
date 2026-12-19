import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { runInNewContext } from "node:vm";
import { EventEmitter } from "node:events";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { describe, expect, test } from "bun:test";
import { normalizeDesktopUpdateProgress } from "./update-progress.mjs";
import { UpdateDownloadPausedError } from "./update-resume.mjs";
import { createUpdateDownloadRouter } from "./update-download-routing.mjs";
import { TrustedGitHubReleaseProvider, installRoutedMacUpdateDownloads } from "./update-release-provider.mjs";
import { fetchTrustedWindowsUpdate as fetchRealWindowsUpdate, WINDOWS_UPDATE_KEY_ID } from "./windows-update-trust.mjs";
const { createClient } = createRequire(import.meta.url)("electron-updater/out/providerFactory.js");

const mainSource = readFileSync(new URL("./index.mjs", import.meta.url), "utf8");
const preloadSource = readFileSync(new URL("../preload/index.cjs", import.meta.url), "utf8");
const noticeSource = readFileSync(new URL("../../../web/src/components/DesktopUpdateNotice.tsx", import.meta.url), "utf8");
const systemInfoSource = readFileSync(new URL("../../../web/src/components/settings/SystemInfoPanel.tsx", import.meta.url), "utf8");
const notebookPaneSource = readFileSync(new URL("../../../web/src/components/NotebookPane.tsx", import.meta.url), "utf8");
const updateCardSource = readFileSync(new URL("../../../web/src/components/settings/DesktopUpdateCard.tsx", import.meta.url), "utf8");
const updateGuardSource = readFileSync(new URL("../../../web/src/hooks/useDesktopUpdateInstallGuard.ts", import.meta.url), "utf8");
const editorPaneSource = readFileSync(new URL("../../../web/src/components/EditorPane.tsx", import.meta.url), "utf8");
const updateFlushSource = readFileSync(new URL("../../../web/src/lib/update-install-flush.ts", import.meta.url), "utf8");

const sourceBetween = (start, end) => {
  const from = mainSource.indexOf(start);
  const to = mainSource.indexOf(end, from);
  if (from < 0 || to < 0) throw new Error(`Missing update source boundary: ${start}`);
  return mainSource.slice(from, to);
};

const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};

const createUpdateHarness = ({ platform = "linux", env = {}, response = 1, verificationFails = false, automaticEnabled = true, sessionFetch, realProvider = false, downloadSource = "auto", trustedWindowsFetch } = {}) => {
  const confirmation = deferred();
  const dialogOpened = deferred();
  const download = deferred();
  const dialogs = [];
  const statuses = [];
  const diagnostics = [];
  const handlers = new Map();
  let downloads = 0;
  let checks = 0;
  let destroyed = false;
  let latestVersion = "2.0.0";
  let lastDownloadOptions = null;
  let configuredProvider;
  let feedOptions;
  const assetName = platform === "win32"
    ? "EdgeEver-2.0.0-windows-x64.exe"
    : "EdgeEver-2.0.0-linux-x64.AppImage";
  const autoUpdater = new EventEmitter();
  autoUpdater.httpExecutor = { download: async () => download.promise };
  autoUpdater.netSession = { setProxy: async () => {}, fetch: sessionFetch ?? (async () => {}) };
  autoUpdater.setFeedURL = (options) => {
    feedOptions = options;
    if (realProvider) configuredProvider = createClient(options, autoUpdater, { platform, executor: {} });
  };
  autoUpdater.downloadUpdate = () => { downloads += 1; return download.promise; };
  autoUpdater.getOrCreateDownloadHelper = async () => ({
    cacheDirForPendingUpdate: "/tmp/edgeever-test/pending",
    setDownloadedFile: async () => {},
  });
  autoUpdater.checkForUpdates = async () => {
    checks += 1;
    const info = realProvider && configuredProvider ? await configuredProvider.getLatestVersion() : {
      version: latestVersion,
      files: [{ url: assetName, sha512: "c2hhNTEyLXRlc3Q=", size: 2 }],
    };
    autoUpdater.updateInfoAndProvider = {
      info,
      provider: configuredProvider ?? {
        resolveFiles: () => [{ url: new URL(`http://127.0.0.1/${assetName}`), info: info.files[0] }],
        isUseMultipleRangeRequest: true,
        getBlockMapFiles: () => [new URL("http://127.0.0.1/old.blockmap"), new URL("http://127.0.0.1/new.blockmap")],
      },
    };
    const isUpdateAvailable = latestVersion !== "1.0.0";
    autoUpdater.emit(isUpdateAvailable ? "update-available" : "update-not-available", info);
    return { isUpdateAvailable, updateInfo: info };
  };
  const state = {
    autoUpdater,
    process: { platform, arch: "x64", env },
    app: {
      isPackaged: true,
      getLocale: () => "zh-CN",
      getVersion: () => "1.0.0",
      getPath: () => "/tmp/edgeever-test",
      quit: () => {},
    },
    basename: basename,
    join: join,
    mkdir: async () => {},
    rename: async () => {},
    chmod: async () => {},
    copyFile: async () => {},
    unlink: async () => {},
    AbortController,
    UpdateDownloadPausedError,
    createUpdateDownloadRouter,
    TrustedGitHubReleaseProvider,
    installRoutedMacUpdateDownloads,
    updateDownloadRouting: null,
    Response,
    prunePartialUpdates: async () => {},
    runResumableUpdateDownload: async (options) => {
      const { onProgress, signal } = options;
      downloads += 1;
      lastDownloadOptions = options;
      onProgress?.({ percent: 0, transferred: 0, total: null });
      if (signal.aborted) throw new UpdateDownloadPausedError();
      const aborted = new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(new UpdateDownloadPausedError()), { once: true });
      });
      return Promise.race([download.promise, aborted]);
    },
    mainWindow: { isDestroyed: () => destroyed, webContents: { send: (_channel, status) => statuses.push(status) } },
    isQuitting: false,
    updateState: "idle",
    updateDownloadProgress: null,
    updateCheckInFlight: null,
    updateDownloadInFlight: null,
    updateDownloadAbort: null,
    updateDownloadPauseRequested: false,
    updateDownloadPromptInFlight: null,
    downloadedUpdateVersion: null,
    latestCheckedVersion: null,
    trustedWindowsUpdate: null,
    windowsDownloadedUpdateVerified: false,
    updateDownloadBlocked: null,
    lastUpdateError: null,
    lastUpdateCheckAt: 0,
    updateCheckFocusThrottleMs: 0,
    updateCheckIntervalMs: 60_000,
    updateWindowTickMs: 60_000,
    updatePreferences: { autoUpdateEnabled: automaticEnabled, windowEnabled: false, downloadSource },
    updateCheckTimer: null,
    updateWindowTimer: null,
    promptedUpdateVersion: null,
    proxySettings: {},
    shouldAutoUpdateNow: (preferences) => preferences.autoUpdateEnabled,
    updaterProxySessionConfig: () => ({}),
    refreshTrayMenu: () => {},
    normalizeDesktopUpdateProgress,
    desktopReleaseLinks: () => ({}),
    writeDiagnostic: async (name, detail) => { diagnostics.push({ name, detail }); },
    classifyUpdateError: (error) => ({ kind: "network", message: error.message }),
    fetchTrustedWindowsUpdate: trustedWindowsFetch ?? (async ({ version }) => {
      if (verificationFails) throw new Error("Invalid signature");
      return { version, keyId: "test-key" };
    }),
    verifyDownloadedWindowsUpdate: async () => {},
    installDownloadedUpdate: async () => {},
    promptForDownloadedUpdate: async () => {},
    powerMonitor: new EventEmitter(),
    scheduledTaskScheduler: { runMissedOccurrences: async () => {} },
    setInterval: () => 1,
    setTimeout: () => 1,
    dialog: { showMessageBox: async (_window, options) => {
      dialogs.push(options);
      dialogOpened.resolve();
      return response === null ? confirmation.promise : { response };
    } },
    ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) },
  };
  const api = runInNewContext(`
    ${sourceBetween("const linuxUpdateTestMode =", "const requestedUserDataDirectory =")}
    ${sourceBetween("const desktopUpdateStatus =", "const UPDATE_INSTALL_PREPARE_TIMEOUT_MS")}
    ${sourceBetween("const trackDesktopUpdateDownload =", "const promptForDownloadedUpdate =")}
    ${sourceBetween("const applyUpdaterProxy =", "const startSidecar =")}
    ${sourceBetween('ipcMain.handle("desktop:check-update"', 'ipcMain.handle("desktop:install-update"')}
    ({ checkForDesktopUpdate, requestDesktopUpdateDownload, configureAutoUpdater });
  `, state);
  return {
    ...api, state, autoUpdater, dialogs, statuses, diagnostics, handlers, confirmation, download,
    lastDownloadOptions: () => lastDownloadOptions,
    feedOptions: () => feedOptions,
    dialogOpened: dialogOpened.promise,
    counts: () => ({ checks, downloads }),
    destroyWindow: () => { destroyed = true; },
    setLatestVersion: (value) => { latestVersion = value; },
    ready: async () => { api.configureAutoUpdater(); await state.updateCheckInFlight; },
  };
};

// Exercise production main + preload + mounted guard. Only native IPC/storage
// boundaries are replaced. A synchronous loopback request models sendSync:
// the renderer cannot process another input between its checkpoint and commit.
const createInstallHandoffHarness = async (platform) => {
  const require = createRequire(import.meta.url);
  const { chromium } = require("@playwright/test");
  const web = fileURLToPath(new URL("../../../web/src/", import.meta.url));
  const built = await Bun.build({ entrypoints: ["handoff-fixture"], target: "browser", format: "iife", write: false,
    plugins: [{ name: "handoff-native-boundaries", setup(build) {
      build.onResolve({ filter: /^react(?:-dom)?(?:\/|$)/ }, ({ path }) => ({ path: require.resolve(path) }));
      build.onResolve({ filter: /^handoff-fixture$/ }, () => ({ path: "entry", namespace: "fixture" }));
      build.onResolve({ filter: /^@\/lib\/api$/ }, ({ path }) => ({ path, namespace: "server" }));
      build.onLoad({ filter: /.*/, namespace: "server" }, () => ({ loader: "js", contents:
        `export class ApiRequestError extends Error{};export const getConfiguredDesktopApiBaseUrl=()=>"https://fixture.invalid";export const api={};` }));
      build.onResolve({ filter: /^@\// }, ({ path }) => ({ path: `${web}${path.slice(2)}.ts` }));
      build.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({ loader: "tsx", resolveDir: web, contents: `
        import React,{useEffect} from 'react';import {createRoot} from 'react-dom/client';
        import {useDesktopUpdateInstallGuard} from '@/hooks/useDesktopUpdateInstallGuard';
        import {localDb} from '@/lib/local-db';import {readWebRefreshState} from '@/lib/refresh-state';
        import {registerEditorUpdateFlush,flushEditorForSafeUpdate} from '@/lib/update-install-flush';
        import {setActiveSyncScope} from '@/lib/sync-preferences';
        const h=window.__handoff;setActiveSyncScope('one');
        const doc=text=>({type:'doc',content:[{type:'paragraph',content:[{type:'text',text}]}]});
        const base={id:'note',notebookId:'inbox',title:'BASE',tags:[],contentJson:doc('BASE'),contentMarkdown:'BASE',contentText:'BASE',revision:3,contentHash:'base-hash',isDeleted:false,createdAt:'2026-01-01T00:00:00Z',updatedAt:'2026-01-01T00:00:00Z'};
        h.sidecar=async(method,params)=>{
          if(method==='memo.list')return {memos:params.trash?[]:[base],totalCount:params.trash?0:1};
          if(method==='sync.status')return {pending:0,syncing:0,error:0,conflict:0};
          throw Error('Unexpected native operation '+method);
        };
        h.read=async()=>({state:await readWebRefreshState('one'),draft:await localDb.drafts.get('note'),dirty:h.dirty,value:document.querySelector('input').value});
        function App({scope='one'}){useDesktopUpdateInstallGuard(async()=>{},scope);useEffect(()=>{
          h.stopEditor=registerEditorUpdateFlush(()=>flushEditorForSafeUpdate({isSaving:()=>false,isConflict:()=>false,isRealtime:()=>false,hasChanges:()=>h.dirty,save:async()=>{throw Error('New input must be saved separately')}}),()=>document.querySelector('input').value);
          h.ready=true;return()=>h.stopEditor();
        },[]);return <input id='editor' defaultValue='BASE' onChange={event=>{h.dirty=true;h.persisted=localDb.drafts.put({memoId:'note',expectedRevision:3,title:event.target.value,tagsText:'',contentJson:doc(event.target.value),updatedAt:'2026-01-02T00:00:00Z'});}}/>;}
        const root=createRoot(document.getElementById('root'));h.changeScope=()=>root.render(<App scope='two'/>);h.unmount=()=>root.unmount();
        h.transientEditor=()=>{h.stopEditor();const stop=registerEditorUpdateFlush(async()=>{});stop();};
        root.render(<App/>);
      ` }));
    } }],
  });
  if (!built.success) throw new Error(built.logs.map(String).join("\n"));
  const ipcMain = new EventEmitter();
  const logging = deferred();
  const releaseLog = deferred();
  const installs = [];
  const contents = new EventEmitter();
  let destroyed = false;
  contents.isDestroyed = () => destroyed;
  let page;
  const deliveries = new Set();
  const deliveryErrors = [];
  contents.send = (channel, payload) => {
    const delivery = page.evaluate(({ channel, payload }) => window.__desktopIpc.emit(channel, {}, payload), { channel, payload });
    deliveries.add(delivery);
    delivery.then(() => deliveries.delete(delivery), (error) => { deliveries.delete(delivery); deliveryErrors.push(error); });
  };
  const server = createServer(async (request, response) => {
    if (request.method !== "POST") { response.end('<div id="root"></div>'); return; }
    let body = "";
    for await (const chunk of request) body += chunk;
    const { channel, payload } = JSON.parse(body);
    const event = { sender: contents };
    ipcMain.emit(channel, event, payload);
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify(event.returnValue ?? null));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const browser = await chromium.launch({ headless: true });
  try {
    page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.evaluate((preload) => {
      const listeners = new Map();
      const h = window.__handoff = { dirty: false, acknowledgements: 0, requests: [], commits: [], released: 0 };
      const ipcRenderer = window.__desktopIpc = {
        on(channel, listener) { const set = listeners.get(channel) ?? new Set(); set.add(listener); listeners.set(channel, set); },
        removeListener(channel, listener) { listeners.get(channel)?.delete(listener); },
        emit(channel, ...args) {
          if (channel === 'desktop:update-install-prepare') h.requests.push(args[1]);
          if (channel === 'desktop:update-install-finished') h.released++;
          for (const listener of [...(listeners.get(channel) ?? [])]) listener(...args);
        },
        send(channel, payload) {
          if (channel === 'desktop:update-install-prepared') h.acknowledgements++;
          void fetch('/ipc', { method: 'POST', body: JSON.stringify({ channel, payload }) });
        },
        sendSync(channel, payload) {
          if (channel !== 'desktop:update-install-commit') return false;
          h.commits.push(payload);
          const xhr = new XMLHttpRequest();xhr.open('POST', '/ipc', false);xhr.send(JSON.stringify({ channel, payload }));
          return JSON.parse(xhr.responseText);
        },
        invoke(channel, method, params) { if(channel==='desktop:sidecar-request')return h.sidecar(method,params);throw Error(channel); },
      };
      new Function('require', preload)(() => ({ ipcRenderer, contextBridge: { exposeInMainWorld: (name, value) => { window[name] = value; } } }));
    }, preloadSource);
    await page.addScriptTag({ content: await built.outputs[0].text() });
    await page.waitForFunction(() => window.__handoff.ready);
    const state = {
      ipcMain, randomUUID, setTimeout, clearTimeout, process: { platform },
      mainWindow: { isDestroyed: () => false, webContents: contents },
      updateState: "downloaded", windowsDownloadedUpdateVerified: true, updateInstallInProgress: false,
      linuxUpdateTestMode: false, isQuitting: false,
      writeDiagnostic: async (name) => { if (name === "update.install-sync-ready") { logging.resolve(); await releaseLog.promise; } },
      showWindow: () => {}, app: { getLocale: () => "en-US", relaunch: () => installs.push("relaunch"), exit: () => installs.push("exit") },
      dialog: { showMessageBox: async () => {} },
      autoUpdater: { quitAndInstall: (...args) => { installs.push(args); } },
    };
    const api = runInNewContext(`${sourceBetween("const UPDATE_INSTALL_PREPARE_TIMEOUT_MS", "const trackDesktopUpdateDownload =")}\n({installDownloadedUpdate,relaunchDesktopApp});`, state);
    return { ...api, page, state, installs, contents, ipcMain, logging: logging.promise, release: () => releaseLog.resolve(),
      close: async () => {
        destroyed = true;
        contents.emit("destroyed");
        releaseLog.resolve();
        while (deliveries.size) await Promise.all([...deliveries]);
        await browser.close();
        await new Promise((resolve) => server.close(resolve));
        if (deliveryErrors.length) throw new AggregateError(deliveryErrors, "Native IPC fixture delivery failed");
      } };
  } catch (error) {
    await browser.close();await new Promise((resolve) => server.close(resolve));throw error;
  }
};

const createMainHandoffHarness = ({ platform = "linux", canCommit = () => true, legacy = false, failDiagnostic = false, failNative = false } = {}) => {
  const ipcMain = new EventEmitter();
  const ipcRenderer = new EventEmitter();
  const contents = new EventEmitter();
  const sent = [];
  const nativeCalls = [];
  const replies = [];
  const timers = new Set();
  const logging = deferred();
  const releaseLog = deferred();
  contents.isDestroyed = () => false;
  contents.send = (channel, payload) => { sent.push({ channel, payload }); ipcRenderer.emit(channel, {}, payload); };
  ipcRenderer.send = (channel, payload) => ipcMain.emit(channel, { sender: contents }, payload);
  ipcRenderer.sendSync = (channel, payload) => {
    const event = { sender: contents };
    // Electron sends the synchronous reply on the first setter invocation, not
    // on return from the JS listener. Capture that exact point in the trace.
    Object.defineProperty(event, "returnValue", { set: (value) => replies.push({ value, nativeCalls: [...nativeCalls] }) });
    const first = replies.length;
    ipcMain.emit(channel, event, payload);
    return replies[first]?.value;
  };
  const from = preloadSource.indexOf("  onUpdateInstallPrepare:");
  const to = preloadSource.indexOf("  sidecarRequest:", from);
  const bridge = runInNewContext(`({${preloadSource.slice(from, to)}})`, { ipcRenderer });
  const stop = bridge.onUpdateInstallPrepare(async () => ({ ok: true, pending: 0, ...(legacy ? {} : { canCommit }) }));
  const state = {
    ipcMain, randomUUID, process: { platform },
    setTimeout: (callback) => { timers.add(callback);return callback; }, clearTimeout: (callback) => timers.delete(callback),
    mainWindow: { isDestroyed: () => false, webContents: contents }, updateState: "downloaded",
    windowsDownloadedUpdateVerified: true, updateInstallInProgress: false, linuxUpdateTestMode: false, isQuitting: false,
    writeDiagnostic: async (name) => {
      if (name !== "update.install-sync-ready") return;
      logging.resolve();await releaseLog.promise;if (failDiagnostic) throw Error("diagnostic failure");
    },
    showWindow: () => {}, dialog: { showMessageBox: async () => {} },
    app: { getLocale: () => "en-US", relaunch: () => nativeCalls.push("relaunch"), exit: () => nativeCalls.push("exit") },
    autoUpdater: { quitAndInstall: () => { if (failNative) throw Error("native failure"); nativeCalls.push("install"); } },
  };
  const api = runInNewContext(`${sourceBetween("const UPDATE_INSTALL_PREPARE_TIMEOUT_MS", "const trackDesktopUpdateDownload =")}\n({installDownloadedUpdate,relaunchDesktopApp});`, state);
  return { ...api, state, ipcMain, contents, sent, nativeCalls, replies, timers, logging: logging.promise,
    release: () => releaseLog.resolve(), stop, setFailNative: (value) => { failNative = value; } };
};

describe("WEB-01 one-shot main/preload commit contract", () => {
  test("synchronous IPC replies exactly once after the native commit", async () => {
    const h = createMainHandoffHarness();
    const pending = h.installDownloadedUpdate();
    await h.logging;
    h.release();
    expect(await pending).toEqual({ started: true });
    expect(h.replies).toEqual([{ value: { ok: true, reason: null, pending: 0 }, nativeCalls: ["install"] }]);
    h.stop();
  });

  test("late commit cannot use an expired request and retry remains available", async () => {
    const h = createMainHandoffHarness();
    const pending = h.installDownloadedUpdate();
    await h.logging;
    for (const expire of [...h.timers]) expire();
    expect(await pending).toMatchObject({ started: false, reason: "sync-timeout" });
    expect(h.nativeCalls).toEqual([]);
    h.release();
    await Promise.resolve();
    const requestId = h.sent.find(({ channel }) => channel === "desktop:update-install-prepare").payload.requestId;
    const late = { sender: h.contents };
    h.ipcMain.emit("desktop:update-install-commit", late, { requestId, ok: true });
    expect(late.returnValue.ok).toBe(false);
    expect(await h.installDownloadedUpdate()).toEqual({ started: true });
    expect(h.nativeCalls).toEqual(["install"]);
    expect(h.timers.size).toBe(0);
    h.stop();
  });

  test("another sender cannot consume the real renderer's commit request", async () => {
    const h = createMainHandoffHarness();
    const pending = h.installDownloadedUpdate();
    await h.logging;
    const requestId = h.sent.find(({ channel }) => channel === "desktop:update-install-prepare").payload.requestId;
    const forged = { sender: {} };
    h.ipcMain.emit("desktop:update-install-commit", forged, { requestId, ok: true });
    expect(forged.returnValue.ok).toBe(false);
    expect(h.nativeCalls).toEqual([]);
    h.release();
    expect(await pending).toEqual({ started: true });
    expect(h.nativeCalls).toEqual(["install"]);
    h.stop();
  });

  test.each(["failDiagnostic", "failNative"])("%s cancels without leaving a quit flag or live authorization", async (failure) => {
    const h = createMainHandoffHarness({ [failure]: true });
    const pending = h.installDownloadedUpdate();
    await h.logging;
    h.release();
    expect(await pending).toMatchObject({ started: false });
    expect(h.nativeCalls).toEqual([]);
    expect(h.state.isQuitting).toBe(false);
    expect(h.state.updateInstallInProgress).toBe(false);
    expect(h.timers.size).toBe(0);
    expect(h.ipcMain.listenerCount("desktop:update-install-prepared")).toBe(0);
    h.stop();
  });

  test("Windows trust revoked during preparation cannot reach native install", async () => {
    const h = createMainHandoffHarness({ platform: "win32" });
    const pending = h.installDownloadedUpdate();
    await h.logging;
    h.state.windowsDownloadedUpdateVerified = false;
    h.release();
    expect(await pending).toMatchObject({ started: false });
    expect(h.nativeCalls).toEqual([]);
    expect(h.state.isQuitting).toBe(false);
    h.stop();
  });

  test("relaunch uses the same final synchronous checkpoint", async () => {
    const allowed = createMainHandoffHarness();
    expect(await allowed.relaunchDesktopApp()).toEqual({ started: true });
    expect(allowed.nativeCalls).toEqual(["relaunch", "exit"]);
    allowed.stop();
    const blocked = createMainHandoffHarness({ canCommit: () => false });
    expect(await blocked.relaunchDesktopApp()).toMatchObject({ started: false });
    expect(blocked.nativeCalls).toEqual([]);
    expect(blocked.state.isQuitting).toBe(false);
    blocked.stop();
  });
});

// WEB-01: a prepared acknowledgement must not authorize a later dirty editor.
for (const platform of ["linux", "win32"]) {
  test(`${platform} WEB-01 cancels install for input after the renderer acknowledgement`, async () => {
    const h = await createInstallHandoffHarness(platform);
    try {
      const pending = h.installDownloadedUpdate();
      await h.logging;
      expect((await h.page.evaluate(() => window.__handoff.read())).state.unqueuedDrafts).toBe(0);
      await h.page.locator("#editor").fill("NEW_AFTER_RENDERER_ACK");
      await h.page.evaluate(() => window.__handoff.persisted);
      h.release();
      const result = await pending;
      expect(h.installs).toEqual([]);
      expect(result).toMatchObject({ started: false });
      expect(h.state.isQuitting).toBe(false);
      const after = await h.page.evaluate(() => window.__handoff.read());
      expect(after.dirty).toBe(true);
      expect(after.value).toBe("NEW_AFTER_RENDERER_ACK");
      expect(after.draft.title).toBe("NEW_AFTER_RENDERER_ACK");
      expect(after.state.unqueuedDrafts).toBe(1);
    } finally { await h.close(); }
  }, 30_000);

  test(`${platform} WEB-01 unchanged renderer commits once through synchronous IPC`, async () => {
    const h = await createInstallHandoffHarness(platform);
    try {
      const pending = h.installDownloadedUpdate();
      await h.logging;
      expect(await h.installDownloadedUpdate()).toMatchObject({ started: false, reason: "in-progress" });
      h.release();
      expect(await pending).toEqual({ started: true });
      expect(h.installs).toEqual([[platform === "win32", true]]);
      expect(h.state.isQuitting).toBe(true);
      await h.page.waitForFunction(() => window.__handoff.released === 1);
      const commits = await h.page.evaluate(() => window.__handoff.commits);
      expect(commits).toHaveLength(1);
      expect(commits[0].ok).toBe(true);
      const replay = { sender: h.contents };
      h.ipcMain.emit("desktop:update-install-commit", replay, commits[0]);
      expect(replay.returnValue.ok).toBe(false);
      expect(h.installs).toHaveLength(1);
      expect(h.ipcMain.listenerCount("desktop:update-install-prepared")).toBe(0);
      expect(h.ipcMain.listenerCount("desktop:update-install-cancel")).toBe(0);
    } finally { await h.close(); }
  }, 30_000);

  for (const lifecycle of ["scope", "unmount", "transient-editor"]) {
    test(`${platform} WEB-01 cancels post-ack ${lifecycle} lifecycle`, async () => {
      const h = await createInstallHandoffHarness(platform);
      try {
        if (lifecycle === "transient-editor") await h.page.evaluate(() => window.__handoff.stopEditor());
        const pending = h.installDownloadedUpdate();
        await h.logging;
        await h.page.evaluate((lifecycle) => {
          if (lifecycle === "scope") window.__handoff.changeScope();
          else if (lifecycle === "unmount") window.__handoff.unmount();
          else window.__handoff.transientEditor();
        }, lifecycle);
        if (lifecycle === "scope") await h.page.waitForFunction(() => window.__handoff.released > 0);
        h.release();
        expect(await pending).toMatchObject({ started: false });
        expect(h.installs).toEqual([]);
        expect(h.state.isQuitting).toBe(false);
        expect(h.state.updateInstallInProgress).toBe(false);
      } finally { await h.close(); }
    }, 30_000);
  }
}

test("WEB-01 legacy preparation without commit capability fails closed", async () => {
  const h = await createInstallHandoffHarness("linux");
  try {
    await h.page.evaluate(() => {
      window.__handoff.unmount();
      window.__handoff.stopLegacy = window.edgeeverDesktop.onUpdateInstallPrepare(async () => ({ ok: true, pending: 0 }));
    });
    h.release();
    expect(await h.installDownloadedUpdate()).toMatchObject({ started: false });
    expect(h.installs).toEqual([]);
    expect(h.state.isQuitting).toBe(false);
  } finally { await h.close(); }
}, 30_000);

describe("desktop relaunch safety", () => {
  const createRelaunchHarness = (preparation) => {
    const calls = [];
    const state = {
      isQuitting: false,
      prepareRendererForUpdateInstall: async (commit) => {
        const result = await (typeof preparation === "function" ? preparation() : preparation);
        if (result.ok && result.pending === 0) commit();
        return result;
      },
      showUpdateSyncBlockedDialog: async (result) => { calls.push({ blocked: result }); },
      writeDiagnostic: async () => {},
      app: { relaunch: () => { calls.push("relaunch"); }, exit: () => { calls.push("exit"); } },
    };
    const relaunch = runInNewContext(`
      ${sourceBetween("const relaunchDesktopApp =", "const trackDesktopUpdateDownload =")}
      relaunchDesktopApp;`, state);
    return { state, calls, relaunch };
  };

  test.each([
    { ok: false, reason: "sync-conflict", pending: 1 },
    { ok: false, reason: "renderer-unavailable", pending: 0 },
    { ok: true, reason: null, pending: 1 },
  ])("blocks restart when preparation is not safe (%j)", async (preparation) => {
    const harness = createRelaunchHarness(preparation);
    await harness.relaunch();
    expect(harness.calls).not.toContain("relaunch");
    expect(harness.calls).not.toContain("exit");
    expect(harness.calls).toContainEqual({ blocked: preparation });
    expect(harness.state.isQuitting).toBe(false);
  });

  test("blocks restart when preparation throws", async () => {
    const harness = createRelaunchHarness(async () => { throw new Error("unavailable"); });
    await harness.relaunch();
    expect(harness.calls).not.toContain("relaunch");
    expect(harness.calls).not.toContain("exit");
    expect(harness.state.isQuitting).toBe(false);
  });

  test("the relaunch IPC reports cancellation instead of success when sync is blocked", async () => {
    let handler;
    runInNewContext(sourceBetween('ipcMain.handle("desktop:relaunch"', 'ipcMain.handle("desktop:stage-resource-begin"'), {
      ipcMain: { handle: (_channel, next) => { handler = next; } },
      relaunchDesktopApp: async () => ({ started: false, reason: "sync-conflict", pending: 1 }),
    });
    expect(await handler()).toMatchObject({ scheduled: false });
  });

  test("waits for sync, then relaunches only after success", async () => {
    const gate = deferred();
    const harness = createRelaunchHarness(() => gate.promise);
    const result = harness.relaunch();
    await Promise.resolve();
    expect(harness.state.isQuitting).toBe(false);
    expect(harness.calls).toEqual([]);
    gate.resolve({ ok: true, reason: null, pending: 0 });
    await result;
    expect(harness.state.isQuitting).toBe(true);
    expect(harness.calls).toEqual(["relaunch", "exit"]);
  });
});

describe("desktop update flow", () => {
  test("installs the macOS executor route and preserves pause state across upstream cancellation errors", async () => {
    const harness = createUpdateHarness({ platform: "darwin", response: 0 });
    const originalDownload = harness.autoUpdater.httpExecutor.download;
    await harness.ready();
    expect(harness.autoUpdater.httpExecutor.download).not.toBe(originalDownload);
    expect(harness.autoUpdater.disableDifferentialDownload).toBe(true);
    await harness.handlers.get("desktop:download-update")();
    expect(harness.state.updateDownloadAbort).toBeInstanceOf(AbortController);
    expect(await harness.handlers.get("desktop:pause-update-download")()).toEqual({ paused: true });
    harness.autoUpdater.emit("error", new UpdateDownloadPausedError());
    expect(harness.state.updateState).toBe("paused");
    expect(harness.state.downloadedUpdateVersion).toBe("2.0.0");
    harness.download.resolve([]);
    await harness.state.updateDownloadInFlight;
  });

  test("routes the full Windows check including real pinned-key signature verification through the selected public transport", async () => {
    const manifest = {
      schemaVersion: 1, keyId: WINDOWS_UPDATE_KEY_ID, version: "1.49.0", platform: "win32", arch: "x64", releaseDate: "2026-08-30T00:00:00.000Z",
      file: { name: "EdgeEver-1.49.0-windows-x64.exe", size: 7, sha512: "cLM86ckEfjD5F+fqE+Qvd2cAjD9PnJuvSeQ5D8YlVJ6WJe7jm5RUUHTooYJM8/I4RjsRvAPZc0jg/CmZyh//fw==", sha256: "239f59ed55e737c77147cf55ad0c1b030b6d7ee748a7426952f9b852d5a935e5" },
    };
    const signature = { schemaVersion: 1, keyId: WINDOWS_UPDATE_KEY_ID, signature: "iqV+uzoO4WbA8Y/xX5YfvpjxSZIsNa4Q3QXEE5qdE+BHjSM2SO/uPnB0kHchMl3QHpmfs6rKDSh4zM1YYrqsCA==" };
    const yaml = `version: 1.49.0\nfiles:\n  - url: ${manifest.file.name}\n    sha512: ${manifest.file.sha512}\n    size: 7\n`;
    const base = "https://github.com/ikun-yinmie/edgeever/releases/download/v1.49.0/";
    const calls = [];
    const harness = createUpdateHarness({ platform: "win32", realProvider: true, downloadSource: "ghproxy", trustedWindowsFetch: fetchRealWindowsUpdate,
      sessionFetch: async (url, init) => {
        calls.push({ url, init });
        if (url.startsWith("https://api.github.com/")) return Response.json({ tag_name: "v1.49.0", draft: false, prerelease: false, assets: [
          { name: "latest.yml", size: Buffer.byteLength(yaml), digest: `sha256:${createHash("sha256").update(yaml).digest("hex")}`, browser_download_url: base + "latest.yml" },
          { name: manifest.file.name, size: 7, browser_download_url: base + manifest.file.name },
        ] });
        if (url.endsWith(".yml")) return new Response(yaml);
        if (url.endsWith(".sig")) return new Response(`${JSON.stringify(signature)}\n`);
        return new Response(`${JSON.stringify(manifest, null, 2)}\n`);
      },
    });
    await harness.ready();
    expect(harness.state.trustedWindowsUpdate).toEqual(manifest);
    expect(harness.state.updateDownloadBlocked).toBeNull();
    expect(calls.map(({ url }) => url)).toEqual([
      "https://api.github.com/repos/ikun-yinmie/edgeever/releases/latest",
      `https://ghproxy.net/${base}latest.yml`,
      `https://ghproxy.net/${base}latest-windows.json`,
      `https://ghproxy.net/${base}latest-windows.json.sig`,
    ]);
    expect(calls.every(({ init }) => init.credentials === "omit")).toBe(true);
    expect(harness.counts().downloads).toBe(0);
  });

  test("wires real canonical discovery, authenticated mirrored YAML and confirmed downloads through one updater session", async () => {
    const calls = [];
    const name = "EdgeEver-2.0.0-linux-x64.AppImage";
    const url = `https://github.com/ikun-yinmie/edgeever/releases/download/v2.0.0/${name}`;
    const sha512 = createHash("sha512").update("binary").digest("base64");
    const yaml = `version: 2.0.0\nfiles:\n  - url: ${name}\n    sha512: ${sha512}\n    size: 6\n`;
    const harness = createUpdateHarness({ realProvider: true, response: 0, sessionFetch: async (target, init) => {
      calls.push({ target, init });
      if (target === "https://api.github.com/repos/ikun-yinmie/edgeever/releases/latest") return Response.json({ tag_name: "v2.0.0", draft: false, prerelease: false, assets: [
        { name: "latest-linux.yml", size: Buffer.byteLength(yaml), digest: `sha256:${createHash("sha256").update(yaml).digest("hex")}`, browser_download_url: url.replace(name, "latest-linux.yml") },
        { name, size: 6, browser_download_url: url },
      ] });
      if (new Headers(init.headers).has("range")) {
        expect(target.endsWith(name)).toBe(true);
        await Bun.sleep(target.startsWith("https://ghproxy.net/") ? 20 : 1);
        return new Response("binary", { status: 206, headers: { "content-range": "bytes 0-5/6" } });
      }
      return new Response(yaml);
    } });
    await harness.ready();
    expect(harness.feedOptions()?.provider).toBe("custom");
    expect(harness.feedOptions()?.updateProvider).toBe(TrustedGitHubReleaseProvider);
    expect(harness.state.updateState).toBe("available");
    expect(harness.counts().downloads).toBe(0);
    expect(calls[0].target).toBe("https://api.github.com/repos/ikun-yinmie/edgeever/releases/latest");
    expect(calls.at(-1).target).toBe(`https://gh-proxy.com/${url.replace(name, "latest-linux.yml")}`);
    await harness.handlers.get("desktop:download-update")();
    await Promise.resolve();
    expect(harness.dialogs).toHaveLength(1);
    expect(harness.lastDownloadOptions()?.routing).toBe(harness.feedOptions().routing);
    expect(harness.lastDownloadOptions()?.url).toBe(url);
    harness.download.resolve([]);
    await harness.state.updateDownloadInFlight;
  });

  test("preserves the Linux native test mode loopback generic provider without mirror routing", async () => {
    const harness = createUpdateHarness({ env: { GITHUB_ACTIONS: "true", EDGE_EVER_DESKTOP_UPDATE_TEST: "1", EDGE_EVER_DESKTOP_UPDATE_TEST_FEED_URL: "http://127.0.0.1:12345/" } });
    await harness.ready();
    expect(harness.feedOptions()).toEqual({ provider: "generic", url: "http://127.0.0.1:12345/" });
    expect(harness.lastDownloadOptions()?.routing).toBeUndefined();
    harness.download.resolve([]);
    await harness.state.updateDownloadInFlight;
  });

  test("binds partial update cleanup in the main process module", () => {
    const statement = mainSource.match(/import\s*\{[^}]*\}\s*from\s*["']\.\/update-resume\.mjs["'];/)?.[0];
    expect(statement).toBeDefined();
    const source = statement.replace("./update-resume.mjs", new URL("./update-resume.mjs", import.meta.url).href);
    expect(() => execFileSync("node", ["--input-type=module", "--eval", `${source}\nif (typeof prunePartialUpdates !== "function") throw new Error("Missing update cleanup binding");`], { stdio: "pipe" })).not.toThrow();
  });

  test("enables automatic updates for packaged Linux AppImages", () => {
    expect(mainSource).not.toContain('process.platform === "linux" || !app.isPackaged');
    expect(mainSource).toContain('autoUpdateSupported: true');
    expect(mainSource).toContain('process.env.GITHUB_ACTIONS === "true"');
    expect(mainSource).toContain("Linux update verification requires a loopback HTTP feed");
    expect(systemInfoSource).toContain("desktopAutoUpdateSupported");
    expect(systemInfoSource).toContain('t("systemInfo.desktopDownloadLatest")');
  });

  test("requires confirmation before downloading and relaunches after installation", () => {
    expect(mainSource).toContain("autoUpdater.autoDownload = false");
    expect(mainSource).toContain("autoUpdater.autoRunAppAfterInstall = true");
    expect(mainSource).toContain('autoUpdater.quitAndInstall(process.platform === "win32", true)');
    expect(mainSource).not.toContain("result?.downloadPromise");
    expect(mainSource).toContain('await requestDesktopUpdateDownload("manual-check")');
    expect(mainSource).toContain('requestDesktopUpdateDownload("manual-download")');
  });

  test("fails closed around unsigned Windows automatic updates", () => {
    expect(mainSource).toContain("fetchTrustedWindowsUpdate({");
    expect(mainSource).toContain("verifyDownloadedWindowsUpdate({");
    expect(mainSource).toContain("autoUpdater.autoInstallOnAppQuit = false");
    expect(mainSource).toContain("windowsDownloadedUpdateVerified = true");
    expect(mainSource).toContain('writeDiagnostic("update.windows-package-blocked"');
    expect(mainSource).toContain('requestDesktopUpdateDownload("manual-download")');
  });

  test("offers a manual update check in desktop system settings", () => {
    expect(mainSource).toContain('ipcMain.handle("desktop:check-update"');
    expect(mainSource).toContain('checkForDesktopUpdate("manual", { force: true, throwOnError: true })');
    expect(preloadSource).toContain('checkUpdate: () => ipcRenderer.invoke("desktop:check-update")');
    expect(systemInfoSource).toContain('t("systemInfo.desktopCheckForUpdates")');
    expect(systemInfoSource).toContain("desktopBridge!.checkUpdate()");
    expect(systemInfoSource).toContain('t("systemInfo.desktopUpdateCurrent")');
  });

  test("shares precise desktop runtime diagnostics with the system information panel", () => {
    expect(mainSource).toContain('ipcMain.handle("desktop:system-info", () => desktopRuntimeSystemInfo())');
    expect(preloadSource).toContain('systemInfo: () => ipcRenderer.invoke("desktop:system-info")');
    expect(systemInfoSource).toContain("getClientRuntimeDiagnostics");
    expect(systemInfoSource).toContain('t("systemInfo.runtimeEngine")');
    expect(systemInfoSource).toContain('t("systemInfo.deviceModel")');
    expect(systemInfoSource).toContain('t("systemInfo.connectionSection")');
    expect(mainSource).toContain("deviceModel: desktopDeviceModel()");
    expect(systemInfoSource).not.toContain('t("systemInfo.dataDirectory")');
    expect(mainSource).toContain("dataDir: sidecarDataDirectory(activeAccountId)");
  });

  test("rechecks for updates while a packaged app remains open", () => {
    expect(mainSource).toContain('checkForDesktopUpdate("startup", { force: true })');
    expect(mainSource).toContain('checkForDesktopUpdate("interval", { force: true })');
    expect(mainSource).toContain('powerMonitor.on("resume"');
    expect(mainSource).toContain('checkForDesktopUpdate("activate")');
    expect(mainSource).toContain("if (updateCheckInFlight) {");
    expect(mainSource).toContain("return throwOnError ? updateCheckInFlight : updateCheckInFlight.catch(() => null)");
    expect(mainSource).toContain("clearInterval(updateCheckTimer)");
  });

  test("offers quiet download and restart actions without stealing focus", () => {
    expect(noticeSource).toContain('statusQuery.data?.state === "downloaded"');
    expect(noticeSource).toContain('statusQuery.data?.state === "available"');
    expect(noticeSource).toContain('"systemInfo.desktopUpdateRestart"');
    expect(noticeSource).toContain('"desktopUpdate.download"');
    expect(noticeSource).toContain("bridge!.downloadUpdate()");
    expect(noticeSource).not.toContain("window.focus()");
    expect(updateCardSource).toContain("else if (available || paused) downloadUpdate.mutate()");
    expect(systemInfoSource).toContain('else if (desktopUpdateState === "available" || desktopUpdateState === "paused") desktopUpdateDownloadMutation.mutate()');
  });

  test("pushes update status and shows a native restart prompt after download", () => {
    expect(mainSource).toContain('mainWindow.webContents.send("desktop:update-status-changed"');
    expect(mainSource).toContain("promptForDownloadedUpdate(downloadedUpdateVersion)");
    expect(mainSource).toContain('title: isChinese ? "EdgeEver 更新已就绪" : "EdgeEver update ready"');
    expect(preloadSource).toContain('ipcRenderer.on("desktop:update-status-changed"');
    expect(noticeSource).toContain("bridge.onUpdateStatus");
    expect(noticeSource).toContain('aria-live="polite"');
    expect(notebookPaneSource).toContain("<DesktopUpdateNotice />");
    expect(notebookPaneSource).toContain('className="flex items-center gap-1"');
  });

  test("persists auto-update preferences and gates background checks by time window", () => {
    expect(mainSource).toContain("UPDATE_PREFERENCES_FILE");
    expect(mainSource).toContain("loadUpdatePreferences()");
    expect(mainSource).toContain('ipcMain.handle("desktop:update-preferences"');
    expect(mainSource).toContain('ipcMain.handle("desktop:set-update-preferences"');
    expect(mainSource).toContain("persistUpdatePreferences()");
    expect(mainSource).toContain("shouldAutoUpdateNow(updatePreferences)");
    expect(mainSource).toContain('checkForDesktopUpdate("window")');
    expect(updateCardSource).toContain("desktopUpdate.autoUpdate");
    expect(updateCardSource).toContain("desktopUpdate.windowStart");
    expect(updateCardSource).toContain("bridge.setUpdatePreferences");
    expect(updateCardSource).toContain("desktopUpdate.currentVersion");
    expect(preloadSource).toContain('updatePreferences: () => ipcRenderer.invoke("desktop:update-preferences")');
  });

  test("syncs local notes before installing and cancels the restart when sync is incomplete", () => {
    expect(mainSource).toContain("prepareRendererForUpdateInstall");
    expect(mainSource).toContain('"desktop:update-install-prepare"');
    expect(mainSource).toContain('"desktop:update-install-prepared"');
    expect(mainSource).toContain('"desktop:open-sync-details"');
    expect(mainSource).toContain('"打开同步详情"');
    expect(preloadSource).toContain("onOpenSyncDetails");
    expect(mainSource).toContain('writeDiagnostic("update.install-sync-blocked"');
    expect(preloadSource).toContain("onUpdateInstallPrepare");
    expect(updateGuardSource).toContain("flushEditorBeforeUpdateInstall");
    expect(updateGuardSource).toContain("getDesktopSyncSummary");
    expect(updateGuardSource).toContain("summary.total === 0");
    expect(updateFlushSource).toContain("registerEditorUpdateFlush");
    expect(editorPaneSource).toContain("registerEditorUpdateFlush");
    expect(mainSource).not.toContain("autoUpdater.autoInstallOnAppQuit = true");
  });

  test("routes update traffic through the configured proxy and surfaces network failures", () => {
    expect(mainSource).toContain("updaterProxySessionConfig");
    expect(mainSource).toContain("autoUpdater.netSession.setProxy");
    expect(mainSource).toContain("const applyUpdaterProxy = async () => {");
    expect(mainSource).toContain("await applyUpdaterProxy();");
    expect(mainSource).toContain(".then(() => autoUpdater.checkForUpdates())");
    expect(mainSource).toContain("lastUpdateError = classifyUpdateError(error)");
    expect(mainSource).toContain("error: lastUpdateError");
    expect(mainSource).toContain('checkForDesktopUpdate("proxy", { force: true })');
    expect(updateCardSource).toContain('t("desktopUpdate.proxyTitle")');
    expect(updateCardSource).toContain("saveDesktopProxySettings");
    expect(updateCardSource).toContain('value="socks5"');
    expect(updateCardSource).toContain('t("desktopUpdate.failedNetwork")');
    expect(updateCardSource).toContain('t("desktopUpdate.networkHint")');
    expect(updateCardSource).toContain('status?.error');
    expect(systemInfoSource).toContain("systemInfo.desktopUpdateNetworkFailed");
  });

  test("does not hold auto-restart while the GitHub release is newer than the instance", () => {
    expect(mainSource).not.toContain("shouldHoldAutoRestartUpdate");
    expect(mainSource).not.toContain("holdAutoRestartUpdate");
    expect(mainSource).not.toContain("heldUpdateVersion");
    expect(mainSource).not.toContain("update.held-for-instance");
    expect(mainSource).toContain("promptForDownloadedUpdate(downloadedUpdateVersion)");
    expect(systemInfoSource).toContain("clientAheadOfInstanceByPlatform");
    expect(systemInfoSource).toContain("isClientAheadOfInstance");
  });

  test("displays the latest checked version when client is already up to date", () => {
    expect(mainSource).toContain("const resolvedLatestVersion = latestCheckedVersion");
    expect(mainSource).toContain("latestVersion: resolvedLatestVersion");
    expect(updateCardSource).toContain("latestResolvedVersion = status?.latestVersion");
    expect(updateCardSource).toContain("latestVersionTag ?? t(\"desktopUpdate.notChecked\")");
    expect(updateCardSource).toContain('t("desktopUpdate.upToDate", { version: latestVersionTag ?? currentVersionTag })');
    expect(systemInfoSource).toContain("desktopLatestVersionTag");
    expect(systemInfoSource).toContain('t("systemInfo.desktopUpdateCurrent", { version: desktopLatestVersionTag })');
  });

  test("only animates the status icon while checking, downloading, or installing", () => {
    expect(updateCardSource).not.toContain('checkedOnce && !downloaded && status?.state !== "available"');
    expect(updateCardSource).toMatch(/installUpdate\.isPending \|\| checkUpdate\.isPending \|\| downloadUpdate\.isPending \|\| downloading\s*\? <LoaderCircle[^>]+animate-spin[^>]+\/>\s*: <CheckCircle2/);
  });

  test("fetches the signed Windows manifest through the updater's proxy session", () => {
    // net.fetch follows the default session, which stays direct in "auto" mode,
    // so the verification step used to fail while the update check succeeded.
    expect(mainSource).toContain("const updaterFetch = (url, init) => autoUpdater.netSession.fetch(url, init);");
    expect(mainSource).toContain("fetchImpl: updaterFetch");
    expect(mainSource).not.toContain("fetchImpl: net.fetch");
  });

  test("keeps a discovered version usable when the signed manifest is rejected", () => {
    expect(mainSource).toContain("updateDownloadBlocked = \"verification\"");
    expect(mainSource).toContain('writeDiagnostic("update.windows-manifest-rejected"');
    // The failure is recorded, but the check itself must not throw away the
    // version it just discovered: the rejection is handled inside the check
    // instead of falling through to the outer catch that clears the state.
    expect(mainSource).toContain("updateDownloadBlocked = \"verification\"");
    expect(mainSource).toContain("await writeDiagnostic(\"update.windows-manifest-rejected\"");
    expect(mainSource).not.toContain("void downloadTrustedDesktopUpdate(reason);");
    expect(mainSource).toContain('if (linuxUpdateTestMode && result?.isUpdateAvailable)');
  });

  test("publishes a concrete download link with every update status", () => {
    expect(mainSource).toContain("import { desktopReleaseLinks } from \"./update-release-links.mjs\";");
    expect(mainSource).toContain("downloadUrl: links.downloadUrl");
    expect(mainSource).toContain("releasePageUrl: links.releasePageUrl");
    expect(updateCardSource).toContain('t("desktopUpdate.downloadInstaller")');
    expect(updateCardSource).toContain("manualDownloadRequired");
    expect(updateCardSource).toContain('t("desktopUpdate.manualDownloadHint")');
    expect(updateCardSource).toContain('t("desktopUpdate.checkFailedWithLink")');
    expect(systemInfoSource).toContain("desktopDownloadUrl");
  });

  test("pauses a running download without discarding the partial file", () => {
    expect(mainSource).toContain("desktop:pause-update-download");
    expect(mainSource).toContain("pauseDesktopUpdateDownload");
    expect(mainSource).toContain("UpdateDownloadPausedError");
    expect(preloadSource).toContain('pauseUpdateDownload: () => ipcRenderer.invoke("desktop:pause-update-download")');
    expect(updateCardSource).toContain("bridge.pauseUpdateDownload");
    expect(updateCardSource).toContain('t("desktopUpdate.resume")');
    expect(noticeSource).toContain("pauseUpdateDownload");
    expect(noticeSource).toContain('t("desktopUpdate.pauseHint")');
    expect(systemInfoSource).toContain("desktopUpdatePauseMutation");
    expect(systemInfoSource).toContain('t("desktopUpdate.pause")');
  });
});

describe("desktop download pause and resume", () => {
  test("keeps progress while paused and continues the same transfer", async () => {
    const harness = createUpdateHarness({ platform: "linux", response: 0 });
    await harness.ready();
    await harness.handlers.get("desktop:download-update")();
    expect(harness.state.updateState).toBe("downloading");
    expect(harness.counts().downloads).toBe(1);

    harness.lastDownloadOptions().onProgress({ percent: 40, transferred: 40, total: 100 });
    expect(harness.statuses.at(-1)).toMatchObject({
      state: "downloading",
      downloadProgress: { percent: 40, transferred: 40, total: 100 },
    });

    expect(await harness.handlers.get("desktop:pause-update-download")()).toEqual({ paused: true });
    await harness.state.updateDownloadInFlight;
    expect(harness.state.updateState).toBe("paused");
    expect(harness.state.lastUpdateError).toBeNull();
    expect(harness.state.downloadedUpdateVersion).toBe("2.0.0");
    expect(harness.state.updateDownloadAbort).toBeNull();
    // Progress survives the pause instead of being rewritten when resumed.
    expect(harness.statuses.at(-1)).toMatchObject({
      state: "paused",
      downloadProgress: { percent: 40, transferred: 40, total: 100 },
    });

    const resumed = deferred();
    let resumedProgress = null;
    harness.state.runResumableUpdateDownload = async ({ onProgress }) => {
      resumedProgress = onProgress;
      onProgress?.({ percent: 40, transferred: 40, total: 100 });
      return resumed.promise;
    };
    expect(await harness.handlers.get("desktop:download-update")()).toMatchObject({
      started: true,
      resumed: true,
    });
    expect(harness.state.updateState).toBe("downloading");
    resumedProgress({ percent: 70, transferred: 70, total: 100 });
    expect(harness.statuses.at(-1)).toMatchObject({
      state: "downloading",
      downloadProgress: { percent: 70, transferred: 70, total: 100 },
    });
    resumed.resolve([]);
    await harness.state.updateDownloadInFlight;
    expect(harness.state.updateDownloadInFlight).toBeNull();
  });

  test("background checks leave a paused download untouched", async () => {
    const harness = createUpdateHarness({ platform: "win32", response: 0 });
    await harness.ready();
    await harness.handlers.get("desktop:download-update")();
    await harness.handlers.get("desktop:pause-update-download")();
    await harness.state.updateDownloadInFlight;
    expect(harness.state.updateState).toBe("paused");
    const checksBefore = harness.counts().checks;
    const dialogsBefore = harness.dialogs.length;
    await harness.checkForDesktopUpdate("interval", { force: true });
    expect(harness.counts().checks).toBe(checksBefore);
    expect(harness.dialogs).toHaveLength(dialogsBefore);
    expect(harness.state.updateState).toBe("paused");
  });

  test("pausing is a no-op when no resumable transfer is running", async () => {
    const harness = createUpdateHarness({ platform: "darwin", response: 0 });
    await harness.ready();
    expect(await harness.handlers.get("desktop:pause-update-download")()).toEqual({ paused: false });
    // macOS now has a routed resumable executor; once started it can pause.
    harness.autoUpdater.downloadUpdate = () => harness.download.promise;
    await harness.handlers.get("desktop:download-update")();
    expect(await harness.handlers.get("desktop:pause-update-download")()).toEqual({ paused: true });
    harness.download.resolve([]);
    await harness.state.updateDownloadInFlight;
  });
});

describe("desktop download progress publication", () => {
  for (const platform of ["linux", "darwin", "win32"]) {
    test(`${platform} publishes live progress, hides it on completion and ignores late events`, async () => {
      const harness = createUpdateHarness({ platform, response: 0 });
      await harness.ready();
      await harness.handlers.get("desktop:download-update")();
      // macOS keeps electron-updater's downloader, which reports its first
      // byte progress later than the resumable path.
      expect(harness.statuses.at(-1).downloadProgress).toMatchObject({ transferred: 0, total: null });
      harness.autoUpdater.emit("download-progress", { percent: 25, transferred: 25, total: 100 });
      expect(harness.statuses.at(-1)).toMatchObject({
        state: "downloading", downloadProgress: { percent: 25, transferred: 25, total: 100 },
      });
      harness.autoUpdater.emit("update-downloaded", { version: "2.0.0" });
      // Windows completes its existing signature gate before publishing readiness.
      await new Promise((resolve) => setImmediate(resolve));
      expect(harness.statuses.at(-1)).toMatchObject({ state: "downloaded", downloadProgress: null });
      const count = harness.statuses.length;
      harness.autoUpdater.emit("download-progress", { percent: 80, transferred: 80, total: 100 });
      expect(harness.statuses).toHaveLength(count);
      harness.download.resolve([]);
      await harness.state.updateDownloadInFlight;
    });
  }

  test("failed downloads hide stale progress and retries start from zero", async () => {
    const harness = createUpdateHarness({ response: 0 });
    await harness.ready();
    await harness.handlers.get("desktop:download-update")();
    harness.autoUpdater.emit("download-progress", { percent: 50, transferred: 50, total: 100 });
    const pending = harness.state.updateDownloadInFlight;
    harness.download.reject(new Error("Connection interrupted"));
    await pending;
    expect(harness.statuses.at(-1)).toMatchObject({ state: "idle", downloadProgress: null });
    const retry = deferred();
    harness.state.runResumableUpdateDownload = async ({ onProgress }) => {
      onProgress?.({ percent: 0, transferred: 0, total: null });
      return retry.promise;
    };
    await harness.handlers.get("desktop:check-update")();
    expect(harness.statuses.at(-1)).toMatchObject({
      state: "downloading", downloadProgress: { percent: 0, transferred: 0, total: null },
    });
    retry.resolve([]);
    await harness.state.updateDownloadInFlight;
  });
});

describe("desktop download confirmation behavior", () => {
  for (const platform of ["linux", "darwin", "win32"]) {
    test(`${platform} background checks never prompt or download`, async () => {
      const harness = createUpdateHarness({ platform });
      await harness.ready();
      expect(harness.autoUpdater.autoDownload).toBe(false);
      for (const reason of ["interval", "resume", "activate", "window", "preferences", "proxy"]) {
        await harness.checkForDesktopUpdate(reason, { force: true });
      }
      expect(harness.state.updateState).toBe("available");
      expect(harness.dialogs).toHaveLength(0);
      expect(harness.counts().downloads).toBe(0);
    });

    test(`${platform} manual check waits for confirmation and merges concurrent download requests`, async () => {
      const harness = createUpdateHarness({ platform, response: null });
      await harness.ready();
      const first = harness.handlers.get("desktop:check-update")();
      const second = harness.handlers.get("desktop:download-update")();
      await harness.dialogOpened;
      expect(harness.counts().downloads).toBe(0);
      expect(harness.state.updateState).toBe("available");
      expect(harness.dialogs).toHaveLength(1);
      expect(harness.dialogs[0]).toMatchObject({ defaultId: 1, cancelId: 1, buttons: ["下载更新", "稍后"] });
      expect(harness.dialogs[0].detail).toContain("v1.0.0");
      expect(harness.dialogs[0].detail).toContain("v2.0.0");
      const checksBefore = harness.counts().checks;
      await harness.checkForDesktopUpdate("interval", { force: true });
      expect(harness.counts().checks).toBe(checksBefore);
      harness.confirmation.resolve({ response: 0 });
      await Promise.all([first, second]);
      expect(harness.counts().downloads).toBe(1);
      expect(harness.state.updateState).toBe("downloading");
      expect(harness.statuses.at(-1).state).toBe("downloading");
      expect(await harness.handlers.get("desktop:download-update")()).toMatchObject({ started: false });
      expect(harness.counts().downloads).toBe(1);
    });

    test(`${platform} cancelling leaves an available update and does not download on later checks`, async () => {
      const harness = createUpdateHarness({ platform });
      await harness.ready();
      const status = await harness.handlers.get("desktop:check-update")();
      expect(status.state).toBe("available");
      expect(harness.counts().downloads).toBe(0);
      await harness.checkForDesktopUpdate("interval", { force: true });
      expect(harness.dialogs).toHaveLength(1);
      expect(harness.counts().downloads).toBe(0);
      await harness.handlers.get("desktop:download-update")();
      expect(harness.dialogs).toHaveLength(2);
      expect(harness.counts().downloads).toBe(0);
    });
  }

  test("up-to-date and unsigned Windows updates do not offer download confirmation", async () => {
    const current = createUpdateHarness();
    current.setLatestVersion("1.0.0");
    await current.ready();
    expect((await current.handlers.get("desktop:check-update")()).state).toBe("idle");
    expect(current.dialogs).toHaveLength(0);
    const unsigned = createUpdateHarness({ platform: "win32", verificationFails: true, response: 0 });
    await unsigned.ready();
    await unsigned.handlers.get("desktop:check-update")();
    expect(unsigned.state.updateDownloadBlocked).toBe("verification");
    expect(unsigned.state.latestCheckedVersion).toBe("2.0.0");
    await unsigned.handlers.get("desktop:download-update")();
    expect(unsigned.dialogs).toHaveLength(0);
    expect(unsigned.counts().downloads).toBe(0);
  });

  test("closing the window or changing the target during confirmation prevents downloading", async () => {
    for (const invalidate of [
      (harness) => harness.destroyWindow(),
      (harness) => { harness.state.isQuitting = true; },
      (harness) => { harness.state.downloadedUpdateVersion = "3.0.0"; },
      (harness) => { harness.state.updateDownloadBlocked = "verification"; },
      (harness) => { harness.state.trustedWindowsUpdate = null; },
    ]) {
      const harness = createUpdateHarness({ platform: "win32", response: null });
      await harness.ready();
      const request = harness.handlers.get("desktop:download-update")();
      await harness.dialogOpened;
      invalidate(harness);
      harness.confirmation.resolve({ response: 0 });
      expect(await request).toMatchObject({ started: false });
      expect(harness.counts().downloads).toBe(0);
    }
  });

  test("download failures reset the state and require confirmation again on retry", async () => {
    const harness = createUpdateHarness({ response: 0 });
    await harness.ready();
    await harness.handlers.get("desktop:download-update")();
    const pending = harness.state.updateDownloadInFlight;
    harness.download.reject(new Error("Connection interrupted"));
    await pending;
    expect(harness.state.updateState).toBe("idle");
    expect(harness.state.updateDownloadInFlight).toBeNull();
    expect(harness.state.lastUpdateError.message).toBe("Connection interrupted");
    const retry = deferred();
    harness.state.runResumableUpdateDownload = async ({ onProgress }) => {
      onProgress?.({ percent: 0, transferred: 0, total: null });
      return retry.promise;
    };
    await harness.handlers.get("desktop:check-update")();
    expect(harness.dialogs).toHaveLength(2);
    expect(harness.state.updateState).toBe("downloading");
    retry.resolve([]);
    await harness.state.updateDownloadInFlight;
  });

  test("failed checks and dialogs cannot start downloads or leave the confirmation gate locked", async () => {
    const harness = createUpdateHarness();
    await harness.ready();
    harness.autoUpdater.checkForUpdates = async () => { throw new Error("Check unavailable"); };
    await expect(harness.handlers.get("desktop:check-update")()).rejects.toThrow("Check unavailable");
    expect(harness.dialogs).toHaveLength(0);
    expect(harness.counts().downloads).toBe(0);
    harness.state.updateState = "available";
    harness.state.downloadedUpdateVersion = "2.0.0";
    harness.state.dialog.showMessageBox = async () => { throw new Error("Window unavailable"); };
    await expect(harness.handlers.get("desktop:download-update")()).rejects.toThrow("Window unavailable");
    expect(harness.state.updateDownloadPromptInFlight).toBeNull();
    expect(harness.counts().downloads).toBe(0);
    harness.state.dialog.showMessageBox = async () => ({ response: 1 });
    expect(await harness.handlers.get("desktop:download-update")()).toMatchObject({ reason: "cancelled" });
  });

  test("manual checks remain available when automatic checking is disabled", async () => {
    const harness = createUpdateHarness({ automaticEnabled: false });
    await harness.ready();
    expect(harness.counts().checks).toBe(0);
    await harness.handlers.get("desktop:check-update")();
    expect(harness.counts().checks).toBe(1);
    expect(harness.dialogs).toHaveLength(1);
    expect(harness.counts().downloads).toBe(0);
  });

  test("only the Linux CI loopback harness bypasses confirmation for cross-version verification", async () => {
    const env = {
      EDGE_EVER_DESKTOP_UPDATE_TEST: "1",
      EDGE_EVER_DESKTOP_UPDATE_TEST_FEED_URL: "http://127.0.0.1:12345/",
    };
    const local = createUpdateHarness({ env });
    await local.ready();
    expect(local.counts().downloads).toBe(0);
    const ci = createUpdateHarness({ env: { ...env, GITHUB_ACTIONS: "true" } });
    await ci.ready();
    expect(ci.counts().downloads).toBe(1);
    expect(ci.dialogs).toHaveLength(0);
    const invalidFeed = createUpdateHarness({ env: { ...env, GITHUB_ACTIONS: "true", EDGE_EVER_DESKTOP_UPDATE_TEST_FEED_URL: "http://example.invalid/" } });
    expect(() => invalidFeed.configureAutoUpdater()).toThrow("loopback HTTP feed");
  });
});
