import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Constants from "expo-constants";
import { AppState, Linking, Platform, type AppStateStatus } from "react-native";
import * as Updates from "expo-updates";
import { Alert } from "../components/LocalizedText";
import { useMobileLocale } from "./mobile-locale";
import { getAndroidInstallUpdateSources, type MobileInstallUpdateSource, type MobileRelease } from "./mobile-release";
import { openMobileInstallUpdateSource } from "./mobile-update-destination";
import { createMobileUpdateController, type MobileUpdateFeedback, type MobileUpdateKind, type MobileUpdateStatus } from "./mobile-update-flow";
export type { MobileUpdateKind } from "./mobile-update-flow";

const FOREGROUND_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

const UPDATE_COPY = {
  "en-US": {
    availableTitle: "Update available",
    availableMessage: "EdgeEver {version} is available from this fork. The APK opens in your browser; this app does not verify downloaded bytes. Android checks package signatures separately.",
    currentTitle: "Up to date",
    currentMessage: "No newer compatible app version was found.",
    errorTitle: "Could not check for updates",
    errorMessage: "The update check failed. Your version could not be confirmed. Check your connection and try again.",
    unsupportedTitle: "Updates unavailable",
    unsupportedMessage: "Update checks are available in installed release builds, not Expo Go or development builds.",
    linkErrorTitle: "Could not open link",
    linkErrorMessage: "Check your browser settings and try again.",
    later: "Later",
  },
  "zh-CN": {
    availableTitle: "发现新版本",
    availableMessage: "此分支的 EdgeEver {version} 已发布。将在浏览器中下载 APK；本应用不会校验下载文件的字节内容。Android 的安装包签名校验是独立检查。",
    currentTitle: "已是最新版本",
    currentMessage: "未发现更新的兼容应用版本。",
    errorTitle: "无法检查更新",
    errorMessage: "检查更新失败，尚无法确认当前版本是否为最新。请检查网络连接后重试。",
    unsupportedTitle: "暂无法检查更新",
    unsupportedMessage: "检查更新仅适用于已安装的正式版，Expo Go 和开发版暂不支持。",
    linkErrorTitle: "无法打开链接",
    linkErrorMessage: "请检查浏览器设置后重试。",
    later: "稍后",
  },
  ja: {
    availableTitle: "アップデートがあります",
    availableMessage: "このフォークの EdgeEver {version} を利用できます。ブラウザーで APK をダウンロードします。このアプリはダウンロード内容を検証しません。Android によるパッケージ署名の確認は別の検証です。",
    currentTitle: "最新のバージョンです",
    currentMessage: "互換性のある新しいアプリのバージョンは見つかりませんでした。",
    errorTitle: "アップデートを確認できませんでした",
    errorMessage: "確認に失敗したため、最新のバージョンかどうか判断できません。接続を確認して再試行してください。",
    unsupportedTitle: "アップデートを確認できません",
    unsupportedMessage: "インストール済みのリリースビルドで利用できます。Expo Go や開発ビルドでは利用できません。",
    linkErrorTitle: "リンクを開けませんでした",
    linkErrorMessage: "ブラウザーの設定を確認して再試行してください。",
    later: "後で",
  },
} as const;

type MobileUpdateContextValue = {
  checkForUpdate: () => Promise<void>;
  hasUpdate: boolean;
  installedVersion: string | null;
  isSupported: boolean;
  openUpdate: () => Promise<void>;
  status: MobileUpdateStatus;
  updateKind: MobileUpdateKind | null;
};

const MobileUpdateContext = createContext<MobileUpdateContextValue>({
  checkForUpdate: async () => undefined,
  hasUpdate: false,
  installedVersion: null,
  isSupported: false,
  openUpdate: async () => undefined,
  status: "idle",
  updateKind: null,
});
const MobileUpdateAvailableContext = createContext(false);

