import { useEffect, useRef, useState } from "react";
import { RefreshCw, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { matchPath, useLocation } from "react-router";
import { Button } from "@/components/ui/button";
import { PWA_UPDATE_NOTICE_EVENT, applyAvailableServiceWorker, type PwaUpdateNoticeEvent } from "@/lib/pwa-update-notice";
import { RefreshBlockedError, safeRefreshRegistry } from "@/lib/safe-refresh";
import { recordAnnouncementRefresh } from "@/lib/announcement-notice";
import { getActiveSyncScope } from "@/lib/sync-preferences";

/** Browser and installed PWA share the same consent and data-safety boundary. */
export const PwaUpdateNotice = () => {
  const { t } = useTranslation();
  const location = useLocation();
  const { pathname } = location;
  const routeGeneration = useRef({ location, value: 0 });
  if (routeGeneration.current.location !== location) routeGeneration.current = { location, value: routeGeneration.current.value + 1 };
  const publicShare = Boolean(matchPath("/share/:token", pathname) || matchPath("/share/:token/linked/:memoId", pathname));
  const [visible, setVisible] = useState(false);
  const [latestVersion, setLatestVersion] = useState<string | null>(null);
  const [versionLoading, setVersionLoading] = useState(false);
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  const [failure, setFailure] = useState<string | null>(null);
  useEffect(() => {
    const handle = (event: Event) => {
      if ((event as PwaUpdateNoticeEvent).detail.kind === "reload-required") setVisible(true);
    };
    window.addEventListener(PWA_UPDATE_NOTICE_EVENT, handle);
    return () => window.removeEventListener(PWA_UPDATE_NOTICE_EVENT, handle);
  }, []);
  useEffect(() => {
    if (!visible) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 10_000);
    let active = true;
    setVersionLoading(true);
    setLatestVersion(null);
    // This is the connected instance's deployed release, not GitHub's latest.
    void fetch("/api/release", { cache: "no-store", credentials: "omit", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("Release unavailable");
        const release: unknown = await response.json();
        if (!release || typeof release !== "object" || !("version" in release) ||
          typeof release.version !== "string" || release.version.length > 100 ||
          !/^v?\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]+)?$/.test(release.version)) throw new Error("Invalid release");
        if (active) setLatestVersion(release.version);
      })
      .catch(() => { /* Version lookup must not prevent a user-requested refresh. */ })
      .finally(() => { window.clearTimeout(timer); if (active) setVersionLoading(false); });
    return () => { active = false; window.clearTimeout(timer); controller.abort(); };
  }, [visible]);
  const refresh = async () => {
    if (pendingRef.current) return;
    pendingRef.current = true; setPending(true); setFailure(null);
    const generation = routeGeneration.current.value;
    const assertSamePage = () => { if (routeGeneration.current.value !== generation) throw new RefreshBlockedError("blocked"); };
    let applyingWorker = false;
    try {
      if (publicShare) {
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
        recordAnnouncementRefresh(window.sessionStorage, getActiveSyncScope() ?? "web", { version: __EDGEEVER_APP_VERSION__, revision: null });
        window.location.reload();
      });
    } catch (error) { setFailure(error instanceof RefreshBlockedError ? error.reason : applyingWorker || publicShare ? "updateFailed" : "failed"); }
    finally { pendingRef.current = false; setPending(false); }
  };
  if (!visible) return null;
  return <section role="status" aria-label={t("pwa.readyTitle")} className="fixed inset-x-3 top-[max(1rem,env(safe-area-inset-top))] z-[80] rounded-lg border border-slate-200 bg-card p-4 text-slate-900 shadow-xl sm:left-auto sm:right-5 sm:w-96">
    <div className="flex items-center gap-2">
      <RefreshCw className="h-4 w-4" aria-hidden="true" />
      <h2 className="flex-1 text-sm font-semibold">{t("pwa.readyTitle")}</h2>
      <Button size="icon" variant="ghost" className="h-6 w-6 p-0" aria-label={t("pwa.closeNotice")} onClick={() => setVisible(false)} disabled={pending}><X className="h-4 w-4" /></Button>
    </div>
    <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs text-slate-500">
      <dt>{t("desktopUpdate.currentVersion")}</dt><dd className="break-all">{__EDGEEVER_APP_VERSION__}</dd>
      <dt>{t("desktopUpdate.latestVersion")}</dt><dd className="break-all">{latestVersion ?? t(versionLoading ? "common.loading" : "pwa.versionUnavailable")}</dd>
    </dl>
    <p className="mt-2 text-xs text-slate-500">{t(publicShare ? "pwa.readyDescription" : "announcement.refreshHint")}</p>
    {failure ? <p className="mt-2 text-xs text-rose-700" role="alert">{t(failure === "updateFailed" ? "pwa.updateFailed" : `announcement.${failure}`)}</p> : null}
    <Button className="mt-3" size="sm" disabled={pending} onClick={() => void refresh()}>{t(publicShare ? pending ? "pwa.checkingTitle" : "pwa.refreshNow" : pending ? "announcement.refreshing" : failure ? "announcement.retry" : "announcement.refresh")}</Button>
  </section>;
};
