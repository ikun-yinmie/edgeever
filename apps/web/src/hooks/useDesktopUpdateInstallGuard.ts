import { useEffect, useRef } from "react";
import { isBrowserOffline } from "@/lib/network-status";
import { captureEditorUpdateCheckpoint, flushEditorBeforeUpdateInstall } from "@/lib/update-install-flush";
import { readWebRefreshState } from "@/lib/refresh-state";
import { promoteRefreshDrafts } from "@/lib/refresh-drafts";

type UpdateInstallPreparation = {
  ok: boolean;
  reason?: string | null;
  pending?: number;
  canCommit?: () => boolean;
};

/**
 * Desktop installs ask the renderer to persist the active draft, push every
 * queued local change to the server, and confirm the queue is empty. If any
 * step fails the main process cancels the restart instead of risking notes
 * that only exist locally.
 */
export const useDesktopUpdateInstallGuard = (runQueuedSync: () => Promise<void>, scope: string) => {
  const runQueuedSyncRef = useRef(runQueuedSync);

  useEffect(() => {
    runQueuedSyncRef.current = runQueuedSync;
  }, [runQueuedSync]);

  useEffect(() => {
    const bridge = window.edgeeverDesktop;
    if (!bridge?.isAvailable || !bridge.onUpdateInstallPrepare) return;
    let mounted = true;
    const stop = bridge.onUpdateInstallPrepare(async (): Promise<UpdateInstallPreparation> => {
      try {
        await flushEditorBeforeUpdateInstall();
        if (!mounted) return { ok: false, reason: "sync-pending", pending: 0 };
        const assertEditorUnchanged = captureEditorUpdateCheckpoint();
        if (isBrowserOffline()) {
          return { ok: false, reason: "offline", pending: 0 };
        }
        const acknowledgeDrafts = await promoteRefreshDrafts(scope);
        if (!mounted) return { ok: false, reason: "sync-pending", pending: 0 };
        assertEditorUnchanged();
        await runQueuedSyncRef.current();
        assertEditorUnchanged();
        if (!mounted) return { ok: false, reason: "sync-pending", pending: 0 };
        await acknowledgeDrafts();
        const { getDesktopSyncSummary } = await import("@/lib/desktop-sync");
        const summary = await getDesktopSyncSummary();
        const web = await readWebRefreshState(scope);
        assertEditorUnchanged();
        if (!mounted) return { ok: false, reason: "sync-pending", pending: 0 };
        if (isBrowserOffline()) return { ok: false, reason: "offline", pending: 0 };
        if (summary.total === 0 && web.summary.total === 0 && web.unqueuedDrafts === 0) {
          return { ok: true, reason: null, pending: 0, canCommit: () => {
            if (!mounted || isBrowserOffline()) return false;
            try { assertEditorUnchanged(); return true; } catch { return false; }
          } };
        }
        return {
          ok: false,
          reason: summary.conflict > 0 || web.summary.conflict > 0 ? "sync-conflict" : "sync-pending",
          pending: summary.total + web.summary.total + web.unqueuedDrafts,
        };
      } catch {
        return { ok: false, reason: "sync-failed", pending: 0 };
      }
    });
    return () => { mounted = false; stop(); };
  }, [scope]);
};
