import { app, BrowserWindow, Menu, Tray, nativeImage, ipcMain, session, net, protocol, shell, dialog, safeStorage, clipboard, ClipboardItem, powerMonitor, desktopCapturer, screen } from "electron";
import { createReadStream, existsSync } from "node:fs";
import { appendFile, chmod, copyFile, mkdir, open, readdir, readFile, rename, rm, stat, unlink, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { execFile, execFileSync, spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { release as operatingSystemRelease } from "node:os";
import { SidecarRpcClient } from "./rpc.mjs";
import { resourceRequestHeaders } from "./resource-request.mjs";
import { downloadContentDispositionFromRequest, isSafeResourceId, parseByteRangeHeader, resourceIdFromRequest } from "./resource-url.mjs";
import { isSupportedAssociatedFile } from "./file-association.mjs";
import { accountDataDirectory, accountScopeKey } from "./account-scope.mjs";
import { rotateDiagnosticLog } from "./diagnostic-log.mjs";
import {
  chooseFasterRoute,
  normalizeProxySettings,
  proxySessionConfig,
  startupProxySessionConfig,
  updaterProxySessionConfig,
} from "./network-proxy.mjs";
import { classifyUpdateError } from "./update-error.mjs";
import { restrictDirectory, restrictFile } from "./file-permissions.mjs";
import {
  STAGED_RESOURCE_PART_BYTES,
  normalizeStagedResourceMetadataInput,
  normalizeStagedResourcePart,
  remapStagedResourceMetadata,
} from "./staged-resource.mjs";
import {
  isMountedDiskImageVolume,
  isMountedInstallerPath,
  mountedInstallerCandidates,
} from "./installation-location.mjs";
import { userDataDirectoryFromArguments } from "./user-data-directory.mjs";
import {
  hasSidecarData,
  isPathInside,
  movePath,
  moveSidecarData,
  normalizeStorageDirectory,
  parseStorageLocationConfig,
  rollbackSidecarData,
  serializeStorageLocationConfig,
  sidecarStorageUsage,
  storageLocationConfigPath,
  storageRevealTarget,
  validateStorageTarget,
} from "./storage-location.mjs";
import {
  MARKDOWN_MIRROR_CONFIG_FILE,
  normalizeMirrorDirectory,
  parseMarkdownMirrorConfig,
  readMarkdownMirrorManifest,
  removeMarkdownMirrorFiles,
  serializeMarkdownMirrorConfig,
  syncMarkdownMirror,
} from "./markdown-mirror.mjs";
import {
  UPDATE_PREFERENCES_FILE,
  normalizeUpdatePreferences,
  parseUpdatePreferences,
  serializeUpdatePreferences,
  shouldAutoUpdateNow,
} from "./update-preferences.mjs";
import {
  CLIENT_BRANDING_FILE,
  DEFAULT_CLIENT_NAME,
  WINDOWS_APP_USER_MODEL_ID,
  buildWindowsTaskbarAppDetails,
  dataUrlToBuffer,
  materializeBrandingFiles,
  normalizeClientBranding,
  readClientBranding,
  resolveEffectiveBranding,
  syncLinuxDesktopEntry,
  syncWindowsShortcuts,
  writeClientBranding,
} from "./client-branding.mjs";
import { notifyWindowsShell } from "./windows-shell-refresh.mjs";
import {
  syncWindowsAumidBranding,
} from "./windows-aumid-branding.mjs";
import { isAllowedBlankWindowUrl, isAllowedPrintPreviewUrl, isInternalAppWindowUrl } from "./window-open-policy.mjs";
import { showWindow } from "./window-visibility.mjs";
import { trayIconPath } from "./tray-icon.mjs";
import { writeImageClipboard, writePlainTextClipboard, writeRichClipboard } from "./clipboard-write.mjs";
import { captureScreenToNote, createScreenshotCaptureGuard, screenshotImportIpcPayload, writeScreenshotTempPath } from "./screenshot-capture.mjs";
import { LocalDataResetError, scheduleMacLocalDataReset } from "./local-data-reset.mjs";
import { buildDesktopDiagnosticIssueUrl, normalizeDesktopDiagnostic } from "./desktop-diagnostics.mjs";
import { readDesktopDeviceModel } from "./desktop-device-model.mjs";
import { createRendererStartupGuard } from "./renderer-startup-guard.mjs";
import { waitForChildProcessSpawn } from "./child-process-start.mjs";
import { ScheduledTaskScheduler } from "./scheduled-task-scheduler.mjs";
import { desktopMenuCopy } from "./desktop-menu.mjs";
import {
  fetchTrustedWindowsUpdate,
  verifyDownloadedWindowsUpdate,
} from "./windows-update-trust.mjs";
import { desktopReleaseLinks } from "./update-release-links.mjs";
import { normalizeDesktopUpdateProgress } from "./update-progress.mjs";
import {
  UpdateDownloadPausedError,
  prunePartialUpdates,
  runResumableUpdateDownload,
} from "./update-resume.mjs";
import electronUpdater from "electron-updater";
import { createUpdateDownloadRouter } from "./update-download-routing.mjs";
import { TrustedGitHubReleaseProvider, installRoutedMacUpdateDownloads } from "./update-release-provider.mjs";
import { createPluginPublicNetworkRuntime } from "./plugin-public-network.mjs";
import { createAiDirectRuntime } from "./ai-direct.mjs";
import { shouldQuitAfterAllWindowsClosed } from "./window-lifecycle.mjs";
import {
  RENDERER_HIBERNATE_PREPARE_TIMEOUT_MS,
  createRendererHibernateController,
  workingSetBytesFromProcessMemoryInfo,
} from "./renderer-hibernate.mjs";
import {
  DESKTOP_APP_ENTRY_URL,
  DESKTOP_APP_ORIGIN,
  DESKTOP_APP_SCHEME,
  createDesktopAppProtocolHandler,
} from "./app-protocol.mjs";
import {
  RENDERER_STORAGE_MIGRATION_MARKER,
  migrateRendererStorageOrigin,
} from "./renderer-storage-migration.mjs";

const { autoUpdater } = electronUpdater;

const linuxUpdateTestMode = process.platform === "linux"
  && process.env.GITHUB_ACTIONS === "true"
  && process.env.EDGE_EVER_DESKTOP_UPDATE_TEST === "1";
const linuxUpdateTestFeedUrl = linuxUpdateTestMode
  ? process.env.EDGE_EVER_DESKTOP_UPDATE_TEST_FEED_URL || ""
  : "";
const requestedUserDataDirectory = linuxUpdateTestMode
  ? process.env.EDGE_EVER_DESKTOP_UPDATE_TEST_USER_DATA || userDataDirectoryFromArguments(process.argv)
  : userDataDirectoryFromArguments(process.argv);
if (requestedUserDataDirectory) app.setPath("userData", requestedUserDataDirectory);

const currentDirectory = fileURLToPath(new URL(".", import.meta.url));
const projectRoot = join(currentDirectory, "../../..");
/**
 * Force Dock to use our multi-resolution app icon. Bundle Info.plist is still
 * the primary source; this covers cases where Launch Services/Dock cache a
 * blank tile after overwrite installs.
 */
const applyMacDockIcon = () => {
  if (process.platform !== "darwin" || !app.dock) return;
  const currentBranding = getClientBrandingState();
  const effective = resolveEffectiveBranding(currentBranding);
  const customIcon = effective.effectiveIcon ? imageFromDataUrlSafe(effective.effectiveIcon) : null;
  if (customIcon && !customIcon.isEmpty()) {
    try {
      app.dock.setIcon(customIcon);
      return;
    } catch {
      // fallback
    }
  }
  const candidates = app.isPackaged
    ? [join(process.resourcesPath, "icon.icns"), join(process.resourcesPath, "icon.png")]
    : [
        join(projectRoot, "apps/desktop/assets/icon.icns"),
        join(projectRoot, "apps/desktop/assets/icon.png"),
        join(projectRoot, "apps/web/public/pwa-512x512.png"),
      ];
  for (const iconPath of candidates) {
    if (!existsSync(iconPath)) continue;
    const image = nativeImage.createFromPath(iconPath);
    if (!image.isEmpty()) {
      app.dock.setIcon(image);
      return;
    }
  }
};
const webUrl = process.env.EDGE_EVER_DESKTOP_WEB_URL || "http://127.0.0.1:5173";
// A packaged desktop app is self-hosted-client software: its instance URL must
// come from the user-facing first-run setup, never from the build environment.
// Environment URLs are intentionally limited to local development.
const apiBaseUrl = (!app.isPackaged && (process.env.EDGE_EVER_API_URL || process.env.EDGE_EVER_DESKTOP_WEB_URL)
  ? process.env.EDGE_EVER_API_URL || webUrl
  : "").replace(/\/$/, "");
let configuredApiBaseUrl = apiBaseUrl;
let primaryApiBaseUrl = apiBaseUrl;
const packagedSidecarName = process.platform === "win32" ? "edgeever-sidecar.exe" : "edgeever-sidecar";
const sidecarPath = process.env.EDGE_EVER_SIDECAR_PATH || (app.isPackaged
  ? join(process.resourcesPath, "sidecar", packagedSidecarName)
  : join(projectRoot, "crates/desktop-sidecar/target/debug", packagedSidecarName));

let mainWindow;
let sidecarProcess;
let sidecar;
let tray;
let isQuitting = false;
let updateState = "idle";
let updateDownloadProgress = null;
let updateCheckInFlight = null;
let updateDownloadInFlight = null;
let updateDownloadAbort = null;
let updateDownloadPauseRequested = false;
let updateDownloadPromptInFlight = null;
let updateCheckTimer = null;
let updateWindowTimer = null;
let updateInstallInProgress = false;
let updatePreferences = normalizeUpdatePreferences(null);
let updateDownloadRouting = null;
let lastUpdateCheckAt = 0;
let downloadedUpdateVersion = null;
let latestCheckedVersion = null;
let promptedUpdateVersion = null;
let trustedWindowsUpdate = null;
let clientBrandingState = null;
const getClientBrandingState = () => {
  if (!clientBrandingState) {
    clientBrandingState = readClientBranding(app.getPath("userData"));
  }
  return clientBrandingState;
};

const imageFromDataUrlSafe = (dataUrl) => {
  if (typeof dataUrl !== "string" || !dataUrl.startsWith("data:")) return null;
  try {
    const img = nativeImage.createFromDataURL(dataUrl);
    return !img.isEmpty() ? img : null;
  } catch {
    return null;
  }
};

const defaultAppIconImage = () => {
  const candidates = app.isPackaged
    ? [join(process.resourcesPath, "icon.png"), join(process.resourcesPath, "web", "pwa-512x512.png")]
    : [
        join(projectRoot, "apps/desktop/assets/icon.png"),
        join(projectRoot, "apps/web/public/pwa-512x512.png"),
      ];
  for (const p of candidates) {
    if (existsSync(p)) {
      const img = nativeImage.createFromPath(p);
      if (!img.isEmpty()) return img;
    }
  }
  return null;
};

const buildMultiResolutionIcon = (sourceImage) => {
  if (!sourceImage || sourceImage.isEmpty()) return null;
  try {
    const multi = nativeImage.createEmpty();
    const sizes = [16, 24, 32, 48, 64, 128, 256];
    for (const size of sizes) {
      const resized = sourceImage.resize({ width: size, height: size, quality: "high" });
      const buffer = resized.toPNG();
      multi.addRepresentation({
        width: size,
        height: size,
        scaleFactor: 1.0,
        buffer,
      });
      if (size >= 32) {
        multi.addRepresentation({
          width: Math.round(size / 2),
          height: Math.round(size / 2),
          scaleFactor: 2.0,
          buffer,
        });
      }
    }
    return !multi.isEmpty() ? multi : sourceImage;
  } catch {
    return sourceImage;
  }
};

const resolveAppIconImage = (dataUrl) => {
  const baseImage = (dataUrl ? imageFromDataUrlSafe(dataUrl) : null) || defaultAppIconImage();
  if (!baseImage || baseImage.isEmpty()) return null;
  return buildMultiResolutionIcon(baseImage);
};

const resolveTrayIconImage = (dataUrl, localTrayPath) => {
  if (localTrayPath && existsSync(localTrayPath)) {
    try {
      const img = nativeImage.createFromPath(localTrayPath);
      if (!img.isEmpty()) {
        const size = process.platform === "win32" ? 32 : 24;
        return img.resize({ width: size, height: size, quality: "high" });
      }
    } catch {
      // fallback
    }
  }
  if (!dataUrl) return null;
  const buffer = dataUrlToBuffer(dataUrl);
  const baseImage = (buffer ? nativeImage.createFromBuffer(buffer) : null) || imageFromDataUrlSafe(dataUrl);
  if (!baseImage || baseImage.isEmpty()) return null;
  try {
    const size = process.platform === "win32" ? 32 : 24;
    return baseImage.resize({ width: size, height: size, quality: "high" });
  } catch {
    return null;
  }
};

const updateLinuxDesktopBranding = (effectiveName, iconPath) => {
  if (process.platform !== "linux") return;
  try {
    const home = process.env.HOME || app.getPath("home");
    const applicationsDir = join(home, ".local", "share", "applications");
    const execPath = process.env.APPIMAGE || process.execPath;
    syncLinuxDesktopEntry({
      applicationsDir,
      execPath,
      name: effectiveName,
      iconPath: iconPath || (app.isPackaged
        ? join(process.resourcesPath, "icon.png")
        : join(projectRoot, "apps/desktop/assets/icon.png")),
    });
  } catch {
    // ignore
  }
};

const updateWindowsShortcutsBranding = (effectiveName, icoPath) => {
  if (process.platform !== "win32") return { updated: 0, failed: 0 };
  try {
    const appDataDir = app.getPath("appData");
    const desktopDir = app.getPath("desktop");
    const execPath = process.execPath;
    return syncWindowsShortcuts({
      appDataDir,
      desktopDir,
      commonProgramsDir: process.env.ProgramData
        ? join(process.env.ProgramData, "Microsoft", "Windows", "Start Menu", "Programs") : undefined,
      publicDesktopDir: process.env.PUBLIC ? join(process.env.PUBLIC, "Desktop") : undefined,
      execPath,
      name: effectiveName,
      icoPath,
      appUserModelId: WINDOWS_APP_USER_MODEL_ID,
      shellReader: (shortcutPath) => shell.readShortcutLink(shortcutPath),
      shellWriter: (shortcutPath, operation, options) => shell.writeShortcutLink(shortcutPath, operation, options),
    });
  } catch (error) {
    return { updated: 0, renamed: 0, failed: 1, changes: [], errors: [{ message: String(error?.message || error) }] };
  }
};

const regExeValue = () => join(process.env.SystemRoot || "C:\\Windows", "System32", "reg.exe");

// Registration supplements the shortcut metadata; it cannot override a stale
// pinned .lnk by itself. Both paths must be updated and the shell notified.
const registerWindowsAppIdentity = (effectiveName, icoPath) => {
  if (process.platform !== "win32") return { ok: false, applied: [] };
  return syncWindowsAumidBranding({
    aumid: WINDOWS_APP_USER_MODEL_ID,
    name: effectiveName,
    iconPath: icoPath && existsSync(icoPath) ? icoPath : null,
    runReg: (args) => {
      try {
        execFileSync(regExeValue(), args, { windowsHide: true, stdio: "pipe", timeout: 5000 });
        return { ok: true };
      } catch (error) {
        return { ok: false, stderr: String(error?.message || error).slice(0, 500) };
      }
    },
  });
};

const updateWindowsTaskbarBranding = (targetWindow, effectiveName, icoPath) => {
  if (process.platform !== "win32" || !targetWindow || targetWindow.isDestroyed()) return false;
  if (typeof targetWindow.setAppDetails !== "function") return false;
  try {
    const customIconPath = icoPath && existsSync(icoPath) ? icoPath : null;
    if (!app.isPackaged && !customIconPath) return false;
    targetWindow.setAppDetails(buildWindowsTaskbarAppDetails({
      appUserModelId: WINDOWS_APP_USER_MODEL_ID,
      iconPath: customIconPath,
      execPath: process.execPath,
      name: effectiveName,
      packaged: app.isPackaged,
    }));
    return true;
  } catch {
    return false;
  }
};

let lastWindowsShellBranding = null;
const syncWindowsShellBrandingNow = async (effective, icoPath) => {
  // Development Electron must never take over the installed app's shortcuts or registry identity.
  if (process.platform !== "win32" || !app.isPackaged) return;
  const identity = JSON.stringify([effective.effectiveName, icoPath]);
  const identityChanged = identity !== lastWindowsShellBranding;
  const shortcuts = updateWindowsShortcutsBranding(effective.effectiveName, icoPath);
  const registration = identityChanged
    ? registerWindowsAppIdentity(effective.effectiveName, icoPath) : { ok: true, skipped: true };
  const refresh = await notifyWindowsShell({
    changes: shortcuts.changes,
    associationsChanged: identityChanged || shortcuts.changes.length > 0,
  });
  if (registration.ok && shortcuts.failed === 0 && refresh.ok) lastWindowsShellBranding = identity;
  void writeDiagnostic("branding.windows-shell", {
    name: effective.effectiveName,
    nameSource: effective.nameSource,
    iconSource: effective.iconSource,
    shortcuts,
    registration,
    refresh,
  });
};

let windowsShellBrandingQueue = Promise.resolve();
const syncWindowsShellBranding = (effective, icoPath) => {
  // Server sync and personal settings can arrive together. Preserve shell
  // notification order and do not let an older refresh overwrite the cache.
  windowsShellBrandingQueue = windowsShellBrandingQueue
    .then(() => syncWindowsShellBrandingNow(effective, icoPath))
    .catch((error) => { void writeDiagnostic("branding.windows-shell-failed", { message: String(error?.message || error) }); });
  return windowsShellBrandingQueue;
};

const applyClientBrandingToSystem = async (branding) => {
  const effective = resolveEffectiveBranding(branding);
  try {
    app.setName(effective.effectiveName);
  } catch {
    // ignore
  }

  const { iconPath, icoPath, trayIconPath: localTrayPath } = materializeBrandingFiles(
    app.getPath("userData"),
    effective.effectiveIcon,
    { nativeImageProvider: (buf) => nativeImage.createFromBuffer(buf) },
  );
  updateLinuxDesktopBranding(effective.effectiveName, iconPath);

  if (mainWindow && !mainWindow.isDestroyed()) {
    try {
      mainWindow.setTitle(effective.effectiveName);
    } catch {
      // ignore
    }
  }

  if (process.platform === "win32" && icoPath && existsSync(icoPath)) {
    if (mainWindow && !mainWindow.isDestroyed()) {
      try {
        // A path string is not always reloaded once the shell cached the
        // previous icon; handing Electron a decoded image forces a fresh
        // HICON for the window frame and the taskbar button.
        const brandedIcon = nativeImage.createFromPath(icoPath);
        mainWindow.setIcon(brandedIcon.isEmpty() ? icoPath : brandedIcon);
      } catch {
        // ignore
      }
    }
  } else {
    const targetIcon = resolveAppIconImage(effective.effectiveIcon);

    if (targetIcon && !targetIcon.isEmpty()) {
      if (process.platform === "darwin" && app.dock) {
        try {
          app.dock.setIcon(targetIcon);
        } catch {
          // ignore
        }
      } else if (mainWindow && !mainWindow.isDestroyed()) {
        try {
          mainWindow.setIcon(targetIcon);
        } catch {
          // ignore
        }
      }
    }
  }

  updateWindowsTaskbarBranding(mainWindow, effective.effectiveName, icoPath);

  if (tray && !tray.isDestroyed()) {
    try {
      tray.setToolTip(effective.effectiveName);
      const customTray = resolveTrayIconImage(effective.effectiveIcon, localTrayPath);
      if (customTray && !customTray.isEmpty()) {
        tray.setImage(customTray);
      } else {
        const defaultPath = trayIconPath({
          isPackaged: app.isPackaged,
          platform: process.platform,
          projectRoot,
          resourcesPath: process.resourcesPath,
        });
        if (existsSync(defaultPath)) {
          const img = nativeImage.createFromPath(defaultPath);
          if (process.platform === "darwin") img.setTemplateImage(true);
          tray.setImage(img);
        }
      }
    } catch {
      // ignore
    }
  }
  await syncWindowsShellBranding(effective, icoPath);
};
let windowsDownloadedUpdateVerified = false;
// Set when a newer version was discovered but could not be handed to the
// updater (missing/invalid signed manifest). The status layer then offers the
// release download link instead of only reporting a failed check.
let updateDownloadBlocked = null;
let lastUpdateError = null;
let sidecarScopeKey = "anonymous";
let activeAccountId = null;
let shutdownCleanupStarted = false;
let sidecarRestartTimer = null;
let sidecarRestartAttempts = 0;
let sidecarRestartInFlight = false;
let localDataResetScheduled = false;
let rendererCrashDialogOpen = false;
let rendererStartupFailureDialogOpen = false;
let rendererStartupGuard = null;
let rendererUnresponsiveTimer = null;
const pluginPublicNetwork = createPluginPublicNetworkRuntime();
const aiDirect = createAiDirectRuntime();
let rendererUnresponsiveDialogOpen = false;
let recoveredAfterAbnormalExit = false;
let usePrivateAppProtocol = false;
let rendererOriginMigrationInProgress = false;
const pendingScheduledTaskRuns = [];
const sendScheduledTaskRun = (task, scheduledFor) => {
  const payload = { task, scheduledFor: scheduledFor.toISOString() };
  if (!mainWindow || mainWindow.isDestroyed() || !rendererReady) {
    pendingScheduledTaskRuns.push(payload);
    return;
  }
  mainWindow.webContents.send("desktop:scheduled-task", payload);
};
const scheduledTaskScheduler = new ScheduledTaskScheduler({
  onRun: async (task, scheduledFor) => sendScheduledTaskRun(task, scheduledFor),
  onError: (error, task) => void writeDiagnostic("scheduled-task.scheduler-error", {
    taskId: task?.id,
    message: error instanceof Error ? error.message : String(error),
  }),
});
const updateCheckIntervalMs = 60 * 60 * 1_000;
const updateCheckFocusThrottleMs = 15 * 60 * 1_000;
// A short tick catches the start of a configured update window even when it is
// narrower than the hourly background interval. The 15-minute throttle still
// limits how often a check actually runs.
const updateWindowTickMs = 5 * 60 * 1_000;
const proxyProbeTimeoutMs = 5_000;
const hasSingleInstanceLock = app.requestSingleInstanceLock();
const windowStatePath = () => join(app.getPath("userData"), "window-state.json");
const instanceUrlPath = () => join(app.getPath("userData"), "instance-url");
const primaryApiBaseUrlPath = () => join(app.getPath("userData"), "instance-primary-url");
const proxySettingsPath = () => join(app.getPath("userData"), "proxy-settings.json");
const sessionTokenPath = () => join(app.getPath("userData"), "session-token");
const crashMarkerPath = () => join(app.getPath("userData"), "last-session-active");
const installationMarkerPath = () => join(app.getPath("userData"), "installation-confirmed");
const logPath = () => join(app.getPath("userData"), "logs", "desktop.log");
let desktopSessionToken = "";
let proxySettings = null;
let storageDataRoot = "";
let storageMigrationInProgress = false;
const storageLocationPath = () => storageLocationConfigPath(app.getPath("userData"));
const loadStorageLocation = async () => {
  try {
    storageDataRoot = parseStorageLocationConfig(await readFile(storageLocationPath(), "utf8"));
  } catch {
    storageDataRoot = "";
  }
};
const currentStorageRoot = () => storageDataRoot || app.getPath("userData");
const sidecarDataDirectory = (accountId = null) => {
  const root = currentStorageRoot();
  return accountId
    ? accountDataDirectory(root, primaryApiBaseUrl, accountId)
    : root;
};
const legacyDataDirectory = () => app.getPath("userData");
const stagedResourceDirectory = () => join(sidecarDataDirectory(activeAccountId), "resource-outbox");
const resourceCacheDirectory = () => join(sidecarDataDirectory(activeAccountId), "resource-cache");

const updatePreferencesFilePath = () => join(app.getPath("userData"), UPDATE_PREFERENCES_FILE);

const loadUpdatePreferences = async () => {
  try {
    updatePreferences = parseUpdatePreferences(await readFile(updatePreferencesFilePath(), "utf8"));
  } catch {
    updatePreferences = normalizeUpdatePreferences(null);
  }
};

const persistUpdatePreferences = async () => {
  await writeFile(updatePreferencesFilePath(), serializeUpdatePreferences(updatePreferences), { mode: 0o600 });
  await restrictFile(updatePreferencesFilePath());
};

const desktopUpdatePreferencesPayload = () => ({
  ...updatePreferences,
  autoUpdateSupported: app.isPackaged && process.env.EDGE_EVER_DISABLE_AUTO_UPDATE !== "1",
});

const markdownMirrorConfigFilePath = () => join(app.getPath("userData"), MARKDOWN_MIRROR_CONFIG_FILE);
const MARKDOWN_MIRROR_SYNC_METHODS = new Set([
  "memo.create",
  "memo.update",
  "memo.delete",
  "memo.deleteBatch",
  "memo.restore",
  "memo.moveBatch",
  "memo.merge",
  "memo.emptyTrash",
  "memo.restoreRevision",
  "notebook.create",
  "notebook.update",
  "notebook.delete",
  "notebook.restore",
  "tag.rename",
  "tag.delete",
  "sync.apply",
  "sync.bootstrap.prepare",
]);
let markdownMirrorConfig = parseMarkdownMirrorConfig("");
let markdownMirrorTimer = null;
let markdownMirrorSyncInFlight = false;
let markdownMirrorSyncFollowUp = false;

const loadMarkdownMirrorConfig = async () => {
  try {
    markdownMirrorConfig = parseMarkdownMirrorConfig(await readFile(markdownMirrorConfigFilePath(), "utf8"));
  } catch {
    markdownMirrorConfig = parseMarkdownMirrorConfig("");
  }
};

const markdownMirrorDefaultDirectory = () => join(sidecarDataDirectory(activeAccountId), "markdown");
const markdownMirrorDirectory = () => markdownMirrorConfig.directory || markdownMirrorDefaultDirectory();

const persistMarkdownMirrorConfig = async () => {
  try {
    await writeFile(markdownMirrorConfigFilePath(), serializeMarkdownMirrorConfig(markdownMirrorConfig), { mode: 0o600 });
    await restrictFile(markdownMirrorConfigFilePath());
  } catch (error) {
    void writeDiagnostic("markdown-mirror.config-write-failed", {
      message: error instanceof Error ? error.message : String(error),
    });
  }
};

const markdownMirrorStatus = () => ({
  enabled: markdownMirrorConfig.enabled,
  directory: markdownMirrorDirectory(),
  defaultDirectory: markdownMirrorDefaultDirectory(),
  isCustom: Boolean(markdownMirrorConfig.directory),
  lastSyncedAt: markdownMirrorConfig.lastSyncedAt,
  fileCount: markdownMirrorConfig.fileCount,
  lastError: markdownMirrorConfig.lastError,
  syncing: markdownMirrorSyncInFlight,
});

// The per-note file-manager action is only meaningful when the Markdown mirror
// actually wrote this note, so resolve the manifest entry instead of opening the
// database directory.
const memoMarkdownFile = async (memoId) => {
  if (typeof memoId !== "string" || !memoId.trim() || memoId.length > 256) return null;
  const root = markdownMirrorDirectory();
  const manifest = await readMarkdownMirrorManifest(root);
  const relativePath = manifest.files[memoId]?.path;
  if (typeof relativePath !== "string" || !relativePath) return null;
  const target = join(root, ...relativePath.split("/"));
  if (!isPathInside(root, target) || !existsSync(target)) return null;
  return target;
};

const runMarkdownMirrorSync = async () => {
  if (!markdownMirrorConfig.enabled || storageMigrationInProgress) return null;
  if (markdownMirrorSyncInFlight) {
    markdownMirrorSyncFollowUp = true;
    return null;
  }
  const client = sidecar;
  if (!client) return null;
  markdownMirrorSyncInFlight = true;
  try {
    const stats = await syncMarkdownMirror({
      root: markdownMirrorDirectory(),
      request: (method, params) => client.request(method, params),
    });
    markdownMirrorConfig = {
      ...markdownMirrorConfig,
      lastSyncedAt: new Date().toISOString(),
      fileCount: stats.files,
      lastError: "",
    };
    await persistMarkdownMirrorConfig();
    void writeDiagnostic("markdown-mirror.synced", {
      files: stats.files,
      written: stats.written,
      removed: stats.removed,
    });
    return stats;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    markdownMirrorConfig = { ...markdownMirrorConfig, lastError: message };
    await persistMarkdownMirrorConfig();
    void writeDiagnostic("markdown-mirror.sync-failed", { message });
    return null;
  } finally {
    markdownMirrorSyncInFlight = false;
    if (markdownMirrorSyncFollowUp) {
      markdownMirrorSyncFollowUp = false;
      requestMarkdownMirrorSync(1_000);
    }
  }
};

const requestMarkdownMirrorSync = (delayMs = 2_000) => {
  if (!markdownMirrorConfig.enabled || isQuitting) return;
  if (markdownMirrorTimer) clearTimeout(markdownMirrorTimer);
  markdownMirrorTimer = setTimeout(() => {
    markdownMirrorTimer = null;
    void runMarkdownMirrorSync();
  }, delayMs);
};

// Switching folders writes the new copy first and only then removes the files
// recorded in the previous mirror manifest, so a failed move never loses notes.
const applyMarkdownMirrorDirectory = async (requestedDirectory) => {
  const previousDirectory = markdownMirrorDirectory();
  const target = requestedDirectory ? normalizeMirrorDirectory(requestedDirectory) : "";
  if (!target && requestedDirectory) {
    return { ok: false, errorCode: "invalid-directory", ...markdownMirrorStatus() };
  }
  if (target) {
    try {
      await mkdir(target, { recursive: true });
      const probePath = join(target, ".edgeever-write-probe");
      try {
        await writeFile(probePath, "", { flag: "wx", mode: 0o600 });
      } catch {
        return { ok: false, errorCode: "target-not-writable", ...markdownMirrorStatus() };
      }
      await rm(probePath, { force: true });
    } catch {
      return { ok: false, errorCode: "target-not-writable", ...markdownMirrorStatus() };
    }
  }

  markdownMirrorConfig = { ...markdownMirrorConfig, directory: target, lastError: "" };
  await persistMarkdownMirrorConfig();
  const stats = markdownMirrorConfig.enabled ? await runMarkdownMirrorSync() : null;
  const nextDirectory = markdownMirrorDirectory();
  const overlapping = isPathInside(previousDirectory, nextDirectory) || isPathInside(nextDirectory, previousDirectory);
  if (stats && previousDirectory && previousDirectory !== nextDirectory && !overlapping) {
    try {
      await removeMarkdownMirrorFiles(previousDirectory);
    } catch (error) {
      void writeDiagnostic("markdown-mirror.cleanup-failed", {
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }
  if (markdownMirrorConfig.enabled && !stats && markdownMirrorConfig.lastError) {
    return { ok: false, errorCode: "sync-failed", ...markdownMirrorStatus() };
  }
  return { ok: true, ...markdownMirrorStatus() };
};

const migrateLegacyAccountData = async (accountId) => {
  if (!accountId) return;
  const source = legacyDataDirectory();
  const destination = sidecarDataDirectory(accountId);
  if (existsSync(join(destination, "edgeever.sqlite")) || !existsSync(join(source, "edgeever.sqlite"))) return;
  await mkdir(destination, { recursive: true });
  await restrictDirectory(destination);
  for (const name of ["edgeever.sqlite", "edgeever.sqlite-wal", "edgeever.sqlite-shm", "backups", "resource-outbox", "resource-cache"]) {
    const sourcePath = join(source, name);
    if (existsSync(sourcePath)) await movePath(sourcePath, join(destination, name));
  }
  void writeDiagnostic("sidecar.legacy-data-migrated", { scope: accountScopeKey(primaryApiBaseUrl, accountId) });
};

protocol.registerSchemesAsPrivileged([{
  scheme: DESKTOP_APP_SCHEME,
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true, codeCache: true },
}, {
  scheme: "edgeever-resource",
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
}, {
  scheme: "edgeever-staged",
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
}]);

const writeDiagnostic = async (event, details = {}) => {
  try {
    const path = logPath();
    await mkdir(join(app.getPath("userData"), "logs"), { recursive: true });
    await restrictDirectory(join(app.getPath("userData"), "logs"));
    await rotateDiagnosticLog(path);
    await appendFile(path, `${JSON.stringify({ at: new Date().toISOString(), event, ...details })}\n`);
    await restrictFile(path);
  } catch {
    // Diagnostics must never prevent the desktop app from starting or quitting.
  }
};

let cachedDesktopDeviceModel;

const desktopDeviceModel = () => {
  if (cachedDesktopDeviceModel === undefined) {
    cachedDesktopDeviceModel = readDesktopDeviceModel() || "unknown";
  }
  return cachedDesktopDeviceModel;
};

const desktopRuntimeSystemInfo = () => ({
  appVersion: app.getVersion(),
  autoUpdateSupported: true,
  platform: process.platform,
  architecture: process.arch,
  deviceModel: desktopDeviceModel(),
  osVersion: process.getSystemVersion?.() || "unknown",
  osRelease: operatingSystemRelease(),
  electron: process.versions.electron || "unknown",
  chrome: process.versions.chrome || "unknown",
  dataDir: sidecarDataDirectory(activeAccountId),
});

const desktopDiagnosticSystemInfo = async () => {
  let gpu = "unknown";
  let gpuFeatures = "unknown";
  try {
    const gpuInfo = await app.getGPUInfo("basic");
    gpu = (gpuInfo.gpuDevice || []).map((device) => [
      device.active === true ? "active" : "inactive",
      device.deviceString,
      device.vendorId,
      device.deviceId,
      device.driverVendor,
      device.driverVersion,
    ].filter((value) => value !== undefined && value !== "").join(":"))
      .join(", ") || "unknown";
  } catch {
    // GPU diagnostics are useful but must never block issue reporting.
  }
  try {
    gpuFeatures = Object.entries(app.getGPUFeatureStatus()).map(([name, status]) => `${name}=${status}`).join(", ");
  } catch {
    // Some renderer failures can also make GPU feature inspection unavailable.
  }
  return {
    ...desktopRuntimeSystemInfo(),
    gpu,
    gpuFeatures,
  };
};

const openDesktopDiagnosticIssue = async (details) => {
  const diagnostic = normalizeDesktopDiagnostic(details);
  await writeDiagnostic("renderer.issue-opened", diagnostic);
  await shell.openExternal(buildDesktopDiagnosticIssueUrl({
    diagnostic,
    systemInfo: await desktopDiagnosticSystemInfo(),
  }));
};

const handleRendererProcessGone = async (details) => {
  if (isQuitting || details.reason === "clean-exit" || rendererCrashDialogOpen) return;
  rendererCrashDialogOpen = true;
  const isChinese = app.getLocale().toLowerCase().startsWith("zh");
  try {
    const result = await dialog.showMessageBox(mainWindow, {
      type: "error",
      title: isChinese ? "EdgeEver 页面意外停止" : "EdgeEver page stopped unexpectedly",
      message: isChinese ? "问题已记录，可以重新加载页面继续使用。" : "The problem was recorded. You can reload the page to continue.",
      detail: isChinese
        ? "如需反馈，可先检查 EdgeEver 自动生成并脱敏的公开 GitHub Issue，再决定是否提交。"
        : "To report it, review the redacted public GitHub Issue generated by EdgeEver before submitting.",
      buttons: isChinese ? ["报告到 GitHub", "重新加载", "关闭"] : ["Report to GitHub", "Reload", "Close"],
      defaultId: 1,
      cancelId: 2,
    });
    if (result.response === 0) await openDesktopDiagnosticIssue({ kind: "renderer-process-gone", ...details });
    if (result.response === 0 || result.response === 1) mainWindow?.webContents.reload();
  } finally {
    rendererCrashDialogOpen = false;
  }
};

const showRendererStartupFailure = async (details) => {
  if (isQuitting || rendererStartupFailureDialogOpen || !mainWindow || mainWindow.isDestroyed()) return;
  rendererStartupFailureDialogOpen = true;
  const isChinese = app.getLocale().toLowerCase().startsWith("zh");
  const reason = String(details?.message || details?.errorDescription || details?.kind || "unknown").slice(0, 1000);
  await writeDiagnostic("renderer.startup-failed", { ...details, reason });
  try {
    const result = await dialog.showMessageBox(mainWindow, {
      type: "error",
      title: isChinese ? "EdgeEver 启动失败" : "EdgeEver failed to start",
      message: isChinese ? "页面没有成功启动。错误已经写入诊断日志。" : "The page did not start successfully. The error was written to the diagnostic log.",
      detail: `${reason}\n\n${logPath()}`,
      buttons: isChinese ? ["打开日志位置", "重新加载", "关闭"] : ["Show log", "Reload", "Close"],
      defaultId: 1,
      cancelId: 2,
    });
    if (result.response === 0) shell.showItemInFolder(logPath());
    if (result.response === 1 && mainWindow && !mainWindow.isDestroyed()) {
      armRendererStartupGuard();
      mainWindow.webContents.reload();
    }
  } finally {
    rendererStartupFailureDialogOpen = false;
  }
};

const armRendererStartupGuard = () => {
  rendererStartupGuard?.complete();
  rendererStartupGuard = createRendererStartupGuard({
    onFailure: (details) => { void showRendererStartupFailure(details); },
  });
  rendererStartupGuard.arm();
};

const clearRendererUnresponsiveTimer = () => {
  if (!rendererUnresponsiveTimer) return;
  clearTimeout(rendererUnresponsiveTimer);
  rendererUnresponsiveTimer = null;
};

const showRendererUnresponsive = async () => {
  rendererUnresponsiveTimer = null;
  if (isQuitting || rendererUnresponsiveDialogOpen || !mainWindow || mainWindow.isDestroyed()) return;
  rendererUnresponsiveDialogOpen = true;
  const isChinese = app.getLocale().toLowerCase().startsWith("zh");
  try {
    const result = await dialog.showMessageBox(mainWindow, {
      type: "warning",
      title: isChinese ? "EdgeEver 页面无响应" : "EdgeEver page is not responding",
      message: isChinese ? "页面持续无响应。你可以重新加载或先查看诊断信息。" : "The page remains unresponsive. You can reload it or review diagnostics first.",
      buttons: isChinese ? ["报告到 GitHub", "重新加载", "继续等待"] : ["Report to GitHub", "Reload", "Keep waiting"],
      defaultId: 1,
      cancelId: 2,
    });
    if (result.response === 0) await openDesktopDiagnosticIssue({ kind: "renderer-unresponsive" });
    if ((result.response === 0 || result.response === 1) && mainWindow && !mainWindow.isDestroyed()) {
      armRendererStartupGuard();
      mainWindow.webContents.reload();
    }
  } finally {
    rendererUnresponsiveDialogOpen = false;
  }
};

const showMainStartupFailure = async (error) => {
  const message = String(error?.message || error).slice(0, 2000);
  await writeDiagnostic("main.startup-failed", { message, stack: error?.stack });
  const isChinese = app.getLocale().toLowerCase().startsWith("zh");
  const options = {
    type: "error",
    title: isChinese ? "EdgeEver 无法启动" : "EdgeEver could not start",
    message: isChinese ? "桌面应用启动失败。错误已经写入诊断日志。" : "The desktop application failed to start. The error was written to the diagnostic log.",
    detail: `${message}\n\n${logPath()}`,
    buttons: isChinese ? ["打开日志位置", "关闭"] : ["Show log", "Close"],
    defaultId: 0,
    cancelId: 1,
  };
  const result = mainWindow && !mainWindow.isDestroyed()
    ? await dialog.showMessageBox(mainWindow, options)
    : await dialog.showMessageBox(options);
  if (result.response === 0) shell.showItemInFolder(logPath());
  app.quit();
};

const execFileAsync = (command, argumentsList) => new Promise((resolve, reject) => {
  execFile(command, argumentsList, { encoding: "utf8" }, (error, stdout, stderr) => {
    if (error) {
      error.stderr = stderr;
      reject(error);
      return;
    }
    resolve({ stdout, stderr });
  });
});

const ejectMountedMacInstallers = async () => {
  if (!app.isPackaged || process.platform !== "darwin" || isMountedInstallerPath(app.getAppPath())) return;

  let volumeNames;
  let diskImageInfo;
  try {
    const entries = await readdir("/Volumes", { withFileTypes: true });
    volumeNames = entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
    ({ stdout: diskImageInfo } = await execFileAsync("/usr/bin/hdiutil", ["info"]));
  } catch (error) {
    void writeDiagnostic("installation.volume-scan-failed", { message: error.message });
    return;
  }

  for (const candidate of mountedInstallerCandidates(volumeNames)) {
    if (!isMountedDiskImageVolume(diskImageInfo, candidate.volumePath)) continue;
    const infoPlist = join(candidate.appPath, "Contents", "Info.plist");
    if (!existsSync(infoPlist)) continue;
    try {
      const { stdout } = await execFileAsync("/usr/bin/plutil", [
        "-extract",
        "CFBundleIdentifier",
        "raw",
        "-o",
        "-",
        infoPlist,
      ]);
      if (stdout.trim() !== "org.edgeever.desktop") continue;
      let ejectError;
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        try {
          await execFileAsync("/usr/sbin/diskutil", ["eject", candidate.volumePath]);
          ejectError = null;
          break;
        } catch (error) {
          ejectError = error;
          if (attempt < 3) await new Promise((resolve) => setTimeout(resolve, 500));
        }
      }
      if (ejectError) throw ejectError;
      void writeDiagnostic("installation.volume-ejected", { volumePath: candidate.volumePath });
    } catch (error) {
      void writeDiagnostic("installation.volume-eject-failed", {
        volumePath: candidate.volumePath,
        message: error.message,
      });
    }
  }
};

process.on("uncaughtException", (error) => { void writeDiagnostic("main.uncaught-exception", { message: error.message, stack: error.stack }); });
process.on("unhandledRejection", (reason) => { void writeDiagnostic("main.unhandled-rejection", { message: reason instanceof Error ? reason.message : String(reason) }); });

const readWindowState = async () => {
  try {
    const state = JSON.parse(await readFile(windowStatePath(), "utf8"));
    return { width: Number(state.width) || 1440, height: Number(state.height) || 960, x: Number.isFinite(state.x) ? state.x : undefined, y: Number.isFinite(state.y) ? state.y : undefined, isMaximized: Boolean(state.isMaximized) };
  } catch {
    return { width: 1440, height: 960, x: undefined, y: undefined, isMaximized: false };
  }
};

const saveWindowState = async () => {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const bounds = mainWindow.getBounds();
  await writeFile(windowStatePath(), JSON.stringify({ ...bounds, isMaximized: mainWindow.isMaximized() }));
};

const loadConfiguredApiBaseUrl = async () => {
  try {
    const stored = (await readFile(instanceUrlPath(), "utf8")).trim().replace(/\/$/, "");
    if (stored.startsWith("http://") || stored.startsWith("https://")) configuredApiBaseUrl = stored;
  } catch {
    // A first-run desktop app has no configured instance yet.
  }
};

const loadPrimaryApiBaseUrl = async () => {
  try {
    const stored = (await readFile(primaryApiBaseUrlPath(), "utf8")).trim().replace(/\/$/, "");
    if (stored.startsWith("http://") || stored.startsWith("https://")) {
      primaryApiBaseUrl = stored;
      return;
    }
  } catch {
    // Installations upgraded from the single-address era reuse instance-url.
  }
  primaryApiBaseUrl = configuredApiBaseUrl;
};

const loadDesktopSessionToken = async () => {
  try {
    const encrypted = await readFile(sessionTokenPath());
    desktopSessionToken = safeStorage.decryptString(encrypted);
  } catch {
    // Existing installations have no main-process credential until the
    // renderer migrates the legacy localStorage token after upgrading.
    desktopSessionToken = "";
  }
};

const loadProxySettings = async () => {
  try {
    proxySettings = normalizeProxySettings(JSON.parse(await readFile(proxySettingsPath(), "utf8")));
  } catch {
    proxySettings = null;
  }
};

const saveDesktopSessionToken = async (value) => {
  const normalized = typeof value === "string" ? value.trim() : "";
  if (normalized.length > 4096) throw new Error("Desktop session token is too long");
  desktopSessionToken = normalized;
  const encrypted = safeStorage.encryptString(normalized);
  const temporaryPath = `${sessionTokenPath()}.tmp`;
  await writeFile(temporaryPath, encrypted, { mode: 0o600 });
  await restrictFile(temporaryPath);
  await rename(temporaryPath, sessionTokenPath());
  await restrictFile(sessionTokenPath());
};

const pendingDesktopCommands = [];

const sendDesktopCommand = (command) => {
  if (!mainWindow || mainWindow.isDestroyed() || !rendererReady) {
    pendingDesktopCommands.push(command);
    return;
  }
  mainWindow.webContents.send("desktop:command", command);
};

const importMarkdownFile = async (filePath) => {
  if (!isSupportedAssociatedFile(filePath)) return;
  try {
    const content = await readFile(filePath, "utf8");
    if (Buffer.byteLength(content, "utf8") > 8 * 1024 * 1024) {
      void writeDiagnostic("file-import-rejected", { filePath, reason: "file-too-large" });
      return;
    }
    const payload = { name: basename(filePath), content };
    if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isLoading() || !rendererReady) {
      pendingMarkdownImport = payload;
      return;
    }
    mainWindow.webContents.send("desktop:import-markdown", payload);
  } catch (error) {
    void writeDiagnostic("file-import-failed", { filePath, message: error.message });
  }
};

let pendingMarkdownImport = null;
let pendingScreenshotImport = null;
const screenshotCaptureGuard = createScreenshotCaptureGuard();
const sentScreenshotCaptureIds = new Set();
let rendererReady = false;

const getRendererHibernateBackgroundState = () => {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return { focused: false, visible: false, quitting: isQuitting, loading: false };
  }
  return {
    focused: mainWindow.isFocused(),
    visible: mainWindow.isVisible() && !mainWindow.isMinimized(),
    quitting: isQuitting,
    loading: mainWindow.webContents.isLoading(),
  };
};

const getRendererWorkingSetBytes = async () => {
  if (!mainWindow || mainWindow.isDestroyed()) return 0;
  try {
    return workingSetBytesFromProcessMemoryInfo(await mainWindow.webContents.getProcessMemoryInfo());
  } catch {
    return 0;
  }
};

const prepareRendererForHibernate = () => new Promise((resolve) => {
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isLoading()) {
    resolve("unavailable");
    return;
  }
  const timeout = setTimeout(() => {
    ipcMain.removeListener("desktop:hibernate-prepared", onPrepared);
    resolve("timeout");
  }, RENDERER_HIBERNATE_PREPARE_TIMEOUT_MS);
  const onPrepared = (event) => {
    if (event.sender !== mainWindow?.webContents) return;
    clearTimeout(timeout);
    ipcMain.removeListener("desktop:hibernate-prepared", onPrepared);
    resolve("ready");
  };
  ipcMain.on("desktop:hibernate-prepared", onPrepared);
  mainWindow.webContents.send("desktop:hibernate-prepare");
});

