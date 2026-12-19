import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, CloudDownload, CloudUpload, LoaderCircle, MessageSquare, RefreshCw, RotateCcw, Trash2 } from "lucide-react";
import type { DesktopOutboxItem, MemoDetail, Notebook } from "@edgeever/shared";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { LoadingIndicator } from "@/components/ui/LoadingIndicator";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { AppConfirmDialog } from "@/components/dialogs/ConfirmDialogs";
import { FeedbackDialog } from "@/components/settings/FeedbackDialog";
import { SyncControlCard } from "@/components/settings/SyncControlCard";
import { api, getConfiguredDesktopApiBaseUrl } from "@/lib/api";
import {
  createDesktopSyncDiagnosticText,
  DesktopMemoUploadError,
  discardDesktopSyncIssue,
  forceUploadDesktopSyncIssue,
  getDesktopSyncIssues,
  prepareDesktopMemoUpload,
  pullEverythingFromServer,
  recoverDesktopMemoUpdate,
  retryDesktopSyncIssue,
  uploadEverythingToServer,
  type DesktopGlobalSyncIssue,
  type DesktopMemoUpload,
  type DesktopSyncIssueMemo,
  type DesktopMaintenanceProgress,
  type DesktopUploadAllResult,
} from "@/lib/desktop-sync";
import { getClientRuntimeDiagnostics } from "@/lib/system-diagnostics";
import { flushEditorBeforeUpdateInstall } from "@/lib/update-install-flush";
import { promoteRefreshDrafts } from "@/lib/refresh-drafts";
import type { DesktopWebRefreshState } from "@/hooks/useDesktopSyncPresentation";

const isRecoverableMissingMemo = (item: DesktopOutboxItem) => item.kind === "memo.update"
  && item.status === "error"
  && (item.lastErrorCode === "memo_not_found" || /memo not found/i.test(item.lastError ?? ""));

const operationLabelKey = (kind: DesktopOutboxItem["kind"]) => `notebookPane.syncDetails.operations.${kind.replaceAll(".", "_")}`;

export type DesktopMemoUploadProps = {
  currentMemo: Pick<MemoDetail, "id" | "title"> | null;
  onMemoUploaded: (memo: MemoDetail) => Promise<void>;
};

