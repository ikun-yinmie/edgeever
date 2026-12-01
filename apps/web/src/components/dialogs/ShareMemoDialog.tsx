import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, ExternalLink, Link2, LoaderCircle, RefreshCw, Share2, Trash2, UsersRound } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { createMemoShareSelection, LinkedMemoShareSelectionError, type ShareDisplayPolicySummary } from "@edgeever/client";
import { LinkedMemoSharePicker, useLinkedMemoShareSelection } from "./LinkedMemoSharePicker";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { api } from "@/lib/api";
import { copyTextToClipboard } from "@/lib/clipboard";
import {
  buildPublicShareUrl,
  resolveDefaultShareServerUrl,
  useShareServerConfig,
} from "@/lib/share-servers";
import { cn } from "@/lib/utils";
import { DEFAULT_SHARE_DISPLAY_POLICY, ShareDisplayPolicyPicker, ShareToGroupForm } from "./ShareToGroupDialog";

const sharePasswordStorageKey = (memoId: string) => `edgeever.sharePassword.${memoId}`;

const readStoredSharePassword = (memoId: string, token: string) => {
  try {
    const raw = window.sessionStorage.getItem(sharePasswordStorageKey(memoId));
    if (!raw) return "";
    const parsed = JSON.parse(raw) as { token?: string; password?: string };
    return parsed.token === token && typeof parsed.password === "string" ? parsed.password : "";
  } catch {
    return "";
  }
};

const writeStoredSharePassword = (memoId: string, token: string, password: string) => {
  try {
    window.sessionStorage.setItem(sharePasswordStorageKey(memoId), JSON.stringify({ token, password }));
  } catch {
    // sessionStorage may be unavailable; the generated password is still shown in this dialog session.
  }
};

const clearStoredSharePassword = (memoId: string) => {
  try {
    window.sessionStorage.removeItem(sharePasswordStorageKey(memoId));
  } catch {
    // Ignore restricted storage contexts.
  }
};

export const memoShareQueryKey = (memoId: string) => ["memo-share", memoId] as const;