const reloadHibernatedRenderer = () => {
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.isFocused() || isQuitting) return;
  rendererReady = false;
  armRendererStartupGuard();
  mainWindow.webContents.reload();
};

const rendererHibernate = createRendererHibernateController({
  getBackgroundState: getRendererHibernateBackgroundState,
  getMemoryBytes: getRendererWorkingSetBytes,
  prepareRenderer: prepareRendererForHibernate,
  reloadRenderer: reloadHibernatedRenderer,
  onDiagnostic: (event, details) => { void writeDiagnostic(event, details); },
});

const syncRendererHibernate = () => {
  if (isQuitting || !mainWindow || mainWindow.isDestroyed() || mainWindow.isFocused()) {
    rendererHibernate.cancel();
    return;
  }
  rendererHibernate.noteBackground();
};

const flushPendingMarkdownImport = () => {
  if (!pendingMarkdownImport || !rendererReady || !mainWindow || mainWindow.isDestroyed()) return;
  const payload = pendingMarkdownImport;
  pendingMarkdownImport = null;
  mainWindow.webContents.send("desktop:import-markdown", payload);
};

const sendScreenshotImport = (payload) => {
  const ipcPayload = screenshotImportIpcPayload(payload);
  if (!ipcPayload.bytes.byteLength) return;
  if (ipcPayload.captureId && sentScreenshotCaptureIds.has(ipcPayload.captureId)) return;
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isLoading() || !rendererReady) {
    pendingScreenshotImport = ipcPayload;
    return;
  }
  pendingScreenshotImport = null;
  if (ipcPayload.captureId) sentScreenshotCaptureIds.add(ipcPayload.captureId);
  mainWindow.webContents.send("desktop:import-screenshot", ipcPayload);
};

