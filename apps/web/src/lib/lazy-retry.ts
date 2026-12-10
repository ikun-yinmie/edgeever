import { createElement, lazy, useRef, useState, type ComponentType } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { RefreshBlockedError, safeRefreshRegistry } from "./safe-refresh";
import { applyAvailableServiceWorker } from "./pwa-update-notice";

const ChunkLoadFailure = () => {
  const { t } = useTranslation();
  const [failure, setFailure] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  const refresh = async () => {
    if (pendingRef.current) return;
    pendingRef.current = true; setPending(true); setFailure(null);
    try {
      await safeRefreshRegistry.run(async (assertSafe) => {
        await applyAvailableServiceWorker();
        await assertSafe();
        window.location.reload();
      });
    } catch (error) { setFailure(error instanceof RefreshBlockedError ? error.reason : "failed"); }
    finally { pendingRef.current = false; setPending(false); }
  };
  return createElement("section", { role: "status", "data-testid": "chunk-load-failure", className: "m-4 rounded-lg border border-amber-200 bg-card p-4 text-sm text-slate-700" },
    createElement("p", null, t("announcement.resourceFailed")),
    failure ? createElement("p", { role: "alert", className: "mt-2 text-rose-700" }, t(`announcement.${failure}`)) : null,
    createElement(Button, { type: "button", size: "sm", className: "mt-3", disabled: pending, onClick: () => void refresh() }, t(pending ? "announcement.refreshing" : failure ? "announcement.retry" : "announcement.refresh")),
  );
};

/**
 * Keep the workspace mounted on chunk failures, including its live editor and
 * sync guard. A stale chunk does not authorize discarding any input. Recovery
 * requires the user's action and the same save/sync handshake as a PWA update.
 */
export const lazyWithChunkRetry = <T extends ComponentType<any>>(
  _flag: string,
  loader: () => Promise<{ default: T }>,
) =>
  lazy(async (): Promise<{ default: T }> => {
    try {
      return await loader();
    } catch { return { default: ChunkLoadFailure as unknown as T }; }
  });
