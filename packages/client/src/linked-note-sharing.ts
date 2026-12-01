export type LinkedMemoShareCandidate = {
  id: string;
  title: string | null;
  alreadyShared: boolean;
  /** False when the candidate is only included by another public share. */
  independent?: boolean;
};

export class LinkedMemoShareSelectionError extends Error {
  readonly code = "linked_share_selection_changed";
  constructor() {
    super("The linked notes changed. Review the selection and try again.");
    this.name = "LinkedMemoShareSelectionError";
  }
}

const isAlreadyShared = (error: unknown) =>
  typeof error === "object" && error !== null && "code" in error && error.code === "already_shared";

/** One-level orchestration over the ordinary share APIs. Existing grants are
 * never updated or revoked, including when a batch is retried after failure. */
export const createMemoShareSelection = async <T>({
  memoId,
  selectedMemoIds = [],
  loadCandidates,
  shareMemo,
  shareMemoBatch,
}: {
  memoId: string;
  selectedMemoIds?: readonly string[];
  loadCandidates: () => Promise<{ candidates: LinkedMemoShareCandidate[] }>;
  shareMemo: (id: string) => Promise<T>;
  /** Public-link flow: create/promote the whole selection in one request. */
  shareMemoBatch?: (sourceId: string, linkedMemoIds: readonly string[]) => Promise<T>;
}): Promise<T | undefined> => {
  const selected = [...new Set(selectedMemoIds)];
  // Validate the entire selection before the first write. An empty selection
  // keeps the original single-note flow available even if lookup is offline.
  const candidates = selected.length ? (await loadCandidates()).candidates : [];
  const byId = new Map(candidates.map((candidate) => [candidate.id, candidate]));
  if (selected.some((id) => {
    if (id === memoId || !byId.has(id)) return true;
    const candidate = byId.get(id)!;
    return Boolean(shareMemoBatch && candidate.alreadyShared && candidate.independent !== false);
  })) {
    throw new LinkedMemoShareSelectionError();
  }

  const share = async (id: string) => {
    try {
      return await shareMemo(id);
    } catch (error) {
      // Group creation has a unique active-grant constraint. Treat a racing
      // create (or a retry's completed source grant) as a no-op, never PATCH it.
      if (!isAlreadyShared(error)) throw error;
    }
  };
  if (selected.length && shareMemoBatch) return shareMemoBatch(memoId, selected);
  const source = selected.length ? await share(memoId) : await shareMemo(memoId);
  for (const id of selected) await share(id);
  return source;
};
