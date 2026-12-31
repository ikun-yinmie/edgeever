import {
  lazy,
  Suspense,
  useState,
  useMemo,
  useRef,
  useEffect,
  useCallback,
  type MouseEvent,
  type DragEvent as ReactDragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { defaultRangeExtractor, useVirtualizer } from "@tanstack/react-virtual";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import * as m from "motion/react-m";
import {
  X,
  ChevronLeft,
  ChevronDown,
  Search,
  MoreHorizontal,
  Tags,
  Archive,
  Trash2,
  KeyRound,
  Check,
  CheckSquare,
  ArrowDownWideNarrow,
  Filter,
  LayoutList,
  List,
  FileText as FileIcon,
  AppWindow,
  Star,
  RotateCcw,
  RefreshCw,
  Folder,
  Merge,
  FilePlus2,
  Compass,
  Layers,
  Settings,
  MoreVertical,
  CheckCircle2,
  CircleDashed,
  TagX,
  Image as ImageIcon,
  Share2,
  FileDown,
  FileCode2,
  FileUp,
  Printer,
  Pencil,
  Copy,
  FolderOpen,
  FolderTree,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { LoadingIndicator } from "@/components/ui/LoadingIndicator";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from "@/components/ui/select";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { MemoCard } from "./MemoCard";
import { ClipboardCopyNotice } from "./ClipboardCopyNotice";
import { cn } from "@/lib/utils";
import { alignContextMenuToPoint } from "@/lib/context-menu-placement";
import { WORKSPACE_PAGE_TITLE_CLASSNAME } from "@/lib/workspace-ui";
import type { Notebook, MemoSummary } from "@edgeever/shared";
import { toggleMobileMemoFilterMode } from "@edgeever/shared/mobile-ui";
import type {
  MemoFilterMode,
  MemoSortMode,
  PinnedMemoSortMode,
  MemoListDensity,
  MemoContextMenuState,
  MemoDocumentAction,
  NotebookMoveOption,
} from "@/lib/app-helpers";
import { contentEnterMotion, paneEnterMotion } from "@/lib/motion";
import type { SyncQueueSummary } from "@/lib/sync-queue";
import { isLocalMemoId } from "@/lib/local-mirror";
import { copyTextToClipboard } from "@/lib/clipboard";
import { canRevealLocalStorage, revealLocalStorage } from "@/lib/desktop-storage";
import {
  getMemoFilterOptions,
  getMemoSortOptions,
  getPinnedMemoSortOptions,
  getNotebookMoveOptions,
  resolveSelectionMoveTargetNotebookId,
  readMemoListDensityPreference,
  writeMemoListDensityPreference,
} from "@/lib/app-helpers";
import {
  estimateMemoListItemSize,
  MEMO_LIST_MOBILE_ITEM_GAP_PX,
  MEMO_LIST_VIRTUAL_OVERSCAN,
} from "@/lib/memo-list-virtual";
import { PINNED_MEMO_DRAG_MIME, type PinnedMemoDrop } from "@/lib/pinned-memo-order";

const isDesktopViewport = () => window.matchMedia("(min-width: 1024px)").matches;

type SortMenuSection = "pinned" | "regular";

const MobileListActionsSheet = lazy(() =>
  import("./MemoListMobileSheets").then((module) => ({ default: module.MobileListActionsSheet }))
);
const MobileMoveSheet = lazy(() =>
  import("./MemoListMobileSheets").then((module) => ({ default: module.MobileMoveSheet }))
);
const MobileSelectionMoreSheet = lazy(() =>
  import("./MemoListMobileSheets").then((module) => ({ default: module.MobileSelectionMoreSheet }))
);

const getSelectionCountLabel = (count: number, t: ReturnType<typeof useTranslation>["t"]) =>
  count > 0 ? t("memoList.selectionCount", { count }) : t("memoList.selectMemo");

export const MemoSelectionActionBar = ({
  canMove,
  deleteTitle,
  exportTitle,
  isDeleting,
  isExporting,
  isMerging,
  isMoving,
  isPinning,
  isTrashView,
  mergeTitle,
  moveNotebookOptions,
  moveTargetNotebookId,
  moveTitle,
  onClearSelection,
  onDelete,
  onExport,
  onMerge,
  onMove,
  onPin,
  pinLabel,
  pinTarget,
  pinTitle,
  selectedCount,
  onMoveTargetChange,
}: {
  canMove: boolean;
  deleteTitle: string;
  exportTitle: string;
  isDeleting: boolean;
  isExporting: boolean;
  isMerging: boolean;
  isMoving: boolean;
  isPinning: boolean;
  isTrashView: boolean;
  mergeTitle: string;
  moveNotebookOptions: NotebookMoveOption[];
  moveTargetNotebookId: string;
  moveTitle: string;
  onClearSelection: () => void;
  onDelete: () => void;
  onExport: () => void;
  onMerge: () => void;
  onMove: () => void;
  onPin: () => void;
  pinLabel: string;
  pinTarget: boolean;
  pinTitle: string;
  selectedCount: number;
  onMoveTargetChange: (notebookId: string) => void;
}) => {
  const { t } = useTranslation();
  const selectedMoveNotebookName = moveNotebookOptions.find((item) => item.id === moveTargetNotebookId)?.name;

  return (
    <div
      className="hidden h-full min-h-0 flex-1 items-start justify-start bg-card px-6 py-6 lg:flex lg:px-8 lg:py-8 xl:px-10"
      data-memo-selection-action-bar
    >
      <m.div className="w-72 overflow-hidden rounded-md border border-slate-200 bg-card py-1 shadow-lg" {...paneEnterMotion}>
        <div className="flex h-9 items-center gap-2 px-3 text-xs font-semibold text-slate-400">
          <CheckSquare className="h-4 w-4" />
          {getSelectionCountLabel(selectedCount, t)}
        </div>
        {!isTrashView && moveNotebookOptions.length > 0 && (
          <div className="border-t border-slate-100 px-3 py-2">
            <div className="flex items-center gap-2">
              <Select value={moveTargetNotebookId} disabled={isMoving} onValueChange={onMoveTargetChange}>
                <SelectTrigger className="h-8 min-w-0 flex-1 text-xs text-slate-700 border-slate-200">
                  <SelectValue placeholder={t("memoList.chooseNotebook")}>{selectedMoveNotebookName}</SelectValue>
                </SelectTrigger>
                <SelectContent className="max-h-60 bg-card border border-slate-200 rounded-md py-1 shadow-md">
                  {moveNotebookOptions.map((item) => (
                    <SelectItem key={item.id} value={item.id}>
                      {item.selectLabel}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button
                size="sm"
                variant="soft"
                title={moveTitle}
                onClick={onMove}
                disabled={selectedCount === 0 || !moveTargetNotebookId || isMoving || isTrashView || !canMove}
              >
                <Folder className="h-4 w-4" />
                {t("memoList.move")}
              </Button>
            </div>
          </div>
        )}
        <Button
          className="h-11 w-full justify-start rounded-none px-3 text-slate-700 hover:bg-slate-50"
          variant="ghost"
          title={pinTitle}
          onClick={onPin}
          disabled={selectedCount === 0 || isPinning || isTrashView}
        >
          <Star className={cn("h-4 w-4", !pinTarget && "fill-amber-400 text-amber-500")} />
          {pinLabel}
        </Button>
        <Button
          className="h-11 w-full justify-start rounded-none px-3 text-slate-700 hover:bg-slate-50"
          variant="ghost"
          title={mergeTitle}
          onClick={onMerge}
          disabled={selectedCount < 2 || isMerging || isTrashView}
        >
          <Merge className="h-4 w-4" />
          {t("memoList.mergeMemos")}
        </Button>
        <Button
          className="h-11 w-full justify-start rounded-none px-3 text-slate-700 hover:bg-slate-50"
          variant="ghost"
          title={exportTitle}
          onClick={onExport}
          disabled={selectedCount === 0 || isExporting || isTrashView}
        >
          <FileDown className="h-4 w-4" />
          {t("workspace.selection.export")}
        </Button>
        <div className="h-px bg-slate-100" />
        <Button
          className="h-11 w-full justify-start rounded-none px-3 text-rose-700 hover:bg-rose-50 hover:text-rose-700"
          variant="ghost"
          title={deleteTitle}
          onClick={onDelete}
          disabled={selectedCount === 0 || isDeleting}
        >
          <Trash2 className="h-4 w-4" />
          {isTrashView ? t("memoList.permanentDelete") : t("common.delete")}
        </Button>
        <div className="h-px bg-slate-100" />
        <Button
          className="h-11 w-full justify-start rounded-none px-3 text-slate-700 hover:bg-slate-50"
          variant="ghost"
          title={t("memoList.clearSelection")}
          onClick={onClearSelection}
        >
          <X className="h-4 w-4" />
          {t("memoList.clearSelection")}
        </Button>
      </m.div>
    </div>
  );
};

const getMobileFilterIcon = (filterMode: MemoFilterMode) => {
  if (filterMode === "tagged") {
    return <Tags className="h-4 w-4" />;
  }
  if (filterMode === "untagged") {
    return <TagX className="h-4 w-4" />;
  }
  if (filterMode === "pinned") {
    return <Star className="h-4 w-4" />;
  }
  if (filterMode === "in_progress") {
    return <CircleDashed className="h-4 w-4" />;
  }
  if (filterMode === "completed") {
    return <CheckCircle2 className="h-4 w-4" />;
  }
  if (filterMode === "cancelled") {
    return <X className="h-4 w-4" />;
  }
  if (filterMode === "no-status") {
    return <FileIcon className="h-4 w-4" />;
  }
  return <LayoutList className="h-4 w-4" />;
};

const MobileSelectionActionButton = ({
  disabled = false,
  icon,
  label,
  title = label,
  onClick,
}: {
  disabled?: boolean;
  icon: ReactNode;
  label: string;
  title?: string;
  onClick: () => void;
}) => (
  <button
    className="flex h-12 flex-col items-center justify-center gap-1 rounded-md text-xs font-medium text-slate-700 transition hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400/70 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:text-slate-300 disabled:opacity-100 disabled:hover:bg-transparent"
    type="button"
    disabled={disabled}
    title={title}
    aria-label={title}
    onClick={onClick}
  >
    {icon}
    <span>{label}</span>
  </button>
);

const MobileSelectionActionBar = ({
  canDelete,
  canMove,
  deleteTitle,
  isTrashView,
  moveTitle,
  onDelete,
  onOpenMore,
  onOpenMove,
}: {
  canDelete: boolean;
  canMove: boolean;
  deleteTitle: string;
  isTrashView: boolean;
  moveTitle: string;
  onDelete: () => void;
  onOpenMore: () => void;
  onOpenMove: () => void;
}) => {
  const { t } = useTranslation();

  return (
    <nav
      className="fixed inset-x-0 bottom-0 z-40 border-t border-slate-200 bg-card/95 px-8 pb-[max(0.125rem,env(safe-area-inset-bottom))] pt-1 shadow-[0_-10px_30px_rgba(15,23,42,0.08)] backdrop-blur lg:hidden"
      aria-label={t("mobileSheets.bulkActions")}
    >
      <div className="grid h-14 grid-cols-3 items-center">
        <MobileSelectionActionButton
          disabled={!canMove}
          icon={<Folder className="h-5 w-5" />}
          label={t("workspace.selection.move")}
          title={moveTitle}
          onClick={onOpenMove}
        />
        <MobileSelectionActionButton
          disabled={!canDelete}
          icon={<Trash2 className="h-5 w-5" />}
          label={isTrashView ? t("workspace.selection.permanentDelete") : t("workspace.selection.delete")}
          title={deleteTitle}
          onClick={onDelete}
        />
        <MobileSelectionActionButton icon={<MoreVertical className="h-5 w-5" />} label={t("mobileSheets.more")} onClick={onOpenMore} />
      </div>
    </nav>
  );
};

const CheckCircleCheck = ({ className }: { className?: string }) => (
  <svg
    className={cn("h-4 w-4 fill-current", className)}
    viewBox="0 0 20 20"
    xmlns="http://www.w3.org/2000/svg"
  >
    <path
      fillRule="evenodd"
      d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z"
      clipRule="evenodd"
    />
  </svg>
);

export const MemoListPane = ({
  notebooks,
  notebook,
  selectedTag,
  readOnly = false,
  listTitleOverride,
  listContextLabelOverride,
  includeSubNotebooks = true,
  onToggleIncludeSubNotebooks,
  hasSubNotebooks = false,
  memos,
  totalMemoCount,
  hasMoreMemos,
  isLoadingMoreMemos,
  selectedMemoId,
  selectedMemoIds,
  selectionMode,
  isCreating,
  canCreateMemo,
  isPinning,
  isMoving,
  isMerging,
  isExporting,
  isDeleting,
  view,
  search,
  searchFocusToken,
  mobileSearchActive,
  filterMode,
  sortMode,
  pinnedSortMode,
  onFilterModeChange,
  onSortModeChange,
  onPinnedSortModeChange,
  onReorderPinnedMemo,
  onLoadMoreMemos,
  onOpenMemo,
  onOpenMemoInCurrentTab,
  onOpenMemoInNewWindow,
  onPrefetchMemo,
  onDeleteMemo,
  onRestoreMemo,
  onTogglePinMemo,
  onMoveMemo,
  onRequestDocumentAction,
  onMoveSelectedMemos,
  onPinSelectedMemos,
  onExportSelectedMemos,
  onDeleteSelectedMemos,
  onEmptyTrash,
  onMerge,
  onEnterSelectionMode,
  onClearSelection,
  onToggleMemo,
  onReplaceSelection,
  onSearch,
  onCancelMobileSearch,
  onOpenNotebookPicker,
  onOpenTags,
  onOpenAssets,
  onOpenTrash,
  onBackFromTrash,
  onClearTag,
  onOpenSettings,
  onSyncMemos,
  onCreateMemo,
  onImportMarkdownFiles,
  isSyncingMemos,
  canSyncMemos,
  mobileListActionsOpen,
  setMobileListActionsOpen,
  mobileMoveOpen,
  setMobileMoveOpen,
  mobileMoreOpen,
  setMobileMoreOpen,
  desktopFilterOpen,
  setDesktopFilterOpen,
  desktopSortOpen,
  setDesktopSortOpen,
  desktopActionsOpen,
  setDesktopActionsOpen,
  isLoading,
  isRefreshing,
  isError,
  onRetry,
  multiSelectKeyDown,
}: {
  isLoading: boolean;
  isRefreshing: boolean;
  isError: boolean;
  multiSelectKeyDown: boolean;
  notebooks: Notebook[];
  notebook: Notebook | null;
  selectedTag: string | null;
  readOnly?: boolean;
  listTitleOverride?: string;
  listContextLabelOverride?: string;
  includeSubNotebooks?: boolean;
  onToggleIncludeSubNotebooks?: () => void;
  hasSubNotebooks?: boolean;
  memos: MemoSummary[];
  totalMemoCount: number;
  hasMoreMemos: boolean;
  isLoadingMoreMemos: boolean;
  selectedMemoId: string | null;
  selectedMemoIds: Set<string>;
  selectionMode: boolean;
  isCreating: boolean;
  canCreateMemo: boolean;
  isPinning: boolean;
  isMoving: boolean;
  isMerging: boolean;
  isExporting: boolean;
  isDeleting: boolean;
  view: string;
  search: string;
  searchFocusToken: number;
  mobileSearchActive: boolean;
  filterMode: MemoFilterMode;
  sortMode: MemoSortMode;
  pinnedSortMode: PinnedMemoSortMode;
  onFilterModeChange: (filterMode: MemoFilterMode) => void;
  onSortModeChange: (sortMode: MemoSortMode) => void;
  onPinnedSortModeChange: (sortMode: PinnedMemoSortMode) => void;
  onReorderPinnedMemo?: (sourceId: string, drop: PinnedMemoDrop) => void;
  onLoadMoreMemos: () => void;
  onOpenMemo: (memoId: string) => void;
  onOpenMemoInCurrentTab: (memoId: string) => void;
  onOpenMemoInNewWindow: (memoId: string) => void;
  onPrefetchMemo?: (memoId: string) => void;
  onDeleteMemo: (memoId: string) => void;
  onRestoreMemo: (memoId: string) => void;
  onTogglePinMemo: (memo: MemoSummary) => void;
  onMoveMemo: (memoId: string, notebookId: string) => void;
  onRequestDocumentAction: (memoId: string, action: MemoDocumentAction, printWindow?: Window | null) => void;
  onMoveSelectedMemos: (notebookId: string) => void;
  onPinSelectedMemos: (pinned: boolean) => void;
  onExportSelectedMemos: () => void;
  onDeleteSelectedMemos: () => void;
  onEmptyTrash: () => void;
  onMerge: () => void;
  onEnterSelectionMode: () => void;
  onClearSelection: () => void;
  onToggleMemo: (memoId: string, rangeIds?: string[]) => void;
  onReplaceSelection: (memoIds: string[]) => void;
  onSearch: (query: string) => void;
  onCancelMobileSearch: () => void;
  onOpenNotebookPicker: () => void;
  onOpenTags: () => void;
  onOpenAssets: () => void;
  onOpenTrash: () => void;
  onBackFromTrash: () => void;
  onClearTag: () => void;
  onOpenSettings: () => void;
  onSyncMemos: () => void;
  onCreateMemo: () => void;
  onImportMarkdownFiles: (files: File[]) => void;
  isSyncingMemos: boolean;
  canSyncMemos: boolean;
  mobileListActionsOpen: boolean;
  setMobileListActionsOpen: (open: boolean) => void;
  mobileMoveOpen: boolean;
  setMobileMoveOpen: (open: boolean) => void;
  mobileMoreOpen: boolean;
  setMobileMoreOpen: (open: boolean) => void;
  desktopFilterOpen: boolean;
  setDesktopFilterOpen: (open: boolean) => void;
  desktopSortOpen: boolean;
  setDesktopSortOpen: (open: boolean) => void;
  desktopActionsOpen: boolean;
  setDesktopActionsOpen: (open: boolean) => void;
  onRetry: () => void;
}) => {
  const { t } = useTranslation();
  const [memoContextMenu, setMemoContextMenu] = useState<MemoContextMenuState | null>(null);
  const [moveNotebookQuery, setMoveNotebookQuery] = useState("");
  const [moveSubmenuOpen, setMoveSubmenuOpen] = useState(false);
  const [listDensity, setListDensity] = useState<MemoListDensity>(() => readMemoListDensityPreference());
  const [lastSelectedMemoId, setLastSelectedMemoId] = useState<string | null>(null);
  const [moveTargetNotebookId, setMoveTargetNotebookId] = useState("");
  const [memoIdCopyNotice, setMemoIdCopyNotice] = useState<{ status: "copied" | "error"; id: string } | null>(null);
  const [fileDragActive, setFileDragActive] = useState(false);
  const [pinnedDragId, setPinnedDragId] = useState<string | null>(null);
  const [pinnedDrop, setPinnedDrop] = useState<PinnedMemoDrop | null>(null);
  const [openSortSubmenu, setOpenSortSubmenu] = useState<SortMenuSection | null>(null);
  const sortSubmenuOpenTimerRef = useRef<number | null>(null);
  const cancelSortSubmenuOpen = useCallback(() => {
    if (sortSubmenuOpenTimerRef.current !== null) {
      window.clearTimeout(sortSubmenuOpenTimerRef.current);
      sortSubmenuOpenTimerRef.current = null;
    }
  }, []);
  const requestSortSubmenuOpen = useCallback((section: SortMenuSection) => {
    cancelSortSubmenuOpen();
    sortSubmenuOpenTimerRef.current = window.setTimeout(() => {
      sortSubmenuOpenTimerRef.current = null;
      setOpenSortSubmenu(section);
    }, 100);
  }, [cancelSortSubmenuOpen]);
  const changeSortSubmenuOpen = useCallback((section: SortMenuSection, open: boolean) => {
    cancelSortSubmenuOpen();
    setOpenSortSubmenu((current) => (open ? section : current === section ? null : current));
  }, [cancelSortSubmenuOpen]);
  const closeSortSubmenu = useCallback(() => {
    cancelSortSubmenuOpen();
    setOpenSortSubmenu(null);
  }, [cancelSortSubmenuOpen]);
  const sortSubmenuState = (section: SortMenuSection) => ({
    open: openSortSubmenu === section,
    onOpenChange: (open: boolean) => changeSortSubmenuOpen(section, open),
  });
  const sortSubmenuTriggerHandlers = (section: SortMenuSection) => ({
    onPointerEnter: () => requestSortSubmenuOpen(section),
    onPointerMove: (event: ReactPointerEvent<HTMLDivElement>) => {
      event.preventDefault();
      requestSortSubmenuOpen(section);
    },
    onPointerLeave: cancelSortSubmenuOpen,
  });
  useEffect(() => cancelSortSubmenuOpen, [cancelSortSubmenuOpen]);
  const clearPinnedDrag = useCallback(() => {
    setPinnedDragId(null);
    setPinnedDrop(null);
  }, []);

  const filterOptions = useMemo(() => getMemoFilterOptions(t), [t]);
  const memoSortOptions = useMemo(() => getMemoSortOptions(t), [t]);
  const pinnedSortOptions = useMemo(() => getPinnedMemoSortOptions(t), [t]);
  const pinnedSortModeValue: PinnedMemoSortMode = pinnedSortMode ?? "drag";
  const showPinnedSort = Boolean(onReorderPinnedMemo);
  const mobileFilterOptions = useMemo(
    () => filterOptions.filter((option) => option.value === "pinned" || option.value === "tagged" || option.value === "untagged"),
    [filterOptions],
  );
  const visibleMemoIds = useMemo(() => memos.map((memo) => memo.id), [memos]);
  const moveNotebookOptions = useMemo(() => getNotebookMoveOptions(notebooks), [notebooks]);
  const filteredMoveNotebookOptions = useMemo(() => {
    const query = moveNotebookQuery.trim().toLocaleLowerCase();
    if (!query) return moveNotebookOptions;
    return moveNotebookOptions.filter((option) =>
      [option.name, option.selectLabel, option.slug ?? ""].some((value) => value.toLocaleLowerCase().includes(query))
    );
  }, [moveNotebookOptions, moveNotebookQuery]);
  const selectedMemosInList = useMemo(() => memos.filter((memo) => selectedMemoIds.has(memo.id)), [memos, selectedMemoIds]);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const mobileSearchInputRef = useRef<HTMLInputElement | null>(null);
  const moveNotebookSearchRef = useRef<HTMLInputElement | null>(null);
  const listRootRef = useRef<HTMLDivElement | null>(null);
  const listScrollRef = useRef<HTMLDivElement | null>(null);
  const [listScrollElement, setListScrollElement] = useState<HTMLDivElement | null>(null);
  const [isDesktopList, setIsDesktopList] = useState(isDesktopViewport);
  const pinnedMemoIds = useMemo(() => memos.filter((memo) => memo.isPinned).map((memo) => memo.id), [memos]);
  const canReorderPins = Boolean(onReorderPinnedMemo) && isDesktopList && !readOnly && view !== "trash"
    && !selectionMode && !multiSelectKeyDown && pinnedMemoIds.length > 1
    && pinnedSortModeValue === "drag";
  const pinnedDragIndex = pinnedDragId ? visibleMemoIds.indexOf(pinnedDragId) : -1;
  useEffect(() => {
    if (pinnedDragId && (!canReorderPins || !pinnedMemoIds.includes(pinnedDragId))) clearPinnedDrag();
  }, [canReorderPins, clearPinnedDrag, pinnedDragId, pinnedMemoIds]);
  const rangeExtractor = useCallback<NonNullable<Parameters<typeof useVirtualizer>[0]["rangeExtractor"]>>((range) => {
    const indexes = defaultRangeExtractor(range);
    // Native dragend must still reach its source if the list scrolls.
    if (pinnedDragIndex >= 0 && !indexes.includes(pinnedDragIndex)) {
      indexes.push(pinnedDragIndex);
      indexes.sort((a, b) => a - b);
    }
    return indexes;
  }, [pinnedDragIndex]);
  const moveTargetSelectRef = useRef<HTMLSelectElement | null>(null);
  const previousSelectionModeRef = useRef(selectionMode);
  const skipSelectedMemoAutoScrollRef = useRef(false);
  const setListScrollNode = useCallback((node: HTMLDivElement | null) => {
    listScrollRef.current = node;
    setListScrollElement(node);
  }, []);
  const memoListVirtualizer = useVirtualizer({
    count: memos.length,
    getScrollElement: () => listScrollElement,
    estimateSize: () => estimateMemoListItemSize(listDensity, isDesktopList),
    overscan: MEMO_LIST_VIRTUAL_OVERSCAN,
    gap: isDesktopList ? 0 : MEMO_LIST_MOBILE_ITEM_GAP_PX,
    getItemKey: (index) => memos[index]?.id ?? index,
    rangeExtractor,
  });

  const getPinnedDrop = (event: ReactDragEvent<HTMLDivElement>): PinnedMemoDrop | null => {
    if (!canReorderPins || !pinnedDragId || !event.dataTransfer.types.includes(PINNED_MEMO_DRAG_MIME)) return null;
    const row = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-pinned-memo-row]") : null;
    const memoId = row?.dataset.pinnedMemoRow;
    if (!row || !memoId || memoId === pinnedDragId) return null;
    const bounds = row.getBoundingClientRect();
    return { memoId, side: event.clientY < bounds.top + bounds.height / 2 ? "before" : "after" };
  };

  const handlePinnedDragOver = (event: ReactDragEvent<HTMLDivElement>) => {
    if (!pinnedDragId) return;
    const drop = getPinnedDrop(event);
    if (drop) {
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
    }
    setPinnedDrop((current) => current?.memoId === drop?.memoId && current?.side === drop?.side ? current : drop);
  };

  const handlePinnedDrop = (event: ReactDragEvent<HTMLDivElement>) => {
    const drop = getPinnedDrop(event);
    if (!drop || !pinnedDragId || event.dataTransfer.getData(PINNED_MEMO_DRAG_MIME) !== pinnedDragId) return;
    event.preventDefault();
    clearPinnedDrag();
    onReorderPinnedMemo?.(pinnedDragId, drop);
  };

  const canEnterSelectionMode = !readOnly && visibleMemoIds.length > 0;
  const selectedVisibleMemoCount = visibleMemoIds.filter((memoId) => selectedMemoIds.has(memoId)).length;
  const allVisibleMemosSelected = visibleMemoIds.length > 0 && selectedVisibleMemoCount === visibleMemoIds.length;
  const canToggleVisibleMemoSelection = visibleMemoIds.length > 0;
  const visibleSelectionToggleLabel = allVisibleMemosSelected ? t("memoList.selectedListNone") : t("memoList.selectedListAll");

  const listTitle = listTitleOverride ?? (view === "trash" ? t("memoList.trash") : selectedTag ? `#${selectedTag}` : notebook?.name ?? t("memoList.allMemos"));
  const listContextLabel = listContextLabelOverride ?? (
    view === "trash"
      ? t("memoList.deletedMemos")
      : selectedTag
        ? t("memoList.tagFilter")
        : notebook
          ? (hasSubNotebooks
              ? (includeSubNotebooks ? t("memoList.notebookAndSubNotebooks") : t("memoList.directNotebookOnly"))
              : t("memoList.currentNotebook"))
          : t("memoList.allNotebooks")
  );
  const visibleCount = `${memos.length}${memos.length !== totalMemoCount ? ` / ${totalMemoCount}` : ""}`;
  const listCountLabel = view === "trash"
    ? t("memoList.deletedCount", { count: visibleCount })
    : t("memoList.memoCount", { count: visibleCount });
  const selectionCountLabel = getSelectionCountLabel(selectedMemoIds.size, t);

  const selectionMoveTitle =
    selectedMemoIds.size === 0
      ? t("workspace.selection.chooseMemo")
      : view === "trash"
        ? t("workspace.selection.trashCannotMove")
        : notebooks.length === 0
          ? t("workspace.selection.noMovableNotebook")
          : isMoving
            ? t("workspace.selection.moving")
            : t("workspace.selection.move");
  const selectionDeleteTitle =
    selectedMemoIds.size === 0 ? t("workspace.selection.chooseMemo") : isDeleting ? t("workspace.selection.deleting") : view === "trash" ? t("workspace.selection.permanentDelete") : t("workspace.selection.delete");
  const selectionMergeTitle =
    selectedMemoIds.size < 2 ? t("workspace.selection.needTwoMemos") : view === "trash" ? t("workspace.selection.trashCannotMerge") : isMerging ? t("workspace.selection.merging") : t("workspace.selection.merge");
  const selectionExportTitle =
    selectedMemoIds.size === 0
      ? t("workspace.selection.chooseMemo")
      : view === "trash"
        ? t("workspace.selection.trashCannotExport")
        : isExporting
          ? t("workspace.selection.exporting")
          : t("workspace.selection.exportHint");
  const allSelectedMemosPinned = selectedMemosInList.length > 0 && selectedMemosInList.every((memo) => memo.isPinned);
  const selectedPinTarget = !allSelectedMemosPinned;
  const selectionPinLabel = allSelectedMemosPinned ? t("workspace.selection.unpin") : t("workspace.selection.pin");
  const selectionPinTitle =
    selectedMemoIds.size === 0
      ? t("workspace.selection.chooseMemo")
      : view === "trash"
        ? t("workspace.selection.trashCannotPin")
        : isPinning
          ? t("workspace.selection.updatingPin")
          : selectionPinLabel;
  const selectionToggleTitle = canToggleVisibleMemoSelection ? visibleSelectionToggleLabel : t("memoList.noSelectableInList");
  const moveTargetTitle =
    view === "trash" ? t("workspace.selection.trashCannotMove") : notebooks.length === 0 ? t("workspace.selection.noMovableNotebook") : isMoving ? t("workspace.selection.moving") : t("memoList.moveToNotebook");
  const searchActive = Boolean(search.trim());
  const hasListConstraint = searchActive || filterMode !== "all" || Boolean(selectedTag);
  const activeFilterLabel = filterOptions.find((option) => option.value === filterMode)?.label ?? t("options.memoFilter.all");
  const activeSortLabel = memoSortOptions.find((option) => option.value === sortMode)?.label ?? t("options.memoSort.updatedDesc");
  const syncMemosTitle = !canSyncMemos
    ? t("memoList.manualSyncOffline")
    : isSyncingMemos
      ? t("memoList.manualSyncing")
      : t("memoList.manualSync");

  const hasFileDrag = (event: ReactDragEvent<HTMLDivElement>) =>
    Array.from(event.dataTransfer.types).includes("Files");

  const handleFileDragEnter = (event: ReactDragEvent<HTMLDivElement>) => {
    if (!canCreateMemo || view === "trash" || !hasFileDrag(event)) return;
    event.preventDefault();
    setFileDragActive(true);
  };

  const handleFileDragOver = (event: ReactDragEvent<HTMLDivElement>) => {
    if (!canCreateMemo || view === "trash" || !hasFileDrag(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    if (!fileDragActive) setFileDragActive(true);
  };

  const handleFileDragLeave = (event: ReactDragEvent<HTMLDivElement>) => {
    if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
    setFileDragActive(false);
  };

  const handleFileDrop = (event: ReactDragEvent<HTMLDivElement>) => {
    if (!canCreateMemo || view === "trash" || !hasFileDrag(event)) return;
    event.preventDefault();
    setFileDragActive(false);
    onImportMarkdownFiles(Array.from(event.dataTransfer.files));
  };

  const requestContextDocumentAction = (action: MemoDocumentAction) => {
    if (!memoContextMenu) {
      return;
    }

    const { memo } = memoContextMenu;
    const printWindow = action === "export-pdf" ? window.open("about:blank", "_blank") : undefined;
    setMemoContextMenu(null);
    onRequestDocumentAction(memo.id, action, printWindow);
  };

  const handleCopyContextMemoId = async () => {
    const memo = memoContextMenu?.memo;
    if (!memo || isLocalMemoId(memo.id)) return;
    setMemoContextMenu(null);
    const copied = await copyTextToClipboard(memo.id);
    setMemoIdCopyNotice({ status: copied ? "copied" : "error", id: memo.id });
    window.setTimeout(() => setMemoIdCopyNotice(null), copied ? 2200 : 3000);
  };

  useEffect(() => {
    if (!moveSubmenuOpen) return;
    const timer = window.setTimeout(() => moveNotebookSearchRef.current?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, [moveSubmenuOpen]);

  useEffect(() => {
    const nextTargetId = resolveSelectionMoveTargetNotebookId(
      moveTargetNotebookId,
      moveNotebookOptions.map((option) => option.id),
      notebook?.id
    );

    if (nextTargetId !== moveTargetNotebookId) {
      setMoveTargetNotebookId(nextTargetId);
    }
  }, [moveNotebookOptions, moveTargetNotebookId, notebook?.id]);

  useEffect(() => {
    if (searchFocusToken === 0) {
      return;
    }

    if (mobileSearchActive && !isDesktopViewport()) {
      mobileSearchInputRef.current?.focus();
      return;
    }

    searchInputRef.current?.focus();
  }, [mobileSearchActive, searchFocusToken]);

  useEffect(() => {
    if (!filterOptions.some((option) => option.value === filterMode)) {
      onFilterModeChange("all");
    }
  }, [filterMode, filterOptions, onFilterModeChange]);

  useEffect(() => {
    const media = window.matchMedia("(min-width: 1024px)");
    const sync = () => setIsDesktopList(media.matches);
    sync();
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);

  useEffect(() => {
    memoListVirtualizer.measure();
  }, [isDesktopList, listDensity, memoListVirtualizer]);

  useEffect(() => {
    if (!hasMoreMemos || isLoadingMoreMemos) {
      return;
    }

    const scrollContainer = listScrollRef.current;
    if (!scrollContainer) {
      return;
    }

    const handleScroll = () => {
      const remaining = scrollContainer.scrollHeight - scrollContainer.scrollTop - scrollContainer.clientHeight;

      if (remaining < 480) {
        onLoadMoreMemos();
      }
    };

    handleScroll();
    scrollContainer.addEventListener("scroll", handleScroll, { passive: true });
    return () => scrollContainer.removeEventListener("scroll", handleScroll);
  }, [hasMoreMemos, isLoadingMoreMemos, onLoadMoreMemos]);

  useEffect(() => {
    const scrollContainer = listScrollRef.current;
    if (!scrollContainer) {
      return;
    }

    skipSelectedMemoAutoScrollRef.current = true;
    scrollContainer.scrollTo({ top: 0, behavior: "auto" });

    const resetSkipTimer = window.setTimeout(() => {
      skipSelectedMemoAutoScrollRef.current = false;
    }, 0);

    return () => window.clearTimeout(resetSkipTimer);
  }, [filterMode, notebook?.id, pinnedSortModeValue, search, sortMode, view]);

  useEffect(() => {
    if (!selectionMode || selectedMemoIds.size === 0) {
      return;
    }

    const visibleMemoIdSet = new Set(visibleMemoIds);
    const nextSelectedMemoIds = Array.from(selectedMemoIds).filter((memoId) => visibleMemoIdSet.has(memoId));

    if (nextSelectedMemoIds.length === selectedMemoIds.size) {
      return;
    }

    if (nextSelectedMemoIds.length === 0) {
      onClearSelection();
      return;
    }

    onReplaceSelection(nextSelectedMemoIds);
  }, [onClearSelection, onReplaceSelection, selectedMemoIds, selectionMode, visibleMemoIds]);

  useEffect(() => {
    if (!selectedMemoId || !visibleMemoIds.includes(selectedMemoId) || !isDesktopViewport()) {
      return;
    }

    if (skipSelectedMemoAutoScrollRef.current) {
      skipSelectedMemoAutoScrollRef.current = false;
      return;
    }

    const scrollContainer = listScrollRef.current;
    if (!scrollContainer) {
      return;
    }

    const selectedIndex = visibleMemoIds.indexOf(selectedMemoId);
    if (selectedIndex < 0) {
      return;
    }

    memoListVirtualizer.scrollToIndex(selectedIndex, { align: "auto" });
  }, [memoListVirtualizer, selectedMemoId, visibleMemoIds]);

  useEffect(() => {
    const wasSelectionMode = previousSelectionModeRef.current;
    previousSelectionModeRef.current = selectionMode;

    if (!wasSelectionMode || selectionMode || !isDesktopViewport()) {
      return;
    }

    const activeElement = document.activeElement;
    const listRoot = listRootRef.current;
    const shouldRestoreFocus =
      !activeElement ||
      activeElement === document.body ||
      (activeElement instanceof HTMLElement && Boolean(listRoot?.contains(activeElement)));

    if (!shouldRestoreFocus) {
      return;
    }

    const memoIdToFocus = lastSelectedMemoId ?? selectedMemoId ?? visibleMemoIds[0];

    if (!memoIdToFocus) {
      return;
    }

    const focusIndex = visibleMemoIds.indexOf(memoIdToFocus);
    if (focusIndex >= 0) {
      memoListVirtualizer.scrollToIndex(focusIndex, { align: "auto" });
    }

    window.setTimeout(() => {
      const scrollContainer = listScrollRef.current;
      if (!scrollContainer) {
        return;
      }

      const escapedMemoId = CSS.escape(memoIdToFocus);
      const memoButton = scrollContainer.querySelector<HTMLButtonElement>(
        `[data-memo-id="${escapedMemoId}"] button`
      );
      memoButton?.focus({ preventScroll: true });
    }, 0);
  }, [lastSelectedMemoId, memoListVirtualizer, selectedMemoId, selectionMode, visibleMemoIds]);

  useEffect(() => {
    if (!selectionMode) {
      setMobileMoveOpen(false);
      setMobileMoreOpen(false);
      return;
    }

    setDesktopActionsOpen(false);
    setDesktopFilterOpen(false);
    setDesktopSortOpen(false);
    setMemoContextMenu(null);
    setMobileListActionsOpen(false);
    setMobileMoveOpen(false);
    setMobileMoreOpen(false);
  }, [selectionMode, setDesktopActionsOpen, setDesktopFilterOpen, setDesktopSortOpen, setMobileListActionsOpen, setMobileMoreOpen, setMobileMoveOpen]);

  useEffect(() => {
    if (!readOnly) {
      return;
    }

    setDesktopActionsOpen(false);
    setDesktopFilterOpen(false);
    setDesktopSortOpen(false);
    setMemoContextMenu(null);
    setMobileListActionsOpen(false);
    setMobileMoveOpen(false);
    setMobileMoreOpen(false);
  }, [readOnly, setDesktopActionsOpen, setDesktopFilterOpen, setDesktopSortOpen, setMobileListActionsOpen, setMobileMoreOpen, setMobileMoveOpen]);

  const handleToggleMemo = (memoId: string, event?: MouseEvent<HTMLElement>) => {
    const currentIndex = visibleMemoIds.indexOf(memoId);
    const anchorIndex = lastSelectedMemoId ? visibleMemoIds.indexOf(lastSelectedMemoId) : -1;

    if (event?.shiftKey && currentIndex >= 0 && anchorIndex >= 0) {
      const start = Math.min(currentIndex, anchorIndex);
      const end = Math.max(currentIndex, anchorIndex);
      onToggleMemo(memoId, visibleMemoIds.slice(start, end + 1));
    } else {
      onToggleMemo(memoId);
    }

    setLastSelectedMemoId(memoId);
  };

  const handleSelectAllVisibleMemos = () => {
    if (visibleMemoIds.length === 0) {
      return;
    }

    onReplaceSelection(visibleMemoIds);
    setLastSelectedMemoId(visibleMemoIds.at(-1) ?? visibleMemoIds[0]);
  };

  const handleClearVisibleMemos = () => {
    const nextSelectedMemoIds = Array.from(selectedMemoIds).filter((memoId) => !visibleMemoIds.includes(memoId));
    onReplaceSelection(nextSelectedMemoIds);
    setLastSelectedMemoId(null);
  };

  const openMemoContextMenuAt = (memo: MemoSummary, clientX: number, clientY: number) => {
    const menuWidth = 224;
    // Anchor at the real click point and re-align the measured content in
    // alignContextMenuToPoint: downward from the click when it fits, otherwise
    // with its bottom edge on the click. Only the horizontal position is clamped.
    const x = Math.min(clientX, Math.max(12, window.innerWidth - menuWidth - 12));

    setMemoContextMenu({ memo, x, y: clientY });
  };

  const handleOpenMemoContextMenu = (memo: MemoSummary, event: MouseEvent<HTMLElement>) => {
    openMemoContextMenuAt(memo, event.clientX, event.clientY);
  };

  const handleOpenSelectionContextMenu = (memo: MemoSummary, event: MouseEvent<HTMLElement>) => {
    if (!isDesktopViewport()) {
      return;
    }

    if (!selectedMemoIds.has(memo.id)) {
      handleToggleMemo(memo.id, event);
    }

    event.preventDefault();
    setMemoContextMenu(null);
  };

  const handleOpenSelectionKeyboardContextMenu = (memo: MemoSummary, target: HTMLElement) => {
    if (!isDesktopViewport()) {
      return;
    }

    if (!selectedMemoIds.has(memo.id)) {
      handleToggleMemo(memo.id);
    }

    setMemoContextMenu(null);
  };

  const handleOpenMemoKeyboardContextMenu = (memo: MemoSummary, target: HTMLElement) => {
    if (!isDesktopViewport()) {
      return;
    }

    const rect = target.getBoundingClientRect();
    openMemoContextMenuAt(memo, rect.left + Math.min(rect.width, 224), rect.top + Math.min(rect.height, 96));
  };

  const handleRevealLocalStorage = () => {
    setMemoContextMenu(null);
    void revealLocalStorage().catch(() => {});
  };

  const focusSearchInput = () => {
    if (mobileSearchActive && !isDesktopViewport()) {
      mobileSearchInputRef.current?.focus();
      return;
    }

    searchInputRef.current?.focus();
  };

  const handleClearSearch = () => {
    onClearSelection();
    onSearch("");
    focusSearchInput();
  };

  const handleSearchChange = (value: string) => {
    if (value !== search) {
      onClearSelection();
    }
    onSearch(value);
  };

  const handleResetListConstraints = () => {
    onClearSelection();
    onFilterModeChange("all");
    onSearch("");
    if (selectedTag) onClearTag();
    focusSearchInput();
  };

  const handleFilterModeChange = (value: MemoFilterMode) => {
    onClearSelection();
    onFilterModeChange(value);
  };

  const handleListDensityChange = (value: MemoListDensity) => {
    setListDensity(value);
    writeMemoListDensityPreference(value);
  };

  const handleMoveTargetSelectKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.currentTarget.blur();
      listRootRef.current?.focus();
      return;
    }

    if (event.key !== "Enter") {
      return;
    }

    if (selectedMemoIds.size === 0 || !moveTargetNotebookId || isMoving || view === "trash") {
      return;
    }

    event.preventDefault();
    onMoveSelectedMemos(moveTargetNotebookId);
  };

  const handleListKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!isDesktopViewport()) {
      return;
    }

    const target = event.target instanceof HTMLElement ? event.target : null;

    if (target?.closest("input, textarea, select, [contenteditable='true']")) {
      return;
    }

    if (event.key === "Escape" && selectionMode) {
      event.preventDefault();
      event.stopPropagation();
      setMemoContextMenu(null);
      onClearSelection();
      setLastSelectedMemoId(null);
      return;
    }

    if (!event.altKey && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a") {
      if (visibleMemoIds.length === 0) {
        return;
      }
      event.preventDefault();
      setMemoContextMenu(null);
      handleSelectAllVisibleMemos();
      return;
    }

    const isDeleteSelectedShortcut =
      !event.altKey &&
      (event.key === "Delete" || ((event.ctrlKey || event.metaKey) && event.key === "Backspace"));

    if (isDeleteSelectedShortcut) {
      if (selectionMode && selectedMemoIds.size > 0) {
        event.preventDefault();
        setMemoContextMenu(null);
        onDeleteSelectedMemos();
        return;
      }

      if (!selectedMemoId || !visibleMemoIds.includes(selectedMemoId)) {
        return;
      }

      event.preventDefault();
      setMemoContextMenu(null);
      onDeleteMemo(selectedMemoId);
      return;
    }
  };

  return (
    <div
      ref={listRootRef}
      className="relative flex h-full min-h-0 flex-col outline-none"
      tabIndex={0}
      onKeyDown={handleListKeyDown}
      onDragEnter={handleFileDragEnter}
      onDragOver={handleFileDragOver}
      onDragLeave={handleFileDragLeave}
      onDrop={handleFileDrop}
    >
      {fileDragActive && (
        <div className="pointer-events-none absolute inset-2 z-40 flex items-center justify-center rounded-lg border-2 border-dashed border-emerald-500 bg-emerald-50/95 p-6 text-center shadow-lg backdrop-blur-sm">
          <div>
            <FileUp className="mx-auto h-8 w-8 text-emerald-600" />
            <div className="mt-3 text-sm font-semibold text-emerald-950">{t("memoList.dropMarkdownTitle")}</div>
            <div className="mt-1 text-xs text-emerald-800">{t("memoList.dropMarkdownDescription")}</div>
          </div>
        </div>
      )}
      <header className="border-b border-slate-200 bg-slate-50 px-4 pb-2 pt-[max(0.375rem,env(safe-area-inset-bottom))] lg:bg-transparent lg:py-3 lg:pt-3">
        {selectionMode ? (
          <div className="mb-3 flex h-10 min-w-0 items-center gap-3 lg:hidden">
            <button
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-slate-500 transition hover:bg-slate-100 hover:text-slate-900"
              type="button"
              title={t("memoList.clearSelection")}
              aria-label={t("memoList.clearSelection")}
              onClick={onClearSelection}
            >
              <X className="h-5 w-5" />
            </button>
            <div className="min-w-0 truncate text-lg font-semibold text-slate-900">{selectionCountLabel}</div>
          </div>
        ) : mobileSearchActive ? (
          <div className="mb-3 flex h-10 min-w-0 items-center gap-2 lg:hidden">
            <button
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-slate-500 transition hover:bg-slate-100 hover:text-slate-900"
              type="button"
              title={t("memoList.cancelSearch")}
              aria-label={t("memoList.cancelSearch")}
              onClick={onCancelMobileSearch}
            >
              <ChevronLeft className="h-5 w-5" />
            </button>
            <div
              className={cn(
                "flex h-9 min-w-0 flex-1 items-center gap-2 rounded-full border bg-card px-3 text-sm shadow-[0_8px_18px_rgba(15,23,42,0.05)] transition",
                searchActive
                  ? "border-emerald-400 bg-emerald-50/80 text-emerald-700 ring-2 ring-emerald-200/70"
                  : "border-slate-200 text-slate-500"
              )}
            >
              <Search className={cn("h-4 w-4 shrink-0", searchActive && "text-emerald-600")} />
              <input
                ref={mobileSearchInputRef}
                type="text"
                role="searchbox"
                value={search}
                autoCapitalize="none"
                autoComplete="off"
                autoCorrect="off"
                enterKeyHint="search"
                spellCheck={false}
                onChange={(event) => handleSearchChange(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key !== "Escape") {
                    return;
                  }

                  event.preventDefault();
                  if (search) {
                    handleClearSearch();
                    return;
                  }
                  onCancelMobileSearch();
                }}
                className="min-w-0 flex-1 bg-transparent text-slate-900 outline-none placeholder:text-slate-400"
                placeholder={t("memoList.searchPlaceholder")}
              />
              {search && (
                <button
                  className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
                  type="button"
                  title={t("memoList.clearSearch")}
                  aria-label={t("memoList.clearSearch")}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={handleClearSearch}
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
            <button
              className="h-9 shrink-0 rounded-md px-2 text-sm font-semibold text-slate-600 transition hover:bg-slate-100 hover:text-slate-900"
              type="button"
              onClick={onCancelMobileSearch}
            >
              {t("memoList.cancel")}
            </button>
          </div>
        ) : null}

        {!mobileSearchActive && (
          <div className="mb-3 flex items-center justify-between gap-3 lg:hidden">
            <div className="flex min-w-0 items-center gap-2">
              {(view === "trash" || selectedTag) && (
                <button
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-slate-600 transition hover:bg-slate-100 hover:text-slate-900"
                  type="button"
                  title={t("notebookPane.backToList")}
                  aria-label={t("notebookPane.backToList")}
                  onClick={view === "trash" ? onBackFromTrash : onClearTag}
                >
                  <ChevronLeft className="h-4 w-4" />
                </button>
              )}
              <button
                className="flex min-w-0 items-center gap-1 rounded-md px-1 py-1 text-left transition hover:bg-slate-100 lg:hidden"
                type="button"
                title={t("memoList.switchNotebook")}
                aria-label={t("memoList.switchNotebook")}
                onClick={onOpenNotebookPicker}
              >
                <span className={`max-w-[190px] truncate ${WORKSPACE_PAGE_TITLE_CLASSNAME}`}>{listTitle}</span>
                <ChevronDown className="h-4 w-4 shrink-0 text-slate-500" />
              </button>
            </div>
            <button
              className={cn(
                "flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-slate-600 transition hover:bg-slate-100 hover:text-slate-900",
                readOnly && "hidden"
              )}
              type="button"
              title={selectionMode ? t("memoList.bulkActions") : t("memoList.listOptions")}
              aria-label={selectionMode ? t("memoList.bulkActions") : t("memoList.listOptions")}
              aria-expanded={selectionMode ? mobileMoreOpen : mobileListActionsOpen}
              onClick={() => {
                if (selectionMode) {
                  setMobileMoreOpen(true);
                  return;
                }
                setMobileListActionsOpen(true);
              }}
            >
              <MoreHorizontal className="h-5 w-5" />
            </button>
          </div>
        )}

        <div className="mb-3 hidden min-w-0 lg:flex items-start gap-1">
          {(view === "trash" || selectedTag) && (
            <Button
              className="-ml-2 mt-0.5 shrink-0"
              size="icon"
              variant="ghost"
              title={t("notebookPane.backToList")}
              aria-label={t("notebookPane.backToList")}
              onClick={view === "trash" ? onBackFromTrash : onClearTag}
            >
              <ChevronLeft className="h-4 w-4" />
            </Button>
          )}
          <div className="min-w-0">
            <div className={`truncate ${WORKSPACE_PAGE_TITLE_CLASSNAME}`}>{listTitle}</div>
            <div className="mt-0.5 truncate text-xs text-slate-500">
              {hasSubNotebooks && onToggleIncludeSubNotebooks ? (
                <button
                  type="button"
                  className="inline-flex items-center gap-1 hover:text-slate-900 transition-colors cursor-pointer"
                  onClick={onToggleIncludeSubNotebooks}
                  title={includeSubNotebooks ? t("memoList.toggleSubNotebooksOff") : t("memoList.toggleSubNotebooksOn")}
                >
                  <span className="underline decoration-dotted underline-offset-2">{listContextLabel}</span>
                </button>
              ) : (
                <span>{listContextLabel}</span>
              )}{" "}
              · {listCountLabel}
            </div>
          </div>
        </div>

        <div className="mb-3 hidden flex-wrap items-center justify-between gap-2 lg:flex">
          <div className="flex min-w-0 flex-wrap items-center gap-1">
            {!readOnly && (
              <Button
                size="icon"
                variant="ghost"
                title={t("memoList.selectMemo")}
                aria-label={t("memoList.selectMemo")}
                onClick={onEnterSelectionMode}
                disabled={!canEnterSelectionMode}
              >
                <CheckSquare className="h-4 w-4" />
              </Button>
            )}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  className={cn(
                    "flex h-8 w-8 shrink-0 items-center justify-center rounded-md border text-xs font-medium transition-all duration-200 outline-none",
                    filterMode === "all"
                      ? "border-slate-200 bg-card text-slate-600 hover:bg-slate-50 hover:text-slate-900"
                      : "border-slate-300 bg-slate-100 text-slate-900 hover:bg-slate-200"
                  )}
                  title={t("memoList.filterTitle", { label: activeFilterLabel })}
                >
                  {getMobileFilterIcon(filterMode)}
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-44 bg-card border border-slate-200 rounded-md py-1 shadow-md">
                {filterOptions.map((option: any) => (
                  <DropdownMenuItem
                    key={option.value}
                    className={cn(
                      "flex h-9 w-full items-center gap-2 px-3 text-left text-sm cursor-pointer outline-none",
                      filterMode === option.value ? "bg-slate-100 text-slate-900" : "text-slate-700 hover:bg-slate-50"
                    )}
                    onClick={() => handleFilterModeChange(option.value)}
                  >
                    {getMobileFilterIcon(option.value)}
                    <span className="min-w-0 flex-1 truncate">{option.label}</span>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>

            <DropdownMenu onOpenChange={(open) => { if (!open) closeSortSubmenu(); }}>
              <Tooltip>
                <TooltipTrigger asChild>
                  <DropdownMenuTrigger asChild>
                    <button
                      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-slate-200 bg-card text-xs font-medium text-slate-600 transition hover:bg-slate-50 hover:text-slate-900 outline-none"
                      aria-label={t("memoList.sortTitle", { label: activeSortLabel })}
                    >
                      <ArrowDownWideNarrow className="h-4 w-4" />
                    </button>
                  </DropdownMenuTrigger>
                </TooltipTrigger>
                <TooltipContent>{t("memoList.sortTitle", { label: activeSortLabel })}</TooltipContent>
              </Tooltip>
              <DropdownMenuContent align="start" className="w-60 bg-card border border-slate-200 rounded-md py-1 shadow-md">
                {showPinnedSort && (
                  <>
                    <DropdownMenuSub {...sortSubmenuState("pinned")}>
                      <DropdownMenuSubTrigger
                        data-sort-trigger="pinned"
                        {...sortSubmenuTriggerHandlers("pinned")}
                        className="flex h-9 w-full items-center gap-2 px-3 text-left text-sm text-slate-700 hover:bg-slate-50 cursor-pointer outline-none"
                      >
                        <span className="min-w-0 flex-1 truncate">{t("memoList.pinnedSortLabel")}</span>
                      </DropdownMenuSubTrigger>
                      <DropdownMenuSubContent
                        data-sort-section="pinned"
                        aria-label={t("memoList.pinnedSortLabel")}
                        className="w-72 bg-card border border-slate-200 rounded-md py-1 shadow-md"
                      >
                        {pinnedSortOptions.map((option) => (
                          <DropdownMenuItem
                            key={option.value}
                            className={cn(
                              "flex h-9 w-full items-center gap-2 px-3 text-left text-sm cursor-pointer outline-none",
                              pinnedSortModeValue === option.value ? "bg-slate-100 text-slate-900" : "text-slate-700 hover:bg-slate-50"
                            )}
                            onClick={() => onPinnedSortModeChange(option.value)}
                          >
                            <span className="min-w-0 flex-1 truncate">{option.label}</span>
                            {pinnedSortModeValue === option.value && <Check className="h-4 w-4 shrink-0 text-emerald-600" />}
                          </DropdownMenuItem>
                        ))}
                      </DropdownMenuSubContent>
                    </DropdownMenuSub>
                    <DropdownMenuSeparator className="my-1 h-px bg-slate-100" />
                  </>
                )}
                <DropdownMenuSub {...sortSubmenuState("regular")}>
                  <DropdownMenuSubTrigger
                    data-sort-trigger="regular"
                    {...sortSubmenuTriggerHandlers("regular")}
                    className="flex h-9 w-full items-center gap-2 px-3 text-left text-sm text-slate-700 hover:bg-slate-50 cursor-pointer outline-none"
                  >
                    <span className="min-w-0 flex-1 truncate">
                      {showPinnedSort ? t("memoList.regularSortLabel") : t("memoList.sort")}
                    </span>
                  </DropdownMenuSubTrigger>
                  <DropdownMenuSubContent
                    data-sort-section="regular"
                    aria-label={showPinnedSort ? t("memoList.regularSortLabel") : undefined}
                    className="w-72 bg-card border border-slate-200 rounded-md py-1 shadow-md"
                  >
                    {memoSortOptions.map((option) => (
                      <DropdownMenuItem
                        key={option.value}
                        className={cn(
                          "flex h-9 w-full items-center gap-2 px-3 text-left text-sm cursor-pointer outline-none",
                          sortMode === option.value ? "bg-slate-100 text-slate-900" : "text-slate-700 hover:bg-slate-50"
                        )}
                        onClick={() => onSortModeChange(option.value)}
                      >
                        <span className="min-w-0 flex-1 truncate">{option.label}</span>
                        {sortMode === option.value && <Check className="h-4 w-4 shrink-0 text-emerald-600" />}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
              </DropdownMenuContent>
            </DropdownMenu>

            <ToggleGroup
              className="h-8 shrink-0 overflow-hidden rounded-md border border-border bg-card"
              type="single"
              value={listDensity}
              onValueChange={(value) => {
                if (value) {
                  handleListDensityChange(value as MemoListDensity);
                }
              }}
            >
              <ToggleGroupItem
                className="rounded-none border-0"
                size="icon"
                title={t("memoList.previewList")}
                value="preview"
                aria-label={t("memoList.previewList")}
              >
                <LayoutList className="h-4 w-4" />
              </ToggleGroupItem>
              <ToggleGroupItem
                className="rounded-none border-0 border-l border-border"
                size="icon"
                title={t("memoList.compactList")}
                value="compact"
                aria-label={t("memoList.compactList")}
              >
                <List className="h-4 w-4" />
              </ToggleGroupItem>
            </ToggleGroup>

            {hasSubNotebooks && onToggleIncludeSubNotebooks && (
              <Button
                size="icon"
                variant="ghost"
                className={cn(
                  "h-8 w-8 shrink-0 rounded-md border text-xs font-medium transition-all duration-200 outline-none",
                  includeSubNotebooks
                    ? "border-emerald-300 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 dark:border-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300"
                    : "border-slate-200 bg-card text-slate-600 hover:bg-slate-50 hover:text-slate-900"
                )}
                title={includeSubNotebooks ? t("memoList.toggleSubNotebooksOff") : t("memoList.toggleSubNotebooksOn")}
                aria-label={includeSubNotebooks ? t("memoList.toggleSubNotebooksOff") : t("memoList.toggleSubNotebooksOn")}
                onClick={onToggleIncludeSubNotebooks}
              >
                <FolderTree className="h-4 w-4" />
              </Button>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {!readOnly && (
              <Button
                size="icon"
                variant="ghost"
                title={syncMemosTitle}
                aria-label={syncMemosTitle}
                disabled={!canSyncMemos || isSyncingMemos}
                onClick={onSyncMemos}
              >
                <RefreshCw className={cn("h-4 w-4", isSyncingMemos && "animate-spin")} />
              </Button>
            )}
            {view === "trash" && (
              <Button
                size="sm"
                variant="danger"
                title={t("memoList.emptyTrashTitle")}
                onClick={onEmptyTrash}
              >
                <Trash2 className="h-4 w-4" />
                {t("memoList.emptyTrash")}
              </Button>
            )}
            {!readOnly && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    size="icon"
                    variant="ghost"
                    title={t("memoList.more")}
                    aria-label={t("memoList.moreActions")}
                  >
                    <MoreHorizontal className="h-4 w-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-40 bg-card border border-slate-200 rounded-md py-1 shadow-md">
                  <DropdownMenuItem
                    className="flex h-9 w-full items-center gap-2 px-3 text-left text-sm text-slate-700 hover:bg-slate-50 cursor-pointer outline-none"
                    onClick={onOpenTags}
                  >
                    <Tags className="h-4 w-4 text-slate-500" />
                    {t("memoList.tags")}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    className="flex h-9 w-full items-center gap-2 px-3 text-left text-sm text-slate-700 hover:bg-slate-50 cursor-pointer outline-none"
                    onClick={onOpenAssets}
                  >
                    <Archive className="h-4 w-4 text-slate-500" />
                    {t("memoList.assets")}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    className="flex h-9 w-full items-center gap-2 px-3 text-left text-sm text-slate-700 hover:bg-slate-50 cursor-pointer outline-none"
                    onClick={view === "trash" ? onEmptyTrash : onOpenTrash}
                  >
                    <Trash2 className="h-4 w-4 text-rose-700" />
                    {view === "trash" ? t("memoList.emptyTrash") : t("memoList.trash")}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    className="flex h-9 w-full items-center gap-2 px-3 text-left text-sm text-slate-700 hover:bg-slate-50 cursor-pointer outline-none"
                    onClick={onOpenSettings}
                  >
                    <KeyRound className="h-4 w-4 text-slate-500" />
                    MCP Token
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        </div>

        <div className={cn("items-center gap-2", mobileSearchActive ? "hidden lg:flex" : "flex")}>
          <div
            className={cn(
              "flex h-mobile-control min-w-0 flex-1 items-center gap-2 rounded-full border px-3 text-sm transition-all duration-200 focus-within:ring-2 lg:rounded-md",
              searchActive
                ? "border-emerald-400 bg-emerald-50/80 text-emerald-700 shadow-[0_0_0_1px_rgba(52,211,153,0.18)] ring-1 ring-emerald-200 focus-within:border-emerald-500 focus-within:bg-card focus-within:ring-emerald-300/50"
                : "border-slate-200 bg-card text-slate-500 hover:border-slate-300 focus-within:border-emerald-400/90 focus-within:bg-card focus-within:ring-emerald-200/60"
            )}
          >
            <Search className={cn("h-4 w-4 shrink-0", searchActive && "text-emerald-600")} />
            <input
              ref={searchInputRef}
              type="text"
              role="searchbox"
              value={search}
              autoCapitalize="none"
              autoComplete="off"
              autoCorrect="off"
              enterKeyHint="search"
              spellCheck={false}
              onChange={(event) => handleSearchChange(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape" && search) {
                  event.preventDefault();
                  handleClearSearch();
                }
              }}
              className="min-w-0 flex-1 bg-transparent text-slate-900 outline-none placeholder:text-slate-400"
              placeholder={t("memoList.searchPlaceholder")}
            />
            {search && (
              <button
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-slate-400 transition hover:bg-card hover:text-slate-700"
                type="button"
                title={t("memoList.clearSearch")}
                aria-label={t("memoList.clearSearch")}
                onMouseDown={(event) => event.preventDefault()}
                onClick={handleClearSearch}
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-2 lg:hidden">
            {mobileFilterOptions.map((option: any) => (
              <button
                key={option.value}
                className={cn(
                  "flex h-mobile-control w-mobile-control items-center justify-center rounded-full border transition",
                  filterMode === option.value
                    ? "border-slate-700 bg-slate-700 text-white shadow-[0_8px_18px_rgba(15,23,42,0.16)]"
                    : "border-slate-200 bg-card text-slate-500 hover:bg-slate-50 hover:text-slate-800"
                )}
                type="button"
                title={filterMode === option.value ? t("memoList.toggleOffFilter", { label: option.label }) : option.label}
                aria-label={filterMode === option.value ? t("memoList.toggleOffFilter", { label: option.label }) : option.label}
                aria-pressed={filterMode === option.value}
                onClick={() => handleFilterModeChange(toggleMobileMemoFilterMode(filterMode, option.value))}
              >
                {getMobileFilterIcon(option.value)}
              </button>
            ))}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  className={cn(
                    "flex h-mobile-control w-mobile-control items-center justify-center rounded-full border transition",
                    filterMode === "all"
                      ? "border-slate-200 bg-card text-slate-500 hover:bg-slate-50 hover:text-slate-800"
                      : "border-slate-700 bg-slate-700 text-white shadow-[0_8px_18px_rgba(15,23,42,0.16)]"
                  )}
                  type="button"
                  title={t("memoList.filterTitle", { label: activeFilterLabel })}
                  aria-label={t("memoList.filterTitle", { label: activeFilterLabel })}
                >
                  {getMobileFilterIcon(filterMode)}
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-48 bg-card border border-slate-200 rounded-md py-1 shadow-md">
                {filterOptions.map((option) => (
                  <DropdownMenuItem
                    key={option.value}
                    className={cn(
                      "flex h-9 w-full items-center justify-between gap-2 px-3 text-left text-sm cursor-pointer outline-none",
                      filterMode === option.value ? "bg-slate-100 font-medium text-slate-900" : "text-slate-700 hover:bg-slate-50"
                    )}
                    onClick={() => handleFilterModeChange(option.value)}
                  >
                    <span className="flex min-w-0 flex-1 items-center gap-2 truncate">
                      {getMobileFilterIcon(option.value)}
                      <span className="truncate">{option.label}</span>
                    </span>
                    {filterMode === option.value && <Check className="h-4 w-4 shrink-0 text-emerald-600" />}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>

        {hasListConstraint && (
          <m.div
            className={cn(
              "mt-3 flex min-h-8 items-center gap-2 rounded-md border px-3 py-1.5 text-xs",
              searchActive
                ? "border-emerald-200 bg-emerald-50 text-emerald-800 shadow-[inset_3px_0_0_#10b981]"
                : "border-slate-200 bg-card text-slate-500"
            )}
            role="status"
            {...contentEnterMotion}
          >
            {searchActive && (
              <span className="flex shrink-0 items-center gap-1 rounded-full bg-emerald-500 px-2 py-1 font-semibold text-white">
                <Search className="h-3 w-3" />
                {t("memoList.searchActive")}
              </span>
            )}
            <span className="min-w-0 flex-1 truncate font-medium">
              {searchActive
                ? t("memoList.searchResults", { count: totalMemoCount })
                : t("memoList.constrainedCount", {
                    label: selectedTag ? `#${selectedTag}` : t("memoList.filterConstraint", { label: activeFilterLabel }),
                    count: totalMemoCount,
                  })}
            </span>
            <button
              className={cn(
                "shrink-0 font-semibold transition",
                searchActive ? "text-emerald-800 hover:text-emerald-950" : "text-slate-600 hover:text-slate-950"
              )}
              type="button"
              onClick={searchActive ? handleClearSearch : handleResetListConstraints}
            >
              {searchActive ? t("memoList.cancelSearch") : t("memoList.reset")}
            </button>
          </m.div>
        )}
      </header>

      <div
        ref={setListScrollNode}
        onDragOver={handlePinnedDragOver}
        onDragLeave={(event) => {
          if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setPinnedDrop(null);
        }}
        onDrop={handlePinnedDrop}
        className="relative min-h-0 flex-1 overflow-y-auto p-3 pb-[calc(7rem+env(safe-area-inset-bottom))] lg:px-0 lg:pb-10 lg:[scrollbar-gutter:stable_both-edges]"
      >
        {isLoading || (isRefreshing && memos.length === 0) ? (
          <LoadingIndicator label={t("memoList.fetchingLatest")} className="px-2 py-4" />
        ) : isError && memos.length === 0 ? (
          <div className="rounded-md border border-dashed border-amber-300 bg-amber-50 px-4 py-9 text-center">
            <div className="text-sm font-semibold text-amber-950">{t("memoList.fetchEmptyTitle")}</div>
            <div className="mx-auto mt-2 max-w-[280px] text-xs leading-5 text-amber-800">
              {t("memoList.fetchEmptyDescription")}
            </div>
            <Button className="mt-4 justify-center" size="sm" variant="soft" onClick={onRetry}>
              <RotateCcw className="h-4 w-4" />
              {t("memoList.retry")}
            </Button>
          </div>
        ) : memos.length === 0 ? (
          <div className="rounded-md border border-dashed border-slate-300 bg-card px-4 py-9 text-center">
            <div className="text-sm font-semibold text-slate-800">
              {memos.length === 0 ? (view === "trash" ? t("memoList.trashEmptyTitle") : t("memoList.emptyTitle")) : t("memoList.noFilteredTitle")}
            </div>
            <div className="mx-auto mt-2 max-w-[260px] text-xs leading-5 text-slate-500">
              {memos.length === 0
                ? view === "trash"
                  ? t("memoList.trashEmptyDescription")
                  : t("memoList.emptyDescription")
                : t("memoList.noFilteredDescription")}
            </div>
            {memos.length === 0 && canCreateMemo && view !== "trash" && (
              <Button className="mt-4 justify-center" size="sm" variant="solid" onClick={() => onCreateMemo()} disabled={isCreating}>
                <FilePlus2 className="h-4 w-4" />
                {t("memoList.newMemo")}
              </Button>
            )}
          </div>
        ) : (
          <div className="lg:overflow-hidden lg:rounded-sm lg:border-y lg:border-slate-200 lg:bg-card">
            <div className="relative w-full" style={{ height: `${memoListVirtualizer.getTotalSize()}px` }}>
              {memoListVirtualizer.getVirtualItems().map((virtualRow) => {
                const memo = memos[virtualRow.index];
                if (!memo) {
                  return null;
                }
                const canReorderMemo = canReorderPins && memo.isPinned;
                const dropSide = pinnedDrop?.memoId === memo.id ? pinnedDrop.side : null;

                return (
                  <div
                    key={virtualRow.key}
                    data-index={virtualRow.index}
                    data-pinned-memo-row={canReorderMemo ? memo.id : undefined}
                    data-pinned-drop={dropSide ?? undefined}
                    ref={(element) => memoListVirtualizer.measureElement(element)}
                    className={cn(
                      "absolute left-0 top-0 w-full",
                      pinnedDragId === memo.id && "opacity-50",
                      dropSide && "z-10 after:pointer-events-none after:absolute after:inset-x-0 after:h-0.5 after:bg-emerald-500",
                      dropSide === "before" && "after:top-0",
                      dropSide === "after" && "after:bottom-0",
                    )}
                    style={{ transform: `translateY(${virtualRow.start}px)` }}
                  >
                    <MemoCard
                      memo={memo}
                      selected={memo.id === selectedMemoId}
                      checked={selectedMemoIds.has(memo.id)}
                      dragMemoIds={selectedMemoIds.has(memo.id) ? Array.from(selectedMemoIds) : [memo.id]}
                      isLast={virtualRow.index === memos.length - 1}
                      isTrashView={view === "trash"}
                      selectionMode={selectionMode}
                      readOnly={readOnly}
                      listDensity={listDensity}
                      sortMode={view === "trash" ? "updated-desc" : memo.isPinned
                        ? (pinnedSortModeValue === "drag" ? sortMode : pinnedSortModeValue)
                        : sortMode}
                      multiSelectKeyDown={multiSelectKeyDown}
                      onOpen={() => onOpenMemo(memo.id)}
                      onPrefetch={onPrefetchMemo ? () => onPrefetchMemo(memo.id) : undefined}
                      onPinnedDragStart={canReorderMemo ? () => setPinnedDragId(memo.id) : undefined}
                      onPinnedDragEnd={clearPinnedDrag}
                      onRestore={() => onRestoreMemo(memo.id)}
                      onDelete={() => onDeleteMemo(memo.id)}
                      onOpenContextMenu={(event) => handleOpenMemoContextMenu(memo, event)}
                      onOpenSelectionContextMenu={(event) => handleOpenSelectionContextMenu(memo, event)}
                      onOpenSelectionKeyboardContextMenu={(target) => handleOpenSelectionKeyboardContextMenu(memo, target)}
                      onOpenKeyboardContextMenu={(target) => handleOpenMemoKeyboardContextMenu(memo, target)}
                      onToggle={(event) => handleToggleMemo(memo.id, event)}
                    />
                  </div>
                );
              })}
            </div>
            {isLoadingMoreMemos && (
              <LoadingIndicator
                label={t("memoList.loadingMore")}
                className="mt-4 justify-center border-t border-slate-100 px-4 py-3 text-xs font-medium lg:mt-0"
              />
            )}
          </div>
        )}
      </div>
      {/* Fades the last row instead of letting the window edge cut it. On
          mobile the list already reserves space above the bottom nav. */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 bottom-0 hidden h-8 bg-gradient-to-t from-card/85 to-transparent lg:block"
        data-list-bottom-fade
      />

      {/* Keep the virtual trigger in the document viewport so fixed coordinates
          are not offset by the memo pane's backdrop-filter containing block. */}
      {memoContextMenu && typeof document !== "undefined" ? createPortal(
        <div style={{ position: "fixed", left: memoContextMenu.x, top: memoContextMenu.y, zIndex: 100 }}>
          <DropdownMenu modal={false} open={true} onOpenChange={(open) => { if (!open) { setMemoContextMenu(null); closeSortSubmenu(); } }}>
            <DropdownMenuTrigger asChild>
              <span className="sr-only" />
            </DropdownMenuTrigger>
            <DropdownMenuContent
              ref={(el) => alignContextMenuToPoint(el, { x: memoContextMenu.x, y: memoContextMenu.y })}
              align="start"
              onCloseAutoFocus={(event) => event.preventDefault()}
              className="max-h-[min(26rem,70vh)] w-64 max-w-[calc(100vw-1.5rem)] overflow-y-auto bg-card border border-slate-200 rounded-md py-1 shadow-md duration-0 data-[state=open]:animate-none data-[state=closed]:animate-none"
              data-memo-actions-menu
            >
              <DropdownMenuSub>
                <DropdownMenuSubTrigger
                  className="flex h-9 w-full items-center gap-2 px-3 text-left text-sm text-slate-700 hover:bg-slate-50 cursor-pointer outline-none"
                >
                  <FileIcon className="h-4 w-4" />
                  <span className="min-w-0 flex-1 truncate">{t("memoList.openMemo")}</span>
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent className="w-52">
                  <DropdownMenuItem
                    className="flex h-9 w-full items-center gap-2 px-3 text-left text-sm text-slate-700 hover:bg-slate-50 cursor-pointer outline-none"
                    onClick={() => {
                      const { memo } = memoContextMenu;
                      setMemoContextMenu(null);
                      onOpenMemo(memo.id);
                    }}
                  >
                    <FilePlus2 className="h-4 w-4" />
                    {t("memoList.openMemoInNewTab")}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    className="flex h-9 w-full items-center gap-2 px-3 text-left text-sm text-slate-700 hover:bg-slate-50 cursor-pointer outline-none"
                    onClick={() => {
                      const { memo } = memoContextMenu;
                      setMemoContextMenu(null);
                      onOpenMemoInNewWindow(memo.id);
                    }}
                  >
                    <AppWindow className="h-4 w-4" />
                    {t("memoList.openMemoInNewWindow")}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    className="flex h-9 w-full items-center gap-2 px-3 text-left text-sm text-slate-700 hover:bg-slate-50 cursor-pointer outline-none"
                    onClick={() => {
                      const { memo } = memoContextMenu;
                      setMemoContextMenu(null);
                      onOpenMemoInCurrentTab(memo.id);
                    }}
                  >
                    <FileIcon className="h-4 w-4" />
                    {t("memoList.openMemoInCurrentTab")}
                  </DropdownMenuItem>
                </DropdownMenuSubContent>
              </DropdownMenuSub>
              <DropdownMenuItem
                className="flex h-9 w-full items-center gap-2 px-3 text-left text-sm text-slate-700 hover:bg-slate-50 cursor-pointer outline-none"
                onClick={() => {
                  const { memo } = memoContextMenu;
                  setMemoContextMenu(null);
                  handleToggleMemo(memo.id);
                }}
              >
                <CheckSquare className="h-4 w-4" />
                {t("memoList.selectMemo")}
              </DropdownMenuItem>
              <DropdownMenuSeparator className="my-1 h-px bg-slate-100" />
              <DropdownMenuSub>
                <DropdownMenuSubTrigger
                  className="flex h-9 w-full items-center gap-2 px-3 text-left text-sm text-slate-700 hover:bg-slate-50 cursor-pointer outline-none"
                >
                  <Filter className="h-4 w-4" />
                  <span className="min-w-0 flex-1 truncate">{t("memoList.filter")}</span>
                  <span className="text-xs text-slate-400 font-normal">{activeFilterLabel}</span>
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent className="w-44 bg-card border border-slate-200 rounded-md py-1 shadow-md">
                  {filterOptions.map((option: any) => (
                    <DropdownMenuItem
                      key={option.value}
                      className={cn(
                        "flex h-9 w-full items-center justify-between gap-2 px-3 text-left text-sm cursor-pointer outline-none",
                        filterMode === option.value ? "bg-slate-100 font-medium text-slate-900" : "text-slate-700 hover:bg-slate-50"
                      )}
                      onClick={() => {
                        setMemoContextMenu(null);
                        handleFilterModeChange(option.value);
                      }}
                    >
                      <span className="flex items-center gap-2 min-w-0 flex-1 truncate">
                        {getMobileFilterIcon(option.value)}
                        <span className="truncate">{option.label}</span>
                      </span>
                      {filterMode === option.value && <Check className="h-4 w-4 shrink-0 text-emerald-600" />}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuSubContent>
              </DropdownMenuSub>
              {showPinnedSort && (
                <DropdownMenuSub {...sortSubmenuState("pinned")}>
                  <DropdownMenuSubTrigger
                    data-sort-trigger="pinned"
                    {...sortSubmenuTriggerHandlers("pinned")}
                    className="flex h-9 w-full items-center gap-2 px-3 text-left text-sm text-slate-700 hover:bg-slate-50 cursor-pointer outline-none"
                  >
                    <Star className="h-4 w-4" />
                    <span className="min-w-0 flex-1 truncate">{t("memoList.pinnedSortLabel")}</span>
                  </DropdownMenuSubTrigger>
                  <DropdownMenuSubContent
                    data-sort-section="pinned"
                    aria-label={t("memoList.pinnedSortLabel")}
                    className="w-72 bg-card border border-slate-200 rounded-md py-1 shadow-md"
                  >
                    {pinnedSortOptions.map((option) => (
                      <DropdownMenuItem
                        key={option.value}
                        className={cn(
                          "flex h-9 w-full items-center justify-between gap-2 px-3 text-left text-sm cursor-pointer outline-none",
                          pinnedSortModeValue === option.value ? "bg-slate-100 font-medium text-slate-900" : "text-slate-700 hover:bg-slate-50"
                        )}
                        onClick={() => {
                          setMemoContextMenu(null);
                          onPinnedSortModeChange(option.value);
                        }}
                      >
                        <span className="min-w-0 flex-1 truncate">{option.label}</span>
                        {pinnedSortModeValue === option.value && <Check className="h-4 w-4 shrink-0 text-emerald-600" />}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
              )}
              <DropdownMenuSub {...sortSubmenuState("regular")}>
                <DropdownMenuSubTrigger
                  data-sort-trigger="regular"
                  {...sortSubmenuTriggerHandlers("regular")}
                  className="flex h-9 w-full items-center gap-2 px-3 text-left text-sm text-slate-700 hover:bg-slate-50 cursor-pointer outline-none"
                >
                  <ArrowDownWideNarrow className="h-4 w-4" />
                  <span className="min-w-0 flex-1 truncate">
                    {showPinnedSort ? t("memoList.regularSortLabel") : t("memoList.sort")}
                  </span>
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent
                  data-sort-section="regular"
                  aria-label={showPinnedSort ? t("memoList.regularSortLabel") : undefined}
                  className="w-72 bg-card border border-slate-200 rounded-md py-1 shadow-md"
                >
                  {memoSortOptions.map((option) => (
                    <DropdownMenuItem
                      key={option.value}
                      className={cn(
                        "flex h-9 w-full items-center justify-between gap-2 px-3 text-left text-sm cursor-pointer outline-none",
                        sortMode === option.value ? "bg-slate-100 font-medium text-slate-900" : "text-slate-700 hover:bg-slate-50"
                      )}
                      onClick={() => {
                        setMemoContextMenu(null);
                        onSortModeChange(option.value);
                      }}
                    >
                      <span className="min-w-0 flex-1 truncate">{option.label}</span>
                      {sortMode === option.value && <Check className="h-4 w-4 shrink-0 text-emerald-600" />}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuSubContent>
              </DropdownMenuSub>
              <DropdownMenuSub>
                <DropdownMenuSubTrigger
                  className="flex h-9 w-full items-center gap-2 px-3 text-left text-sm text-slate-700 hover:bg-slate-50 cursor-pointer outline-none"
                >
                  {listDensity === "compact" ? <List className="h-4 w-4" /> : <LayoutList className="h-4 w-4" />}
                  <span className="min-w-0 flex-1 truncate">{t("memoList.listDensity")}</span>
                  <span className="text-xs text-slate-400 font-normal">
                    {listDensity === "compact" ? t("memoList.compactList") : t("memoList.previewList")}
                  </span>
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent className="w-44 bg-card border border-slate-200 rounded-md py-1 shadow-md">
                  <DropdownMenuItem
                    className={cn(
                      "flex h-9 w-full items-center justify-between gap-2 px-3 text-left text-sm cursor-pointer outline-none",
                      listDensity === "preview" ? "bg-slate-100 font-medium text-slate-900" : "text-slate-700 hover:bg-slate-50"
                    )}
                    onClick={() => {
                      setMemoContextMenu(null);
                      handleListDensityChange("preview");
                    }}
                  >
                    <span className="flex items-center gap-2 min-w-0 flex-1 truncate">
                      <LayoutList className="h-4 w-4" />
                      <span className="truncate">{t("memoList.previewList")}</span>
                    </span>
                    {listDensity === "preview" && <Check className="h-4 w-4 shrink-0 text-emerald-600" />}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    className={cn(
                      "flex h-9 w-full items-center justify-between gap-2 px-3 text-left text-sm cursor-pointer outline-none",
                      listDensity === "compact" ? "bg-slate-100 font-medium text-slate-900" : "text-slate-700 hover:bg-slate-50"
                    )}
                    onClick={() => {
                      setMemoContextMenu(null);
                      handleListDensityChange("compact");
                    }}
                  >
                    <span className="flex items-center gap-2 min-w-0 flex-1 truncate">
                      <List className="h-4 w-4" />
                      <span className="truncate">{t("memoList.compactList")}</span>
                    </span>
                    {listDensity === "compact" && <Check className="h-4 w-4 shrink-0 text-emerald-600" />}
                  </DropdownMenuItem>
                </DropdownMenuSubContent>
              </DropdownMenuSub>
              {hasSubNotebooks && onToggleIncludeSubNotebooks && (
                <DropdownMenuItem
                  className="flex h-9 w-full items-center justify-between gap-2 px-3 text-left text-sm text-slate-700 hover:bg-slate-50 cursor-pointer outline-none"
                  onClick={() => {
                    setMemoContextMenu(null);
                    onToggleIncludeSubNotebooks();
                  }}
                >
                  <span className="flex items-center gap-2 min-w-0 flex-1 truncate">
                    <FolderTree className="h-4 w-4" />
                    <span className="truncate">{t("memoList.includeSubNotebooks")}</span>
                  </span>
                  <span className="text-xs text-slate-400 font-normal">
                    {includeSubNotebooks ? t("memoList.includeSubNotebooksActive") : t("memoList.includeSubNotebooksInactive")}
                  </span>
                </DropdownMenuItem>
              )}
              <DropdownMenuSeparator className="my-1 h-px bg-slate-100" />
              {canRevealLocalStorage() && (
                <DropdownMenuItem
                  className="flex h-9 w-full items-center gap-2 px-3 text-left text-sm text-slate-700 hover:bg-slate-50 cursor-pointer outline-none"
                  onClick={handleRevealLocalStorage}
                >
                  <FolderOpen className="h-4 w-4" />
                  {t("common.showInFileManager")}
                </DropdownMenuItem>
              )}
              {view !== "trash" && (
                <DropdownMenuItem
                  className="flex h-9 w-full items-center gap-2 px-3 text-left text-sm text-slate-700 hover:bg-slate-50 cursor-pointer outline-none"
                  disabled={isPinning}
                  onClick={() => {
                    const { memo } = memoContextMenu;
                    setMemoContextMenu(null);
                    onTogglePinMemo(memo);
                  }}
                >
                  <Star className={cn("h-4 w-4", memoContextMenu.memo.isPinned && "fill-amber-400 text-amber-500")} />
                  {memoContextMenu.memo.isPinned ? t("memoList.unpin") : t("memoList.pinMemo")}
                </DropdownMenuItem>
              )}
              <DropdownMenuItem
                className="flex h-9 w-full items-center gap-2 px-3 text-left text-sm text-slate-700 hover:bg-slate-50 cursor-pointer outline-none"
                onClick={() => {
                  const { memo } = memoContextMenu;
                  setMemoContextMenu(null);
                  void copyTextToClipboard(memo.title ?? "");
                }}
              >
                <Copy className="h-4 w-4 text-slate-500" />
                {t("memoList.copyFullTitle")}
              </DropdownMenuItem>
              <DropdownMenuItem
                className="flex h-9 w-full items-center gap-2 px-3 text-left text-sm text-slate-700 hover:bg-slate-50 cursor-pointer outline-none"
                disabled={isLocalMemoId(memoContextMenu.memo.id)}
                onClick={() => void handleCopyContextMemoId()}
              >
                <Copy className="h-4 w-4 text-slate-500" />
                {t(isLocalMemoId(memoContextMenu.memo.id) ? "editor.copyNoteIdAfterSync" : "editor.copyNoteId")}
              </DropdownMenuItem>
              <DropdownMenuSeparator className="my-1 h-px bg-slate-100" />
              {view === "trash" ? (
                <>
                  <DropdownMenuItem
                    className="flex h-9 w-full items-center gap-2 px-3 text-left text-sm text-slate-700 hover:bg-slate-50 cursor-pointer outline-none"
                    onClick={() => {
                      const { memo } = memoContextMenu;
                      setMemoContextMenu(null);
                      onRestoreMemo(memo.id);
                    }}
                  >
                    <RotateCcw className="h-4 w-4" />
                    {t("memoList.restoreMemo")}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    className="flex h-9 w-full items-center gap-2 px-3 text-left text-sm text-rose-700 hover:bg-rose-50 cursor-pointer outline-none"
                    onClick={() => {
                      const { memo } = memoContextMenu;
                      setMemoContextMenu(null);
                      onDeleteMemo(memo.id);
                    }}
                  >
                    <Trash2 className="h-4 w-4" />
                    {t("memoList.permanentDelete")}
                  </DropdownMenuItem>
                </>
              ) : (
                <>
                  <DropdownMenuSub
                    open={moveSubmenuOpen}
                    onOpenChange={(open) => {
                      setMoveSubmenuOpen(open);
                      if (!open) setMoveNotebookQuery("");
                    }}
                  >
                    <DropdownMenuSubTrigger
                      className="flex h-9 w-full items-center gap-2 px-3 text-left text-sm text-slate-700 hover:bg-slate-50 cursor-pointer outline-none"
                      disabled={moveNotebookOptions.length === 0}
                    >
                      <Folder className="h-4 w-4" />
                      <span className="min-w-0 flex-1 truncate">{t("memoList.moveToNotebook")}</span>
                    </DropdownMenuSubTrigger>
                    <DropdownMenuSubContent sideOffset={6} className="w-60 overflow-hidden p-0">
                      <div className="border-b border-slate-100 bg-card p-2">
                        <div className="flex h-8 items-center gap-2 rounded-md border border-slate-200 px-2">
                          <Search className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                          <input
                            ref={moveNotebookSearchRef}
                            aria-label={t("memoList.searchNotebook")}
                            className="h-full w-full min-w-0 bg-transparent text-sm text-slate-700 outline-none placeholder:text-slate-400"
                            placeholder={t("memoList.searchNotebook")}
                            value={moveNotebookQuery}
                            onChange={(event) => setMoveNotebookQuery(event.target.value)}
                            onKeyDown={(event) => {
                              if (event.key.length === 1) event.stopPropagation();
                            }}
                          />
                        </div>
                      </div>
                      <div className="max-h-56 overflow-y-auto bg-card p-1">
                        {filteredMoveNotebookOptions.length === 0 ? (
                          <div className="px-3 py-6 text-center text-xs text-slate-500">{t("memoList.noNotebookFound")}</div>
                        ) : (
                          filteredMoveNotebookOptions.map((option) => (
                            <DropdownMenuItem
                              key={option.id}
                              className={cn(
                                "flex h-9 items-center gap-2 px-3 text-sm",
                                option.id === memoContextMenu.memo.notebookId ? "font-semibold text-slate-950" : "text-slate-700"
                              )}
                              style={{ paddingLeft: `${12 + option.depth * 14}px` }}
                              disabled={option.id === memoContextMenu.memo.notebookId}
                              onSelect={() => {
                                const { memo } = memoContextMenu;
                                setMemoContextMenu(null);
                                onMoveMemo(memo.id, option.id);
                              }}
                            >
                              <NotebookIcon className="h-4 w-4 shrink-0" />
                              <span className="min-w-0 flex-1 truncate">{option.name}</span>
                            </DropdownMenuItem>
                          ))
                        )}
                      </div>
                    </DropdownMenuSubContent>
                  </DropdownMenuSub>
                  <DropdownMenuSeparator className="my-1 h-px bg-slate-100" />
                  <DropdownMenuItem
                    className="flex h-9 w-full items-center gap-2 px-3 text-left text-sm text-slate-700 hover:bg-slate-50 cursor-pointer outline-none"
                    disabled={isLocalMemoId(memoContextMenu.memo.id)}
                    onClick={() => requestContextDocumentAction("share")}
                  >
                    <Share2 className="h-4 w-4 text-slate-500" />
                    {t(isLocalMemoId(memoContextMenu.memo.id) ? "sharing.afterSync" : "sharing.action")}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    className="flex h-9 w-full items-center gap-2 px-3 text-left text-sm text-slate-700 hover:bg-slate-50 cursor-pointer outline-none"
                    onClick={() => requestContextDocumentAction("export-markdown")}
                  >
                    <FileDown className="h-4 w-4 text-slate-500" />
                    {t("editor.exportMarkdown")}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    className="flex h-9 w-full items-center gap-2 px-3 text-left text-sm text-slate-700 hover:bg-slate-50 cursor-pointer outline-none"
                    onClick={() => requestContextDocumentAction("export-html")}
                  >
                    <FileCode2 className="h-4 w-4 text-slate-500" />
                    {t("editor.exportHtml")}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    className="flex h-9 w-full items-center gap-2 px-3 text-left text-sm text-slate-700 hover:bg-slate-50 cursor-pointer outline-none"
                    onClick={() => requestContextDocumentAction("export-pdf")}
                  >
                    <Printer className="h-4 w-4 text-slate-500" />
                    {t("editor.exportPdf")}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    className="flex h-9 w-full items-center gap-2 px-3 text-left text-sm text-slate-700 hover:bg-slate-50 cursor-pointer outline-none"
                    onClick={() => requestContextDocumentAction("share-image")}
                  >
                    <ImageIcon className="h-4 w-4 text-slate-500" />
                    {t("editor.imageShare.action")}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    className="flex h-9 w-full items-center gap-2 px-3 text-left text-sm text-slate-700 hover:bg-slate-50 cursor-pointer outline-none"
                    onClick={() => requestContextDocumentAction("save-as-template")}
                  >
                    <Pencil className="h-4 w-4 text-slate-500" />
                    {t("templates.saveAsTemplate")}
                  </DropdownMenuItem>
                  <DropdownMenuSeparator className="my-1 h-px bg-slate-100" />
                  <DropdownMenuItem
                    className="flex h-9 w-full items-center gap-2 px-3 text-left text-sm text-rose-700 hover:bg-rose-50 cursor-pointer outline-none"
                    onClick={() => {
                      const { memo } = memoContextMenu;
                      setMemoContextMenu(null);
                      onDeleteMemo(memo.id);
                    }}
                  >
                    <Trash2 className="h-4 w-4" />
                    {t("memoList.deleteMemo")}
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>,
        document.body
      ) : null}

      {memoIdCopyNotice && (
        <ClipboardCopyNotice status={memoIdCopyNotice.status}>
          {t(memoIdCopyNotice.status === "copied" ? "editor.noteIdCopied" : "editor.noteIdCopyFailed", { id: memoIdCopyNotice.id })}
        </ClipboardCopyNotice>
      )}

      {selectionMode && (
        <MobileSelectionActionBar
          canDelete={selectedMemoIds.size > 0 && !isDeleting}
          canMove={selectedMemoIds.size > 0 && view !== "trash" && notebooks.length > 0 && !isMoving}
          deleteTitle={selectionDeleteTitle}
          isTrashView={view === "trash"}
          moveTitle={selectionMoveTitle}
          onDelete={onDeleteSelectedMemos}
          onOpenMore={() => setMobileMoreOpen(true)}
          onOpenMove={() => setMobileMoveOpen(true)}
        />
      )}

      {mobileListActionsOpen && (
        <Suspense fallback={null}>
          <MobileListActionsSheet
            canSelectMemos={canEnterSelectionMode}
            isSelectionMode={selectionMode}
            hasSubNotebooks={hasSubNotebooks}
            includeSubNotebooks={includeSubNotebooks}
            listDescription={listCountLabel}
            listDensity={listDensity}
            listTitle={listTitle}
            sortMode={sortMode}
            pinnedSortMode={pinnedSortModeValue}
            showPinnedSort={showPinnedSort}
            view={view}
            onClose={() => setMobileListActionsOpen(false)}
            onToggleIncludeSubNotebooks={onToggleIncludeSubNotebooks}
            onEmptyTrash={() => {
              setMobileListActionsOpen(false);
              onEmptyTrash();
            }}
            onEnterSelectionMode={() => {
              setMobileListActionsOpen(false);
              onEnterSelectionMode();
            }}
            onOpenAssets={() => {
              setMobileListActionsOpen(false);
              onOpenAssets();
            }}
            onOpenSettings={() => {
              setMobileListActionsOpen(false);
              onOpenSettings();
            }}
            onOpenTags={() => {
              setMobileListActionsOpen(false);
              onOpenTags();
            }}
            onOpenTrash={() => {
              setMobileListActionsOpen(false);
              onOpenTrash();
            }}
            onListDensityChange={(value) => {
              handleListDensityChange(value);
            }}
            onSortModeChange={(value) => {
              onSortModeChange(value);
            }}
            onPinnedSortModeChange={(value) => {
              onPinnedSortModeChange(value);
            }}
          />
        </Suspense>
      )}

      {mobileMoveOpen && (
        <Suspense fallback={null}>
          <MobileMoveSheet
            isMoving={isMoving}
            notebooks={notebooks}
            selectedCount={selectedMemoIds.size}
            selectedNotebookId={moveTargetNotebookId}
            onClose={() => setMobileMoveOpen(false)}
            onMove={(notebookId) => {
              setMoveTargetNotebookId(notebookId);
              onMoveSelectedMemos(notebookId);
              setMobileMoveOpen(false);
            }}
          />
        </Suspense>
      )}

      {mobileMoreOpen && (
        <Suspense fallback={null}>
          <MobileSelectionMoreSheet
            canExport={selectedMemoIds.size > 0 && view !== "trash" && !isExporting}
            canMerge={selectedMemoIds.size >= 2 && view !== "trash" && !isMerging}
            canPin={selectedMemoIds.size > 0 && view !== "trash" && !isPinning}
            canToggleVisibleSelection={canToggleVisibleMemoSelection}
            exportTitle={selectionExportTitle}
            mergeTitle={selectionMergeTitle}
            pinLabel={selectionPinLabel}
            pinTitle={selectionPinTitle}
            selectedCount={selectedMemoIds.size}
            selectionToggleLabel={visibleSelectionToggleLabel}
            selectionToggleTitle={selectionToggleTitle}
            onToggleVisibleSelection={() => {
              setMobileMoreOpen(false);
              if (allVisibleMemosSelected) {
                handleClearVisibleMemos();
                return;
              }
              handleSelectAllVisibleMemos();
            }}
            onClearSelection={() => {
              setMobileMoreOpen(false);
              onClearSelection();
            }}
            onClose={() => setMobileMoreOpen(false)}
            onMerge={() => {
              setMobileMoreOpen(false);
              onMerge();
            }}
            onExport={() => {
              setMobileMoreOpen(false);
              onExportSelectedMemos();
            }}
            onPin={() => {
              setMobileMoreOpen(false);
              onPinSelectedMemos(selectedPinTarget);
            }}
          />
        </Suspense>
      )}
    </div>
  );
};

const NotebookIcon = ({ className }: { className?: string }) => (
  <svg
    className={cn("h-4 w-4", className)}
    fill="none"
    viewBox="0 0 24 24"
    stroke="currentColor"
    strokeWidth={2}
  >
    <path
      strokeLinecap="round"
      strokeLinejoin="round"
      d="M12 6.253v13m0-13C10.832 5.477 9.246 5 7.5 5S4.168 5.477 3 6.253v13C4.168 18.477 5.754 18 7.5 18s3.332.477 4.5 1.253m0-13C13.168 5.477 14.754 5 16.5 5c1.747 0 3.332.477 4.5 1.253v13C19.832 18.477 18.247 18 16.5 18c-1.746 0-3.332.477-4.5 1.253"
    />
  </svg>
);