export const MobileUpdateProvider = ({ children }: { children: ReactNode }) => {
  const { resolvedLocale } = useMobileLocale();
  const [installRelease, setInstallRelease] = useState<MobileRelease | null>(null);
  const [status, setStatus] = useState<MobileUpdateStatus>("idle");
  const [updateKind, setUpdateKind] = useState<MobileUpdateKind | null>(null);
  const lastAutomaticCheckRef = useRef(0);
  const english = resolvedLocale !== "zh-CN";
  const copy = UPDATE_COPY[resolvedLocale];
  const installedVersion = Updates.runtimeVersion ?? Constants.expoConfig?.version ?? null;
  const isExpoGo = Constants.executionEnvironment === "storeClient";

  const showLinkError = useCallback(() => {
    Alert.alert(copy.linkErrorTitle, copy.linkErrorMessage);
  }, [copy]);

  const openManualUpdateSource = useCallback(async (source: MobileInstallUpdateSource) => {
    try {
      await openMobileInstallUpdateSource(source, { linking: Linking });
    } catch {
      showLinkError();
    }
  }, [showLinkError]);

  const openInstallUpdateOptions = useCallback((release: MobileRelease) => {
    const [github] = getAndroidInstallUpdateSources(release);
    if (!github) return;
    Alert.alert(copy.availableTitle, copy.availableMessage.replace("{version}", release.version), [
      { text: copy.later, style: "cancel" },
      {
        icon: "github",
        text: resolvedLocale === "zh-CN" ? github.labelZh : resolvedLocale === "ja" ? github.labelJa : github.labelEn,
        onPress: () => { void openManualUpdateSource(github); },
      },
    ]);
  }, [copy, openManualUpdateSource, resolvedLocale]);

  const showCheckFeedback = useCallback((kind: MobileUpdateFeedback, release?: MobileRelease) => {
    if (kind === "available") {
      if (release) openInstallUpdateOptions(release);
      else Alert.alert(copy.availableTitle);
    } else if (kind === "current") {
      Alert.alert(copy.currentTitle, copy.currentMessage);
    } else if (kind === "error") {
      Alert.alert(copy.errorTitle, copy.errorMessage);
    } else {
      Alert.alert(copy.unsupportedTitle, copy.unsupportedMessage);
    }
  }, [copy, openInstallUpdateOptions]);

  const checkFeedbackRef = useRef(showCheckFeedback);
  checkFeedbackRef.current = showCheckFeedback;
  const controller = useMemo(() => createMobileUpdateController({
    platform: Platform.OS,
    isDevelopment: __DEV__,
    isExpoGo,
    otaEnabled: Updates.isEnabled,
    installedVersion,
    checkOta: () => Updates.checkForUpdateAsync(),
    onStateChange: (next) => {
      setInstallRelease(next.installRelease);
      setUpdateKind(next.updateKind);
      setStatus(next.status);
    },
    onFeedback: (kind, release) => checkFeedbackRef.current(kind, release),
  }), [installedVersion, isExpoGo]);
  const { isSupported, checkForUpdate: runCheck } = controller;

  useEffect(() => {
    const attemptAutomaticCheck = () => {
      if (Date.now() - lastAutomaticCheckRef.current < FOREGROUND_CHECK_INTERVAL_MS) {
        return;
      }
      lastAutomaticCheckRef.current = Date.now();
      void runCheck(false);
    };
    const timer = setTimeout(attemptAutomaticCheck, 1_500);
    const subscription = AppState.addEventListener("change", (nextState: AppStateStatus) => {
      if (nextState === "active") {
        attemptAutomaticCheck();
      }
    });

    return () => {
      clearTimeout(timer);
      subscription.remove();
    };
  }, [runCheck]);

  const openUpdate = useCallback(async () => {
    if (updateKind === "install") {
      if (Platform.OS !== "android" || !installRelease) {
        return;
      }
      openInstallUpdateOptions(installRelease);
      return;
    }

    if (Platform.OS === "android" || updateKind !== "ota" || !isSupported) {
      return;
    }

    try {
      if (status === "ready") {
        await Updates.reloadAsync();
        return;
      }

      setStatus("downloading");
      const result = await Updates.fetchUpdateAsync();
      if (!result.isNew) {
        setUpdateKind(null);
        setStatus("idle");
        if (english) {
          Alert.alert("No update", "No downloadable in-app update was found.");
        } else {
          Alert.alert("暂无更新", "没有可下载的应用内更新。");
        }
        return;
      }

      setStatus("ready");
      Alert.alert(
        english ? "Update ready" : "更新已就绪",
        english ? "Restart now to apply the update." : "重启后即可应用更新。",
        [
          {
            text: english ? "Later" : "稍后",
            style: "cancel",
          },
          {
            text: english ? "Restart" : "立即重启",
            onPress: () => {
              void Updates.reloadAsync();
            },
          },
        ]
      );
    } catch {
      setStatus("available");
      Alert.alert(
        english ? "Update failed" : "更新失败",
        english
          ? "Could not download the in-app update. Try again later."
          : "无法下载应用内更新，请稍后再试。"
      );
    }
  }, [english, installRelease, isSupported, openInstallUpdateOptions, status, updateKind]);

  const hasUpdate = status === "available" || status === "ready" || status === "downloading";
  const value = useMemo<MobileUpdateContextValue>(
    () => ({
      checkForUpdate: () => {
        return runCheck(true);
      },
      hasUpdate,
      installedVersion,
      isSupported,
      openUpdate,
      status,
      updateKind,
    }),
    [hasUpdate, installedVersion, isSupported, openUpdate, runCheck, status, updateKind]
  );

  return (
    <MobileUpdateAvailableContext.Provider value={hasUpdate}>
      <MobileUpdateContext.Provider value={value}>{children}</MobileUpdateContext.Provider>
    </MobileUpdateAvailableContext.Provider>
  );
};

export const useMobileUpdate = () => useContext(MobileUpdateContext);
export const useMobileUpdateAvailable = () => useContext(MobileUpdateAvailableContext);
