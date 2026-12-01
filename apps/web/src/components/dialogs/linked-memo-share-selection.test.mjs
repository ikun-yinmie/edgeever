import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { createMemoShareSelection, LinkedMemoShareSelectionError } from "../../../../../packages/client/src/linked-note-sharing.ts";
import { reconcileLinkedMemoShareSelection } from "./linked-memo-share-selection.ts";

const candidates = [
  { id: "a", title: "A", alreadyShared: false },
  { id: "b", title: "B", alreadyShared: false },
];
const scopeFor = (memoId = "source", groupId) => JSON.stringify([memoId, groupId]);
const contextFor = (groupId) => ({ scope: scopeFor("source", groupId), enabled: true, status: "success", candidates });
const submit = async (selectedMemoIds, loadCandidates = async () => ({ candidates })) => {
  const writes = [];
  await createMemoShareSelection({
    memoId: "source",
    selectedMemoIds,
    loadCandidates,
    shareMemo: async (id) => { writes.push(id); },
  });
  return writes;
};

for (const groupId of [undefined, "group-a"]) {
  describe(`${groupId ? "group" : "public"} linked-note picker selection`, () => {
    const context = contextFor(groupId);
    const selected = () => ({ scope: context.scope, ids: ["a"] });

    test("re-enabling reads newly saved links while the global cache is still fresh", async () => {
      const source = readFileSync(new URL("./LinkedMemoSharePicker.tsx", import.meta.url), "utf8");
      const localStaleTime = source.match(/\bstaleTime:\s*(\d+)\b/);
      expect(localStaleTime).not.toBeNull();
      const client = new QueryClient({
        defaultOptions: { queries: { staleTime: 15_000, retry: false, gcTime: 0 } },
      });
      let savedCandidates = [];
      let reads = 0;
      const options = {
        queryKey: ["linked-memo-share-candidates", "source", groupId ?? null],
        queryFn: async () => {
          reads += 1;
          return { candidates: savedCandidates };
        },
        enabled: true,
        // Exercise the production override, rather than a duplicated test value.
        staleTime: Number(localStaleTime[1]),
      };
      const observer = new QueryObserver(client, options);
      let resolveNext;
      const nextSuccess = () => new Promise((resolve) => { resolveNext = resolve; });
      const initial = nextSuccess();
      const unsubscribe = observer.subscribe((result) => {
        if (result.isSuccess && !result.isFetching) resolveNext(result);
      });
      try {
        expect((await initial).data.candidates).toEqual([]);
        expect(reads).toBe(1);
        observer.setOptions({ ...options, enabled: false });
        // The document gains direct links and is saved while the picker is closed.
        savedCandidates = candidates;
        expect(client.getQueryCache().find({ queryKey: options.queryKey }).isStaleByTime(15_000)).toBe(false);
        const reopened = nextSuccess();
        observer.setOptions(options);
        // Re-enabling alone must start the request; do not call refetch here.
        expect(reads).toBe(2);
        expect((await reopened).data.candidates).toEqual(candidates);
      } finally {
        unsubscribe();
        client.clear();
      }
    });

    test("allows included public shares to be selected without enabling independent shares", () => {
      const candidatesWithShares = [
        ...candidates,
        { id: "included", title: "Included", alreadyShared: true, independent: false },
        { id: "independent", title: "Independent", alreadyShared: true, independent: true },
      ];
      const selection = reconcileLinkedMemoShareSelection(
        { scope: context.scope, ids: ["a", "included", "independent"] },
        { ...context, candidates: candidatesWithShares },
      );
      expect(selection.ids).toEqual(["a", "included"]);
      const picker = readFileSync(new URL("./LinkedMemoSharePicker.tsx", import.meta.url), "utf8");
      expect(picker).toContain("candidate.alreadyShared && candidate.independent !== false");
    });

    test("keeps visible selectable checks through a successful background refresh", async () => {
      const selection = selected();
      expect(reconcileLinkedMemoShareSelection(selection, { ...context, candidates: [...candidates] })).toBe(selection);
      expect(await submit(selection.ids)).toEqual(["source", "a"]);
    });

    test("drops cached selections on a real refetch error and shares only the source without lookup", async () => {
      const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
      let offline = false;
      const observer = new QueryObserver(client, {
        queryKey: ["linked-memo-share-candidates", "source", groupId ?? null],
        queryFn: async () => {
          if (offline) throw new Error("offline");
          return { candidates };
        },
        initialData: { candidates },
        staleTime: Infinity,
      });
      const unsubscribe = observer.subscribe(() => {});
      try {
        let selection = reconcileLinkedMemoShareSelection(selected(), { ...context, ...observer.getCurrentResult() });
        expect(selection.ids).toEqual(["a"]);
        offline = true;
        const result = await observer.refetch();
        expect(result.isError).toBe(true);
        expect(result.data.candidates).toEqual(candidates);
        const errorContext = { ...context, status: result.status, candidates: result.data.candidates };
        // Submission is safe immediately, before the hook's pruning effect runs.
        expect(await submit(reconcileLinkedMemoShareSelection(selection, errorContext).ids, async () => {
          throw new Error("source-only sharing must not revalidate linked notes");
        })).toEqual(["source"]);
        selection = reconcileLinkedMemoShareSelection(selection, errorContext);
        offline = false;
        const recovered = await observer.refetch();
        expect(recovered.isSuccess).toBe(true);
        expect(reconcileLinkedMemoShareSelection(selection, { ...context, status: recovered.status }).ids).toEqual([]);
      } finally {
        unsubscribe();
        client.clear();
      }
    });

    test.each(["already shared", "disappeared"])("prunes a selected target that is %s and never silently reauthorizes it", async (reason) => {
      const changedCandidates = reason === "already shared"
        ? candidates.map((candidate) => ({ ...candidate, alreadyShared: candidate.id === "a" }))
        : candidates.filter((candidate) => candidate.id !== "a");
      const selection = reconcileLinkedMemoShareSelection(selected(), { ...context, candidates: changedCandidates });
      expect(selection.ids).toEqual([]);
      expect(await submit(selection.ids)).toEqual(["source"]);
      // A revoked share or reappearing link needs a new explicit check.
      expect(reconcileLinkedMemoShareSelection(selection, context).ids).toEqual([]);
    });

    test("retains only unfinished selectable targets after partial success", async () => {
      const selection = reconcileLinkedMemoShareSelection({ scope: context.scope, ids: ["a", "b"] }, {
        ...context,
        candidates: candidates.map((candidate) => ({ ...candidate, alreadyShared: candidate.id === "a" })),
      });
      expect(selection.ids).toEqual(["b"]);
      // Even if A is revoked before retry, only B was visibly checked.
      expect(await submit(selection.ids)).toEqual(["source", "b"]);
    });

    test("clears checks on disable and does not restore them on reopen", () => {
      const disabled = reconcileLinkedMemoShareSelection(selected(), { ...context, enabled: false });
      expect(disabled.ids).toEqual([]);
      expect(reconcileLinkedMemoShareSelection(disabled, context).ids).toEqual([]);
    });

    test("does not submit a hidden pending-query selection", async () => {
      const selection = reconcileLinkedMemoShareSelection(selected(), { ...context, status: "pending" });
      expect(await submit(selection.ids)).toEqual(["source"]);
    });

    test("still rejects a target removed during submit revalidation before any grant", async () => {
      const selection = reconcileLinkedMemoShareSelection(selected(), context);
      const writes = [];
      await expect(createMemoShareSelection({
        memoId: "source",
        selectedMemoIds: selection.ids,
        loadCandidates: async () => ({ candidates: [] }),
        shareMemo: async (id) => { writes.push(id); },
      })).rejects.toBeInstanceOf(LinkedMemoShareSelectionError);
      expect(writes).toEqual([]);
    });
  });
}

