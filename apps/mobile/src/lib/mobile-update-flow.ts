import { findNewerMobileRelease, type MobileRelease } from "./mobile-release";

export type MobileUpdateStatus = "idle" | "checking" | "available" | "current" | "error" | "downloading" | "ready";
export type MobileUpdateKind = "install" | "ota";
export type MobileUpdateCheckState = {
  installRelease: MobileRelease | null;
  status: MobileUpdateStatus;
  updateKind: MobileUpdateKind | null;
};
export type MobileUpdateFeedback = "available" | "current" | "error" | "unsupported";

type MobileUpdateControllerOptions = {
  platform: string;
  isDevelopment: boolean;
  isExpoGo: boolean;
  otaEnabled: boolean;
  installedVersion: string | null;
  fetchRelease?: typeof fetch;
  releaseTimeoutMs?: number;
  checkOta: () => Promise<{ isAvailable: boolean }>;
  onStateChange: (state: MobileUpdateCheckState) => void;
  onFeedback: (kind: MobileUpdateFeedback, release?: MobileRelease) => void;
};

/** Shared by the provider and tests; native dependencies stay at the boundary. */
export const createMobileUpdateController = (options: MobileUpdateControllerOptions) => {
  const isSupported = !options.isDevelopment && !options.isExpoGo && (options.platform === "android" || options.otaEnabled);
  let activeCheck: Promise<void> | null = null;
  let manualRequested = false;

  return {
    isSupported,
    checkForUpdate: (userInitiated: boolean): Promise<void> => {
      if (!isSupported) {
        if (userInitiated) options.onFeedback("unsupported");
        return Promise.resolve();
      }
      manualRequested ||= userInitiated;
      if (activeCheck) return activeCheck;
      options.onStateChange({ status: "checking", installRelease: null, updateKind: null });
      activeCheck = (async () => {
        try {
          if (options.platform === "android") {
            // Never fall through to the upstream Expo project, even on failure/current.
            const release = await findNewerMobileRelease(options.installedVersion ?? "", options.fetchRelease, options.releaseTimeoutMs);
            options.onStateChange({ status: release ? "available" : "current", installRelease: release, updateKind: release ? "install" : null });
            if (manualRequested) options.onFeedback(release ? "available" : "current", release ?? undefined);
          } else {
            const result = await options.checkOta();
            options.onStateChange({ status: result.isAvailable ? "available" : "current", installRelease: null, updateKind: result.isAvailable ? "ota" : null });
            if (manualRequested) options.onFeedback(result.isAvailable ? "available" : "current");
          }
        } catch {
          options.onStateChange({ status: "error", installRelease: null, updateKind: null });
          if (manualRequested) options.onFeedback("error");
        }
      })().finally(() => {
        activeCheck = null;
        manualRequested = false;
      });
      return activeCheck;
    },
  };
};
