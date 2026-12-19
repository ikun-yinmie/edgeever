const { contextBridge, ipcRenderer } = require("electron");

const normalizeIpcBytes = (value) => {
  if (value instanceof Uint8Array) {
    const copy = new Uint8Array(value.byteLength);
    copy.set(value);
    return copy;
  }
  if (value instanceof ArrayBuffer) {
    return new Uint8Array(value.slice(0));
  }
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength));
  }
  if (Array.isArray(value)) {
    return Uint8Array.from(value);
  }
  if (value && typeof value === "object" && value.type === "Buffer") {
    return normalizeIpcBytes(value.data);
  }
  return new Uint8Array();
};

let screenshotImportListener = null;
let rendererReadySent = false;

contextBridge.exposeInMainWorld("edgeeverDesktop", Object.freeze({
  isAvailable: true,
  canClearLocalData: ipcRenderer.sendSync("desktop:local-data-reset-available-sync"),
  recoveredAfterAbnormalExit: ipcRenderer.sendSync("desktop:recovered-after-abnormal-exit-sync"),
  sidecarStatus: () => ipcRenderer.invoke("desktop:sidecar-status"),
  systemInfo: () => ipcRenderer.invoke("desktop:system-info"),
  setAccountScope: (accountId) => ipcRenderer.invoke("desktop:set-account-scope", accountId),
  apiBaseUrl: ipcRenderer.sendSync("desktop:api-base-url-sync"),
  setApiBaseUrl: (value) => ipcRenderer.invoke("desktop:set-api-base-url", value),
  setPrimaryApiBaseUrl: (value) => ipcRenderer.invoke("desktop:set-primary-api-base-url", value),
  probeInstanceUrls: (urls) => ipcRenderer.invoke("desktop:probe-instance-urls", urls),
  getProxySettings: () => ipcRenderer.sendSync("desktop:proxy-settings-sync"),
  setProxySettings: (value) => ipcRenderer.invoke("desktop:set-proxy-settings", value),
  probeProxyForSession: (baseUrl) => ipcRenderer.invoke("desktop:probe-proxy-for-session", baseUrl),
  getSessionToken: () => ipcRenderer.sendSync("desktop:session-token-sync"),
  copyText: (value) => ipcRenderer.invoke("desktop:copy-text", value),
  copyHtml: (html, plainText) => ipcRenderer.invoke("desktop:copy-html", { html, plainText }),
  copyImage: (bytes) => ipcRenderer.invoke("desktop:copy-image", normalizeIpcBytes(bytes)),
  setSessionToken: (value) => ipcRenderer.invoke("desktop:set-session-token", value),
  clearSessionToken: () => ipcRenderer.invoke("desktop:clear-session-token"),
  publicNetworkFetch: (requestId, input) => ipcRenderer.invoke("desktop:public-network-fetch", requestId, input),
  cancelPublicNetworkFetch: async (requestId) => { ipcRenderer.send("desktop:cancel-public-network-fetch", requestId); },
  openAiProviderStream: (requestId, input) => ipcRenderer.invoke("desktop:ai-direct-open", requestId, input),
  cancelAiProviderStream: (requestId) => { ipcRenderer.send("desktop:ai-direct-cancel", requestId); },
  onAiProviderStreamChunk: (callback) => {
    const listener = (_event, requestId, chunk) => callback(requestId, chunk);
    ipcRenderer.on("desktop:ai-direct-chunk", listener);
    return () => ipcRenderer.removeListener("desktop:ai-direct-chunk", listener);
  },
  clearLocalData: () => ipcRenderer.invoke("desktop:clear-local-data"),
  storageLocation: () => ipcRenderer.invoke("desktop:storage-location"),
  chooseStorageLocation: () => ipcRenderer.invoke("desktop:choose-storage-location"),
  setStorageLocation: (value) => ipcRenderer.invoke("desktop:set-storage-location", value),
  resetStorageLocation: () => ipcRenderer.invoke("desktop:reset-storage-location"),
  openStorageLocation: () => ipcRenderer.invoke("desktop:open-storage-location"),
  revealStorageLocation: () => ipcRenderer.invoke("desktop:reveal-storage-location"),
  markdownMirrorStatus: () => ipcRenderer.invoke("desktop:markdown-mirror-status"),
  setMarkdownMirrorEnabled: (enabled) => ipcRenderer.invoke("desktop:set-markdown-mirror-enabled", enabled),
  chooseMarkdownMirrorDirectory: () => ipcRenderer.invoke("desktop:choose-markdown-mirror-directory"),
  resetMarkdownMirrorDirectory: () => ipcRenderer.invoke("desktop:reset-markdown-mirror-directory"),
  syncMarkdownMirror: () => ipcRenderer.invoke("desktop:sync-markdown-mirror"),
  openMarkdownMirrorDirectory: () => ipcRenderer.invoke("desktop:open-markdown-mirror-directory"),
  memoMarkdownStatus: (memoId) => ipcRenderer.invoke("desktop:memo-markdown-status", memoId),
  revealMemoMarkdown: (memoId) => ipcRenderer.invoke("desktop:reveal-memo-markdown", memoId),
  recordRendererError: (details) => ipcRenderer.invoke("desktop:record-renderer-error", details),
  openRendererIssue: (details) => ipcRenderer.invoke("desktop:open-renderer-issue", details),
  rendererBootstrapReady: () => ipcRenderer.send("desktop:renderer-bootstrap-ready"),
  getClientBranding: () => ipcRenderer.invoke("desktop:get-client-branding"),
  setClientCustomBranding: (input) => ipcRenderer.invoke("desktop:set-client-custom-branding", input),
  syncServerBranding: (input) => ipcRenderer.invoke("desktop:sync-server-branding", input),
  updateStatus: () => ipcRenderer.invoke("desktop:update-status"),
  updatePreferences: () => ipcRenderer.invoke("desktop:update-preferences"),
  setUpdatePreferences: (value) => ipcRenderer.invoke("desktop:set-update-preferences", value),
  checkUpdate: () => ipcRenderer.invoke("desktop:check-update"),
  downloadUpdate: () => ipcRenderer.invoke("desktop:download-update"),
  pauseUpdateDownload: () => ipcRenderer.invoke("desktop:pause-update-download"),
  installUpdate: () => ipcRenderer.invoke("desktop:install-update"),
  relaunch: () => ipcRenderer.invoke("desktop:relaunch"),
  onUpdateStatus: (callback) => {
    const listener = (_event, status) => callback(status);
    ipcRenderer.on("desktop:update-status-changed", listener);
    return () => ipcRenderer.removeListener("desktop:update-status-changed", listener);
  },
  onOpenSyncDetails: (callback) => {
    const listener = () => callback();
    ipcRenderer.on("desktop:open-sync-details", listener);
    return () => ipcRenderer.removeListener("desktop:open-sync-details", listener);
  },
  onUpdateInstallPrepare: (callback) => {
    const requests = new Map();
    let active = true;
    const listener = async (_event, payload) => {
      if (typeof payload?.requestId !== "string" || requests.has(payload.requestId)) return;
      const request = {};
      requests.set(payload.requestId, request);
      try {
        const result = await callback();
        if (!active || requests.get(payload.requestId) !== request) return;
        request.canCommit = result?.canCommit;
        ipcRenderer.send("desktop:update-install-prepared", {
          requestId: payload.requestId,
          ok: result?.ok === true,
          reason: typeof result?.reason === "string" ? result.reason : null,
          pending: Number.isFinite(result?.pending) ? result.pending : 0,
          commitProtocol: payload.commitProtocol === 1 && typeof request.canCommit === "function" ? 1 : null,
        });
      } catch {
        if (!active || requests.get(payload.requestId) !== request) return;
        ipcRenderer.send("desktop:update-install-prepared", {
          requestId: payload.requestId,
          ok: false,
          reason: "sync-failed",
          pending: 0,
        });
      }
    };
    const commit = (_event, payload) => {
      const request = requests.get(payload?.requestId);
      if (!request) return;
      requests.delete(payload.requestId);
      let ok = false;
      try { ok = active && request.canCommit?.() === true; } catch { /* fail closed */ }
      // No Promise/await here: input and React lifecycle cannot run between the
      // live checkpoint above and the main process's one-shot native commit.
      ipcRenderer.sendSync("desktop:update-install-commit", { requestId: payload.requestId, ok });
    };
    const finished = (_event, payload) => { requests.delete(payload?.requestId); };
    ipcRenderer.on("desktop:update-install-prepare", listener);
    ipcRenderer.on("desktop:update-install-commit", commit);
    ipcRenderer.on("desktop:update-install-finished", finished);
    return () => {
      active = false;
      ipcRenderer.removeListener("desktop:update-install-prepare", listener);
      ipcRenderer.removeListener("desktop:update-install-commit", commit);
      ipcRenderer.removeListener("desktop:update-install-finished", finished);
      for (const requestId of requests.keys()) ipcRenderer.send("desktop:update-install-cancel", { requestId });
      requests.clear();
    };
  },
  sidecarRequest: (method, params = {}) => ipcRenderer.invoke("desktop:sidecar-request", method, params),
  beginStagedResource: (input) => ipcRenderer.invoke("desktop:stage-resource-begin", input),
  appendStagedResource: (id, bytes) => ipcRenderer.invoke("desktop:stage-resource-append", id, bytes),
  completeStagedResource: (id) => ipcRenderer.invoke("desktop:stage-resource-complete", id),
  abortStagedResource: (id) => ipcRenderer.invoke("desktop:stage-resource-abort", id),
  listStagedResources: () => ipcRenderer.invoke("desktop:list-staged-resources"),
  remapStagedResourceMemoIds: (mappings) => ipcRenderer.invoke("desktop:remap-staged-resource-memo-ids", mappings),
  readStagedResource: (id) => ipcRenderer.invoke("desktop:read-staged-resource", id),
  readStagedResourcePart: (id, start, length) => ipcRenderer.invoke("desktop:read-staged-resource-part", id, start, length),
  readResource: (id) => ipcRenderer.invoke("desktop:read-resource", id),
  removeStagedResource: (id) => ipcRenderer.invoke("desktop:remove-staged-resource", id),
  onCommand: (callback) => {
    const listener = (_event, command) => callback(command);
    ipcRenderer.on("desktop:command", listener);
    return () => ipcRenderer.removeListener("desktop:command", listener);
  },
  onHibernatePrepare: (callback) => {
    const listener = async () => {
      try {
        await callback();
      } finally {
        ipcRenderer.send("desktop:hibernate-prepared");
      }
    };
    ipcRenderer.on("desktop:hibernate-prepare", listener);
    return () => ipcRenderer.removeListener("desktop:hibernate-prepare", listener);
  },
  syncScheduledTasks: (tasks) => ipcRenderer.invoke("desktop:sync-scheduled-tasks", tasks),
  onScheduledTask: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on("desktop:scheduled-task", listener);
    return () => ipcRenderer.removeListener("desktop:scheduled-task", listener);
  },
  onImportMarkdown: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on("desktop:import-markdown", listener);
    if (!rendererReadySent) {
      rendererReadySent = true;
      ipcRenderer.send("desktop:renderer-ready");
    }
    return () => ipcRenderer.removeListener("desktop:import-markdown", listener);
  },
  onImportScreenshot: (callback) => {
    if (screenshotImportListener) {
      ipcRenderer.removeListener("desktop:import-screenshot", screenshotImportListener);
    }
    const listener = (_event, payload) => {
      callback({ ...payload, bytes: normalizeIpcBytes(payload?.bytes) });
    };
    screenshotImportListener = listener;
    ipcRenderer.removeAllListeners("desktop:import-screenshot");
    ipcRenderer.on("desktop:import-screenshot", listener);
    return () => {
      ipcRenderer.removeListener("desktop:import-screenshot", listener);
      if (screenshotImportListener === listener) screenshotImportListener = null;
    };
  },
}));