describe("linked-note picker scopes and wiring", () => {
  test("uses group copy without public-link or password claims and keeps the public hint", () => {
    const source = readFileSync(new URL("./LinkedMemoSharePicker.tsx", import.meta.url), "utf8");
    expect(source).toContain("isGroupShare: Boolean(groupId)");
    const hintCall = source.match(/t\(isGroupShare \? "sharing\.linkedNotes\.groupHint" : "sharing\.linkedNotes\.hint", \{[\s\S]*?\}\)/)?.[0];
    expect(hintCall).toBeDefined();
    const renderHint = new Function("isGroupShare", "t", `return ${hintCall};`);
    const translate = (key, options) => ({ key, ...options });
    const groupHint = renderHint(true, translate);
    expect(groupHint.key).toBe("sharing.linkedNotes.groupHint");
    expect(groupHint.defaultValue).toContain("this group");
    expect(groupHint.defaultValue).not.toMatch(/public|password/i);
    const publicHint = renderHint(false, translate);
    expect(publicHint.key).toBe("sharing.linkedNotes.hint");
    expect(publicHint.defaultValue).toContain("New public links start without a password");
  });

  test.each([
    [scopeFor("source"), scopeFor("other")],
    [scopeFor("source", "group-a"), scopeFor("source", "group-b")],
    [scopeFor("source"), scopeFor("source", "group-a")],
  ])("clears checks when scope changes from %s to %s, including a switch back", async (oldScope, newScope) => {
    const previous = { scope: oldScope, ids: ["a"] };
    const changed = reconcileLinkedMemoShareSelection(previous, { ...contextFor(), scope: newScope });
    expect(changed).toEqual({ scope: newScope, ids: [] });
    expect(await submit(changed.ids)).toEqual(["source"]);
    expect(reconcileLinkedMemoShareSelection(changed, { ...contextFor(), scope: oldScope }).ids).toEqual([]);
  });

  test("both submit paths and the checkboxes consume the hook's effective selection", () => {
    const picker = readFileSync(new URL("./LinkedMemoSharePicker.tsx", import.meta.url), "utf8");
    expect(picker).toContain("const selectedMemoIds = reconcileLinkedMemoShareSelection(selection, context).ids;");
    expect(picker).toContain("setSelection((current) => reconcileLinkedMemoShareSelection(current,");
    expect(picker).toContain("status = query.status");
    expect(picker).toContain("checked={selectedMemoIds.includes(candidate.id)}");
    for (const file of ["ShareMemoDialog.tsx", "ShareToGroupDialog.tsx"]) {
      const dialog = readFileSync(new URL(`./${file}`, import.meta.url), "utf8");
      expect(dialog).toContain("selectedMemoIds: linkedSelection.selectedMemoIds");
      expect(dialog).toContain("mutationError instanceof LinkedMemoShareSelectionError");
      expect(dialog).toContain(file === "ShareMemoDialog.tsx"
        ? "if (mutationError instanceof LinkedMemoShareSelectionError) linkedSelection.reset()"
        : "if (selectionChanged) linkedSelection.reset()");
      // Pending is held until candidates refresh after partial success or errors.
      expect(dialog).toContain("linkedSelection.query.refetch()");
    }
  });

  test("public sharing uses one batch callback and clears every cascaded password on revoke", () => {
    const dialog = readFileSync(new URL("./ShareMemoDialog.tsx", import.meta.url), "utf8");
    expect(dialog).toContain("shareMemoBatch: async (sourceId, linkedMemoIds)");
    expect(dialog).toContain("api.createMemoShare(sourceId, linkedMemoIds)");
    expect(dialog).toContain("const revokedIds = [...new Set([memoId, ...revokedMemoIds])]");
    expect(dialog).toContain("clearStoredSharePassword(id)");
    expect(dialog).toContain('queryClient.invalidateQueries({ queryKey: ["linked-memo-share-candidates"] })');
    expect(dialog).toContain("selectedMemoIds: linkedSelection.selectedMemoIds");
  });
});