const flushPendingScreenshotImport = () => {
  if (!pendingScreenshotImport || !rendererReady || !mainWindow || mainWindow.isDestroyed()) return;
  const payload = pendingScreenshotImport;
  pendingScreenshotImport = null;
  if (!payload.bytes?.byteLength) return;
  if (payload.captureId && sentScreenshotCaptureIds.has(payload.captureId)) return;
  if (payload.captureId) sentScreenshotCaptureIds.add(payload.captureId);
  mainWindow.webContents.send("desktop:import-screenshot", payload);
};

const captureScreenshotToNote = async () => {
  if (!screenshotCaptureGuard.tryBegin()) return;
  const copy = desktopMenuCopy(app.getLocale());
  const wasVisible = Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible());
  const revealWindow = () => {
    if (process.platform === "darwin") app.show();
    showWindow(mainWindow);
  };
  try {
    if (process.platform === "darwin") app.hide();
    else if (wasVisible) mainWindow.hide();
    await new Promise((resolve) => setTimeout(resolve, 250));
    const captured = await captureScreenToNote({
      platform: process.platform,
      locale: app.getLocale(),
      outputPath: process.platform === "darwin" ? writeScreenshotTempPath(app.getPath("temp")) : undefined,
      desktopCapturer,
      screen,
    });
    if (!captured) {
      if (wasVisible) revealWindow();
      return;
    }
    revealWindow();
    sendScreenshotImport(captured);
  } catch (error) {
    if (wasVisible) revealWindow();
    void writeDiagnostic("screenshot.failed", {
      message: error instanceof Error ? error.message : String(error),
    });
    await dialog.showMessageBox({
      type: "warning",
      message: copy.screenshotFailed,
    });
  } finally {
    screenshotCaptureGuard.end();
  }
};

const flushPendingDesktopCommands = () => {
  if (!rendererReady || !mainWindow || mainWindow.isDestroyed()) return;
  while (pendingDesktopCommands.length > 0) {
    mainWindow.webContents.send("desktop:command", pendingDesktopCommands.shift());
  }
};

const flushPendingScheduledTaskRuns = () => {
  if (!rendererReady || !mainWindow || mainWindow.isDestroyed()) return;
  while (pendingScheduledTaskRuns.length > 0) {
    mainWindow.webContents.send("desktop:scheduled-task", pendingScheduledTaskRuns.shift());
  }
};

const handleOpenTarget = (commandLine) => {
  const target = commandLine.find((value) => value.startsWith("edgeever://"));
  if (target) {
    try {
      const url = new URL(target);
      const memoMatch = url.pathname.match(/^\/memo\/([^/]+)$/);
      if (memoMatch) sendDesktopCommand(`open-memo:${decodeURIComponent(memoMatch[1])}`);
    } catch {
      // Ignore malformed protocol invocations.
    }
  }
  const associatedFile = commandLine.find((value) => !value.startsWith("-") && isSupportedAssociatedFile(value));
  if (associatedFile) void importMarkdownFile(associatedFile);
};