export const DesktopSyncIssuesDialog = ({
  currentMemo,
  onMemoUploaded,
  isOnline,
  isSyncing,
  pushPaused,
  notebooks,
  onOpenChange,
  onSyncNow,
  open,
  syncScope,
  accountId,
  accountType,
  authRequired,
  demoMode,
  webRefreshState,
}: DesktopMemoUploadProps & {
  isOnline: boolean;
  isSyncing: boolean;
  pushPaused: boolean;
  notebooks: Notebook[];
  onOpenChange: (open: boolean) => void;
  onSyncNow: () => Promise<void> | void;
  open: boolean;
  syncScope: string;
  accountId?: string | null;
  accountType?: "user" | "group";
  authRequired: boolean;
  demoMode: boolean;
  webRefreshState: DesktopWebRefreshState;
}) => {
  const { i18n, t } = useTranslation();
  const [items, setItems] = useState<DesktopOutboxItem[]>([]);
  const [memosByItemId, setMemosByItemId] = useState<Record<number, DesktopSyncIssueMemo[]>>({});
  const [globalIssue, setGlobalIssue] = useState<DesktopGlobalSyncIssue | null>(null);
  const [loading, setLoading] = useState(false);
  const [workingId, setWorkingId] = useState<number | null>(null);
  const [workingGlobal, setWorkingGlobal] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [recovering, setRecovering] = useState<DesktopOutboxItem | null>(null);
  const [discarding, setDiscarding] = useState<DesktopOutboxItem | null>(null);
  const [uploadingConflict, setUploadingConflict] = useState<DesktopOutboxItem | null>(null);
  const [recoveryNotebookId, setRecoveryNotebookId] = useState("");
  const [maintenanceBusy, setMaintenanceBusy] = useState<"pull" | "upload" | "drafts" | null>(null);
  const [maintenanceProgress, setMaintenanceProgress] = useState<DesktopMaintenanceProgress | null>(null);
  const [pullConfirm, setPullConfirm] = useState(false);
  const [uploadConfirm, setUploadConfirm] = useState(false);
  const [uploadResult, setUploadResult] = useState<DesktopUploadAllResult | null>(null);
  const [reporting, setReporting] = useState(false);
  const [pendingUpload, setPendingUpload] = useState<DesktopMemoUpload | null>(null);
  const [memoBusy, setMemoBusy] = useState<"checking" | "uploading" | null>(null);
  const [memoError, setMemoError] = useState<Error | null>(null);
  const [uploadedMemo, setUploadedMemo] = useState<DesktopMemoUploadProps["currentMemo"]>(null);
  const memoUploadInFlight = useRef(false);
  const memoUploadRow = useRef<HTMLDivElement>(null);
  const busy = workingId !== null || workingGlobal || maintenanceBusy !== null || memoBusy !== null;
  const hasWebWork = webRefreshState.status === "ready"
    && (webRefreshState.summary.total > 0 || webRefreshState.unqueuedDrafts > 0);
  const webWorkCount = webRefreshState.summary.total + webRefreshState.unqueuedDrafts;
  const uploadBlocked = !currentMemo ? t("notebookPane.syncDetails.openPersonalMemo")
    : !isOnline ? t("notebookPane.sync.offline")
    : pushPaused ? t("syncControl.statusPush")
    : isSyncing ? t("notebookPane.sync.syncing") : null;
  const uploadPlan = open && isOnline && !pushPaused && pendingUpload?.memoId === currentMemo?.id ? pendingUpload : null;
  useEffect(() => {
    if (pendingUpload && !uploadPlan) setPendingUpload(null);
  }, [pendingUpload, uploadPlan]);
  useEffect(() => {
    setMemoError(null);
    setUploadedMemo(null);
  }, [currentMemo?.id, syncScope]);
  useEffect(() => {
    if (memoBusy || memoError || uploadedMemo) memoUploadRow.current?.scrollIntoView({ block: "nearest" });
  }, [memoBusy, memoError, uploadedMemo]);
  const instanceUrl = getConfiguredDesktopApiBaseUrl();
  const healthQuery = useQuery({
    queryKey: ["instance-health", instanceUrl],
    queryFn: async () => {
      const startedAt = performance.now();
      const health = await api.getInstanceHealth();
      return { health, latencyMs: Math.max(0, Math.round(performance.now() - startedAt)) };
    },
    enabled: open && Boolean(instanceUrl),
    staleTime: 60 * 1000,
    retry: 1,
  });
  const clientRuntimeQuery = useQuery({
    queryKey: ["system-info-client-runtime"],
    queryFn: getClientRuntimeDiagnostics,
    enabled: open,
    staleTime: Number.POSITIVE_INFINITY,
    retry: 1,
  });
  const releaseQuery = useQuery({
    queryKey: ["instance-release", instanceUrl],
    queryFn: () => api.getInstanceRelease(),
    enabled: open && Boolean(instanceUrl),
    staleTime: 5 * 60 * 1000,
    retry: 1,
  });

  const availableNotebooks = notebooks;
  const notebookPaths = useMemo(() => {
    const byId = new Map(notebooks.map((notebook) => [notebook.id, notebook]));
    return new Map(notebooks.map((notebook) => {
      const names: string[] = [];
      for (let current: Notebook | undefined = notebook; current; current = current.parentId ? byId.get(current.parentId) : undefined) {
        names.unshift(current.name);
      }
      return [notebook.id, names.join(" / ")];
    }));
  }, [notebooks]);
  const dateTimeFormatter = useMemo(
    () => new Intl.DateTimeFormat(i18n.language, { dateStyle: "short", timeStyle: "medium" }),
    [i18n.language],
  );
  // The sync report reuses the in-app feedback dialog, so the diagnostics that
  // used to prefill a GitHub issue are attached to the submitted email instead.
  const reportDiagnostics = useMemo(() => ({
    clientRuntime: clientRuntimeQuery.data,
    instance: healthQuery.data?.health,
    instanceVersion: releaseQuery.data?.version,
    instanceUrl,
  }), [clientRuntimeQuery.data, healthQuery.data?.health, instanceUrl, releaseQuery.data?.version]);
  const reportDiagnosticText = useMemo(() => (items.length > 0 || globalIssue
    ? [
      `## ${t("notebookPane.syncDetails.reportDiagnosticsHeading")}`,
      `<!-- ${t("notebookPane.syncDetails.reportDiagnosticsNotice")} -->`,
      createDesktopSyncDiagnosticText(items, globalIssue),
    ].join("\n\n")
    : null), [globalIssue, items, t]);
  const collectingSystemInfo = clientRuntimeQuery.isFetching || healthQuery.isFetching || releaseQuery.isFetching;
  const canReportIssue = (items.length > 0 || Boolean(globalIssue)) && !collectingSystemInfo;
  const formatTime = (value: string | null | undefined) => {
    if (!value) return null;
    const time = new Date(value);
    return Number.isFinite(time.getTime()) ? dateTimeFormatter.format(time) : null;
  };

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const details = await getDesktopSyncIssues();
      setItems(details.items);
      setMemosByItemId(details.memosByItemId);
      setGlobalIssue(details.globalIssue);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : String(loadError));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open) void load();
  }, [load, open]);

  const runAction = async (item: DesktopOutboxItem, action: () => Promise<unknown>) => {
    setWorkingId(item.id);
    setError(null);
    try {
      await action();
      await onSyncNow();
      await load();
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : String(actionError));
    } finally {
      setWorkingId(null);
    }
  };

  const confirmRecovery = () => {
    if (!recovering || !recoveryNotebookId) return;
    const item = recovering;
    setRecovering(null);
    void runAction(item, () => recoverDesktopMemoUpdate(item, recoveryNotebookId));
  };

  const confirmDiscard = () => {
    if (!discarding) return;
    const item = discarding;
    setDiscarding(null);
    void runAction(item, () => discardDesktopSyncIssue(item));
  };

  const confirmUploadLocal = () => {
    if (!uploadingConflict) return;
    const item = uploadingConflict;
    setUploadingConflict(null);
    void runAction(item, () => forceUploadDesktopSyncIssue(item));
  };

  const syncNowAndReload = async () => {
    setWorkingGlobal(true);
    setError(null);
    try {
      await onSyncNow();
      await load();
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : String(actionError));
    } finally {
      setWorkingGlobal(false);
    }
  };

  const runMemoUpload = async (plan?: DesktopMemoUpload) => {
    if (!currentMemo || uploadBlocked || loading || busy || memoUploadInFlight.current) return;
    if (plan && plan !== uploadPlan) return;
    memoUploadInFlight.current = true;
    setMemoBusy(plan ? "uploading" : "checking");
    setMemoError(null);
    setUploadedMemo(null);
    setPendingUpload(null);
    try {
      if (!plan) {
        setPendingUpload(await prepareDesktopMemoUpload(currentMemo.id, syncScope));
        return;
      }
      const memo = await plan.upload();
      setUploadedMemo({ id: memo.id, title: memo.title });
      // Refresh the issue list without invoking the workspace-wide sync action.
      await Promise.all([onMemoUploaded(memo), load()]);
    } catch (actionError) {
      setMemoError(actionError instanceof Error ? actionError : new Error(String(actionError)));
    } finally {
      memoUploadInFlight.current = false;
      setMemoBusy(null);
    }
  };

  const runUploadRecoveryDrafts = async () => {
    if (webRefreshState.drafts.length === 0) return;
    setMaintenanceBusy("drafts");
    setError(null);
    try {
      // Save an open editor first so the recovery copies cannot be uploaded
      // underneath a newer in-memory edit.
      await flushEditorBeforeUpdateInstall();
      // Promote the recovery copies into the normal sync path, then only
      // acknowledge them after the queue has completed and readback succeeds.
      const acknowledgeDrafts = await promoteRefreshDrafts(syncScope);
      await onSyncNow();
      await acknowledgeDrafts();
      await load();
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : String(actionError));
    } finally {
      setMaintenanceBusy(null);
    }
  };

  const runPullEverything = async () => {
    setMaintenanceBusy("pull");
    setError(null);
    try {
      await pullEverythingFromServer();
      await load();
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : String(actionError));
    } finally {
      setMaintenanceBusy(null);
    }
  };

  const runUploadEverything = async () => {
    setMaintenanceBusy("upload");
    setMaintenanceProgress(null);
    setUploadResult(null);
    setError(null);
    try {
      const result = await uploadEverythingToServer(setMaintenanceProgress);
      setUploadResult(result);
      await load();
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : String(actionError));
    } finally {
      setMaintenanceBusy(null);
      setMaintenanceProgress(null);
    }
  };

  return (
    <>
      <Dialog open={open && !recovering && !discarding && !uploadingConflict && !pullConfirm && !uploadConfirm && !uploadPlan} onOpenChange={(nextOpen) => { if (!busy) onOpenChange(nextOpen); }}>
        <DialogContent showCloseButton={!busy} className="max-h-[min(720px,calc(100vh-2rem))] max-w-2xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{t("notebookPane.syncDetails.title")}</DialogTitle>
            <DialogDescription>{t("notebookPane.syncDetails.description")}</DialogDescription>
          </DialogHeader>

          <fieldset className="min-w-0" disabled={memoBusy !== null}>
            <SyncControlCard scope={syncScope} />
          </fieldset>

          {error ? <p className="rounded-md bg-rose-50 px-3 py-2 text-sm text-rose-700" role="alert">{error}</p> : null}
          {loading ? <LoadingIndicator label={t("common.loading")} centered className="py-8" /> : null}
          {!loading && webRefreshState.status === "loading" ? <p className="rounded-md bg-slate-50 px-3 py-2 text-sm text-slate-600">{t("notebookPane.syncDetails.localStateChecking")}</p> : null}
          {!loading && webRefreshState.status === "error" ? <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900" role="alert">{t("notebookPane.syncDetails.localStateUnavailable")}</p> : null}
          {!loading && hasWebWork ? (
            <section className="rounded-lg border border-slate-200 bg-slate-50/70 p-4">
              <p className="text-sm font-semibold text-slate-900">{t("notebookPane.syncDetails.localWork", { count: webWorkCount })}</p>
              {webRefreshState.unqueuedDrafts > 0 ? <p className="mt-1 text-sm leading-5 text-slate-600">{t("notebookPane.syncDetails.recoveryDrafts", { count: webRefreshState.unqueuedDrafts })}</p> : null}
              {webRefreshState.drafts.length > 0 ? (
                <>
                  <ul className="mt-3 space-y-2" aria-label={t("notebookPane.syncDetails.recoveryDraftList")}>
                    {webRefreshState.drafts.map((draft) => (
                      <li key={draft.memoId} className="rounded-md border border-slate-200 bg-white px-3 py-2">
                        <p className="break-words text-sm font-semibold text-slate-900">{draft.title?.trim() || t("common.untitledMemo")}</p>
                        <p className="mt-1 break-all text-xs text-slate-500 select-text">{t("notebookPane.syncDetails.memoId", { id: draft.memoId })}</p>
                      </li>
                    ))}
                  </ul>
                  <div className="mt-3 flex justify-end">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy || !isOnline || isSyncing || pushPaused}
                      onClick={() => void runUploadRecoveryDrafts()}
                    >
                      {maintenanceBusy === "drafts" ? <LoaderCircle className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <CloudUpload className="mr-1.5 h-3.5 w-3.5" />}
                      {maintenanceBusy === "drafts" ? t("notebookPane.syncDetails.uploadDraftsRunning") : t("notebookPane.syncDetails.uploadDrafts")}
                    </Button>
                  </div>
                </>
              ) : null}
            </section>
          ) : null}
          {!loading && items.length === 0 && !globalIssue && webRefreshState.status === "ready" && !hasWebWork ? <p className="py-8 text-center text-sm text-slate-500">{t("notebookPane.syncDetails.empty")}</p> : null}

          <div className="space-y-3">
            {globalIssue ? (
              <section className="rounded-lg border border-amber-200 bg-amber-50/60 p-4">
                <div className="flex items-start gap-3">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold text-slate-900">{t("notebookPane.syncDetails.globalFailure")}</p>
                    <p className="mt-1 break-words text-sm text-amber-900">{globalIssue.message || t("notebookPane.syncDetails.unknownError")}</p>
                    <p className="mt-1 text-xs text-slate-500">{t("notebookPane.syncDetails.errorCode", { code: globalIssue.errorCode ?? globalIssue.phase })}</p>
                    {formatTime(globalIssue.occurredAt) ? <p className="mt-1 text-xs text-slate-500">{t("notebookPane.syncDetails.lastAttempt", { time: formatTime(globalIssue.occurredAt) })}</p> : null}
                  </div>
                </div>
                <div className="mt-3 flex justify-end">
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => void syncNowAndReload()}>
                    <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
                    {t("notebookPane.syncDetails.retry")}
                  </Button>
                </div>
              </section>
            ) : null}
            {items.some((item) => item.status === "pending" || item.status === "syncing") ? (
              <section className="rounded-lg border border-slate-200 bg-slate-50/70 p-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <p className="text-sm font-semibold text-slate-900">
                    {t("notebookPane.syncDetails.pendingWork", { count: items.filter((item) => item.status === "pending" || item.status === "syncing").length })}
                  </p>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy || !isOnline || isSyncing || pushPaused}
                    onClick={() => void syncNowAndReload()}
                  >
                    <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
                    {t("notebookPane.syncNow")}
                  </Button>
                </div>
              </section>
            ) : null}
            {items.map((item) => {
              const active = item.status === "pending" || item.status === "syncing";
              const recoverable = isRecoverableMissingMemo(item);
              const lastAttemptAt = formatTime(item.updatedAt);
              const nextAttemptAt = item.retryable ? formatTime(item.nextAttemptAt) : null;
              return (
                <section key={item.id} className={active ? "rounded-lg border border-sky-200 bg-sky-50/60 p-4" : "rounded-lg border border-amber-200 bg-amber-50/60 p-4"}>
                  <div className="flex items-start gap-3">
                    {active ? <RefreshCw className={item.status === "syncing" ? "mt-0.5 h-4 w-4 shrink-0 animate-spin text-sky-700" : "mt-0.5 h-4 w-4 shrink-0 text-sky-700"} /> : <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />}
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span className="text-sm font-semibold text-slate-900">{t(operationLabelKey(item.kind), { defaultValue: item.kind })}</span>
                        {active ? <span className="rounded bg-sky-100 px-1.5 py-0.5 text-xs font-medium text-sky-800">{t(`notebookPane.syncDetails.${item.status}`)}</span> : null}
                        {!active && item.status === "conflict" ? <span className="rounded bg-amber-100 px-1.5 py-0.5 text-xs font-medium text-amber-800">{t("notebookPane.syncDetails.conflict")}</span> : null}
                        <span className="text-xs text-slate-500">{t("notebookPane.syncDetails.attempts", { count: item.attemptCount })}</span>
                      </div>
                      {memosByItemId[item.id]?.length ? (
                        <ul className="mt-3 space-y-2" aria-label={t("notebookPane.syncDetails.affectedMemos")}>
                          {memosByItemId[item.id].map((memo) => (
                            <li key={memo.memoId} className="rounded-md border border-amber-200/70 bg-white/60 px-3 py-2">
                              <p className="whitespace-pre-wrap break-words text-sm font-semibold text-slate-900">{memo.title === null ? t("notebookPane.syncDetails.unavailableMemo") : memo.title.trim() || t("common.untitledMemo")}</p>
                              {memo.notebookId ? <p className="mt-1 break-words text-xs text-slate-600">{t("notebookPane.syncDetails.notebookPath", { path: notebookPaths.get(memo.notebookId) ?? memo.notebookId })}</p> : null}
                              <p className="mt-1 break-all text-xs text-slate-500 select-text">{t("notebookPane.syncDetails.memoId", { id: memo.memoId })}</p>
                            </li>
                          ))}
                        </ul>
                      ) : null}
                      {item.lastError ? <p className="mt-1 break-words text-sm text-amber-900">{item.lastError}</p>
                        : active ? <p className="mt-1 break-words text-sm text-sky-900">{t(`notebookPane.syncDetails.${item.status}Hint`)}</p>
                          : <p className="mt-1 break-words text-sm text-amber-900">{t("notebookPane.syncDetails.unknownError")}</p>}
                      {item.lastErrorCode ? <p className="mt-1 text-xs text-slate-500">{t("notebookPane.syncDetails.errorCode", { code: item.lastErrorCode })}</p> : null}
                      {lastAttemptAt ? <p className="mt-1 text-xs text-slate-500">{t("notebookPane.syncDetails.lastAttempt", { time: lastAttemptAt })}</p> : null}
                      {nextAttemptAt ? <p className="mt-1 text-xs text-slate-500">{t("notebookPane.syncDetails.nextRetry", { time: nextAttemptAt })}</p> : null}
                      {recoverable ? <p className="mt-2 text-xs leading-5 text-slate-600">{t("notebookPane.syncDetails.missingMemoHint")}</p> : null}
                    </div>
                  </div>
                  <div className="mt-3 flex flex-wrap justify-end gap-2">
                    {recoverable && (
                      <Button size="sm" variant="outline" disabled={busy || availableNotebooks.length === 0} onClick={() => {
                        setRecoveryNotebookId(availableNotebooks[0]?.id ?? "");
                        setRecovering(item);
                      }}>
                        <RotateCcw className="mr-1.5 h-3.5 w-3.5" />
                        {t("notebookPane.syncDetails.recover")}
                      </Button>
                    )}
                    {!active && item.status === "conflict" && item.kind === "memo.update" ? (
                      <Button size="sm" variant="outline" disabled={busy} onClick={() => setUploadingConflict(item)}>
                        <CloudUpload className="mr-1.5 h-3.5 w-3.5" />
                        {t("notebookPane.syncDetails.uploadLocal")}
                      </Button>
                    ) : null}
                    {item.status === "error" ? (
                      <Button size="sm" variant="outline" disabled={busy} onClick={() => void runAction(item, () => retryDesktopSyncIssue(item))}>
                        <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
                        {t("notebookPane.syncDetails.retry")}
                      </Button>
                    ) : null}
                    {item.status !== "syncing" ? (
                      <Button size="sm" variant="ghost" className="text-rose-700 hover:bg-rose-50 hover:text-rose-800" disabled={busy} onClick={() => setDiscarding(item)}>
                        <Trash2 className="mr-1.5 h-3.5 w-3.5" />
                        {t("notebookPane.syncDetails.discard")}
                      </Button>
                    ) : null}
                  </div>
                </section>
              );
            })}
          </div>

          <section className="min-w-0 rounded-lg border border-slate-200 p-4">
            <p className="text-sm font-semibold text-slate-900">{t("notebookPane.syncDetails.maintenanceTitle")}</p>
            <p className="mt-1 text-xs leading-5 text-slate-500">{t("notebookPane.syncDetails.maintenanceHint")}</p>
            <div ref={memoUploadRow} className="mt-3 flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
              <div className="min-w-0 flex-1 basis-48 text-sm">
                {currentMemo && <p className="break-words font-medium">{currentMemo.title?.trim() || t("common.untitledMemo")}</p>}
                {uploadBlocked && <p className="text-xs text-slate-500">{uploadBlocked}</p>}
              </div>
              <Button size="sm" variant="outline" disabled={Boolean(uploadBlocked) || loading || busy} onClick={() => void runMemoUpload()}>
                {memoBusy ? <LoaderCircle className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <CloudUpload className="mr-1.5 h-3.5 w-3.5" />}
                {t("notebookPane.syncDetails.uploadCurrent")}
              </Button>
              {memoBusy && (
                <p role="status" className="w-full text-xs text-slate-500">
                  {memoBusy === "checking" ? t("notebookPane.syncDetails.checkingMemo") : t("notebookPane.syncDetails.uploadingMemo")}
                </p>
              )}
              {!memoBusy && uploadedMemo && uploadedMemo.id === currentMemo?.id && (
                <p role="status" className="w-full break-words text-xs text-emerald-700">
                  {t("notebookPane.syncDetails.memoUploaded", { title: uploadedMemo.title?.trim() || t("common.untitledMemo") })}
                </p>
              )}
              {memoError && (
                <p role="alert" className="w-full break-words text-sm text-rose-700">
                  {memoError instanceof DesktopMemoUploadError
                    ? t(`notebookPane.syncDetails.memoUploadError.${memoError.reason}`)
                    : memoError.message}
                </p>
              )}
            </div>
            <div className="mt-3 flex flex-wrap justify-end gap-2">
              <Button size="sm" variant="outline" disabled={busy} onClick={() => setPullConfirm(true)}>
                <CloudDownload className="mr-1.5 h-3.5 w-3.5" />
                {t("notebookPane.syncDetails.pullAll")}
              </Button>
              <Button size="sm" variant="outline" disabled={busy} onClick={() => setUploadConfirm(true)}>
                <CloudUpload className="mr-1.5 h-3.5 w-3.5" />
                {t("notebookPane.syncDetails.uploadAll")}
              </Button>
            </div>
            {maintenanceBusy ? (
              <p className="mt-3 flex items-center justify-end gap-2 text-xs text-slate-500">
                <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
                {maintenanceBusy === "upload" && maintenanceProgress
                  ? t("notebookPane.syncDetails.maintenanceProgress", { done: maintenanceProgress.done, total: maintenanceProgress.total })
                  : t("notebookPane.syncDetails.maintenanceRunning")}
              </p>
            ) : null}
            {uploadResult ? (
              <p className="mt-3 text-right text-xs text-slate-500">
                {t("notebookPane.syncDetails.uploadAllResult", { uploaded: uploadResult.uploaded, skipped: uploadResult.skipped, failed: uploadResult.failed })}
              </p>
            ) : null}
          </section>

          <DialogFooter className="gap-2 sm:justify-between">
            <Button
              disabled={busy || !canReportIssue}
              onClick={() => setReporting(true)}
              type="button"
              variant="outline"
            >
              {collectingSystemInfo
                ? <LoaderCircle className="mr-1.5 h-4 w-4 animate-spin" />
                : <MessageSquare className="mr-1.5 h-4 w-4" />}
              {t("notebookPane.syncDetails.reportIssue")}
            </Button>
            <Button variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>{t("common.close")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {recovering && (
        <Dialog open onOpenChange={(nextOpen) => { if (!nextOpen) setRecovering(null); }}>
          <DialogContent className="max-w-md">
            <DialogHeader>
              <DialogTitle>{t("notebookPane.syncDetails.recoverTitle")}</DialogTitle>
              <DialogDescription>{t("notebookPane.syncDetails.recoverDescription")}</DialogDescription>
            </DialogHeader>
            <Select value={recoveryNotebookId} onValueChange={setRecoveryNotebookId}>
              <SelectTrigger aria-label={t("notebookPane.syncDetails.recoveryNotebook")}>
                <SelectValue placeholder={t("notebookPane.syncDetails.recoveryNotebook")} />
              </SelectTrigger>
              <SelectContent>
                {availableNotebooks.map((notebook) => <SelectItem key={notebook.id} value={notebook.id}>{notebook.name}</SelectItem>)}
              </SelectContent>
            </Select>
            <DialogFooter>
              <Button variant="outline" onClick={() => setRecovering(null)}>{t("common.cancel")}</Button>
              <Button disabled={!recoveryNotebookId} onClick={confirmRecovery}>{t("notebookPane.syncDetails.recover")}</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      {discarding && (
        <AppConfirmDialog
          title={t("notebookPane.syncDetails.discardTitle")}
          description={t("notebookPane.syncDetails.discardDescription")}
          confirmLabel={t("notebookPane.syncDetails.discard")}
          onCancel={() => setDiscarding(null)}
          onConfirm={confirmDiscard}
        />
      )}

      {uploadingConflict && (
        <AppConfirmDialog
          title={t("notebookPane.syncDetails.uploadLocalTitle")}
          description={t("notebookPane.syncDetails.uploadLocalDescription")}
          confirmLabel={t("notebookPane.syncDetails.uploadLocal")}
          onCancel={() => setUploadingConflict(null)}
          onConfirm={confirmUploadLocal}
        />
      )}

      {uploadPlan && (
        <Dialog open onOpenChange={(nextOpen) => { if (!nextOpen) setPendingUpload(null); }}>
          <DialogContent className="max-h-[calc(100vh-2rem)] max-w-md overflow-y-auto">
            <DialogHeader className="min-w-0">
              <DialogTitle className="pr-8">
                {uploadPlan.remote ? t("notebookPane.syncDetails.overwriteMemoTitle") : t("notebookPane.syncDetails.rebuildMemoTitle")}
              </DialogTitle>
              <DialogDescription className="break-words leading-6">
                {uploadPlan.remote
                  ? t("notebookPane.syncDetails.overwriteMemoDescription", {
                      title: uploadPlan.title.trim() || t("common.untitledMemo"),
                      remoteTitle: uploadPlan.remote.title?.trim() || t("common.untitledMemo"),
                      time: formatTime(uploadPlan.remote.updatedAt) ?? uploadPlan.remote.updatedAt,
                    })
                  : t("notebookPane.syncDetails.rebuildMemoDescription", { title: uploadPlan.title.trim() || t("common.untitledMemo") })}
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              {isSyncing && <span role="status" className="self-center text-sm text-slate-500">{t("notebookPane.sync.syncing")}</span>}
              <Button variant="outline" onClick={() => setPendingUpload(null)}>{t("common.cancel")}</Button>
              <Button disabled={isSyncing} variant={uploadPlan.remote ? "danger" : "solid"} onClick={() => void runMemoUpload(uploadPlan)}>
                {uploadPlan.remote ? t("notebookPane.syncDetails.overwriteMemo") : t("notebookPane.syncDetails.rebuildMemo")}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      {pullConfirm && (
        <AppConfirmDialog
          title={t("notebookPane.syncDetails.pullAllTitle")}
          description={t("notebookPane.syncDetails.pullAllDescription")}
          confirmLabel={t("notebookPane.syncDetails.pullAll")}
          onCancel={() => setPullConfirm(false)}
          onConfirm={() => {
            setPullConfirm(false);
            void runPullEverything();
          }}
        />
      )}

      {uploadConfirm && (
        <AppConfirmDialog
          title={t("notebookPane.syncDetails.uploadAllTitle")}
          description={t("notebookPane.syncDetails.uploadAllDescription")}
          confirmLabel={t("notebookPane.syncDetails.uploadAll")}
          onCancel={() => setUploadConfirm(false)}
          onConfirm={() => {
            setUploadConfirm(false);
            void runUploadEverything();
          }}
        />
      )}

      <FeedbackDialog
        accountId={accountId}
        accountType={accountType}
        authRequired={authRequired}
        demoMode={demoMode}
        diagnostics={reportDiagnostics}
        extraSystemInfo={reportDiagnosticText}
        onOpenChange={setReporting}
        open={reporting}
      />
    </>
  );
};
