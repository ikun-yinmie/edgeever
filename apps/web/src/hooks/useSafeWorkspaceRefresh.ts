import { useEffect, useRef } from "react";
import { safeRefreshRegistry, prepareSafeRefresh, RefreshBlockedError } from "@/lib/safe-refresh";
import { captureEditorUpdateCheckpoint, flushEditorBeforeUpdateInstall } from "@/lib/update-install-flush";
import { isBrowserOffline } from "@/lib/network-status";
import { readWebRefreshState } from "@/lib/refresh-state";
import { promoteRefreshDrafts } from "@/lib/refresh-drafts";

export const useSafeWorkspaceRefresh = (scope: string, sync: () => Promise<void>) => {
  const syncRef = useRef(sync);
  syncRef.current = sync;
  useEffect(() => {
    let mounted = true;
    const assertMounted = () => { if (!mounted) throw new RefreshBlockedError("blocked"); };
    const stop = safeRefreshRegistry.register(() => prepareSafeRefresh({
    flush: flushEditorBeforeUpdateInstall,
    captureEditor: captureEditorUpdateCheckpoint,
    sync: async () => {
      assertMounted();
      const acknowledgeDrafts = await promoteRefreshDrafts(scope);
      assertMounted();
      await syncRef.current();
      assertMounted();
      await acknowledgeDrafts();
    },
    isOffline: isBrowserOffline,
    readState: async () => {
      const web = await readWebRefreshState(scope);
      if (!window.edgeeverDesktop?.isAvailable) return web;
      const { getDesktopSyncSummary } = await import("@/lib/desktop-sync");
      const desktop = await getDesktopSyncSummary();
      return { summary: {
        total: desktop.total + web.summary.total,
        conflict: desktop.conflict + web.summary.conflict,
        error: desktop.error + web.summary.error,
      }, unqueuedDrafts: web.unqueuedDrafts };
    },
    }));
    return () => { mounted = false; stop(); };
  }, [scope]);
};