const buildApplicationMenu = () => {
  const copy = desktopMenuCopy(app.getLocale());
  const template = [
    ...(process.platform === "darwin" ? [{ label: app.name, submenu: [{ label: copy.about, role: "about" }, { type: "separator" }, { label: copy.hide, role: "hide" }, { label: copy.quit, role: "quit" }] }] : []),
    {
      label: copy.file,
      submenu: [
        { label: copy.newMemo, accelerator: "CmdOrCtrl+N", click: () => sendDesktopCommand("new-memo") },
        { label: copy.newNotebook, accelerator: "CmdOrCtrl+Shift+N", click: () => sendDesktopCommand("new-notebook") },
        { type: "separator" },
        { label: copy.relaunch, accelerator: "CmdOrCtrl+Shift+R", click: () => void relaunchDesktopApp() },
        { label: copy.close, role: "close" },
      ],
    },
    {
      label: copy.edit,
      submenu: [
        { label: copy.undo, role: "undo" }, { label: copy.redo, role: "redo" }, { type: "separator" },
        { label: copy.cut, role: "cut" }, { label: copy.copy, role: "copy" }, { label: copy.paste, role: "paste" }, { label: copy.selectAll, role: "selectAll" },
      ],
    },
    {
      label: copy.view,
      submenu: [
        { label: copy.focusSearch, accelerator: "CmdOrCtrl+Shift+F", click: () => sendDesktopCommand("focus-search") },
        { label: copy.toggleFocusMode, click: () => sendDesktopCommand("toggle-focus-mode") },
        { type: "separator" },
        { label: copy.toggleFullScreen, role: "togglefullscreen" }, { label: copy.resetZoom, role: "resetZoom" }, { label: copy.zoomIn, role: "zoomIn" }, { label: copy.zoomOut, role: "zoomOut" },
      ],
    },
    {
      label: copy.window,
      submenu: [{ label: copy.minimize, role: "minimize" }, { label: copy.zoom, role: "zoom" }, ...(process.platform === "darwin" ? [{ label: copy.front, role: "front" }] : [])],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
};

const createTray = () => {
  const copy = desktopMenuCopy(app.getLocale());
  const currentBranding = getClientBrandingState();
  const effective = resolveEffectiveBranding(currentBranding);
  const { trayIconPath: localTrayPath } = materializeBrandingFiles(
    app.getPath("userData"),
    effective.effectiveIcon,
    { nativeImageProvider: (buf) => nativeImage.createFromBuffer(buf) },
  );

  let icon = resolveTrayIconImage(effective.effectiveIcon, localTrayPath);
  if (!icon || icon.isEmpty()) {
    const iconPath = trayIconPath({
      isPackaged: app.isPackaged,
      platform: process.platform,
      projectRoot,
      resourcesPath: process.resourcesPath,
    });
    icon = existsSync(iconPath) ? nativeImage.createFromPath(iconPath) : nativeImage.createEmpty();
    if (process.platform === "darwin") icon.setTemplateImage(true);
  }

  tray = new Tray(icon);
  tray.setToolTip(effective.effectiveName);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: copy.show, click: () => showWindow(mainWindow) },
    { label: copy.screenshotToNote, click: () => void captureScreenshotToNote() },
    { label: copy.relaunch, click: () => void relaunchDesktopApp() },
    ...(updateState === "downloaded" ? [{ label: copy.restartToUpdate, click: () => installDownloadedUpdate() }] : []),
    { type: "separator" },
    { label: copy.quit, click: () => { isQuitting = true; app.quit(); } },
  ]));
  tray.on("double-click", () => showWindow(mainWindow));
};

const handleResourceProtocolRequest = async (request) => {
  const resourceId = resourceIdFromRequest(request.url);
  if (!resourceId) return new Response("Invalid resource", { status: 400 });
  const downloadDisposition = downloadContentDispositionFromRequest(request.url);

  const directory = resourceCacheDirectory();
  const bytesPath = join(directory, `${resourceId}.bin`);
  const metadataPath = join(directory, `${resourceId}.json`);

  const fileResponse = async (path, contentType, rangeHeader) => {
    const { size } = await stat(path);
    const range = parseByteRangeHeader(rangeHeader, size);
    const headers = new Headers({
      "Accept-Ranges": "bytes",
      "Cache-Control": "no-store",
      "Content-Type": contentType || "application/octet-stream",
    });
    if (downloadDisposition) headers.set("Content-Disposition", downloadDisposition);
    if (range.kind === "invalid") {
      headers.set("Content-Range", `bytes */${size}`);
      return new Response(null, { status: 416, headers });
    }
    const selected = range.kind === "range" ? range : { offset: 0, length: size };
    headers.set("Content-Length", String(selected.length));
    if (range.kind === "range") {
      headers.set("Content-Range", `bytes ${selected.offset}-${selected.offset + selected.length - 1}/${size}`);
    }
    const stream = createReadStream(path, {
      start: selected.offset,
      end: selected.offset + selected.length - 1,
    });
    return new Response(Readable.toWeb(stream), {
      status: range.kind === "range" ? 206 : 200,
      headers,
    });
  };

  try {
    let metadata = {};
    try { metadata = JSON.parse(await readFile(metadataPath, "utf8")); } catch {}
    return await fileResponse(bytesPath, metadata.contentType, request.headers.get("range"));
  } catch {
    // Fall through to the instance while online, then persist the response.
  }

  if (!configuredApiBaseUrl) return new Response("Resource is not cached", { status: 504 });
  const sourceUrl = `${configuredApiBaseUrl}/api/v1/resources/${encodeURIComponent(resourceId)}/blob`;
  try {
    const cookies = await session.defaultSession.cookies.get({ url: sourceUrl });
    const headers = resourceRequestHeaders({ cookies, sessionToken: desktopSessionToken });
    const rangeHeader = request.headers.get("range");
    if (rangeHeader) headers.set("range", rangeHeader);
    const response = await net.fetch(sourceUrl, { headers });
    if (!response.ok) return new Response("Resource request failed", { status: response.status });
    if (response.status === 206) {
      const responseHeaders = new Headers({
        "Accept-Ranges": response.headers.get("accept-ranges") || "bytes",
        "Cache-Control": "no-store",
        "Content-Type": response.headers.get("content-type") || "application/octet-stream",
      });
      for (const name of ["content-length", "content-range", "etag", "last-modified"]) {
        const value = response.headers.get(name);
        if (value) responseHeaders.set(name, value);
      }
      if (downloadDisposition) responseHeaders.set("Content-Disposition", downloadDisposition);
      return new Response(response.body, { status: 206, headers: responseHeaders });
    }
    if (!response.body) return new Response("Resource response body is empty", { status: 502 });
    await mkdir(directory, { recursive: true });
    await restrictDirectory(directory);
    const temporaryPath = `${bytesPath}.download-${crypto.randomUUID()}`;
    const output = await open(temporaryPath, "w", 0o600);
    const reader = response.body.getReader();
    let finished = false;
    const cleanup = async () => {
      if (!finished) {
        finished = true;
        await output.close().catch(() => {});
        await rm(temporaryPath, { force: true }).catch(() => {});
      }
    };
    const streamedBody = new ReadableStream({
      async pull(controller) {
        try {
          const next = await reader.read();
          if (next.done) {
            await output.close();
            await rename(temporaryPath, bytesPath);
            await writeFile(metadataPath, JSON.stringify({ contentType: response.headers.get("content-type") || "application/octet-stream" }), { mode: 0o600 });
            await restrictFile(bytesPath);
            await restrictFile(metadataPath);
            finished = true;
            controller.close();
            return;
          }
          await output.write(next.value);
          controller.enqueue(next.value);
        } catch (error) {
          await cleanup();
          controller.error(error);
        }
      },
      async cancel(reason) {
        await reader.cancel(reason).catch(() => {});
        await cleanup();
      },
    });
    const responseHeaders = new Headers(response.headers);
    responseHeaders.set("Cache-Control", "no-store");
    if (downloadDisposition) responseHeaders.set("Content-Disposition", downloadDisposition);
    return new Response(streamedBody, { status: 200, headers: responseHeaders });
  } catch (error) {
    void writeDiagnostic("resource.cache-failed", { resourceId, message: error.message });
    return new Response("Resource unavailable", { status: 504 });
  }
};

const registerResourceProtocol = () => {
  protocol.handle("edgeever-resource", handleResourceProtocolRequest);

  protocol.handle("edgeever-staged", async (request) => {
    const stagedId = resourceIdFromRequest(request.url);
    if (!stagedId) return new Response("Invalid staged resource", { status: 400 });

    const directory = stagedResourceDirectory();
    try {
      const metadata = JSON.parse(await readFile(join(directory, `${stagedId}.json`), "utf8"));
      const path = join(directory, `${stagedId}.bin`);
      const { size } = await stat(path);
      const stream = createReadStream(path);
      const headers = new Headers({
        "Content-Type": metadata.type || "application/octet-stream",
        "Content-Length": String(size),
        "Cache-Control": "no-store",
      });
      const downloadDisposition = downloadContentDispositionFromRequest(request.url);
      if (downloadDisposition) headers.set("Content-Disposition", downloadDisposition);
      return new Response(Readable.toWeb(stream), {
        headers,
      });
    } catch (error) {
      void writeDiagnostic("resource.staged-read-failed", { stagedId, message: error.message });
      return new Response("Staged resource unavailable", { status: 404 });
    }
  });
};

const registerDesktopAppProtocol = () => {
  protocol.handle(DESKTOP_APP_SCHEME, createDesktopAppProtocolHandler({
    webRoot: join(process.resourcesPath, "web"),
  }));
};

const preparePackagedRendererOrigin = async () => {
  if (!app.isPackaged || process.env.EDGE_EVER_DESKTOP_WEB_URL) return;
  if (process.env.EDGE_EVER_FORCE_FILE_RENDERER === "1") {
    void writeDiagnostic("renderer.app-protocol-disabled");
    return;
  }

  const bridgePath = join(process.resourcesPath, "web/desktop-storage-bridge.html");
  rendererOriginMigrationInProgress = true;
  try {
    const result = await migrateRendererStorageOrigin({
      createWindow: () => new BrowserWindow({
        show: false,
        webPreferences: {
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        },
      }),
      legacyBridgeUrl: pathToFileURL(bridgePath).href,
      targetBridgeUrl: `${DESKTOP_APP_ORIGIN}/desktop-storage-bridge.html`,
      markerPath: join(app.getPath("userData"), RENDERER_STORAGE_MIGRATION_MARKER),
    });
    usePrivateAppProtocol = true;
    void writeDiagnostic("renderer.origin-ready", { state: result.state, counts: result.counts });
  } catch (error) {
    usePrivateAppProtocol = false;
    void writeDiagnostic("renderer.origin-migration-failed", {
      message: String(error?.message || error).slice(0, 2000),
    });
  } finally {
    rendererOriginMigrationInProgress = false;
  }
};

const refreshTrayMenu = () => {
  if (!tray) return;
  tray.destroy();
  createTray();
};

const desktopUpdateStatus = () => {
  const resolvedLatestVersion = latestCheckedVersion
    || (updateState === "downloaded" ? downloadedUpdateVersion : null)
    || (lastUpdateCheckAt > 0 && !lastUpdateError ? app.getVersion() : null);
  // Publish concrete release URLs so a failed check or download still leaves
  // the user with a working way to get the build, instead of only an error.
  const links = desktopReleaseLinks({
    platform: process.platform,
    arch: process.arch,
    version: resolvedLatestVersion,
  });
  return {
    state: updateState,
    // Paused downloads keep their byte count so the next resume is visible.
    downloadProgress: updateState === "downloading" || updateState === "paused" ? updateDownloadProgress : null,
    version: downloadedUpdateVersion,
    latestVersion: resolvedLatestVersion,
    currentVersion: app.getVersion(),
    error: lastUpdateError,
    downloadUrl: links.downloadUrl,
    releasePageUrl: links.releasePageUrl,
    assetName: links.assetName,
    // macOS installs through Squirrel.Mac's own promise, which cannot continue
    // from a cache file, so the pause control is hidden there.
    pauseSupported: process.platform !== "darwin",
    // "verification" means a newer build exists but cannot be installed by the
    // updater itself, so the UI must offer the release download.
    downloadBlocked: updateDownloadBlocked,
  };
};

const publishDesktopUpdateStatus = () => {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send("desktop:update-status-changed", desktopUpdateStatus());
};

const UPDATE_INSTALL_PREPARE_TIMEOUT_MS = 60_000;
const updateInstallCommitRequests = new Map();

// Always answer even an expired/replayed sync request. The renderer remains
// blocked from processing input until this handler has made the native commit.
ipcMain.on("desktop:update-install-commit", (event, payload) => {
  const request = updateInstallCommitRequests.get(payload?.requestId);
  // Assign only once, after commit: Electron's returnValue setter immediately
  // unblocks sendSync, even if this listener still has synchronous work to do.
  event.returnValue = request && event.sender === request.sender
    ? request.commit(payload)
    : { ok: false, reason: "sync-pending", pending: 0 };
});

/**
 * Preparation is revocable, not permission to quit later. After every async
 * main-process step, ask the renderer for a fresh synchronous checkpoint. Its
 * sendSync keeps input/lifecycle events out until commitNative runs, with no
 * further await between the checkpoint and the destructive native call.
 */
const prepareRendererForUpdateInstall = (commitNative, beforeCommit = async () => {}) => {
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) {
    return Promise.resolve({ ok: false, reason: "renderer-unavailable", pending: 0 });
  }
  const contents = mainWindow.webContents;
  return new Promise((resolve) => {
    const requestId = randomUUID();
    let settled = false;
    let prepared = false;
    let awaitingCommit = false;
    const blocked = { ok: false, reason: "sync-pending", pending: 0 };
    const finish = (result) => {
      if (settled) return result;
      settled = true;
      clearTimeout(timeout);
      updateInstallCommitRequests.delete(requestId);
      ipcMain.removeListener("desktop:update-install-prepared", listener);
      ipcMain.removeListener("desktop:update-install-cancel", cancel);
      contents.removeListener("destroyed", unavailable);
      contents.removeListener("render-process-gone", unavailable);
      contents.removeListener("did-start-navigation", unavailable);
      if (!contents.isDestroyed()) {
        try { contents.send("desktop:update-install-finished", { requestId }); } catch { /* renderer exited */ }
      }
      resolve(result);
      return result;
    };
    const unavailable = () => finish({ ok: false, reason: "renderer-unavailable", pending: 0 });
    const cancel = (event, payload) => {
      if (event.sender === contents && payload?.requestId === requestId) finish(blocked);
    };
    const listener = async (event, payload) => {
      if (event.sender !== contents || payload?.requestId !== requestId || prepared || settled) return;
      prepared = true;
      if (payload.ok !== true || payload.pending !== 0 || payload.commitProtocol !== 1) {
        finish({ ok: false,
          reason: typeof payload.reason === "string" ? payload.reason : "renderer-unavailable",
          pending: Number.isFinite(payload.pending) && payload.pending > 0 ? payload.pending : 0 });
        return;
      }
      try {
        await beforeCommit();
        if (settled) return;
        if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents !== contents || contents.isDestroyed()) {
          unavailable();
          return;
        }
        awaitingCommit = true;
        contents.send("desktop:update-install-commit", { requestId });
      } catch {
        finish({ ok: false, reason: "sync-failed", pending: 0 });
      }
    };
    const timeout = setTimeout(() => {
      finish({ ok: false, reason: "sync-timeout", pending: 0 });
    }, UPDATE_INSTALL_PREPARE_TIMEOUT_MS);
    updateInstallCommitRequests.set(requestId, { sender: contents, commit: (payload) => {
      if (settled || !awaitingCommit || payload.ok !== true) return finish(blocked);
      if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents !== contents || contents.isDestroyed()) return finish(blocked);
      // Consume before invoking native code; replay/reentrancy must not commit twice.
      awaitingCommit = false;
      updateInstallCommitRequests.delete(requestId);
      try {
        return finish(commitNative() === true ? { ok: true, reason: null, pending: 0 } : blocked);
      } catch {
        return finish({ ok: false, reason: "sync-failed", pending: 0 });
      }
    } });
    ipcMain.on("desktop:update-install-prepared", listener);
    ipcMain.on("desktop:update-install-cancel", cancel);
    contents.on("destroyed", unavailable);
    contents.on("render-process-gone", unavailable);
    contents.on("did-start-navigation", unavailable);
    try { contents.send("desktop:update-install-prepare", { requestId, commitProtocol: 1 }); }
    catch { unavailable(); }
  });
};

const showUpdateSyncBlockedDialog = async (preparation) => {
  showWindow(mainWindow);
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const isChinese = app.getLocale().toLowerCase().startsWith("zh");
  const pending = Number.isFinite(preparation?.pending) ? preparation.pending : 0;
  const detail = pending > 0
    ? (isChinese
        ? `仍有 ${pending} 项本地更改未同步到服务器。请检查网络或同步冲突后重试。`
        : `${pending} local change${pending === 1 ? "" : "s"} could not be synced to the server. Check the connection or sync conflicts and try again.`)
    : (isChinese
        ? "本地笔记尚未确认同步到服务器，已取消本次重启。请检查网络后重试。"
        : "Local notes could not be confirmed as synced, so the restart was cancelled. Check the connection and try again.");
  const result = await dialog.showMessageBox(mainWindow, {
    type: "warning",
    title: isChinese ? "更新前同步未完成" : "Sync incomplete before update",
    message: isChinese ? "已取消重启，以免丢失笔记" : "Restart cancelled to protect your notes",
    detail,
    buttons: isChinese ? ["知道了", "打开同步详情"] : ["OK", "Open sync details"],
    defaultId: 1,
    cancelId: 0,
    noLink: true,
  });
  if (result.response === 1 && mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("desktop:open-sync-details");
  }
};

const installDownloadedUpdate = async () => {
  if (
    updateState !== "downloaded" ||
    (process.platform === "win32" && !windowsDownloadedUpdateVerified)
  ) return { started: false, reason: "not-ready" };
  if (updateInstallInProgress) return { started: false, reason: "in-progress" };
  updateInstallInProgress = true;
  const commitInstall = () => {
    if (updateState !== "downloaded" || (process.platform === "win32" && !windowsDownloadedUpdateVerified)) return false;
    isQuitting = true;
    try {
      // Keep Windows updates silent and reuse the registered installation directory.
      autoUpdater.quitAndInstall(process.platform === "win32", true);
      return true;
    } catch (error) {
      isQuitting = false;
      throw error;
    }
  };
  try {
    // The Linux AppImage verification harness has no signed-in workspace to
    // sync; production installs always pass through the renderer gate.
    let preparation;
    if (linuxUpdateTestMode) {
      await writeDiagnostic("update.install-sync-ready");
      preparation = { ok: commitInstall(), pending: 0, reason: null };
    } else {
      preparation = await prepareRendererForUpdateInstall(commitInstall, () => writeDiagnostic("update.install-sync-ready"));
    }
    if (!preparation.ok || preparation.pending > 0) {
      await writeDiagnostic("update.install-sync-blocked", {
        reason: preparation.reason,
        pending: preparation.pending,
      });
      await showUpdateSyncBlockedDialog(preparation).catch(() => undefined);
      return {
        started: false,
        reason: preparation.reason ?? "sync-blocked",
        pending: preparation.pending,
      };
    }
    return { started: true };
  } finally {
    updateInstallInProgress = false;
  }
};

