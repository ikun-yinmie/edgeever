import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { DEFAULT_ANNOUNCEMENT_REFRESH_TOAST_SECONDS } from "@edgeever/shared";
import { Megaphone, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
const SystemInfoDialog = lazy(() => import("@/components/SystemInfoDialog").then((module) => ({ default: module.SystemInfoDialog })));
import { api } from "@/lib/api";
import { consumeAnnouncementRefresh, isAnnouncementClientUpdateNeeded, recordAnnouncementRefresh } from "@/lib/announcement-notice";
import { RefreshBlockedError, safeRefreshRegistry } from "@/lib/safe-refresh";
import { applyAvailableServiceWorker } from "@/lib/pwa-update-notice";

export const InstanceAnnouncementNotice = ({ scope }: { scope: string }) => {
  const { t } = useTranslation();
  const desktop = window.edgeeverDesktop?.isAvailable === true;
  const announcementQuery = useQuery({
    queryKey: ["instance-announcement", scope], queryFn: () => api.getInstanceAnnouncement(),
    refetchInterval: 60_000, refetchOnWindowFocus: "always", refetchOnReconnect: "always", retry: 1,
  });
  const installedQuery = useQuery({
    queryKey: ["announcement-installed-client"], queryFn: () => window.edgeeverDesktop!.systemInfo(), enabled: desktop,
    staleTime: Infinity,
  });
  const installedVersion = desktop ? installedQuery.data?.appVersion : __EDGEEVER_APP_VERSION__;
  const [dismissedRevision, setDismissedRevision] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [success, setSuccess] = useState<{ kind: "refreshed" | "upgraded"; version: string } | null>(null);
  const [systemInfoOpen, setSystemInfoOpen] = useState(false);
  const announcement = announcementQuery.data?.announcement ?? null;
  const refreshToastSeconds = announcementQuery.data?.refreshToastSeconds ?? DEFAULT_ANNOUNCEMENT_REFRESH_TOAST_SECONDS;
  const receiptConsumed = useRef(false);
  useEffect(() => {
    if (receiptConsumed.current || !installedVersion) return;
    receiptConsumed.current = true;
    try {
      const receipt = consumeAnnouncementRefresh(desktop ? window.localStorage : window.sessionStorage, scope, installedVersion, { native: desktop });
      if (receipt && (!desktop || receipt.kind === "upgraded")) setSuccess(receipt);
    } catch { /* Restricted storage must not prevent reading notices. */ }
  }, [desktop, installedVersion, scope]);
  useEffect(() => { setFailure(null); }, [announcement?.revision]);
  useEffect(() => {
    if (!success) return;
    const timer = window.setTimeout(() => setSuccess(null), Math.max(0, refreshToastSeconds) * 1000);
    return () => window.clearTimeout(timer);
  }, [success, refreshToastSeconds]);
  const updateNeeded = Boolean(installedVersion && isAnnouncementClientUpdateNeeded(installedVersion, announcement?.clientVersion ?? null));
  const visible = Boolean(announcement && announcement.revision !== dismissedRevision);
  const act = async () => {
    if (pendingRef.current) return;
    pendingRef.current = true; setPending(true); setFailure(null);
    try {
      if (desktop) {
        // Opening update information does not unmount the editor, download,
        // install or restart. Its existing install action owns the save guard.
        if (installedVersion) recordAnnouncementRefresh(window.localStorage, scope, { version: installedVersion, revision: announcement?.revision ?? null });
        setSystemInfoOpen(true);
      } else {
        await safeRefreshRegistry.run(async (assertSafe) => {
          await applyAvailableServiceWorker();
          await assertSafe();
          recordAnnouncementRefresh(window.sessionStorage, scope, { version: __EDGEEVER_APP_VERSION__, revision: announcement?.revision ?? null });
          window.location.reload();
        });
      }
    } catch (error) { setFailure(error instanceof RefreshBlockedError ? error.reason : "failed"); }
    finally { pendingRef.current = false; setPending(false); }
  };
  return <>
    {success ? <div role="status" className="fixed inset-x-4 top-[max(1rem,env(safe-area-inset-top))] z-[85] rounded-lg border border-emerald-200 bg-card p-3 text-sm text-emerald-800 shadow-lg sm:left-auto sm:w-96">
      {t(`announcement.${success.kind}`, { version: success.version })}
    </div> : null}
    {visible && announcement ? <section
      aria-label={t("announcement.title")} data-testid="instance-announcement"
      className="fixed inset-x-3 bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-[70] max-h-[55dvh] overflow-auto rounded-xl border border-emerald-200 bg-card p-4 text-slate-900 shadow-xl sm:bottom-5 sm:left-auto sm:right-5 sm:w-[25rem]"
    >
      <div className="flex items-start gap-2">
        <Megaphone className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" aria-hidden="true" />
        <h2 className="min-w-0 flex-1 break-words text-sm font-semibold">{announcement.title || t("announcement.title")}</h2>
        <Button aria-label={t("announcement.close")} className="h-6 w-6 shrink-0 p-0" size="icon" variant="ghost" disabled={pending}
          onClick={() => setDismissedRevision(announcement.revision)}><X className="h-4 w-4" /></Button>
      </div>
      <p className="mt-2 max-h-[25dvh] overflow-auto whitespace-pre-wrap break-words text-sm leading-relaxed">{announcement.content}</p>
      {!desktop || updateNeeded ? <p className="mt-3 text-xs leading-relaxed text-slate-500">{t(desktop ? "announcement.clientHint" : "announcement.refreshHint")}</p> : null}
      {failure ? <p className="mt-3 text-xs text-rose-700" role="alert">{t(`announcement.${failure}`)}</p> : null}
      <div className="mt-3 flex flex-wrap gap-2">
        {!desktop || updateNeeded ? <Button size="sm" disabled={pending} onClick={() => void act()}>
          {t(pending ? "announcement.refreshing" : desktop ? "announcement.updateClient" : failure ? "announcement.retry" : "announcement.refresh")}
        </Button> : null}
        <Button size="sm" variant="ghost" disabled={pending} onClick={() => setDismissedRevision(announcement.revision)}>{t("announcement.later")}</Button>
      </div>
    </section> : null}
    {desktop && systemInfoOpen ? <Suspense fallback={null}><SystemInfoDialog open={systemInfoOpen} onOpenChange={setSystemInfoOpen} /></Suspense> : null}
  </>;
};
