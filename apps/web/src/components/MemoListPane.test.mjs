import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

describe("memo context menu", () => {
  test("uses a Radix submenu for notebook moves so opening the picker does not close the menu", () => {
    const source = readFileSync(new URL("./MemoListPane.tsx", import.meta.url), "utf8");

    expect(source).toContain("<DropdownMenuSub>");
    expect(source).toContain("<DropdownMenuSubTrigger");
    expect(source).toContain("<DropdownMenuSubContent");
    expect(source).not.toContain("contextMoveOpen");
  });

  test("offers new-tab, new-window, and current-tab open targets in a submenu", () => {
    const source = readFileSync(new URL("./MemoListPane.tsx", import.meta.url), "utf8");

    expect(source).toContain('onOpenMemoInCurrentTab: (memoId: string) => void;');
    expect(source).toContain('onOpenMemoInNewWindow: (memoId: string) => void;');
    expect(source).toContain('t("memoList.openMemoInNewTab")');
    expect(source).toContain('t("memoList.openMemoInNewWindow")');
    expect(source).toContain('t("memoList.openMemoInCurrentTab")');
    expect(source).toContain("onOpenMemo(memo.id);");
    expect(source).toContain("onOpenMemoInNewWindow(memo.id);");
    expect(source).toContain("onOpenMemoInCurrentTab(memo.id);");
  });

  test("copies the full memo title from the context menu without truncating or trimming it", () => {
    const source = readFileSync(new URL("./MemoListPane.tsx", import.meta.url), "utf8");
    const menuItem = source.match(/<DropdownMenuItem\b[\s\S]*?<\/DropdownMenuItem>/g)
      ?.find((item) => item.includes('t("memoList.copyFullTitle")'));

    expect(menuItem).toBeDefined();
    expect(menuItem).not.toContain("disabled=");
    const handler = menuItem.match(/onClick=\{\(\) => \{([\s\S]*?)\}\}/);
    expect(handler).not.toBeNull();

    const title = `  Full title 标题 ${"long title segment ".repeat(40)}end  `;
    const memoContextMenu = { memo: { id: "local:memo", title } };
    const copiedTexts = [];
    const menuStates = [];
    const onClick = new Function("memoContextMenu", "setMemoContextMenu", "copyTextToClipboard", handler[1]);

    onClick(memoContextMenu, (state) => menuStates.push(state), async (text) => {
      copiedTexts.push(text);
      return true;
    });

    expect(copiedTexts).toEqual([title]);
    expect(menuStates).toEqual([null]);
  });

  test("filters notebook move targets with an inline search", () => {
    const source = readFileSync(new URL("./MemoListPane.tsx", import.meta.url), "utf8");

    expect(source).toContain("filteredMoveNotebookOptions");
    expect(source).toContain('t("memoList.searchNotebook")');
    expect(source).toContain('t("memoList.noNotebookFound")');
    expect(source).toContain("event.key.length === 1");
  });

  test("reveals the local desktop storage from the memo context menu", () => {
    const source = readFileSync(new URL("./MemoListPane.tsx", import.meta.url), "utf8");

    expect(source).toContain("canRevealLocalStorage()");
    expect(source).toContain("revealLocalStorage()");
    expect(source).toContain('t("common.showInFileManager")');
  });

  test("provides filter, sort, and density submenus between select memo and show in file manager", () => {
    const source = readFileSync(new URL("./MemoListPane.tsx", import.meta.url), "utf8");

    expect(source).toContain('t("memoList.selectMemo")');
    expect(source).toContain('t("memoList.filter")');
    expect(source).toContain('t("memoList.sort")');
    expect(source).toContain('t("memoList.listDensity")');
    expect(source).toContain('t("memoList.compactList")');
    expect(source).toContain('t("memoList.previewList")');

    const contextMenuIndex = source.indexOf("data-memo-actions-menu");
    const selectMemoIndex = source.indexOf('t("memoList.selectMemo")', contextMenuIndex);
    const filterIndex = source.indexOf('t("memoList.filter")', selectMemoIndex);
    const sortIndex = source.indexOf('t("memoList.sort")', selectMemoIndex);
    const densityIndex = source.indexOf('t("memoList.listDensity")', selectMemoIndex);
    const showInFileManagerIndex = source.indexOf('t("common.showInFileManager")', selectMemoIndex);

    expect(selectMemoIndex).toBeGreaterThan(contextMenuIndex);
    expect(filterIndex).toBeGreaterThan(selectMemoIndex);
    expect(sortIndex).toBeGreaterThan(filterIndex);
    expect(densityIndex).toBeGreaterThan(sortIndex);
    expect(showInFileManagerIndex).toBeGreaterThan(densityIndex);
  });

  test("nests pinned and other sort choices in right-expanding submenus", () => {
    const source = readFileSync(new URL("./MemoListPane.tsx", import.meta.url), "utf8");
    const sortSections = [...source.matchAll(/<DropdownMenuSubContent\s+data-sort-section="(pinned|regular)"/g)].map((match) => match[1]);

    expect(sortSections).toEqual(["pinned", "regular", "pinned", "regular"]);
    expect(source).not.toContain('<DropdownMenuGroup data-sort-section');
  });

  test("offers every memo status in the shared filter menus", () => {
    const source = readFileSync(new URL("./MemoListPane.tsx", import.meta.url), "utf8");
    const options = readFileSync(new URL("../lib/app-helpers.ts", import.meta.url), "utf8");

    for (const value of ["in_progress", "completed", "cancelled", "no-status"]) {
      expect(options).toContain(`value: "${value}"`);
    }
    expect(source).toContain("{filterOptions.map((option) => (");
    expect(source).toContain("title={t(\"memoList.filterTitle\", { label: activeFilterLabel })}");
  });

  test("opens the card menu without a modal scroll lock so the list does not hitch", () => {
    const source = readFileSync(new URL("./MemoListPane.tsx", import.meta.url), "utf8");

    expect(source).toContain("<DropdownMenu modal={false} open={true}");
    expect(source).toContain("data-[state=open]:animate-none");
    expect(source).toContain("onCloseAutoFocus={(event) => event.preventDefault()}");
  });
});