const relaunchDesktopApp = async () => {
  let preparation;
  try {
    preparation = await prepareRendererForUpdateInstall(() => {
      isQuitting = true;
      try {
        app.relaunch();
        app.exit(0);
        return true;
      } catch (error) {
        isQuitting = false;
        throw error;
      }
    });
  } catch {
    preparation = { ok: false, reason: "sync-failed", pending: 0 };
  }
  if (!preparation.ok || preparation.pending > 0) {
    await writeDiagnostic("app.relaunch-sync-blocked", preparation);
    await showUpdateSyncBlockedDialog(preparation).catch(() => undefined);
    return { started: false, reason: preparation.reason ?? "sync-blocked", pending: preparation.pending };
  }
  return { started: true };
};

const trackDesktopUpdateDownload = (downloadPromise, reason) => {
  updateDownloadInFlight = Promise.resolve(downloadPromise)
    .catch(async (error) => {
      // A pause is not a failure: keep the version, the partial file and the
      // progress so the user can switch proxy and continue.
      if (updateDownloadPauseRequested || error instanceof UpdateDownloadPausedError) {
        updateState = "paused";
        refreshTrayMenu();
        publishDesktopUpdateStatus();
        await writeDiagnostic("update.download-paused", { reason });
        return;
      }
      updateState = "idle";
      downloadedUpdateVersion = null;
      windowsDownloadedUpdateVerified = false;
      lastUpdateError = classifyUpdateError(error);
      refreshTrayMenu();
      publishDesktopUpdateStatus();
      await writeDiagnostic("update.download-failed", {
        reason,
        kind: lastUpdateError.kind,
        message: lastUpdateError.message,
      });
    })
    .finally(() => {
      updateDownloadInFlight = null;
      updateDownloadAbort = null;
      updateDownloadPauseRequested = false;
    });
  return updateDownloadInFlight;
};

const updatePartialDirectory = () => join(app.getPath("userData"), "update-downloads");

/** Mirrors electron-updater's own asset pick for the current platform. */
const resolveDesktopUpdateAsset = () => {
  const updateInfoAndProvider = autoUpdater.updateInfoAndProvider;
  const info = updateInfoAndProvider?.info;
  const resolveFiles = updateInfoAndProvider?.provider?.resolveFiles;
  if (!info || typeof resolveFiles !== "function") return null;
  const extension = process.platform === "win32" ? "exe" : "AppImage";
  const candidates = resolveFiles.call(updateInfoAndProvider.provider, info)
    .filter((file) => file?.url?.pathname?.toLowerCase().endsWith(`.${extension.toLowerCase()}`));
  if (candidates.length === 0) return null;
  const preferred = candidates.find((file) =>
    [file.url?.pathname, file.info?.url].some((value) => value?.includes(process.arch)));
  return {
    fileInfo: preferred ?? candidates[0],
    updateInfo: info,
    provider: updateInfoAndProvider.provider,
  };
};

const deliveredDownloadFileName = (fileInfo, extension) => {
  const decodedPath = decodeURIComponent(fileInfo.url.pathname);
  return decodedPath.toLowerCase().endsWith(`.${extension.toLowerCase()}`)
    ? basename(decodedPath)
    : basename(fileInfo.info?.url ?? decodedPath);
};

/**
 * Move the verified part file into electron-updater's pending cache and let it
 * finish the normal bookkeeping (cache manifest, `update-downloaded`) without
 * touching the network again.
 */
const deliverDownloadedUpdate = async ({ completedPath, fileName, fileInfo, updateInfo, extension }) => {
  const helper = await autoUpdater.getOrCreateDownloadHelper();
  const pendingDirectory = helper.cacheDirForPendingUpdate;
  await mkdir(pendingDirectory, { recursive: true });
  const targetPath = join(pendingDirectory, fileName);
  await unlink(targetPath).catch(() => undefined);
  try {
    await rename(completedPath, targetPath);
  } catch (error) {
    if (error?.code !== "EXDEV") throw error;
    await copyFile(completedPath, targetPath);
    await unlink(completedPath).catch(() => undefined);
  }
  await helper.setDownloadedFile(
    targetPath,
    null,
    updateInfo,
    fileInfo,
    deliveredDownloadFileName(fileInfo, extension),
    true,
  );
  // electron-updater applies this in its own download task, which is skipped
  // when the verified file is already cached; the AppImage must be executable
  // before doInstall spawns it.
  if (process.platform !== "win32") await chmod(targetPath, 0o755);
  await autoUpdater.downloadUpdate();
};

const downloadTrustedDesktopUpdate = (reason, { resume = false } = {}) => {
  if (updateDownloadInFlight) return updateDownloadInFlight;
  if (process.platform === "win32" && !trustedWindowsUpdate) {
    return Promise.reject(new Error("Windows update metadata has not passed the signature gate"));
  }
  const asset = resolveDesktopUpdateAsset();
  // macOS goes through Squirrel.Mac's own installer promise, which cannot be
  // fed from a resumed cache file; keep electron-updater's download there.
  if (process.platform === "darwin" || !asset || !asset.fileInfo.info?.sha512) {
    updateState = "downloading";
    updateDownloadProgress = normalizeDesktopUpdateProgress(null);
    lastUpdateError = null;
    if (process.platform === "darwin") {
      updateDownloadPauseRequested = false;
      updateDownloadAbort = new AbortController();
    }
    refreshTrayMenu();
    publishDesktopUpdateStatus();
    return trackDesktopUpdateDownload(Promise.resolve().then(async () => {
      await applyUpdaterProxy();
      return autoUpdater.downloadUpdate();
    }), reason);
  }

  const extension = process.platform === "win32" ? "exe" : "AppImage";
  const fileName = deliveredDownloadFileName(asset.fileInfo, extension);
  updateState = "downloading";
  if (!resume) updateDownloadProgress = normalizeDesktopUpdateProgress(null);
  lastUpdateError = null;
  updateDownloadPauseRequested = false;
  refreshTrayMenu();
  publishDesktopUpdateStatus();
  const controller = new AbortController();
  updateDownloadAbort = controller;
  // Same headers electron-updater would send (cached feed token, user agent).
  const requestHeaders = (() => {
    try {
      return autoUpdater.computeRequestHeaders(asset.provider) ?? {};
    } catch {
      return {};
    }
  })();
  const download = (async () => {
    // The proxy may have been changed while the download was paused.
    await applyUpdaterProxy();
    const result = await runResumableUpdateDownload({
      url: asset.fileInfo.url.href,
      version: asset.updateInfo.version,
      fileName,
      sha512: asset.fileInfo.info.sha512,
      expectedSize: Number.isFinite(asset.fileInfo.info.size) ? asset.fileInfo.info.size : null,
      directory: updatePartialDirectory(),
      headers: requestHeaders,
      fetchImpl: (url, init) => autoUpdater.netSession.fetch(url, init),
      routing: linuxUpdateTestMode ? undefined : getUpdaterDownloadRouting(),
      signal: controller.signal,
      onProgress: (progress) => {
        if (updateState !== "downloading") return;
        updateDownloadProgress = normalizeDesktopUpdateProgress(progress);
        publishDesktopUpdateStatus();
        void writeDiagnostic("update.download-progress", updateDownloadProgress);
      },
      deliver: (delivery) => deliverDownloadedUpdate({
        ...delivery,
        fileInfo: asset.fileInfo,
        updateInfo: asset.updateInfo,
        extension,
      }),
    });
    await writeDiagnostic("update.download-complete", {
      version: asset.updateInfo.version,
      transferred: result.transferred,
    });
  })();
  return trackDesktopUpdateDownload(download, reason);
};

const pauseDesktopUpdateDownload = () => {
  if (updateState !== "downloading" || !updateDownloadAbort || !updateDownloadInFlight) {
    return { paused: false };
  }
  updateDownloadPauseRequested = true;
  // Publish "paused" immediately; the in-flight promise settles right after the
  // socket closes and must not be reported as a failure.
  updateState = "paused";
  refreshTrayMenu();
  publishDesktopUpdateStatus();
  updateDownloadAbort.abort();
  void writeDiagnostic("update.pause-requested");
  return { paused: true };
};

const requestDesktopUpdateDownload = (reason) => {
  if (updateDownloadPromptInFlight) return updateDownloadPromptInFlight;
  updateDownloadPromptInFlight = Promise.resolve().then(async () => {
    if (updateCheckInFlight) await updateCheckInFlight;
    const window = mainWindow;
    const version = downloadedUpdateVersion;
    if (isQuitting || !window || window.isDestroyed()) return { started: false, reason: "unavailable" };
    // A paused download already has its version confirmed and its bytes on
    // disk, so continuing never asks again.
    if (updateState === "paused" && !updateDownloadInFlight && version) {
      if (updateDownloadBlocked) return { started: false, reason: "not-ready" };
      if (process.platform === "win32" && trustedWindowsUpdate?.version !== version) {
        return { started: false, reason: "verification" };
      }
      void downloadTrustedDesktopUpdate(reason, { resume: true }).catch(() => undefined);
      return { started: true, resumed: true };
    }
    if (updateDownloadInFlight || updateState !== "available" || !version || updateDownloadBlocked) {
      return { started: false, reason: "not-ready" };
    }
    if (process.platform === "win32" && trustedWindowsUpdate?.version !== version) {
      return { started: false, reason: "verification" };
    }
    const isChinese = app.getLocale().toLowerCase().startsWith("zh");
    const result = await dialog.showMessageBox(window, {
      type: "info",
      title: isChinese ? "发现 EdgeEver 新版本" : "EdgeEver update available",
      message: isChinese ? `是否下载 EdgeEver v${version}？` : `Download EdgeEver v${version}?`,
      detail: isChinese
        ? `当前版本：v${app.getVersion()}\n新版本：v${version}\n确认后才会下载安装包，下载完成后可选择重启安装。`
        : `Current version: v${app.getVersion()}\nNew version: v${version}\nThe download starts only after confirmation. You can choose when to restart and install.`,
      buttons: [isChinese ? "下载更新" : "Download update", isChinese ? "稍后" : "Later"],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    });
    if (result.response !== 0) return { started: false, reason: "cancelled" };
    if (isQuitting || window.isDestroyed() || window !== mainWindow
      || updateState !== "available" || downloadedUpdateVersion !== version || updateDownloadBlocked
      || (process.platform === "win32" && trustedWindowsUpdate?.version !== version)) {
      return { started: false, reason: "not-ready" };
    }
    void downloadTrustedDesktopUpdate(reason).catch(() => undefined);
    return { started: true };
  }).finally(() => { updateDownloadPromptInFlight = null; });
  return updateDownloadPromptInFlight;
};

const promptForDownloadedUpdate = async (version) => {
  const promptKey = version || "unknown";
  if (isQuitting || promptedUpdateVersion === promptKey) return;
  promptedUpdateVersion = promptKey;
  showWindow(mainWindow);
  const isChinese = app.getLocale().toLowerCase().startsWith("zh");
  const result = await dialog.showMessageBox(mainWindow, {
    type: "info",
    title: isChinese ? "EdgeEver 更新已就绪" : "EdgeEver update ready",
    message: isChinese
      ? `EdgeEver v${version || "最新版"} 已下载完成。`
      : `EdgeEver v${version || "latest"} has been downloaded.`,
    detail: isChinese
      ? "现在重启即可完成安装，重启前会先同步本地笔记。也可以选择稍后，稍后在个人中心的“客户端更新”中重启。"
      : "Restart now to finish installing it; local notes are synced first. You can also choose Later and restart from Client update in your profile settings.",
    buttons: [isChinese ? "重启以更新" : "Restart to Update", isChinese ? "稍后" : "Later"],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  });
  if (result.response === 0) {
    void writeDiagnostic("update.install-confirmed", { version });
    installDownloadedUpdate();
  } else {
    void writeDiagnostic("update.install-deferred", { version });
  }
};

/**
 * electron-updater fetches through its own session partition
 * ("electron-updater"), so session.defaultSession.setProxy never reached the
 * update checks. Push the proxy decision into that session before every check
 * so a configured HTTP/SOCKS5 proxy also covers GitHub.
 */
const applyUpdaterProxy = async () => {
  if (!app.isPackaged || process.env.EDGE_EVER_DISABLE_AUTO_UPDATE === "1") return;
  try {
    await autoUpdater.netSession.setProxy(updaterProxySessionConfig(proxySettings));
  } catch (error) {
    void writeDiagnostic("update.proxy-apply-failed", {
      message: classifyUpdateError(error).message,
    });
  }
};

const AUTOMATIC_UPDATE_REASONS = new Set(["startup", "interval", "resume", "activate", "window", "preferences", "proxy"]);

/**
 * Route auxiliary update traffic (signed manifest, release metadata) through the
 * same session the updater uses. net.fetch follows the default session, whose
 * "auto" mode stays direct until a probe runs, so it silently bypassed a
 * configured proxy and failed exactly where the updater succeeded.
 */
const updaterFetch = (url, init) => autoUpdater.netSession.fetch(url, init);

const getUpdaterDownloadRouting = () => {
  updateDownloadRouting ??= createUpdateDownloadRouter({
    fetchImpl: updaterFetch,
    getPreferences: () => updatePreferences,
    getProxySettings: () => proxySettings,
  });
  return updateDownloadRouting;
};

// These two small Windows files have their own pinned Ed25519 signature gate.
// Bounded transfer routing does not confer trust; fetchTrustedWindowsUpdate
// still verifies the exact bytes and binds them to the authenticated YAML.
const fetchRoutedUpdateMetadata = async (url, init = {}) => new Response(
  await getUpdaterDownloadRouting().readAsset(url, { headers: init.headers, signal: init.signal, maxBytes: 64 * 1024 }),
  { status: 200 },
);

const checkForDesktopUpdate = (reason, { force = false, throwOnError = false } = {}) => {
  if (!app.isPackaged || process.env.EDGE_EVER_DISABLE_AUTO_UPDATE === "1" || updateState === "downloaded") {
    return Promise.resolve(null);
  }
  // Manual checks remain available outside the automatic-check time window.
  if (AUTOMATIC_UPDATE_REASONS.has(reason) && !shouldAutoUpdateNow(updatePreferences)) {
    return Promise.resolve(null);
  }
  if (updateCheckInFlight) {
    return throwOnError ? updateCheckInFlight : updateCheckInFlight.catch(() => null);
  }
  if (updateDownloadInFlight || updateDownloadPromptInFlight) return Promise.resolve(null);
  // A paused download owns the discovered version and its partial bytes; a
  // background check must not reset that state.
  if (updateState === "paused") return Promise.resolve(null);
  const now = Date.now();
  if (!force && now - lastUpdateCheckAt < updateCheckFocusThrottleMs) return Promise.resolve(null);
  lastUpdateCheckAt = now;
  lastUpdateError = null;
  updateDownloadBlocked = null;
  void writeDiagnostic("update.check-started", { reason });
  updateCheckInFlight = applyUpdaterProxy()
    .then(() => autoUpdater.checkForUpdates())
    .then(async (result) => {
      const checkedVersion = result?.updateInfo?.version;
      if (checkedVersion) {
        latestCheckedVersion = checkedVersion;
      } else if (!result?.isUpdateAvailable) {
        latestCheckedVersion = app.getVersion();
      }
      if (process.platform === "win32" && result?.isUpdateAvailable) {
        // The signed manifest lives on the same GitHub host as the feed. It used
        // to be fetched through net.fetch, which follows the default session and
        // therefore ignored the configured proxy in "auto" mode, so a working
        // update check failed at the verification step. Fetch it through the
        // updater's own session, and treat a verification failure as "manual
        // download required" instead of discarding the discovered version.
        try {
          trustedWindowsUpdate = await fetchTrustedWindowsUpdate({
            version: result.updateInfo.version,
            updateInfo: result.updateInfo,
            fetchImpl: fetchRoutedUpdateMetadata,
          });
          windowsDownloadedUpdateVerified = false;
          updateDownloadBlocked = null;
          void writeDiagnostic("update.windows-manifest-verified", {
            version: trustedWindowsUpdate.version,
            keyId: trustedWindowsUpdate.keyId,
          });
        } catch (error) {
          trustedWindowsUpdate = null;
          windowsDownloadedUpdateVerified = false;
          // Keep the discovered version available through its manual release link.
          updateState = "idle";
          updateDownloadBlocked = "verification";
          lastUpdateError = classifyUpdateError(error);
          refreshTrayMenu();
          publishDesktopUpdateStatus();
          await writeDiagnostic("update.windows-manifest-rejected", {
            reason,
            kind: lastUpdateError.kind,
            message: lastUpdateError.message,
            version: result.updateInfo.version,
          });
        }
      }
      if (linuxUpdateTestMode && result?.isUpdateAvailable) {
        void downloadTrustedDesktopUpdate("linux-update-test").catch(() => undefined);
      }
      return result;
    })
    .catch(async (error) => {
      updateState = "idle";
      downloadedUpdateVersion = null;
      trustedWindowsUpdate = null;
      windowsDownloadedUpdateVerified = false;
      lastUpdateError = classifyUpdateError(error);
      refreshTrayMenu();
      publishDesktopUpdateStatus();
      await writeDiagnostic("update.check-failed", {
        reason,
        kind: lastUpdateError.kind,
        message: lastUpdateError.message,
      });
      throw error;
    })
    .finally(() => { updateCheckInFlight = null; });
  return throwOnError ? updateCheckInFlight : updateCheckInFlight.catch(() => null);
};

