import { useEffect, useRef, useState } from "react";
import { RefreshCw, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { PWA_UPDATE_NOTICE_EVENT, applyAvailableServiceWorker, type PwaUpdateNoticeEvent } from "@/lib/pwa-update-notice";
import { RefreshBlockedError, safeRefreshRegistry } from "@/lib/safe-refresh";
import { recordAnnouncementRefresh } from "@/lib/announcement-notice";
import { getActiveSyncScope } from "@/lib/sync-preferences";

/** Browser and installed PWA share the same consent and data-safety boundary. */
export const PwaUpdateNotice = () => {
  const { t } = useTranslation();
  const [visible, setVisible] = useState(false);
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
  const refresh = async () => {
    if (pendingRef.current) return;
    pendingRef.current = true; setPending(true); setFailure(null);
    try {
      await safeRefreshRegistry.run(async (assertSafe) => {
        await applyAvailableServiceWorker();
        await assertSafe();
        recordAnnouncementRefresh(window.sessionStorage, getActiveSyncScope() ?? "web", { version: __EDGEEVER_APP_VERSION__, revision: null });
        window.location.reload();
      });
    } catch (error) { setFailure(error instanceof RefreshBlockedError ? error.reason : "failed"); }
    finally { pendingRef.current = false; setPending(false); }
  };
  if (!visible) return null;
  return <section role="status" aria-label={t("pwa.readyTitle")} className="fixed inset-x-3 top-[max(1rem,env(safe-area-inset-top))] z-[80] rounded-lg border border-slate-200 bg-card p-4 text-slate-900 shadow-xl sm:left-auto sm:right-5 sm:w-96">
    <div className="flex items-center gap-2">
      <RefreshCw className="h-4 w-4" aria-hidden="true" />
      <h2 className="flex-1 text-sm font-semibold">{t("pwa.readyTitle")}</h2>
      <Button size="icon" variant="ghost" className="h-6 w-6 p-0" aria-label={t("pwa.closeNotice")} onClick={() => setVisible(false)} disabled={pending}><X className="h-4 w-4" /></Button>
    </div>
    <p className="mt-2 text-xs text-slate-500">{t("announcement.refreshHint")}</p>
    {failure ? <p className="mt-2 text-xs text-rose-700" role="alert">{t(`announcement.${failure}`)}</p> : null}
    <Button className="mt-3" size="sm" disabled={pending} onClick={() => void refresh()}>{t(pending ? "announcement.refreshing" : failure ? "announcement.retry" : "announcement.refresh")}</Button>
  </section>;
};
