import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { createMemoShareSelection } from "@edgeever/client";
import { zhCN } from "../../../../packages/shared/src/i18n/zh-CN";
import { enUS } from "../../../../packages/shared/src/i18n/en-US";
import { ja } from "../../../../packages/shared/src/i18n/ja";
import { reconcileMobileLinkedShareSelection, type MobileLinkedShareSelectionContext } from "./mobile-linked-share-selection";

const candidates = [
  { id: "a", title: "A", alreadyShared: false },
  { id: "b", title: "B", alreadyShared: false },
];
const groupScope = (groupId = "group-a", memoId = "source", kind = "memo") => JSON.stringify([groupId, kind, memoId]);
const submit = async (selectedMemoIds: string[], loadCandidates = async () => ({ candidates })) => {
  const writes: string[] = [];
  await createMemoShareSelection({
    memoId: "source",
    selectedMemoIds,
    loadCandidates,
    shareMemo: async (id) => { writes.push(id); },
  });
  return writes;
};

for (const scope of ["public", groupScope()]) {
  describe(`mobile linked-share selection: ${scope}`, () => {
    const context: MobileLinkedShareSelectionContext = { scope, enabled: true, status: "success", candidates };
    const selected = () => ({ scope, ids: ["a"] });

    test("shows and submits only currently selectable checked candidates", async () => {
      const original = { scope, ids: ["a", "b", "missing"] };
      const current = [candidates[0], { ...candidates[1], alreadyShared: true }];
      const selection = reconcileMobileLinkedShareSelection(original, { ...context, candidates: current });
      const checked = current.filter((candidate) => !candidate.alreadyShared && selection.ids.includes(candidate.id));
      expect(selection.ids).toEqual(checked.map((candidate) => candidate.id));
      expect(selection.ids).toEqual(["a"]);
      expect(await submit(selection.ids)).toEqual(["source", "a"]);
      expect(original.ids).toEqual(["a", "b", "missing"]);
    });

    test("shows included shares as selectable but keeps truly independent shares disabled", async () => {
      const current = [
        candidates[0],
        { ...candidates[1], alreadyShared: true },
        { id: "included", title: "Included", alreadyShared: true, independent: false },
        { id: "independent", title: "Independent", alreadyShared: true, independent: true },
      ];
      const selection = reconcileMobileLinkedShareSelection(
        { scope, ids: ["a", "b", "included", "independent"] },
        { ...context, candidates: current },
      );
      expect(selection.ids).toEqual(["a", "included"]);
      const component = readFileSync(new URL("../components/MobileSharingPanel.tsx", import.meta.url), "utf8");
      expect(component).toContain("candidate.alreadyShared && candidate.independent !== false");
      expect(await submit(selection.ids, async () => ({ candidates: current }))).toEqual(["source", "a", "included"]);
    });

    test("keeps valid checks when a successful refresh changes no selectable candidates", () => {
      const selection = selected();
      expect(reconcileMobileLinkedShareSelection(selection, { ...context, candidates: [...candidates] })).toBe(selection);
    });

    test("persistently clears cached checks after a real query error, including after recovery", async () => {
      const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
      let offline = false;
      const observer = new QueryObserver(client, {
        queryKey: ["mobile-linked-share-test", scope],
        queryFn: async () => {
          if (offline) throw new Error("offline");
          return { candidates };
        },
        initialData: { candidates },
        staleTime: Infinity,
      });
      const unsubscribe = observer.subscribe(() => {});
      try {
        offline = true;
        const failed = await observer.refetch();
        expect(failed.isError).toBe(true);
        expect(failed.data?.candidates).toEqual(candidates);
        const selection = reconcileMobileLinkedShareSelection(selected(), {
          ...context, status: failed.status, candidates: failed.data?.candidates,
        });
        expect(selection.ids).toEqual([]);
        expect(await submit(selection.ids, async () => { throw new Error("source-only must not look up links"); })).toEqual(["source"]);
        offline = false;
        const recovered = await observer.refetch();
        expect(recovered.isSuccess).toBe(true);
        expect(reconcileMobileLinkedShareSelection(selection, {
          ...context, status: recovered.status, candidates: recovered.data?.candidates,
        }).ids).toEqual([]);
      } finally {
        unsubscribe();
        client.clear();
      }
    });

    test.each(["disappeared", "already shared"])("does not restore a target that was %s", async (reason) => {
      const changed = reason === "disappeared"
        ? candidates.filter((candidate) => candidate.id !== "a")
        : candidates.map((candidate) => ({ ...candidate, alreadyShared: candidate.id === "a" }));
      const pruned = reconcileMobileLinkedShareSelection(selected(), { ...context, candidates: changed });
      expect(pruned.ids).toEqual([]);
      expect(await submit(pruned.ids)).toEqual(["source"]);
      expect(reconcileMobileLinkedShareSelection(pruned, context).ids).toEqual([]);
    });

    test("persists pruning while pending or disabled, even with cached candidates", () => {
      const pending = reconcileMobileLinkedShareSelection(selected(), { ...context, status: "pending" });
      const disabled = reconcileMobileLinkedShareSelection(selected(), { ...context, enabled: false });
      expect(pending.ids).toEqual([]);
      expect(disabled.ids).toEqual([]);
      expect(reconcileMobileLinkedShareSelection(pending, context).ids).toEqual([]);
      expect(reconcileMobileLinkedShareSelection(disabled, context).ids).toEqual([]);
    });
  });
}