const configureAutoUpdater = () => {
  if (!app.isPackaged || process.env.EDGE_EVER_DISABLE_AUTO_UPDATE === "1") return;
  if (linuxUpdateTestMode) {
    if (!/^http:\/\/127\.0\.0\.1:\d+\/$/.test(linuxUpdateTestFeedUrl)) {
      throw new Error("Linux update verification requires a loopback HTTP feed");
    }
    autoUpdater.setFeedURL({ provider: "generic", url: linuxUpdateTestFeedUrl });
    autoUpdater.disableDifferentialDownload = true;
    void writeDiagnostic("update.test-started", {
      version: app.getVersion(),
      appImage: process.env.APPIMAGE || null,
    });
  } else {
    autoUpdater.setFeedURL({
      provider: "custom",
      updateProvider: TrustedGitHubReleaseProvider,
      routing: getUpdaterDownloadRouting(),
    });
    if (process.platform === "darwin") {
      installRoutedMacUpdateDownloads({
        updater: autoUpdater, routing: getUpdaterDownloadRouting(), directory: updatePartialDirectory(),
        getSignal: () => updateDownloadAbort?.signal,
      });
    }
  }
  autoUpdater.autoDownload = false;
  // Installing on quit would bypass the renderer sync gate, so every install
  // goes through the explicit restart flow instead.
  autoUpdater.autoInstallOnAppQuit = false;
  autoUpdater.autoRunAppAfterInstall = true;
  autoUpdater.on("update-available", (info) => {
    updateState = "available";
    downloadedUpdateVersion = info?.version || null;
    latestCheckedVersion = info?.version || latestCheckedVersion;
    lastUpdateError = null;
    if (process.platform === "win32") {
      trustedWindowsUpdate = null;
      windowsDownloadedUpdateVerified = false;
    }
    // Drop half-downloaded files from older versions.
    if (info?.version) {
      void prunePartialUpdates(updatePartialDirectory(), info.version).catch(() => undefined);
    }
    refreshTrayMenu();
    publishDesktopUpdateStatus();
    void writeDiagnostic("update.available", { version: info?.version });
  });
  autoUpdater.on("update-not-available", (info) => {
    updateState = "idle";
    downloadedUpdateVersion = null;
    latestCheckedVersion = info?.version || app.getVersion();
    lastUpdateError = null;
    updateDownloadBlocked = null;
    trustedWindowsUpdate = null;
    windowsDownloadedUpdateVerified = false;
    refreshTrayMenu();
    publishDesktopUpdateStatus();
    const diagnosticWritten = writeDiagnostic("update.not-available");
    if (linuxUpdateTestMode) {
      void diagnosticWritten.finally(() => setTimeout(() => app.quit(), 100));
    }
  });
  autoUpdater.on("download-progress", (progress) => {
    if (updateState !== "downloading") return;
    updateDownloadProgress = normalizeDesktopUpdateProgress(progress);
    publishDesktopUpdateStatus();
    void writeDiagnostic("update.download-progress", updateDownloadProgress);
  });
  autoUpdater.on("update-downloaded", (info) => {
    void (async () => {
      if (process.platform === "win32") {
        if (!trustedWindowsUpdate || trustedWindowsUpdate.version !== info?.version) {
          throw new Error("Downloaded Windows update has no matching trusted manifest");
        }
        await verifyDownloadedWindowsUpdate({
          path: info.downloadedFile,
          manifest: trustedWindowsUpdate,
        });
        windowsDownloadedUpdateVerified = true;
      }
      updateState = "downloaded";
      downloadedUpdateVersion = info?.version || downloadedUpdateVersion;
      latestCheckedVersion = downloadedUpdateVersion || latestCheckedVersion || app.getVersion();
      refreshTrayMenu();
      publishDesktopUpdateStatus();
      await writeDiagnostic("update.downloaded", { version: downloadedUpdateVersion });
      if (linuxUpdateTestMode) {
        installDownloadedUpdate();
        return;
      }
      await promptForDownloadedUpdate(downloadedUpdateVersion).catch((error) => {
        promptedUpdateVersion = null;
        void writeDiagnostic("update.prompt-failed", { message: error.message });
      });
    })().catch(async (error) => {
      if (process.platform !== "win32") {
        await writeDiagnostic("update.download-handler-failed", { message: error.message });
        return;
      }
      updateState = "idle";
      downloadedUpdateVersion = null;
      windowsDownloadedUpdateVerified = false;
      refreshTrayMenu();
      publishDesktopUpdateStatus();
      await writeDiagnostic("update.windows-package-blocked", { message: error.message });
    });
  });
  autoUpdater.on("error", (error) => {
    if (updateDownloadPauseRequested || error instanceof UpdateDownloadPausedError) return;
    isQuitting = false;
    if (updateState !== "downloaded") {
      updateState = "idle";
      downloadedUpdateVersion = null;
      windowsDownloadedUpdateVerified = false;
    }
    lastUpdateError = classifyUpdateError(error);
    refreshTrayMenu();
    publishDesktopUpdateStatus();
    void writeDiagnostic("update.error", {
      kind: lastUpdateError.kind,
      message: lastUpdateError.message,
    });
  });
  void applyUpdaterProxy();
  void checkForDesktopUpdate("startup", { force: true });
  updateCheckTimer = setInterval(() => {
    void checkForDesktopUpdate("interval", { force: true });
  }, updateCheckIntervalMs);
  updateWindowTimer = setInterval(() => {
    if (!updatePreferences.windowEnabled) return;
    void checkForDesktopUpdate("window");
  }, updateWindowTickMs);
  powerMonitor.on("resume", () => {
    void checkForDesktopUpdate("resume", { force: true });
    void scheduledTaskScheduler.runMissedOccurrences();
  });
};

const startSidecar = async (accountId = null) => {
  if (!existsSync(sidecarPath)) {
    console.warn(`[desktop] sidecar not found: ${sidecarPath}`);
    void writeDiagnostic("sidecar.missing", { sidecarPath });
    return null;
  }

  await migrateLegacyAccountData(accountId);
  const migrationsPath = app.isPackaged ? join(process.resourcesPath, "migrations") : join(projectRoot, "migrations");
  sidecarScopeKey = accountScopeKey(primaryApiBaseUrl, accountId);
  activeAccountId = accountId;
  const spawnedProcess = spawn(sidecarPath, ["--data-dir", sidecarDataDirectory(accountId), "--migrations-dir", migrationsPath], {
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  sidecarProcess = spawnedProcess;
  let spawnedSuccessfully = false;
  spawnedProcess.stderr.on("data", (chunk) => {
    const message = chunk.toString().trimEnd();
    console.error(`[sidecar] ${message}`);
    void writeDiagnostic("sidecar.stderr", { message });
  });
  spawnedProcess.on("error", (error) => {
    void writeDiagnostic("sidecar.spawn-error", { message: error.message, code: error.code });
    if (sidecarProcess !== spawnedProcess) return;
    sidecarProcess = null;
    sidecar = null;
    if (spawnedSuccessfully && !isQuitting) scheduleSidecarRestart();
  });
  spawnedProcess.on("exit", (code, signal) => {
    void writeDiagnostic("sidecar.exit", { code, signal });
    if (sidecarProcess !== spawnedProcess || isQuitting) return;
    sidecarProcess = null;
    sidecar = null;
    if (spawnedSuccessfully) scheduleSidecarRestart();
  });
  await waitForChildProcessSpawn(spawnedProcess);
  spawnedSuccessfully = true;
  if (spawnedProcess.exitCode !== null || sidecarProcess !== spawnedProcess) {
    throw new Error(`EdgeEver sidecar exited during startup (${spawnedProcess.exitCode ?? "unknown"})`);
  }
  sidecar = new SidecarRpcClient(spawnedProcess);
  return sidecar;
};

const stopSidecar = async () => {
  const processToStop = sidecarProcess;
  sidecar = null;
  sidecarProcess = null;
  if (!processToStop) return;
  const exited = new Promise((resolve) => processToStop.once("exit", resolve));
  processToStop.stdin.end();
  const graceful = await Promise.race([
    exited.then(() => true),
    new Promise((resolve) => setTimeout(() => resolve(false), 1000)),
  ]);
  if (!graceful && !processToStop.killed) {
    processToStop.kill();
    // Moving the data directory needs the file handles released. On Windows the
    // exit event is the only reliable signal, so wait past the kill.
    await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 3000))]);
  }
};

const changeStorageLocation = async (requestedTarget) => {
  if (storageMigrationInProgress) return { ok: false, errorCode: "migration-in-progress" };
  const target = normalizeStorageDirectory(requestedTarget);
  const currentRoot = currentStorageRoot();
  const validation = validateStorageTarget({
    target,
    currentRoot,
    protectedRoots: [app.getAppPath(), process.resourcesPath],
  });
  if (validation === "unchanged") return { ok: true, rootDirectory: currentRoot };
  if (validation) return { ok: false, errorCode: validation };

  storageMigrationInProgress = true;
  let moved = [];
  try {
    await mkdir(target, { recursive: true });
    await restrictDirectory(target);
    if (hasSidecarData(target)) return { ok: false, errorCode: "target-has-data" };
    const probePath = join(target, ".edgeever-write-probe");
    try {
      await writeFile(probePath, "", { flag: "wx", mode: 0o600 });
    } catch {
      return { ok: false, errorCode: "target-not-writable" };
    }
    await rm(probePath, { force: true });

    await stopSidecar();
    moved = await moveSidecarData(currentRoot, target);
    await writeFile(storageLocationPath(), serializeStorageLocationConfig(target), { mode: 0o600 });
    await restrictFile(storageLocationPath());
    storageDataRoot = target;
    const restarted = await startSidecar(activeAccountId);
    if (!restarted) throw new Error("EdgeEver sidecar is unavailable");
    await restarted.waitUntilReady();
    void writeDiagnostic("storage.location-changed", { scope: sidecarScopeKey });
    requestMarkdownMirrorSync(500);
    return { ok: true, rootDirectory: target };
  } catch (error) {
    await rollbackSidecarData(currentRoot, target, moved);
    try {
      await rm(storageLocationPath(), { force: true });
    } catch {
      // A missing config file already falls back to the default data root.
    }
    storageDataRoot = "";
    try {
      const restored = await startSidecar(activeAccountId);
      await restored?.waitUntilReady();
    } catch {
      // The restart watchdog keeps retrying the default data root.
    }
    void writeDiagnostic("storage.location-change-failed", {
      message: error instanceof Error ? error.message : String(error),
    });
    return { ok: false, errorCode: "migration-failed" };
  } finally {
    storageMigrationInProgress = false;
  }
};

const scheduleSidecarRestart = () => {
  if (isQuitting || shutdownCleanupStarted || sidecarRestartTimer || sidecarRestartInFlight) return;
  sidecarRestartAttempts += 1;
  const delayMs = Math.min(30_000, 500 * 2 ** Math.min(sidecarRestartAttempts - 1, 6));
  sidecarRestartTimer = setTimeout(async () => {
    sidecarRestartTimer = null;
    if (isQuitting || sidecarProcess || sidecarRestartInFlight) return;
    sidecarRestartInFlight = true;
    try {
      const restarted = await startSidecar(activeAccountId);
      if (!restarted) throw new Error("EdgeEver sidecar is unavailable");
      await restarted.waitUntilReady();
      void writeDiagnostic("sidecar.restarted", { attempt: sidecarRestartAttempts, delayMs });
      requestMarkdownMirrorSync(1_000);
    } catch (error) {
      void writeDiagnostic("sidecar.restart-failed", { attempt: sidecarRestartAttempts, message: error.message });
      await stopSidecar();
      sidecarRestartInFlight = false;
      scheduleSidecarRestart();
    } finally {
      sidecarRestartInFlight = false;
    }
  }, delayMs);
};

const installWindowOpenPolicy = (contents) => {
  contents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("edgeever-resource://") || url.startsWith("edgeever-staged://")) return { action: "allow" };
    const currentUrl = contents.getURL() || mainWindow?.webContents.getURL() || "";
    if (isAllowedBlankWindowUrl(url)) {
      return {
        action: "allow",
        overrideBrowserWindowOptions: {
          webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
          },
        },
      };
    }
    if (isAllowedPrintPreviewUrl(url, currentUrl)) {
      return {
        action: "allow",
        overrideBrowserWindowOptions: {
          webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
          },
        },
      };
    }
    if (isInternalAppWindowUrl(url, currentUrl)) {
      return {
        action: "allow",
        overrideBrowserWindowOptions: {
          webPreferences: {
            preload: join(currentDirectory, "../preload/index.cjs"),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
          },
        },
      };
    }
    if (url.startsWith("https://") || url.startsWith("http://")) void shell.openExternal(url);
    return { action: "deny" };
  });
  contents.on("will-navigate", (event, url) => {
    if (url.startsWith(webUrl) || url.startsWith(`${DESKTOP_APP_ORIGIN}/`) || url.startsWith("edgeever-resource://") || url.startsWith("edgeever-staged://")) return;
    event.preventDefault();
    if (url.startsWith("https://") || url.startsWith("http://")) void shell.openExternal(url);
  });
  contents.on("did-create-window", (childWindow) => {
    installWindowOpenPolicy(childWindow.webContents);
  });
};

