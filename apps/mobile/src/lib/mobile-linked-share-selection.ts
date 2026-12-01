import type { LinkedMemoShareCandidate } from "@edgeever/client";
import { useEffect, useState } from "react";

export type MobileLinkedShareSelection = { scope: string; ids: string[] };

export type MobileLinkedShareSelectionContext = {
  scope: string;
  enabled: boolean;
  status: "pending" | "error" | "success";
  candidates?: readonly LinkedMemoShareCandidate[];
};

// Keep the same scope and candidate rules as the web picker without a web dependency.
export const reconcileMobileLinkedShareSelection = (
  selection: MobileLinkedShareSelection,
  { scope, enabled, status, candidates = [] }: MobileLinkedShareSelectionContext,
): MobileLinkedShareSelection => {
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

export const useMobileLinkedShareSelection = (context: MobileLinkedShareSelectionContext) => {
  const { scope, enabled, status, candidates } = context;
  const [selection, setSelection] = useState<MobileLinkedShareSelection>({ scope, ids: [] });
  const selectedIds = reconcileMobileLinkedShareSelection(selection, context).ids;
  useEffect(() => {
    // Persist pruning: recovered queries and revoked grants must not restore checks.
    setSelection((current) => reconcileMobileLinkedShareSelection(current, { scope, enabled, status, candidates }));
  }, [scope, enabled, status, candidates]);
  return {
    scope,
    selectedIds,
    setSelectedIds: (ids: string[]) => setSelection(reconcileMobileLinkedShareSelection({ scope, ids }, context)),
    reset: () => setSelection({ scope, ids: [] }),
  };
};
