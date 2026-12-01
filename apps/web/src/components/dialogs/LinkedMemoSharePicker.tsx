import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { api } from "@/lib/api";
import { reconcileLinkedMemoShareSelection, type LinkedMemoShareSelection } from "./linked-memo-share-selection";

export const useLinkedMemoShareSelection = (memoId: string, enabled: boolean, groupId?: string) => {
  const scope = JSON.stringify([memoId, groupId]);
  const [selection, setSelection] = useState<LinkedMemoShareSelection>({ scope, ids: [] });
  const query = useQuery({
    queryKey: ["linked-memo-share-candidates", memoId, groupId ?? null],
    queryFn: () => api.listLinkedMemoShareCandidates(memoId, groupId),
    enabled: enabled && Boolean(memoId),
    // Reopening must re-read saved links even within the global freshness window.
    staleTime: 0,
    retry: false,
  });
  const candidates = query.data?.candidates;
  const status = query.status;
  const context = { scope, enabled: enabled && Boolean(memoId), status, candidates };
  const selectedMemoIds = reconcileLinkedMemoShareSelection(selection, context).ids;
  useEffect(() => {
    // Persist pruning so recovered queries or revoked grants cannot resurrect old checks.
    setSelection((current) => reconcileLinkedMemoShareSelection(current, {
      scope, enabled: enabled && Boolean(memoId), status, candidates,
    }));
  }, [scope, enabled, memoId, status, candidates]);
  return {
    query,
    isGroupShare: Boolean(groupId),
    selectedMemoIds,
    setChecked: (id: string, checked: boolean) => setSelection((current) => {
      const valid = reconcileLinkedMemoShareSelection(current, context);
      return reconcileLinkedMemoShareSelection({
        scope,
        ids: checked ? [...new Set([...valid.ids, id])] : valid.ids.filter((value) => value !== id),
      }, context);
    }),
    reset: () => setSelection({ scope, ids: [] }),
    loadCandidates: () => api.listLinkedMemoShareCandidates(memoId, groupId),
  };
};

export const LinkedMemoSharePicker = ({
  selection,
  disabled,
}: {
  selection: ReturnType<typeof useLinkedMemoShareSelection>;
  disabled?: boolean;
}) => {
  const { t } = useTranslation();
  const { query, isGroupShare, selectedMemoIds, setChecked } = selection;
  if (query.isPending) return <p className="text-xs text-slate-500" role="status">{t("sharing.linkedNotes.loading", { defaultValue: "Checking linked notes…" })}</p>;
  if (query.isError) return (
    <div className="space-y-1" role="alert">
      <p className="text-xs text-rose-600">{t("sharing.linkedNotes.loadError", { defaultValue: "Linked notes could not be checked. You can still share this note alone." })}</p>
      <Button type="button" variant="outline" disabled={disabled || query.isFetching} onClick={() => void query.refetch()}>
        {t("sharing.linkedNotes.retry", { defaultValue: "Check again" })}
      </Button>
    </div>
  );
  if (!query.data.candidates.length) return null;
  return (
    <fieldset className="space-y-2 rounded-lg border border-slate-200 p-3" disabled={disabled}>
      <legend className="px-1 text-sm font-medium text-slate-700">{t("sharing.linkedNotes.title", { defaultValue: "Also share linked notes" })}</legend>
      <p className="text-xs leading-5 text-slate-500">{t(isGroupShare ? "sharing.linkedNotes.groupHint" : "sharing.linkedNotes.hint", {
        defaultValue: isGroupShare
          ? "Choose direct links from this note that you manage. Each selected note is shared independently with this group. Links inside selected notes are not included."
          : "Choose direct links from this note that you manage. New public links start without a password; each note keeps its own share, password, and revoke controls. Links inside selected notes are not included.",
      })}</p>
      {query.data.truncated ? <p className="text-xs text-amber-700">{t("sharing.linkedNotes.truncated", { defaultValue: "Showing the first 500 direct links." })}</p> : null}
      <div className="max-h-40 space-y-1 overflow-y-auto">
        {query.data.candidates.map((candidate) => (
          <label className="flex items-center gap-2 py-1 text-sm text-slate-700" key={candidate.id}>
            <Checkbox
              checked={selectedMemoIds.includes(candidate.id)}
              disabled={disabled || (candidate.alreadyShared && candidate.independent !== false)}
              onCheckedChange={(checked) => setChecked(candidate.id, checked === true)}
            />
            <span className="min-w-0 flex-1 truncate">{candidate.title || t("common.untitledMemo")}</span>
            {candidate.alreadyShared ? <span className="text-xs text-slate-500">{t("sharing.linkedNotes.alreadyShared", { defaultValue: "Already shared" })}</span> : null}
          </label>
        ))}
      </div>
    </fieldset>
  );
};
