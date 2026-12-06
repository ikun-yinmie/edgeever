import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("./WorkspaceApp.tsx", import.meta.url), "utf8");
const editorSource = readFileSync(new URL("./EditorPane.tsx", import.meta.url), "utf8");

describe("workspace memo tabs", () => {
  test("opens a tab for the selected note and stays quiet after closing the last one", () => {
    expect(source).toContain("useState<string[]>(() => workspaceRestore?.openMemoTabs ?? [])");
    expect(source).toContain(
      "setOpenMemoTabs((current) => (current.includes(selectedMemoId) ? current : [...current, selectedMemoId]));"
    );
    expect(source).toContain("suppressAutoOpenRef.current = true;");
    expect(source).toContain("if (suppressAutoOpenRef.current) {");
  });

  test("persists ordered tabs and remounts all workspace state when the account changes", () => {
    expect(source).toContain("openMemoTabs: memberNotesView ? [] : openMemoTabs");
    expect(source).toContain("writeDesktopWorkspaceRestoreState(state, undefined, user?.id)");
    expect(source).toContain('key={props.user?.id ?? "anonymous"}');
    expect(source).toContain('memoView !== "trash" && selectedMemoId && openMemoTabs.includes(selectedMemoId)');
    expect(source).toContain("reconcileRestoredMemoTabs({");
    expect(source).toContain("openMemoTabs: openMemoTabsRef.current");
  });

  test("switching and closing tabs reuses the quick-switcher selection guard", () => {
    expect(source).toContain("const handleSelectMemoTab = useCallback(");
    expect(source).toContain("const closeMemoTab = useCallback(");
    expect(source).toContain("const neighbor = remaining[index] ?? remaining[index - 1] ?? null;");
    expect(source).toContain("pendingQuickSwitcherMemoIdRef.current = memoId;");
    expect(source).toContain("pendingQuickSwitcherMemoIdRef.current = neighbor;");
  });

  test("prunes deleted notes from the tab strip in both delete mutations", () => {
    expect(source).toContain("setOpenMemoTabs((current) => current.filter((id) => id !== variables?.memoId));");
    expect(source).toContain("setOpenMemoTabs((current) => current.filter((id) => !deletedMemoIds.has(id)));");
  });

  test("opening a note from the search dialog or a plugin keeps the open tabs", () => {
    const switcherBlock = source.slice(
      source.indexOf("const handleOpenQuickSwitcherMemo = useCallback("),
      source.indexOf("const handleOpenPluginNote = useCallback(")
    );
    const pluginBlock = source.slice(
      source.indexOf("const handleOpenPluginNote = useCallback("),
      source.indexOf("const handleRevealSelectedMemoNotebook = useCallback(")
    );
    expect(switcherBlock).not.toContain("setOpenMemoTabs");
    expect(pluginBlock).not.toContain("setOpenMemoTabs");
  });

  test("renders the tab bar only for the desktop editor view", () => {
    expect(source).toContain("const showMemoTabsBar = Boolean(");
    expect(source).toContain(
      'isDesktop && rightView === "editor" && memoView !== "trash" && !desktopFocusModeActive && openMemoTabItems.length > 0'
    );
    expect(source).toContain("<MemoTabsBar");
    expect(source).toContain("activeMemoId={selectedMemoId}");
    expect(source).toContain("onSelect={handleSelectMemoTab}");
    expect(source).toContain("onClose={closeMemoTab}");
  });

  test("titles fall back to the localized untitled label and skip trash in the ensure effect", () => {
    expect(source).toContain('t("common.untitledMemo")');
    expect(source).toContain('if (rightView !== "editor" || memoView === "trash") {');
  });

  test("opens list notes in a new tab by default", () => {
    expect(source).toContain("onOpenMemo={openMemoInNewTab}");
    expect(source).toContain("const openMemoInNewTab = useCallback(");
  });

  test("replaces the active tab when opening in the current tab", () => {
    expect(source).toContain("const openMemoInCurrentTab = useCallback(");
    expect(source).toContain("replaceActiveMemoTab(current, selectedMemoId, memoId)");
    expect(source).toContain("onOpenMemoInCurrentTab={openMemoInCurrentTab}");
  });

  test("supports close-others, close-all, and drag reordering from the tab bar", () => {
    expect(source).toContain("closeOtherMemoTabs(current, memoId)");
    expect(source).toContain("const closeAllMemoTabs = useCallback(");
    expect(source).toContain("reorderMemoTabs(current, sourceMemoId, targetMemoId)");
    expect(source).toContain("onCloseOthers={closeOtherMemoTabsAndSelect}");
    expect(source).toContain("onCloseAll={closeAllMemoTabs}");
    expect(source).toContain("onReorder={reorderOpenMemoTabs}");
  });

  test("reloads a tab through its memo-detail repository query only", () => {
    const reloadBlock = source.slice(
      source.indexOf("const reloadMemoTab = useCallback("),
      source.indexOf("const prefetchMemoDetail = useCallback(")
    );
    expect(reloadBlock).toContain("queryClient.fetchQuery");
    expect(reloadBlock).toContain("queryKey: memoDetailQueryKey(memoId, memoView)");
    expect(reloadBlock).toContain("staleTime: 0");
    expect(reloadBlock).toContain("repository.getMemo(memoId, memoView === \"trash\")");
    expect(reloadBlock).not.toContain("window.confirm");
    expect(reloadBlock).toContain("memoId === detailMemoId");
    expect(reloadBlock).toContain("await flushEditorBeforeUpdateInstall()");
    expect(reloadBlock.indexOf("await flushEditorBeforeUpdateInstall()")).toBeLessThan(reloadBlock.indexOf("queryClient.fetchQuery"));
    expect(reloadBlock).toContain('description: t("memoTabs.reloadFailed")');

    expect(reloadBlock).not.toContain("window.location.reload");
    expect(reloadBlock).not.toContain("setSelectedMemoId");
    expect(editorSource).toContain("if (sameMemo && hasUnsavedChangesRef.current && !memo.isDeleted)");
    expect(source).toContain("onReload={reloadMemoTab}");
  });

  test("dirty remote refreshes never advance the optimistic save base without the document", () => {
    const dirtyStart = editorSource.indexOf("if (sameMemo && hasUnsavedChangesRef.current && !memo.isDeleted)");
    const dirtyEnd = editorSource.indexOf("// After local autosave clears dirty", dirtyStart);
    const dirtyGuard = editorSource.slice(dirtyStart, dirtyEnd);
    expect(dirtyStart).toBeGreaterThan(0);
    expect(dirtyGuard).toContain("return;");
    expect(dirtyGuard).not.toContain("memoRef.current = memo");
  });

  test("returns to the recent notes page after closing all tabs", () => {
    const closeAllBlock = source.slice(
      source.indexOf("const closeAllMemoTabs = useCallback("),
      source.indexOf("const reorderOpenMemoTabs")
    );
    expect(closeAllBlock).toContain('setRightView("recent");');
    expect(closeAllBlock).toContain("navigateWorkspaceHome();");
    expect(closeAllBlock).toContain('skipNextHomeRouteSyncRef.current = route.pathname !== "/";');
  });

  test("opens the active note in a new window through the openMemo deep link", () => {
    expect(source).toContain("buildOpenMemoWindowUrl(window.location.href, memoId");
    expect(source).toContain("hashRouter: isDesktopRenderer()");
    expect(source).toContain('window.open(url, "_blank", "noopener,noreferrer")');
    expect(source).toContain("onOpenMemoInNewWindow={openMemoInNewWindow}");
    expect(source).toContain("onOpenInNewWindow={openMemoInNewWindow}");
  });

  test("consumes an openMemo deep link once and clears it from the URL", () => {
    expect(source).toContain("consumedOpenMemoParamRef");
    expect(source).toContain("if (!memoId || consumedOpenMemoParamRef.current === memoId) {");
    expect(source).toContain('pendingQuickSwitcherMemoIdRef.current = memoId;');
    expect(source).toContain("navigateWorkspaceHome({ replace: true });");
  });
});