const createWindow = async () => {
  const state = await readWindowState();
  const currentBranding = getClientBrandingState();
  const effective = resolveEffectiveBranding(currentBranding);
  const initialIcon = resolveAppIconImage(effective.effectiveIcon);

  const { iconPath, icoPath } = materializeBrandingFiles(
    app.getPath("userData"),
    effective.effectiveIcon,
    { nativeImageProvider: (buf) => nativeImage.createFromBuffer(buf) },
  );
  updateLinuxDesktopBranding(effective.effectiveName, iconPath);
  await syncWindowsShellBranding(effective, icoPath);

  const windowIcon = (process.platform === "win32" && icoPath && existsSync(icoPath))
    ? icoPath
    : (initialIcon && !initialIcon.isEmpty() ? initialIcon : null);

  mainWindow = new BrowserWindow({
    // Set the explicit taskbar identity before Windows sees the first UI.
    ...(process.platform === "win32" ? { show: false } : {}),
    title: effective.effectiveName,
    ...(process.platform === "linux" ? { wmClass: "EdgeEver" } : {}),
    ...(windowIcon ? { icon: windowIcon } : {}),
    width: state.width,
    height: state.height,
    x: state.x,
    y: state.y,
    minWidth: 960,
    minHeight: 640,
    webPreferences: {
      preload: join(currentDirectory, "../preload/index.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  updateWindowsTaskbarBranding(mainWindow, effective.effectiveName, icoPath);
  rendererReady = false;
  armRendererStartupGuard();
  if (state.isMaximized) mainWindow.maximize();
  if (process.platform === "win32") mainWindow.show();
  mainWindow.on("resize", () => void saveWindowState());
  mainWindow.on("move", () => void saveWindowState());
  mainWindow.on("close", (event) => {
    void saveWindowState();
    if (!isQuitting) {
      event.preventDefault();
      mainWindow.hide();
    }
  });
  mainWindow.on("hide", syncRendererHibernate);
  mainWindow.on("show", syncRendererHibernate);
  mainWindow.on("minimize", syncRendererHibernate);
  mainWindow.on("restore", syncRendererHibernate);
  mainWindow.on("blur", syncRendererHibernate);
  mainWindow.on("focus", syncRendererHibernate);

  // Install startup diagnostics before navigation. A renderer exception can
  // happen while loadFile/loadURL is still resolving, so listeners registered
  // afterwards miss the only useful evidence and leave users with a blank
  // window and an empty diagnostic log.
  mainWindow.webContents.on("did-fail-load", (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    void writeDiagnostic("renderer.load-failed", {
      errorCode,
      errorDescription,
      validatedURL,
      isMainFrame,
    });
    if (isMainFrame && errorCode !== -3) {
      rendererStartupGuard?.fail({ kind: "load-failed", errorCode, errorDescription, validatedURL });
    }
  });
  mainWindow.webContents.on("preload-error", (_event, preloadPath, error) => {
    void writeDiagnostic("renderer.preload-error", {
      preloadPath,
      message: String(error?.message || error).slice(0, 2000),
    });
    rendererStartupGuard?.fail({ kind: "preload-error", message: String(error?.message || error).slice(0, 2000) });
  });
  mainWindow.webContents.on("console-message", (details) => {
    if (details.level !== "error") return;
    void writeDiagnostic("renderer.console-error", {
      message: String(details.message || "").slice(0, 2000),
      lineNumber: details.lineNumber,
      sourceId: String(details.sourceId || "").slice(0, 1000),
    });
  });
  mainWindow.webContents.on("did-finish-load", () => {
    void writeDiagnostic("renderer.loaded", { url: mainWindow?.webContents.getURL() || "" });
  });
  mainWindow.webContents.on("render-process-gone", (_event, details) => {
    clearRendererUnresponsiveTimer();
    void writeDiagnostic("renderer.gone", details);
    void handleRendererProcessGone(details);
  });
  mainWindow.webContents.on("unresponsive", () => {
    void writeDiagnostic("renderer.unresponsive");
    if (!rendererUnresponsiveTimer && !rendererUnresponsiveDialogOpen) {
      rendererUnresponsiveTimer = setTimeout(() => { void showRendererUnresponsive(); }, 5_000);
    }
  });
  mainWindow.webContents.on("responsive", () => {
    clearRendererUnresponsiveTimer();
    void writeDiagnostic("renderer.responsive");
  });

  try {
    if (app.isPackaged && !process.env.EDGE_EVER_DESKTOP_WEB_URL) {
      if (usePrivateAppProtocol) await mainWindow.loadURL(DESKTOP_APP_ENTRY_URL);
      else await mainWindow.loadFile(join(process.resourcesPath, "web/index.html"));
    } else {
      await mainWindow.loadURL(webUrl);
    }
  } catch (error) {
    void writeDiagnostic("renderer.navigation-rejected", {
      message: String(error?.message || error).slice(0, 2000),
    });
    throw error;
  }
  installWindowOpenPolicy(mainWindow.webContents);
  buildApplicationMenu();
};

const confirmMacInstallation = async () => {
  if (!app.isPackaged || process.platform !== "darwin" || existsSync(installationMarkerPath())) return;

  const isChinese = app.getLocale().toLowerCase().startsWith("zh");
  await dialog.showMessageBox(mainWindow, {
    type: "info",
    title: isChinese ? "EdgeEver 安装成功" : "EdgeEver installed successfully",
    message: isChinese ? "EdgeEver 已成功安装并正在运行。" : "EdgeEver was installed successfully and is now running.",
    detail: isChinese
      ? "以后可以从“应用程序”文件夹或 Launchpad 启动 EdgeEver。当前窗口已经是安装完成后的应用，不是安装盘。"
      : "You can launch EdgeEver later from the Applications folder or Launchpad. This window is the installed app, not the installer disk.",
    buttons: [isChinese ? "知道了" : "Done"],
  });
  await writeFile(installationMarkerPath(), new Date().toISOString(), { mode: 0o600 });
  await restrictFile(installationMarkerPath());
  void writeDiagnostic("installation.confirmed");
};

const startApplication = async () => {
  if (process.platform === "win32") {
    try {
      app.setAppUserModelId(WINDOWS_APP_USER_MODEL_ID);
    } catch {
      // ignore
    }
  }
  const currentBranding = getClientBrandingState();
  const effective = resolveEffectiveBranding(currentBranding);
  const { iconPath, icoPath } = materializeBrandingFiles(
    app.getPath("userData"),
    effective.effectiveIcon,
    { nativeImageProvider: (buf) => nativeImage.createFromBuffer(buf) },
  );
  updateLinuxDesktopBranding(effective.effectiveName, iconPath);
  // Windows shell branding is applied once, immediately before createWindow.
  applyMacDockIcon();
  if (app.isPackaged && isMountedInstallerPath(app.getAppPath())) {
    const isChinese = app.getLocale().toLowerCase().startsWith("zh");
    const result = await dialog.showMessageBox({
      type: "info",
      title: isChinese ? "安装 EdgeEver" : "Install EdgeEver",
      message: isChinese
        ? "将 EdgeEver 安装到“应用程序”文件夹并启动。"
        : "Install EdgeEver in the Applications folder and launch it.",
      detail: isChinese
        ? "安装完成后，EdgeEver 会自动重启正式副本并推出安装盘，避免 macOS 同时显示两个 EdgeEver 入口。"
        : "After installation, EdgeEver relaunches the installed copy and ejects the installer disk so macOS does not keep two EdgeEver entries.",
      buttons: [isChinese ? "安装并启动" : "Install and Launch", isChinese ? "取消" : "Cancel"],
      defaultId: 0,
      cancelId: 1,
    });
    if (result.response !== 0) {
      app.quit();
      return;
    }
    try {
      const moved = app.moveToApplicationsFolder({
        conflictHandler: (conflictType) => conflictType !== "existsAndRunning",
      });
      if (moved) return;
    } catch (error) {
      void writeDiagnostic("installation.move-failed", { message: error.message });
    }
    await dialog.showMessageBox({
      type: "error",
      title: isChinese ? "无法完成安装" : "Could Not Install",
      message: isChinese
        ? "请先退出正在运行的 EdgeEver，然后重新打开安装盘并重试。"
        : "Quit the running copy of EdgeEver, reopen the installer disk, and try again.",
      buttons: [isChinese ? "知道了" : "OK"],
    });
    app.quit();
    return;
  }
  if (!hasSingleInstanceLock) {
    app.quit();
    return;
  }
  await loadConfiguredApiBaseUrl();
  await loadPrimaryApiBaseUrl();
  await loadDesktopSessionToken();
  await loadProxySettings();
  await loadStorageLocation();
  await loadMarkdownMirrorConfig();
  await loadUpdatePreferences();
  app.setAsDefaultProtocolClient("edgeever");
  recoveredAfterAbnormalExit = existsSync(crashMarkerPath());
  void writeDiagnostic(recoveredAfterAbnormalExit ? "session.recovered-after-abnormal-exit" : "session.started");
  await writeFile(crashMarkerPath(), new Date().toISOString());
  session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
  await session.defaultSession.setProxy(startupProxySessionConfig(proxySettings));
  app.on("login", (event, _webContents, _authenticationResponseDetails, authInfo, callback) => {
    if (!authInfo?.isProxy) return;
    // Cancel proxy credential prompts so a broken proxy fails fast instead of
    // blocking every request behind a hidden dialog.
    event.preventDefault();
    callback();
  });
  registerDesktopAppProtocol();
  registerResourceProtocol();
  await preparePackagedRendererOrigin();
  const initialSidecar = await startSidecar();
  if (!initialSidecar) throw new Error("EdgeEver sidecar is unavailable");
  await initialSidecar.waitUntilReady();
  void writeDiagnostic("sidecar.ready", { scope: sidecarScopeKey });
  createTray();

  ipcMain.on("desktop:local-data-reset-available-sync", (event) => {
    event.returnValue = process.platform === "darwin" && app.isPackaged && !requestedUserDataDirectory;
  });
  ipcMain.handle("desktop:sidecar-request", async (_event, method, params) => {
    if (!sidecar) throw new Error("EdgeEver sidecar is unavailable");
    const result = await sidecar.request(method, params);
    if (MARKDOWN_MIRROR_SYNC_METHODS.has(method)) requestMarkdownMirrorSync();
    if (method === "resource.delete" && isSafeResourceId(params?.resourceId)) {
      const directory = resourceCacheDirectory();
      await Promise.all([
        unlink(join(directory, `${params.resourceId}.bin`)).catch(() => {}),
        unlink(join(directory, `${params.resourceId}.json`)).catch(() => {}),
      ]);
    }
    return result;
  });
  ipcMain.handle("desktop:sidecar-status", () => ({ available: Boolean(sidecar), path: sidecarPath, scope: sidecarScopeKey }));
  ipcMain.handle("desktop:system-info", () => desktopRuntimeSystemInfo());
  ipcMain.handle("desktop:storage-location", async () => {
    const root = currentStorageRoot();
    const usage = await sidecarStorageUsage(root);
    return {
      rootDirectory: root,
      accountDirectory: sidecarDataDirectory(activeAccountId),
      defaultRootDirectory: app.getPath("userData"),
      isCustom: Boolean(storageDataRoot),
      usageBytes: usage.bytes,
      usageFiles: usage.files,
    };
  });
  ipcMain.handle("desktop:choose-storage-location", async (event) => {
    if (event.sender !== mainWindow?.webContents) throw new Error("Storage location selection must come from the main window");
    const isChinese = app.getLocale().toLowerCase().startsWith("zh");
    const options = {
      title: isChinese ? "选择 EdgeEver 本地存储目录" : "Choose the EdgeEver local storage folder",
      properties: ["openDirectory", "createDirectory"],
      defaultPath: currentStorageRoot(),
    };
    const result = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);
    return { path: result.canceled ? null : result.filePaths[0] ?? null };
  });
  ipcMain.handle("desktop:set-storage-location", async (event, value) => {
    if (event.sender !== mainWindow?.webContents) throw new Error("Storage location changes must come from the main window");
    if (typeof value !== "string" || value.length > 4096) throw new Error("Invalid storage directory");
    return changeStorageLocation(value);
  });
  ipcMain.handle("desktop:reset-storage-location", async (event) => {
    if (event.sender !== mainWindow?.webContents) throw new Error("Storage location changes must come from the main window");
    return changeStorageLocation(app.getPath("userData"));
  });
  ipcMain.handle("desktop:open-storage-location", async (event) => {
    if (event.sender !== mainWindow?.webContents) throw new Error("Storage location access must come from the main window");
    const root = currentStorageRoot();
    await mkdir(root, { recursive: true });
    const error = await shell.openPath(root);
    return { ok: !error };
  });
  ipcMain.handle("desktop:reveal-storage-location", async (event) => {
    if (event.sender !== mainWindow?.webContents) throw new Error("Storage location access must come from the main window");
    const directory = sidecarDataDirectory(activeAccountId);
    await mkdir(directory, { recursive: true });
    const target = storageRevealTarget(directory);
    if (target === directory) {
      const error = await shell.openPath(directory);
      return { ok: !error };
    }
    shell.showItemInFolder(target);
    return { ok: true };
  });
  ipcMain.handle("desktop:markdown-mirror-status", () => markdownMirrorStatus());
  ipcMain.handle("desktop:set-markdown-mirror-enabled", async (event, enabled) => {
    if (event.sender !== mainWindow?.webContents) throw new Error("Markdown mirror changes must come from the main window");
    markdownMirrorConfig = { ...markdownMirrorConfig, enabled: enabled === true, lastError: "" };
    await persistMarkdownMirrorConfig();
    if (markdownMirrorConfig.enabled) void runMarkdownMirrorSync();
    return markdownMirrorStatus();
  });
  ipcMain.handle("desktop:choose-markdown-mirror-directory", async (event) => {
    if (event.sender !== mainWindow?.webContents) throw new Error("Markdown mirror changes must come from the main window");
    const isChinese = app.getLocale().toLowerCase().startsWith("zh");
    const options = {
      title: isChinese ? "选择文章 Markdown 本地库目录" : "Choose the local Markdown library folder",
      properties: ["openDirectory", "createDirectory"],
      defaultPath: markdownMirrorDirectory(),
    };
    const result = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);
    if (result.canceled) return { ok: false, canceled: true, ...markdownMirrorStatus() };
    return applyMarkdownMirrorDirectory(result.filePaths[0] ?? "");
  });
  ipcMain.handle("desktop:reset-markdown-mirror-directory", async (event) => {
    if (event.sender !== mainWindow?.webContents) throw new Error("Markdown mirror changes must come from the main window");
    return applyMarkdownMirrorDirectory("");
  });
  ipcMain.handle("desktop:sync-markdown-mirror", async (event) => {
    if (event.sender !== mainWindow?.webContents) throw new Error("Markdown mirror changes must come from the main window");
    await runMarkdownMirrorSync();
    return markdownMirrorStatus();
  });
  ipcMain.handle("desktop:open-markdown-mirror-directory", async (event) => {
    if (event.sender !== mainWindow?.webContents) throw new Error("Markdown mirror access must come from the main window");
    const directory = markdownMirrorDirectory();
    await mkdir(directory, { recursive: true });
    const error = await shell.openPath(directory);
    return { ok: !error };
  });
  ipcMain.handle("desktop:memo-markdown-status", async (event, memoId) => {
    if (event.sender !== mainWindow?.webContents) throw new Error("Local note file access must come from the main window");
    return { available: Boolean(await memoMarkdownFile(memoId)) };
  });
  ipcMain.handle("desktop:reveal-memo-markdown", async (event, memoId) => {
    if (event.sender !== mainWindow?.webContents) throw new Error("Local note file access must come from the main window");
    const target = await memoMarkdownFile(memoId);
    if (!target) return { ok: false };
    shell.showItemInFolder(target);
    return { ok: true };
  });
  ipcMain.handle("desktop:set-account-scope", async (_event, accountId) => {
    if (storageMigrationInProgress) throw new Error("EdgeEver is moving local data to another folder");
    const normalizedAccountId = typeof accountId === "string" && accountId.trim() ? accountId.trim() : null;
    const nextScopeKey = accountScopeKey(primaryApiBaseUrl, normalizedAccountId);
    scheduledTaskScheduler.clear();
    if (sidecar && sidecarScopeKey === nextScopeKey) {
      await sidecar.waitUntilReady();
      requestMarkdownMirrorSync(1_000);
      return { ready: true, scope: nextScopeKey };
    }
    await stopSidecar();
    const nextSidecar = await startSidecar(normalizedAccountId);
    if (!nextSidecar) throw new Error("EdgeEver sidecar is unavailable");
    await nextSidecar.waitUntilReady();
    requestMarkdownMirrorSync(1_000);
    return { ready: true, scope: nextScopeKey };
  });
  ipcMain.on("desktop:renderer-ready", (event) => {
    if (event.sender !== mainWindow?.webContents) return;
    rendererReady = true;
    flushPendingDesktopCommands();
    flushPendingMarkdownImport();
    flushPendingScreenshotImport();
    flushPendingScheduledTaskRuns();
  });
  ipcMain.on("desktop:renderer-bootstrap-ready", (event) => {
    if (event.sender !== mainWindow?.webContents) return;
    if (rendererStartupGuard?.complete()) void writeDiagnostic("renderer.bootstrap-ready");
  });
  ipcMain.on("desktop:api-base-url-sync", (event) => { event.returnValue = configuredApiBaseUrl; });
  ipcMain.on("desktop:proxy-settings-sync", (event) => { event.returnValue = proxySettings; });
  ipcMain.on("desktop:session-token-sync", (event) => { event.returnValue = desktopSessionToken; });
  ipcMain.on("desktop:recovered-after-abnormal-exit-sync", (event) => { event.returnValue = recoveredAfterAbnormalExit; });
  ipcMain.handle("desktop:copy-text", (_event, value) => writePlainTextClipboard(clipboard, value));
  ipcMain.handle("desktop:copy-html", (_event, input) => writeRichClipboard(clipboard, ClipboardItem, input));
  ipcMain.handle("desktop:copy-image", (_event, bytes) => writeImageClipboard(clipboard, nativeImage, ClipboardItem, bytes));
  ipcMain.handle("desktop:set-session-token", async (_event, value) => {
    await saveDesktopSessionToken(value);
    return { stored: Boolean(desktopSessionToken) };
  });
  ipcMain.handle("desktop:clear-session-token", async () => {
    scheduledTaskScheduler.clear();
    await saveDesktopSessionToken("");
    return { stored: false };
  });
  ipcMain.handle("desktop:public-network-fetch", async (event, requestId, input) => {
    if (event.sender !== mainWindow?.webContents) throw new Error("Public network requests must come from the main window");
    return pluginPublicNetwork.fetch(requestId, input);
  });
  ipcMain.on("desktop:cancel-public-network-fetch", (event, requestId) => {
    if (event.sender === mainWindow?.webContents && typeof requestId === "string") pluginPublicNetwork.cancel(requestId);
  });
  ipcMain.handle("desktop:ai-direct-open", async (event, requestId, input) => {
    if (event.sender !== mainWindow?.webContents) throw new Error("AI provider requests must come from the main window");
    const sender = event.sender;
    return aiDirect.open(requestId, input, {
      onData: (bytes) => {
        if (sender.isDestroyed()) return;
        sender.send("desktop:ai-direct-chunk", requestId, { type: "data", bytes });
      },
      onEnd: () => {
        if (sender.isDestroyed()) return;
        sender.send("desktop:ai-direct-chunk", requestId, { type: "end" });
      },
      onError: (error) => {
        if (sender.isDestroyed()) return;
        sender.send("desktop:ai-direct-chunk", requestId, {
          type: "error",
          message: error instanceof Error ? error.message : String(error),
        });
      },
    });
  });
  ipcMain.on("desktop:ai-direct-cancel", (event, requestId) => {
    if (event.sender === mainWindow?.webContents && typeof requestId === "string") aiDirect.cancel(requestId);
  });
  ipcMain.handle("desktop:sync-scheduled-tasks", async (event, tasks) => {
    if (event.sender !== mainWindow?.webContents) throw new Error("Scheduled tasks must come from the main window");
    if (!Array.isArray(tasks) || tasks.length > 1_000) throw new Error("Invalid scheduled task list");
    await scheduledTaskScheduler.reconcile(tasks);
    return { scheduled: scheduledTaskScheduler.entries.size };
  });
  ipcMain.handle("desktop:record-renderer-error", async (event, details) => {
    if (event.sender !== mainWindow?.webContents) throw new Error("Renderer diagnostics must come from the main window");
    await writeDiagnostic("renderer.react-error", normalizeDesktopDiagnostic(details));
    return { recorded: true };
  });
  ipcMain.handle("desktop:open-renderer-issue", async (event, details) => {
    if (event.sender !== mainWindow?.webContents) throw new Error("Renderer issue reports must come from the main window");
    await openDesktopDiagnosticIssue(details);
    return { opened: true };
  });
  ipcMain.handle("desktop:clear-local-data", async (event) => {
    if (event.sender !== mainWindow?.webContents) throw new Error("Local data reset must come from the main window");
    if (process.platform !== "darwin" || !app.isPackaged) throw new Error("Local data reset is only available in the packaged macOS app");
    if (requestedUserDataDirectory) throw new Error("Local data reset is unavailable with a custom user-data directory");
    if (localDataResetScheduled) return { scheduled: true };

    try {
      await scheduleMacLocalDataReset({
        appDataDirectory: app.getPath("appData"),
        executablePath: app.getPath("exe"),
        parentPid: process.pid,
        userDataDirectory: app.getPath("userData"),
      });
    } catch (error) {
      await writeDiagnostic("local-data-reset.schedule-failed", {
        code: error instanceof LocalDataResetError ? error.code : "unexpected",
        message: error instanceof Error ? error.message : String(error),
        cause: error instanceof LocalDataResetError && error.cause instanceof Error ? error.cause.message : undefined,
      });
      return {
        scheduled: false,
        errorCode: error instanceof LocalDataResetError ? error.code : "unexpected",
      };
    }

    // Only begin shutting down once the detached reset helper has definitely
    // started. From this point on, exiting lets that helper remove userData and
    // relaunch the app, so non-critical cleanup failures must not strand the
    // application in a half-stopped state.
    localDataResetScheduled = true;
    isQuitting = true;
    shutdownCleanupStarted = true;
    const forcedExitTimer = setTimeout(() => app.exit(0), 5000);
    forcedExitTimer.unref();
    if (sidecarRestartTimer) {
      clearTimeout(sidecarRestartTimer);
      sidecarRestartTimer = null;
    }
    try {
      tray?.destroy();
      tray = null;
    } catch (error) {
      void writeDiagnostic("local-data-reset.tray-cleanup-failed", {
        message: error instanceof Error ? error.message : String(error),
      });
    }
    await stopSidecar().catch((error) => writeDiagnostic("local-data-reset.sidecar-stop-failed", {
      message: error instanceof Error ? error.message : String(error),
    }));
    const storageResults = await Promise.allSettled([
      Promise.resolve().then(() => session.defaultSession.clearStorageData()),
      Promise.resolve().then(() => session.defaultSession.clearCache()),
    ]);
    const storageFailure = storageResults.find((result) => result.status === "rejected");
    if (storageFailure) {
      void writeDiagnostic("local-data-reset.storage-cleanup-failed", {
        message: storageFailure.reason instanceof Error ? storageFailure.reason.message : String(storageFailure.reason),
      });
    }

    clearTimeout(forcedExitTimer);
    setTimeout(() => app.exit(0), 50).unref();
    return { scheduled: true };
  });
  ipcMain.handle("desktop:get-client-branding", () => {
    const raw = getClientBrandingState();
    return resolveEffectiveBranding(raw);
  });
  ipcMain.handle("desktop:set-client-custom-branding", async (_event, input) => {
    const current = getClientBrandingState();
    const updated = {
      ...current,
      customName: input?.name ?? null,
      customIcon: input?.icon ?? null,
    };
    clientBrandingState = normalizeClientBranding(updated);
    writeClientBranding(app.getPath("userData"), clientBrandingState);
    await applyClientBrandingToSystem(clientBrandingState);
    return resolveEffectiveBranding(clientBrandingState);
  });
  ipcMain.handle("desktop:sync-server-branding", async (_event, input) => {
    const current = getClientBrandingState();
    const updated = {
      ...current,
      serverName: input?.name ?? null,
      serverIcon: input?.icon ?? null,
    };
    clientBrandingState = normalizeClientBranding(updated);
    writeClientBranding(app.getPath("userData"), clientBrandingState);
    await applyClientBrandingToSystem(clientBrandingState);
    return resolveEffectiveBranding(clientBrandingState);
  });
  ipcMain.handle("desktop:set-api-base-url", async (_event, value) => {
    const normalized = typeof value === "string" ? value.trim().replace(/\/$/, "") : "";
    if (normalized) {
      let parsed;
      try { parsed = new URL(normalized); } catch { throw new Error("Desktop API URL must be a valid HTTP(S) URL"); }
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("Desktop API URL must use HTTP(S)");
    }
    if (normalized === configuredApiBaseUrl) return configuredApiBaseUrl;
    scheduledTaskScheduler.clear();
    configuredApiBaseUrl = normalized;
    await writeFile(instanceUrlPath(), configuredApiBaseUrl);
    const nextScopeKey = accountScopeKey(primaryApiBaseUrl, activeAccountId);
    if (sidecar && sidecarScopeKey !== nextScopeKey) {
      await stopSidecar();
      const nextSidecar = await startSidecar(activeAccountId);
      if (!nextSidecar) throw new Error("EdgeEver sidecar is unavailable after changing instance");
      await nextSidecar.waitUntilReady();
    }
    return configuredApiBaseUrl;
  });
  ipcMain.handle("desktop:set-primary-api-base-url", async (_event, value) => {
    const normalized = typeof value === "string" ? value.trim().replace(/\/$/, "") : "";
    if (!normalized) throw new Error("Desktop API URL must be a valid HTTP(S) URL");
    let parsed;
    try { parsed = new URL(normalized); } catch { throw new Error("Desktop API URL must be a valid HTTP(S) URL"); }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("Desktop API URL must use HTTP(S)");
    if (normalized === primaryApiBaseUrl) return primaryApiBaseUrl;
    primaryApiBaseUrl = normalized;
    await writeFile(primaryApiBaseUrlPath(), primaryApiBaseUrl);
    const nextScopeKey = accountScopeKey(primaryApiBaseUrl, activeAccountId);
    if (sidecar && sidecarScopeKey !== nextScopeKey) {
      await stopSidecar();
      const nextSidecar = await startSidecar(activeAccountId);
      if (!nextSidecar) throw new Error("EdgeEver sidecar is unavailable after changing instance identity");
      await nextSidecar.waitUntilReady();
    }
    void writeDiagnostic("instance.primary-changed", { scope: accountScopeKey(primaryApiBaseUrl, activeAccountId) });
    return primaryApiBaseUrl;
  });
  ipcMain.handle("desktop:probe-instance-urls", async (event, values) => {
    if (event.sender !== mainWindow?.webContents) throw new Error("Instance probes must come from the main window");
    const urls = [];
    if (Array.isArray(values)) {
      for (const value of values) {
        if (urls.length >= 8) break;
        const normalized = typeof value === "string" ? value.trim().replace(/\/$/, "") : "";
        if (!normalized || urls.includes(normalized)) continue;
        let parsed;
        try { parsed = new URL(normalized); } catch { continue; }
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") continue;
        urls.push(normalized);
      }
    }
    const results = [];
    for (const url of urls) {
      const startedAt = Date.now();
      let ms = null;
      try {
        const response = await net.fetch(`${url}/api/health`, { signal: AbortSignal.timeout(proxyProbeTimeoutMs) });
        ms = response.ok ? Date.now() - startedAt : null;
      } catch {
        ms = null;
      }
      results.push({ url, ms });
    }
    void writeDiagnostic("instance.probed", { results });
    return results;
  });
  ipcMain.handle("desktop:set-proxy-settings", async (_event, value) => {
    const normalized = normalizeProxySettings(value);
    if (!normalized) throw new Error("Desktop proxy settings are invalid");
    proxySettings = normalized;
    await writeFile(proxySettingsPath(), JSON.stringify(proxySettings));
    await session.defaultSession.setProxy(startupProxySessionConfig(proxySettings));
    await applyUpdaterProxy();
    void writeDiagnostic("proxy.updated", {
      mode: proxySettings.mode,
      protocol: proxySettings.protocol,
      host: proxySettings.host,
      port: proxySettings.port,
    });
    // A proxy configured in response to a failed update check should take
    // effect immediately instead of waiting for the next hourly tick.
    if (lastUpdateError?.kind === "network") {
      void checkForDesktopUpdate("proxy", { force: true });
    }
    return proxySettings;
  });
  ipcMain.handle("desktop:probe-proxy-for-session", async (event, baseUrl) => {
    if (event.sender !== mainWindow?.webContents) throw new Error("Proxy probes must come from the main window");
    const normalized = typeof baseUrl === "string" ? baseUrl.trim().replace(/\/$/, "") : "";
    let parsed;
    try { parsed = new URL(normalized); } catch { throw new Error("Proxy probe needs a valid HTTP(S) instance URL"); }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error("Proxy probe needs a valid HTTP(S) instance URL");
    }

    const probeOnce = async () => {
      const startedAt = Date.now();
      try {
        const response = await net.fetch(`${normalized}/api/health`, { signal: AbortSignal.timeout(proxyProbeTimeoutMs) });
        return response.ok ? Date.now() - startedAt : null;
      } catch {
        return null;
      }
    };

    const mode = proxySettings?.mode ?? "off";
    if (mode === "off" || !proxySettings?.host || !(proxySettings.port >= 1)) {
      await session.defaultSession.setProxy({ mode: "direct" });
      return { directMs: await probeOnce(), proxyMs: null, chosen: "direct" };
    }

    await session.defaultSession.setProxy({ mode: "direct" });
    const directMs = await probeOnce();
    await session.defaultSession.setProxy(proxySessionConfig(proxySettings));
    const proxyMs = await probeOnce();
    const chosen = mode === "always" ? "proxy" : chooseFasterRoute(directMs, proxyMs);
    await session.defaultSession.setProxy(chosen === "proxy" ? proxySessionConfig(proxySettings) : { mode: "direct" });
    void writeDiagnostic("proxy.probed", { chosen, directMs, proxyMs });
    return { directMs, proxyMs, chosen };
  });
  ipcMain.handle("desktop:update-status", () => desktopUpdateStatus());
  ipcMain.handle("desktop:update-preferences", () => desktopUpdatePreferencesPayload());
  ipcMain.handle("desktop:set-update-preferences", async (_event, value) => {
    updatePreferences = normalizeUpdatePreferences(value);
    await persistUpdatePreferences();
    void writeDiagnostic("update.preferences-changed", { ...updatePreferences });
    if (updatePreferences.autoUpdateEnabled && shouldAutoUpdateNow(updatePreferences)) {
      void checkForDesktopUpdate("preferences", { force: true });
    }
    return desktopUpdatePreferencesPayload();
  });
  ipcMain.handle("desktop:check-update", async () => {
    await checkForDesktopUpdate("manual", { force: true, throwOnError: true });
    await requestDesktopUpdateDownload("manual-check");
    return desktopUpdateStatus();
  });
  ipcMain.handle("desktop:download-update", () => requestDesktopUpdateDownload("manual-download"));
  ipcMain.handle("desktop:pause-update-download", () => pauseDesktopUpdateDownload());
  ipcMain.handle("desktop:install-update", () => installDownloadedUpdate());
  ipcMain.handle("desktop:relaunch", async () => {
    const result = await relaunchDesktopApp();
    return { scheduled: result.started };
  });
  ipcMain.handle("desktop:stage-resource-begin", async (_event, input) => {
    const { memoId, name, type, size } = normalizeStagedResourceMetadataInput(input);
    const id = `stage_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    const directory = stagedResourceDirectory();
    await mkdir(directory, { recursive: true });
    await restrictDirectory(directory);
    const metadata = { id, memoId, name, type, size };
    const pendingMetadataPath = join(directory, `${id}.pending.json`);
    const pendingBytesPath = join(directory, `${id}.pending.bin`);
    await writeFile(pendingMetadataPath, JSON.stringify(metadata), { mode: 0o600 });
    await writeFile(pendingBytesPath, new Uint8Array(), { mode: 0o600 });
    await restrictFile(pendingMetadataPath);
    await restrictFile(pendingBytesPath);
    return { id, partSize: STAGED_RESOURCE_PART_BYTES };
  });
  ipcMain.handle("desktop:stage-resource-append", async (_event, id, value) => {
    if (!isSafeResourceId(id)) throw new Error("Invalid staged resource id");
    const bytes = normalizeStagedResourcePart(value);
    const directory = stagedResourceDirectory();
    const pendingMetadataPath = join(directory, `${id}.pending.json`);
    const pendingBytesPath = join(directory, `${id}.pending.bin`);
    const metadata = JSON.parse(await readFile(pendingMetadataPath, "utf8"));
    const current = await stat(pendingBytesPath);
    if (current.size + bytes.byteLength > metadata.size) {
      throw new Error("Staged resource received more bytes than declared");
    }
    await appendFile(pendingBytesPath, bytes);
    return { receivedBytes: current.size + bytes.byteLength };
  });
  ipcMain.handle("desktop:stage-resource-complete", async (_event, id) => {
    if (!isSafeResourceId(id)) throw new Error("Invalid staged resource id");
    const directory = stagedResourceDirectory();
    const pendingMetadataPath = join(directory, `${id}.pending.json`);
    const pendingBytesPath = join(directory, `${id}.pending.bin`);
    const metadata = JSON.parse(await readFile(pendingMetadataPath, "utf8"));
    const current = await stat(pendingBytesPath);
    if (current.size !== metadata.size) throw new Error("Staged resource is incomplete");
    const metadataPath = join(directory, `${id}.json`);
    const bytesPath = join(directory, `${id}.bin`);
    await rename(pendingBytesPath, bytesPath);
    await writeFile(metadataPath, JSON.stringify(metadata), { mode: 0o600 });
    await restrictFile(metadataPath);
    await restrictFile(bytesPath);
    await unlink(pendingMetadataPath).catch(() => {});
    return { id };
  });
  ipcMain.handle("desktop:stage-resource-abort", async (_event, id) => {
    if (!isSafeResourceId(id)) throw new Error("Invalid staged resource id");
    const directory = stagedResourceDirectory();
    await Promise.all([
      unlink(join(directory, `${id}.pending.json`)).catch(() => {}),
      unlink(join(directory, `${id}.pending.bin`)).catch(() => {}),
    ]);
  });
  ipcMain.handle("desktop:list-staged-resources", async () => {
    const directory = stagedResourceDirectory();
    try { await mkdir(directory, { recursive: true }); await restrictDirectory(directory); } catch {}
    const names = await readdir(directory);
    const result = [];
    for (const name of names.filter((value) => value.endsWith(".json"))) {
      try { result.push(JSON.parse(await readFile(join(directory, name), "utf8"))); } catch {}
    }
    return result;
  });
  ipcMain.handle("desktop:remap-staged-resource-memo-ids", async (_event, mappings) => {
    if (!Array.isArray(mappings) || mappings.length === 0) return { updated: 0 };
    const directory = stagedResourceDirectory();
    try { await mkdir(directory, { recursive: true }); await restrictDirectory(directory); } catch {}
    const names = await readdir(directory);
    let updated = 0;
    for (const name of names.filter((value) => value.endsWith(".json"))) {
      const metadataPath = join(directory, name);
      try {
        const metadata = JSON.parse(await readFile(metadataPath, "utf8"));
        const remapped = remapStagedResourceMetadata(metadata, mappings);
        if (remapped === metadata) continue;
        await writeFile(metadataPath, JSON.stringify(remapped), { mode: 0o600 });
        await restrictFile(metadataPath);
        updated += 1;
      } catch {}
    }
    return { updated };
  });
  ipcMain.handle("desktop:read-staged-resource", async (_event, id) => {
    if (!isSafeResourceId(id)) throw new Error("Invalid staged resource id");
    const directory = stagedResourceDirectory();
    const metadata = JSON.parse(await readFile(join(directory, `${id}.json`), "utf8"));
    const bytes = await readFile(join(directory, `${id}.bin`));
    return { ...metadata, bytes: new Uint8Array(bytes) };
  });
  ipcMain.handle("desktop:read-staged-resource-part", async (_event, id, start, length) => {
    if (!isSafeResourceId(id)) throw new Error("Invalid staged resource id");
    if (!Number.isSafeInteger(start) || start < 0) throw new Error("Invalid staged resource offset");
    if (!Number.isSafeInteger(length) || length <= 0 || length > STAGED_RESOURCE_PART_BYTES) {
      throw new Error("Invalid staged resource part length");
    }
    const path = join(stagedResourceDirectory(), `${id}.bin`);
    const details = await stat(path);
    if (start >= details.size || start + length > details.size) throw new Error("Invalid staged resource range");
    const handle = await open(path, "r");
    try {
      const bytes = Buffer.allocUnsafe(length);
      const { bytesRead } = await handle.read(bytes, 0, length, start);
      if (bytesRead !== length) throw new Error("Staged resource part is incomplete");
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytesRead);
    } finally {
      await handle.close();
    }
  });
  ipcMain.handle("desktop:read-resource", async (_event, id) => {
    if (!isSafeResourceId(id)) throw new Error("Invalid resource id");
    const response = await handleResourceProtocolRequest(new Request(
      `edgeever-resource://resource/${encodeURIComponent(id)}`,
    ));
    if (!response.ok) throw new Error(`Resource request failed (${response.status})`);
    return {
      type: response.headers.get("content-type") || "application/octet-stream",
      bytes: new Uint8Array(await response.arrayBuffer()),
    };
  });
  ipcMain.handle("desktop:remove-staged-resource", async (_event, id) => {
    if (!isSafeResourceId(id)) throw new Error("Invalid staged resource id");
    const directory = stagedResourceDirectory();
    await Promise.all([
      unlink(join(directory, `${id}.json`)).catch(() => {}),
      unlink(join(directory, `${id}.bin`)).catch(() => {}),
      unlink(join(directory, `${id}.pending.json`)).catch(() => {}),
      unlink(join(directory, `${id}.pending.bin`)).catch(() => {}),
    ]);
  });

  await createWindow();
  // Inspecting and ejecting mounted disk images invokes macOS command-line
  // tools and may take several seconds. Keep that maintenance off the
  // user-visible critical path so the first installed launch opens promptly.
  await ejectMountedMacInstallers();
  await confirmMacInstallation();
  configureAutoUpdater();
  handleOpenTarget(process.argv);
  app.on("activate", () => {
    if (!showWindow(mainWindow)) void createWindow();
    void checkForDesktopUpdate("activate");
  });
};

