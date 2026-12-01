import type { LinkedMemoShareCandidate } from "@edgeever/client";

export type LinkedMemoShareSelection = { scope: string; ids: string[] };

type SelectionContext = {
  scope: string;
  enabled: boolean;
  status: "pending" | "error" | "success";
  candidates?: readonly LinkedMemoShareCandidate[];
};

/** The picker and the submit action must agree, including refetch errors with cached data. */
export const reconcileLinkedMemoShareSelection = (
  selection: LinkedMemoShareSelection,
  { scope, enabled, status, candidates = [] }: SelectionContext,
): LinkedMemoShareSelection => {
  const selectable = new Set(
    enabled && status === "success"
      ? candidates.filter((candidate) => !candidate.alreadyShared || candidate.independent === false).map((candidate) => candidate.id)
      : [],
  );
  const ids = selection.scope === scope ? selection.ids.filter((id) => selectable.has(id)) : [];
  return selection.scope === scope && ids.length === selection.ids.length
    ? selection
    : { scope, ids };
};