describe("mobile linked-share scope and component integration", () => {
  test.each([groupScope("group-b"), groupScope("group-a", "other"), groupScope("group-a", "source", "notebook")])("prunes immediately on scope change to %s and never restores on switching back", (scope) => {
    const context: MobileLinkedShareSelectionContext = { scope: groupScope(), enabled: true, status: "success", candidates };
    const changed = reconcileMobileLinkedShareSelection({ scope: context.scope, ids: ["a"] }, { ...context, scope });
    expect(changed).toEqual({ scope, ids: [] });
    expect(reconcileMobileLinkedShareSelection(changed, context).ids).toEqual([]);
  });

  test("public and group checkboxes and submit paths use reconciled selections", () => {
    const component = readFileSync(new URL("../components/MobileSharingPanel.tsx", import.meta.url), "utf8");
    const hook = readFileSync(new URL("./mobile-linked-share-selection.ts", import.meta.url), "utf8");
    expect(component.match(/selectedIds=\{linkedSelection.selectedIds\}/g)).toHaveLength(2);
    expect(component).toContain("onShare(linkedSelection.selectedIds)");
    expect(component).toContain("status: linkedCandidatesQuery.status");
    expect(component).toContain("const selectedIds = latestLinkedSelection.current.selectedIds");
    expect(component).toContain("if (latestLinkedSelection.current.scope !== linkedSelection.scope) return");
    expect(component).toContain("selectedMemoIds: selectedIds");
    expect(component).toContain("hint={linkedCopy.groupHint}");
    expect(component).not.toContain("selectedLinkedMemoIds");
    expect(component).not.toContain('candidate.alreadyShared ? "✓"');
    expect(hook).toContain("const selectedIds = reconcileMobileLinkedShareSelection(selection, context).ids");
    expect(hook).toContain("setSelection((current) => reconcileMobileLinkedShareSelection(current,");
    expect(hook).not.toContain("apps/web");
  });

  test("mobile public shares forward the selected IDs in one batch request", () => {
    const workspace = readFileSync(new URL("../screens/WorkspaceScreen.tsx", import.meta.url), "utf8");
    expect(workspace).toContain("shareMemoBatch: (sourceId, linkedMemoIds)");
    expect(workspace).toContain("client.createMemoShare(sourceId, linkedMemoIds)");
  });
});

describe("linked-share public and group hints", () => {
  test.each([
    ["zh-CN", zhCN, "新建公开链接默认不设密码"],
    ["en-US", enUS, "New public links start without a password"],
    ["ja", ja, "新しい公開リンクには初期状態でパスワードが設定されません"],
  ] as const)("keeps %s public defaults in sync with iOS and group wording separate", (_locale, catalog, passwordHint) => {
    const copy = catalog.sharing.linkedNotes;
    const swift = readFileSync(new URL("../../../ios/EdgeEver/Features/Workspace/MemoDetailView.swift", import.meta.url), "utf8");
    expect(copy.hint).toContain(passwordHint);
    expect(swift).toContain(copy.hint);
    expect(copy.groupHint).not.toMatch(/公开|public|公開|password|密码|パスワード/);
    expect(copy.groupHint).toMatch(/群组|this group|このグループ/);
    expect(copy.groupHint).toMatch(/撤销|revoke|取り消し/);
  });
});