export const ShareMemoDialog = ({
  memoId,
  memoTitle,
  open,
  onOpenChange,
}: {
  memoId: string;
  /** Note title, used by the embedded group-share step. */
  memoTitle?: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) => {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [mode, setMode] = useState<"link" | "group">("link");
  const [copyState, setCopyState] = useState<"idle" | "copied" | "error">("idle");
  const [copyTarget, setCopyTarget] = useState<"link" | "password" | "both">("link");
  const [revealedPassword, setRevealedPassword] = useState("");
  const [selectedShareServerUrl, setSelectedShareServerUrl] = useState("");
  const copyResetTimerRef = useRef<number | null>(null);
  const queryKey = memoShareQueryKey(memoId);
  const shareQuery = useQuery({
    queryKey,
    queryFn: () => api.getMemoShare(memoId),
    enabled: open && mode === "link",
    retry: false,
  });
  const linkedSelection = useLinkedMemoShareSelection(memoId, open && mode === "link");
  const createMutation = useMutation({
    mutationFn: ({ selectedMemoIds }: { selectedMemoIds: string[] }) => createMemoShareSelection({
      memoId,
      selectedMemoIds,
      loadCandidates: linkedSelection.loadCandidates,
      shareMemo: async (id) => {
        const data = await api.createMemoShare(id);
        queryClient.setQueryData(memoShareQueryKey(id), data);
        return data;
      },
      shareMemoBatch: async (sourceId, linkedMemoIds) => {
        const data = await api.createMemoShare(sourceId, linkedMemoIds);
        queryClient.setQueryData(memoShareQueryKey(sourceId), data);
        return data;
      },
    }),
    onSuccess: () => linkedSelection.reset(),
    onError: (mutationError) => {
      if (mutationError instanceof LinkedMemoShareSelectionError) linkedSelection.reset();
    },
    onSettled: async (_data, _error, { selectedMemoIds }) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["memo-link-shares"] }),
        ...[memoId, ...selectedMemoIds].map((id) => queryClient.invalidateQueries({ queryKey: memoShareQueryKey(id) })),
        linkedSelection.query.refetch(),
      ]);
    },
  });
  const passwordMutation = useMutation({
    mutationFn: (passwordProtected: boolean) => api.updateMemoShare(memoId, { passwordProtected }),
    onSuccess: (data) => {
      queryClient.setQueryData(queryKey, { share: { ...data.share, password: undefined } });
      if (data.share.password) {
        writeStoredSharePassword(memoId, data.share.token, data.share.password);
        setRevealedPassword(data.share.password);
      } else {
        clearStoredSharePassword(memoId);
        setRevealedPassword("");
      }
    },
  });
  const revokeMutation = useMutation({
    mutationFn: () => api.revokeMemoShare(memoId),
    onSuccess: async ({ revokedMemoIds }) => {
      const revokedIds = [...new Set([memoId, ...revokedMemoIds])];
      setRevealedPassword("");
      await Promise.all(revokedIds.map(async (id) => {
        clearStoredSharePassword(id);
        queryClient.setQueryData(memoShareQueryKey(id), { share: null });
        await queryClient.invalidateQueries({ queryKey: memoShareQueryKey(id) });
      }));
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["memo-link-shares"] }),
        queryClient.invalidateQueries({ queryKey: ["linked-memo-share-candidates"] }),
      ]);
    },
  });
  const shareServersQuery = useShareServerConfig(open && mode === "link");
  const displayPolicyQuery = useQuery({
    queryKey: ["memo-share-display-policy", memoId],
    queryFn: () => api.getShareDisplayPolicy(memoId),
    enabled: open && mode === "link",
  });
  const displayPolicyMutation = useMutation({
    mutationFn: (displayPolicy: ShareDisplayPolicySummary) => api.updateShareDisplayPolicy(memoId, displayPolicy),
    onSuccess: (data) => queryClient.setQueryData(["memo-share-display-policy", memoId], data),
  });
  useEffect(() => {
    createMutation.reset();
    passwordMutation.reset();
    revokeMutation.reset();
    setMode("link");
    setCopyState("idle");
    setCopyTarget("link");
    setRevealedPassword("");
    setSelectedShareServerUrl("");
  }, [memoId]);
  useEffect(() => () => {
    if (copyResetTimerRef.current !== null) window.clearTimeout(copyResetTimerRef.current);
  }, []);

  const share = shareQuery.data?.share ?? null;
  useEffect(() => {
    if (!share?.passwordProtected) {
      setRevealedPassword("");
      return;
    }
    setRevealedPassword(readStoredSharePassword(memoId, share.token));
  }, [memoId, share?.passwordProtected, share?.token]);
  useEffect(() => {
    if (open) setSelectedShareServerUrl("");
  }, [open]);

  const groupsQuery = useQuery({ queryKey: ["groups"], queryFn: api.listGroups, enabled: open });

  const shareServers = shareServersQuery.data?.servers ?? [];
  const defaultShareServerUrl = resolveDefaultShareServerUrl(shareServersQuery.data);
  const activeShareServerUrl = selectedShareServerUrl || defaultShareServerUrl;
  const shareUrl = share ? buildPublicShareUrl(share.token, activeShareServerUrl) : "";
  const isWorking = shareQuery.isLoading || createMutation.isPending || passwordMutation.isPending || revokeMutation.isPending;
  const error = shareQuery.error || createMutation.error || passwordMutation.error || revokeMutation.error;

  const markCopied = (target: "link" | "password" | "both", copied: boolean) => {
    setCopyTarget(target);
    setCopyState(copied ? "copied" : "error");
    if (copyResetTimerRef.current !== null) window.clearTimeout(copyResetTimerRef.current);
    copyResetTimerRef.current = window.setTimeout(() => {
      setCopyState("idle");
      copyResetTimerRef.current = null;
    }, 3000);
  };

  const copyValue = async (target: "link" | "password" | "both", value: string) => {
    markCopied(target, await copyTextToClipboard(value));
  };

  const copiedLabel = (target: "link" | "password" | "both", idleKey: string) =>
    copyState === "copied" && copyTarget === target
      ? "sharing.copied"
      : copyState === "error" && copyTarget === target
        ? "sharing.copyFailed"
        : idleKey;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg gap-0 overflow-hidden p-0">
        <DialogHeader className="border-b border-slate-200 px-5 py-5 pr-12 text-left">
          <DialogTitle className="flex items-center gap-2 text-base">
            <Share2 className="h-5 w-5 text-emerald-600" />
            {t("sharing.title")}
          </DialogTitle>
          <DialogDescription className="pt-1 leading-5">
            {mode === "group"
              ? t("sharedPane.shareDialogDescription")
              : t(share?.passwordProtected ? "sharing.descriptionProtected" : "sharing.description")}
          </DialogDescription>
          <div className="flex gap-1 rounded-lg bg-slate-100 p-1 pt-2" role="tablist">
            <button
              className={cn(
                "flex flex-1 items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition",
                mode === "link" ? "bg-card text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-700",
              )}
              onClick={() => setMode("link")}
              role="tab"
              aria-selected={mode === "link"}
              type="button"
            >
              <Link2 className="h-4 w-4" />
              {t("sharing.linkTab")}
            </button>
            <button
              className={cn(
                "flex flex-1 items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition",
                mode === "group" ? "bg-card text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-700",
              )}
              onClick={() => setMode("group")}
              role="tab"
              aria-selected={mode === "group"}
              type="button"
            >
              <UsersRound className="h-4 w-4" />
              {t("sharing.groupTab")}
            </button>
          </div>
        </DialogHeader>

        {mode === "group" ? (
          <div className="flex max-h-[60vh] flex-col overflow-y-auto px-5 py-5">
            <ShareToGroupForm
              groups={groupsQuery.data?.groups ?? []}
              memoId={memoId}
              memoTitle={memoTitle}
              onCancel={() => onOpenChange(false)}
              onShared={() => {
                onOpenChange(false);
                void queryClient.invalidateQueries({ queryKey: ["shared-with-me"] });
              }}
            />
          </div>
        ) : (
          <div className="max-h-[65vh] space-y-4 overflow-y-auto px-5 py-5">
          <LinkedMemoSharePicker selection={linkedSelection} disabled={isWorking} />
          {shareQuery.isLoading ? (
            <div className="flex min-h-20 items-center justify-center text-slate-500" role="status">
              <LoaderCircle className="h-5 w-5 animate-spin" />
            </div>
          ) : share ? (
            <>
              {shareServers.length > 0 ? (
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-slate-600" htmlFor="share-server-select">
                    {t("sharing.serverLabel")}
                  </label>
                  <select
                    className="h-9 w-full rounded-md border border-slate-200 bg-card px-2 text-sm text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/30"
                    id="share-server-select"
                    value={activeShareServerUrl}
                    onChange={(event) => setSelectedShareServerUrl(event.target.value)}
                  >
                    {shareServers.map((server) => (
                      <option key={server.url} value={server.url}>
                        {server.label ? `${server.label} · ${server.url}` : server.url}
                      </option>
                    ))}
                  </select>
                  <p className="text-xs text-slate-500">{t("sharing.serverHint")}</p>
                </div>
              ) : null}
              <div className="flex gap-2">
                <Input value={shareUrl} readOnly aria-label={t("sharing.linkLabel")} className="min-w-0 font-mono text-xs" />
                <Button
                  variant={copyState === "copied" && copyTarget === "link" ? "solid" : copyState === "error" && copyTarget === "link" ? "danger" : "outline"}
                  className="min-w-28"
                  aria-live="polite"
                  onClick={() => void copyValue("link", shareUrl)}
                >
                  {copyState === "copied" && copyTarget === "link" ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                  {t(copiedLabel("link", "sharing.copy"))}
                </Button>
              </div>

              <div className="space-y-3 rounded-lg border border-slate-200 px-3 py-3">
                <div className="flex items-center justify-between gap-3">
                  <div className="text-sm font-medium text-slate-900">{t("sharing.passwordToggle")}</div>
                  <Switch
                    checked={share.passwordProtected}
                    disabled={isWorking}
                    onCheckedChange={(enabled) => passwordMutation.mutate(enabled)}
                    aria-label={t("sharing.passwordToggle")}
                  />
                </div>
                {share.passwordProtected ? (
                  <div className="space-y-2">
                    <div className="flex gap-2">
                      <Input
                        value={revealedPassword}
                        readOnly
                        placeholder={t("sharing.passwordSet")}
                        aria-label={t("sharing.passwordLabel")}
                        className="min-w-0 font-mono text-xs tracking-wide"
                      />
                      <Button
                        variant={copyState === "copied" && copyTarget === "password" ? "solid" : copyState === "error" && copyTarget === "password" ? "danger" : "outline"}
                        className="min-w-28"
                        disabled={!revealedPassword}
                        aria-live="polite"
                        onClick={() => void copyValue("password", revealedPassword)}
                      >
                        {copyState === "copied" && copyTarget === "password" ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                        {t(copiedLabel("password", "sharing.passwordCopy"))}
                      </Button>
                      <Button
                        variant="outline"
                        size="icon"
                        disabled={isWorking}
                        title={t("sharing.regeneratePassword")}
                        aria-label={t("sharing.regeneratePassword")}
                        onClick={() => passwordMutation.mutate(true)}
                      >
                        {passwordMutation.isPending ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
                      </Button>
                    </div>
                    {revealedPassword ? (
                      <Button
                        variant="ghost"
                        className="h-8 px-0 text-xs text-slate-600 hover:bg-transparent hover:text-slate-900"
                        onClick={() => void copyValue("both", `${shareUrl}\n${t("sharing.passwordPrefix")}${revealedPassword}`)}
                      >
                        {copyState === "copied" && copyTarget === "both" ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                        {t(copiedLabel("both", "sharing.copyLinkAndPassword"))}
                      </Button>
                    ) : null}
                  </div>
                ) : null}
              </div>

              <div className="space-y-3 rounded-lg border border-slate-200 px-3 py-3">
                <ShareDisplayPolicyPicker
                  disabled={displayPolicyMutation.isPending}
                  value={displayPolicyQuery.data?.displayPolicy ?? DEFAULT_SHARE_DISPLAY_POLICY}
                  onChange={(next) => displayPolicyMutation.mutate(next)}
                />
              </div>

              {linkedSelection.selectedMemoIds.length > 0 ? (
                <Button variant="solid" disabled={isWorking} onClick={() => createMutation.mutate({ selectedMemoIds: linkedSelection.selectedMemoIds })}>
                  {t("sharing.linkedNotes.submit", { defaultValue: "Share selected linked notes" })}
                </Button>
              ) : null}
              <p className="text-xs leading-5 text-slate-500">{t("sharing.liveContentHint")}</p>
              <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-between">
                <Button variant="danger" disabled={isWorking} onClick={() => revokeMutation.mutate()}>
                  <Trash2 className="h-4 w-4" />
                  {t("sharing.revoke")}
                </Button>
                <Button variant="solid" onClick={() => window.open(shareUrl, "_blank", "noopener,noreferrer")}>
                  <ExternalLink className="h-4 w-4" />
                  {t("sharing.open")}
                </Button>
              </div>
            </>
          ) : (
            <div className="space-y-4">
              <p className="text-sm leading-6 text-slate-600">{t("sharing.inactiveHint")}</p>
              <Button className="w-full" variant="solid" disabled={isWorking} onClick={() => createMutation.mutate({ selectedMemoIds: linkedSelection.selectedMemoIds })}>
                {createMutation.isPending ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Link2 className="h-4 w-4" />}
                {t("sharing.create")}
              </Button>
            </div>
          )}
          {error ? <p className="text-sm text-rose-600" role="alert">{createMutation.error instanceof LinkedMemoShareSelectionError
            ? t("sharing.linkedNotes.selectionChanged", { defaultValue: "Linked notes changed. No shares were created; review the selection and try again." })
            : createMutation.error
              ? t("sharing.linkedNotes.shareError", { defaultValue: "Sharing did not finish. Some notes may already be shared; review the selection and retry. Completed shares stay active." })
              : t("sharing.error")}</p> : null}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
};
