import React, { useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { MemoListPane } from "../../../apps/web/src/components/MemoListPane";
import { TooltipProvider } from "../../../apps/web/src/components/ui/tooltip";
import { enUS } from "../../../apps/web/src/i18n/resources/en-US";
import { zhCN } from "../../../apps/web/src/i18n/resources/zh-CN";
import { ja } from "../../../apps/web/src/i18n/resources/ja";
import type { MemoSummary } from "../../../packages/shared/src/types";
import { sortMemos, type MemoSortMode } from "../../../apps/web/src/lib/app-helpers";
import { usePinnedMemoOrder, usePinnedMemoSortMode } from "../../../apps/web/src/hooks/usePinnedMemoOrder";
import { applyPinnedMemoOrder, movePinnedMemo } from "../../../apps/web/src/lib/pinned-memo-order";
import "./memo-sort.fixture-types";
import "../../../apps/web/src/styles/globals.css";

const i18n = createInstance();
await i18n.init({
  lng: "en-US",
  resources: {
    "en-US": { translation: enUS },
    "zh-CN": { translation: zhCN },
    ja: { translation: ja },
  },
});

const noop = () => {};
window.memoSortFixture = { events: [], pinnedEvents: [], openedMemos: [], setMemos: noop, dispose: noop };

function Fixture() {
  const [sortMode, setSortMode] = useState<MemoSortMode>("updated-desc");
  const [actionsOpen, setActionsOpen] = useState(false);
  const [desktopSortOpen, setDesktopSortOpen] = useState(false);
  const [memos, setMemos] = useState<MemoSummary[]>([]);
  const [pinnedOrder, setPinnedOrder] = usePinnedMemoOrder("memo-sort-fixture");
  const [pinnedSortMode, setPinnedSortMode] = usePinnedMemoSortMode("memo-sort-fixture");
  const sortedMemos = useMemo(
    () => applyPinnedMemoOrder(sortMemos(memos, sortMode), pinnedOrder, pinnedSortMode),
    [memos, pinnedOrder, pinnedSortMode, sortMode],
  );
  window.memoSortFixture.setMemos = setMemos;
  useEffect(() => {
    document.documentElement.dataset.fixtureReady = "true";
  }, []);

  return <I18nextProvider i18n={i18n}><TooltipProvider>
    <div style={{ width: "min(360px, 100vw)", height: "100vh" }}>
      <MemoListPane notebooks={[]} notebook={null} selectedTag={null} memos={sortedMemos} totalMemoCount={memos.length}
        hasMoreMemos={false} isLoadingMoreMemos={false} selectedMemoId={null} selectedMemoIds={new Set()} selectionMode={false}
        isCreating={false} canCreateMemo={true} isPinning={false} isMoving={false} isMerging={false} isExporting={false} isDeleting={false}
        view="notebook" search="" searchFocusToken={0} mobileSearchActive={false} filterMode="all" sortMode={sortMode}
        pinnedSortMode={pinnedSortMode}
        onFilterModeChange={noop} onSortModeChange={(value) => { window.memoSortFixture.events.push(value); setSortMode(value); }}
        onPinnedSortModeChange={(value) => { window.memoSortFixture.pinnedEvents.push(value); setPinnedSortMode(value); }}
        onReorderPinnedMemo={(source, drop) => setPinnedOrder(movePinnedMemo(sortedMemos, pinnedOrder, source, drop))}
        onLoadMoreMemos={noop} onOpenMemo={(id) => window.memoSortFixture.openedMemos.push(id)} onOpenMemoInCurrentTab={noop} onOpenMemoInNewWindow={noop}
        onDeleteMemo={noop} onRestoreMemo={noop} onTogglePinMemo={noop} onMoveMemo={noop} onRequestDocumentAction={noop}
        onMoveSelectedMemos={noop} onPinSelectedMemos={noop} onExportSelectedMemos={noop} onDeleteSelectedMemos={noop}
        onEmptyTrash={noop} onMerge={noop} onEnterSelectionMode={noop} onClearSelection={noop} onToggleMemo={noop}
        onReplaceSelection={noop} onSearch={noop} onCancelMobileSearch={noop} onOpenNotebookPicker={noop}
        onOpenTags={noop} onOpenAssets={noop} onOpenTrash={noop} onBackFromTrash={noop} onClearTag={noop}
        onOpenSettings={noop} onSyncMemos={noop} onCreateMemo={noop} onImportMarkdownFiles={noop}
        isSyncingMemos={false} canSyncMemos={false}
        mobileListActionsOpen={actionsOpen} setMobileListActionsOpen={setActionsOpen}
        mobileMoveOpen={false} setMobileMoveOpen={noop} mobileMoreOpen={false} setMobileMoreOpen={noop}
        desktopFilterOpen={false} setDesktopFilterOpen={noop} desktopSortOpen={desktopSortOpen} setDesktopSortOpen={setDesktopSortOpen}
        desktopActionsOpen={false} setDesktopActionsOpen={noop}
        isLoading={false} isRefreshing={false} isError={false} multiSelectKeyDown={false} onRetry={noop} />
    </div>
    <output id="sort-mode">{sortMode}</output>
    <output id="pinned-sort-mode">{pinnedSortMode}</output>
  </TooltipProvider></I18nextProvider>;
}

const root = createRoot(document.getElementById("root")!);
root.render(<Fixture />);
window.memoSortFixture.dispose = () => root.unmount();