describe("memo list loading feedback", () => {
  test("shows a shared animated indicator for initial and next-page loading", () => {
    const source = readFileSync(new URL("./MemoListPane.tsx", import.meta.url), "utf8");

    expect(source).toContain('<LoadingIndicator label={t("memoList.fetchingLatest")}');
    expect(source).toContain('<LoadingIndicator\n                label={t("memoList.loadingMore")}');
  });
});

describe("desktop memo list spacing", () => {
  test("reserves matching desktop scrollbar gutters on both sides", () => {
    const source = readFileSync(new URL("./MemoListPane.tsx", import.meta.url), "utf8");

    expect(source).toContain("lg:px-0 lg:pb-10 lg:[scrollbar-gutter:stable_both-edges]");
  });
});

describe("memo list windowing", () => {
  test("renders only virtualized memo cards instead of mapping the whole loaded list", () => {
    const source = readFileSync(new URL("./MemoListPane.tsx", import.meta.url), "utf8");

    expect(source).toContain("useVirtualizer");
    expect(source).toContain("memoListVirtualizer.getVirtualItems()");
    expect(source).toContain("memoListVirtualizer.measureElement");
    expect(source).not.toContain("{memos.map((memo) => (");
  });
});

describe("empty memo list creation", () => {
  test("does not forward the React click event as a memo kind", () => {
    const source = readFileSync(new URL("./MemoListPane.tsx", import.meta.url), "utf8");

    expect(source).toContain('onClick={() => onCreateMemo()} disabled={isCreating}');
    expect(source).not.toContain('onClick={onCreateMemo} disabled={isCreating}');
  });
});

describe("desktop bulk move", () => {
  test("keeps a user-chosen notebook instead of snapping back to the current notebook", () => {
    const memoListSource = readFileSync(new URL("./MemoListPane.tsx", import.meta.url), "utf8");
    const workspaceSource = readFileSync(new URL("./WorkspaceApp.tsx", import.meta.url), "utf8");

    expect(memoListSource).toContain("resolveSelectionMoveTargetNotebookId");
    expect(memoListSource).toContain("disabled={selectedCount === 0 || !moveTargetNotebookId || isMoving || isTrashView || !canMove}");
    expect(workspaceSource).toContain("resolveSelectionMoveTargetNotebookId");
    expect(workspaceSource).toContain("canMove={canMoveSelectedMemos}");
    expect(workspaceSource).not.toContain("setSelectionMoveTargetNotebookId(selectedNotebook.id)");
    expect(memoListSource).not.toContain("setMoveTargetNotebookId(notebook.id)");
  });
});

describe("sub-notebook inclusion controls", () => {
  test("supports toggling between all sub-notebooks and direct notebook notes", () => {
    const source = readFileSync(new URL("./MemoListPane.tsx", import.meta.url), "utf8");
    const mobileSource = readFileSync(new URL("./MemoListMobileSheets.tsx", import.meta.url), "utf8");

    expect(source).toContain("includeSubNotebooks");
    expect(source).toContain("onToggleIncludeSubNotebooks");
    expect(source).toContain("hasSubNotebooks");
    expect(source).toContain('t("memoList.notebookAndSubNotebooks")');
    expect(source).toContain('t("memoList.directNotebookOnly")');
    expect(source).toContain('t("memoList.toggleSubNotebooksOff")');
    expect(source).toContain('t("memoList.toggleSubNotebooksOn")');
    expect(source).toContain('t("memoList.includeSubNotebooks")');
    expect(mobileSource).toContain("hasSubNotebooks");
    expect(mobileSource).toContain("onToggleIncludeSubNotebooks");
  });
});
