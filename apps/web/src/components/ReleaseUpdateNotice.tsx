import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { RefreshCw, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import {
  PWA_UPDATE_NOTICE_EVENT,
  applyAvailableServiceWorker,
} from "@/lib/pwa-update-notice";
import {
  formatReleaseNoticeVersions,
  hasSeenReleaseNoticeOnDevice,
  markReleaseNoticeSeenOnDevice,
  shouldShowReleaseNotice,
  type ReleaseNoticeSurface,
} from "@/lib/release-notice";
import { RefreshBlockedError, safeRefreshRegistry } from "@/lib/safe-refresh";
import { recordAnnouncementRefresh } from "@/lib/announcement-notice";
import { getActiveSyncScope } from "@/lib/sync-preferences";

const isDesktopClient = () => typeof window !== "undefined" && window.edgeeverDesktop?.isAvailable === true;
const runningRelease = { version: __EDGEEVER_APP_VERSION__, build: __EDGEEVER_BUILD_ID__ };
const currentRouteKey = () =>
  typeof window === "undefined" ? "" : `${window.location.pathname}${window.location.search}${window.location.hash}`;

/** Time-boxed, once-per-account (or per-computer on shares) release notice. */
export const ReleaseUpdateNotice = ({ surface }: { surface: ReleaseNoticeSurface }) => {
  const { t } = useTranslation();
  const desktop = isDesktopClient();
  const noticeQuery = useQuery({
    queryKey: ["release-notice"],
    queryFn: () => api.getReleaseNotice(),
    enabled: !desktop,
    staleTime: 0,
    retry: 1,
    refetchInterval: (query) => (query.state.data?.active ? 60_000 : 5 * 60_000),
    refetchOnWindowFocus: "always",
    refetchOnReconnect: "always",
  });
  const refetch = noticeQuery.refetch;
  useEffect(() => {
    if (desktop) return;
    const handle = () => { void refetch(); };
    window.addEventListener(PWA_UPDATE_NOTICE_EVENT, handle);
    return () => window.removeEventListener(PWA_UPDATE_NOTICE_EVENT, handle);
  }, [desktop, refetch]);

  const status = noticeQuery.data;
  const releaseKey = status?.release.releaseKey ?? null;
  const deviceSeen = releaseKey ? hasSeenReleaseNoticeOnDevice(releaseKey) : false;
  const [shownKey, setShownKey] = useState<string | null>(null);
  const [hiddenKey, setHiddenKey] = useState<string | null>(null);
  const markedRef = useRef<string | null>(null);
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  const [failure, setFailure] = useState<string | null>(null);

  const eligible = Boolean(
    !desktop
    && status
    && releaseKey
    && hiddenKey !== releaseKey
    && shouldShowReleaseNotice({ status, surface, deviceSeen, client: runningRelease }),
  );

  useEffect(() => {
    if (eligible && releaseKey) setShownKey(releaseKey);
  }, [eligible, releaseKey]);

  const visible = Boolean(
    !desktop
    && status?.active
    && releaseKey
    && shownKey === releaseKey
    && hiddenKey !== releaseKey,
  );

  useEffect(() => {
    if (!visible || !releaseKey || !status) return;
    markReleaseNoticeSeenOnDevice(releaseKey);
    if (markedRef.current === releaseKey) return;
    markedRef.current = releaseKey;
    if (status.authenticated) {
      void api.markReleaseNoticeSeen().catch(() => {
        // The device mark still prevents a repeated notice this visit.
      });
    }
  }, [visible, releaseKey, status]);

  useEffect(() => {
    if (!visible || !releaseKey || !status) return;
    const timer = window.setTimeout(() => setHiddenKey(releaseKey), Math.max(0, status.remainingMs));
    return () => window.clearTimeout(timer);
  }, [visible, releaseKey, status]);

  useEffect(() => {
    setFailure(null);
  }, [releaseKey]);

  const refresh = async () => {
    if (pendingRef.current) return;
    pendingRef.current = true;
    setPending(true);
    setFailure(null);
    const routeKey = currentRouteKey();
    const assertSamePage = () => {
      if (currentRouteKey() !== routeKey) throw new RefreshBlockedError("blocked");
    };
    let applyingWorker = false;
    try {
      if (surface === "share") {
        applyingWorker = true;
        await applyAvailableServiceWorker();
        applyingWorker = false;
        assertSamePage();
        window.location.reload();
        return;
      }
      await safeRefreshRegistry.run(async (assertSafe) => {
        applyingWorker = true;
        await applyAvailableServiceWorker();
        applyingWorker = false;
        await assertSafe();
        assertSamePage();
        recordAnnouncementRefresh(window.sessionStorage, getActiveSyncScope() ?? "web", {
          version: __EDGEEVER_APP_VERSION__,
          revision: null,
        });
        window.location.reload();
      });
    } catch (error) {
      setFailure(error instanceof RefreshBlockedError ? error.reason : applyingWorker || surface === "share" ? "updateFailed" : "failed");
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  };

  if (!visible || !status || !releaseKey) return null;
  const publicShare = surface === "share";
  const versions = formatReleaseNoticeVersions(status, runningRelease);

  return (
    <section
      role="status"
      aria-label={t("pwa.readyTitle")}
      className="fixed inset-x-3 top-[max(1rem,env(safe-area-inset-top))] z-[80] rounded-lg border border-slate-200 bg-card p-4 text-slate-900 shadow-xl sm:left-auto sm:right-5 sm:w-96"
    >
      <div className="flex items-center gap-2">
        <RefreshCw className="h-4 w-4" aria-hidden="true" />
        <h2 className="flex-1 text-sm font-semibold">{t("pwa.readyTitle")}</h2>
        <Button
          size="icon"
          variant="ghost"
          className="h-6 w-6 p-0"
          aria-label={t("pwa.closeNotice")}
          onClick={() => setHiddenKey(releaseKey)}
        >
          <X className="h-4 w-4" />
        </Button>
      </div>
      <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs text-slate-500">
        <dt>{t("desktopUpdate.currentVersion")}</dt>
        <dd className="break-all">{versions.current}</dd>
        <dt>{t("desktopUpdate.latestVersion")}</dt>
        <dd className="break-all">{versions.latest}</dd>
      </dl>
      <p className="mt-2 text-xs text-slate-500">{t(publicShare ? "pwa.readyDescription" : "announcement.refreshHint")}</p>
      {failure ? (
        <p className="mt-2 text-xs text-rose-700" role="alert">
          {t(failure === "updateFailed" ? "pwa.updateFailed" : `announcement.${failure}`)}
        </p>
      ) : null}
      <Button className="mt-3" size="sm" disabled={pending} onClick={() => void refresh()}>
        {t(publicShare
          ? pending ? "pwa.checkingTitle" : "pwa.refreshNow"
          : pending ? "announcement.refreshing" : failure ? "announcement.retry" : "announcement.refresh")}
      </Button>
    </section>
  );
};