void app.whenReady().then(startApplication).catch((error) => {
  void showMainStartupFailure(error).catch((dialogError) => {
    console.error("Failed to show the desktop startup error", dialogError);
    app.quit();
  });
});

app.on("open-file", (event, filePath) => {
  event.preventDefault();
  void importMarkdownFile(filePath);
});

app.on("second-instance", (_event, commandLine) => {
  showWindow(mainWindow);
  handleOpenTarget(commandLine);
});

app.on("window-all-closed", () => {
  if (shouldQuitAfterAllWindowsClosed({ rendererOriginMigrationInProgress })) app.quit();
});

app.on("before-quit", (event) => {
  if (shutdownCleanupStarted) return;
  event.preventDefault();
  shutdownCleanupStarted = true;
  isQuitting = true;
  scheduledTaskScheduler.clear();
  rendererStartupGuard?.complete();
  clearRendererUnresponsiveTimer();
  if (sidecarRestartTimer) {
    clearTimeout(sidecarRestartTimer);
    sidecarRestartTimer = null;
  }
  if (markdownMirrorTimer) {
    clearTimeout(markdownMirrorTimer);
    markdownMirrorTimer = null;
  }
  if (updateCheckTimer) {
    clearInterval(updateCheckTimer);
    updateCheckTimer = null;
  }
  if (updateWindowTimer) {
    clearInterval(updateWindowTimer);
    updateWindowTimer = null;
  }
  tray?.destroy();
  void (async () => {
    await stopSidecar();
    await unlink(crashMarkerPath()).catch(() => {});
    await writeDiagnostic("session.quit");
    app.quit();
  })();
});
