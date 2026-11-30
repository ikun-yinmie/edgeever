import { useState, useEffect, useRef, type DragEvent } from "react";
import { useTranslation } from "react-i18next";
import * as m from "motion/react-m";
import { Boxes, ChevronDown, FileText, MoreHorizontal, Network, Notebook as NotebookIcon, Pencil, PenLine, Plus, Trash2, Workflow } from "lucide-react";
import type { NotebookNode, NotebookDropPosition } from "@/lib/app-helpers";
import {
  hasMemoDragData,
  hasNotebookDragData,
  getMemoDragIds,
  getNotebookDropPosition,
  notebookTreeContainsId,
  focusNotebookTreeButton,
  NOTEBOOK_DRAG_MIME,
  setMemoDragPreview,
} from "@/lib/app-helpers";
import { cn } from "@/lib/utils";
import type { DiagramKind, Notebook } from "@edgeever/shared";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { contentEnterMotion, treeEnterMotion } from "@/lib/motion";

const NOTEBOOK_DRAG_EXPAND_DELAY_MS = 520;

export const NotebookTreeItem = ({
  node,
  depth,
  selectedNotebookId,
  onSelect,
  onCreateNotebook,
  onCreateMemo,
  onRenameNotebook,
  onDeleteNotebook,
  onMoveNotebook,
  onMoveMemos,
  onDragScroll,
  expandedNotebookIds,
  onOpenChange,
  expandSiblingsRequest,
  onExpandSiblings,
}: {
  node: NotebookNode;
  depth: number;
  selectedNotebookId: string | null;
  onSelect: (notebookId: string) => void;
  onCreateNotebook: (parentId?: string | null) => void;
  onCreateMemo?: (notebookId: string, kind?: DiagramKind | "handwriting") => void;
  onRenameNotebook: (notebook: Notebook) => void;
  onDeleteNotebook: (notebook: Notebook) => void;
  onMoveNotebook: (notebookId: string, targetNotebookId: string, position: NotebookDropPosition) => void;
  onMoveMemos: (memoIds: string[], targetNotebookId: string) => void;
  onDragScroll: (event: DragEvent<HTMLDivElement>) => void;
  expandedNotebookIds: ReadonlySet<string>;
  onOpenChange: (notebookId: string, open: boolean) => void;
  expandSiblingsRequest: { parentId: string | null; token: number } | null;
  onExpandSiblings: (parentId: string | null) => void;
}) => {
  const { t } = useTranslation();
  const open = expandedNotebookIds.has(node.id);
  const hasChildren = node.children.length > 0;
  const selected = node.id === selectedNotebookId;
  const isInbox = node.slug === "inbox";
  const hasSelectedDescendant = selectedNotebookId ? notebookTreeContainsId(node.children, selectedNotebookId) : false;
  const [dropPosition, setDropPosition] = useState<NotebookDropPosition | null>(null);
  const [contextMenuOpen, setContextMenuOpen] = useState(false);
  const [actionsOpen, setActionsOpen] = useState(false);
  const actionsRef = useRef<HTMLDivElement>(null);
  const expandTimerRef = useRef<number | null>(null);

  const clearExpandTimer = () => {
    if (expandTimerRef.current === null) {
      return;
    }

    window.clearTimeout(expandTimerRef.current);
    expandTimerRef.current = null;
  };

  useEffect(() => () => clearExpandTimer(), []);

  useEffect(() => {
    if (!actionsOpen) {
      return;
    }

    const closeOnOutsidePointer = (event: PointerEvent) => {
      if (!actionsRef.current?.contains(event.target as Node)) {
        setActionsOpen(false);
      }
    };

    document.addEventListener("pointerdown", closeOnOutsidePointer);
    return () => document.removeEventListener("pointerdown", closeOnOutsidePointer);
  }, [actionsOpen]);

  useEffect(() => {
    if (!expandSiblingsRequest || expandSiblingsRequest.parentId !== node.parentId || !hasChildren) {
      return;
    }

    onOpenChange(node.id, true);
  }, [expandSiblingsRequest, hasChildren, node.id, node.parentId, onOpenChange]);

  const scheduleDragExpand = (position: NotebookDropPosition) => {
    if (!hasChildren || open || position !== "inside") {
      clearExpandTimer();
      return;
    }

    if (expandTimerRef.current !== null) {
      return;
    }

    expandTimerRef.current = window.setTimeout(() => {
      expandTimerRef.current = null;
      onOpenChange(node.id, true);
    }, NOTEBOOK_DRAG_EXPAND_DELAY_MS);
  };

  const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
    onDragScroll(event);

    if (hasMemoDragData(event.dataTransfer)) {
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = "move";
      setDropPosition("inside");
      scheduleDragExpand("inside");
      return;
    }

    if (!hasNotebookDragData(event.dataTransfer)) {
      return;
    }

    const position = getNotebookDropPosition(event);

    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    setDropPosition(position);
    scheduleDragExpand(position);
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const memoIds = getMemoDragIds(event.dataTransfer);
    const notebookId = event.dataTransfer.getData(NOTEBOOK_DRAG_MIME);
    const position = getNotebookDropPosition(event);
    setDropPosition(null);
    clearExpandTimer();

    if (memoIds.length > 0) {
      onMoveMemos(memoIds, node.id);
      onOpenChange(node.id, true);
      return;
    }

    if (!notebookId || notebookId === node.id) {
      return;
    }

    onMoveNotebook(notebookId, node.id, position);
    onOpenChange(node.id, true);
  };

  return (
    <div>
      <ContextMenu open={contextMenuOpen} onOpenChange={setContextMenuOpen}>
        <ContextMenuTrigger asChild>
          <div
            data-notebook-id={node.id}
            data-notebook-depth={depth}
            className={cn(
              "group relative flex h-9 items-center gap-1 rounded-full px-2 text-sm lg:text-[13px] transition-all duration-200 select-none",
              selected
                ? "edgeever-sidebar-row-active font-medium"
                : hasSelectedDescendant
                  ? "bg-[var(--sidebar-row-hover)] text-slate-900"
                  : "text-slate-700 hover:bg-[var(--sidebar-row-hover)]",
              dropPosition === "inside" && "ring-2 ring-slate-300",
              dropPosition === "inside" && hasChildren && !open && "bg-slate-100"
            )}
            draggable
            onDragStart={(event) => {
              event.dataTransfer.effectAllowed = "move";
              event.dataTransfer.setData(NOTEBOOK_DRAG_MIME, node.id);
              event.dataTransfer.setData("text/plain", node.id);
              setMemoDragPreview(event.dataTransfer, t("notebookTree.dragNotebook", { name: node.name }));
            }}
            onDragOver={handleDragOver}
            onDragLeave={() => {
              setDropPosition(null);
              clearExpandTimer();
            }}
            onDragEnd={clearExpandTimer}
            onDrop={handleDrop}
            style={{ paddingLeft: `${8 + depth * 14}px` }}
          >
            {hasChildren ? (
              <button
                className="flex h-6 w-5 items-center justify-center rounded-full hover:bg-[var(--sidebar-row-hover)] transition-colors"
                type="button"
                onClick={() => onOpenChange(node.id, !open)}
                title={t("notebookTree.expandCollapse")}
                aria-label={open ? t("notebookTree.collapse", { name: node.name }) : t("notebookTree.expand", { name: node.name })}
                aria-expanded={open}
              >
                <ChevronDown
                  className={cn(
                    "h-4 w-4 transition-transform duration-150 ease-out",
                    open ? "rotate-0" : "-rotate-90"
                  )}
                  aria-hidden="true"
                />
              </button>
            ) : (
              <span className="h-6 w-5 shrink-0" aria-hidden="true" />
            )}
            <button
              data-notebook-tree-button
              className="flex min-w-0 flex-1 items-center gap-2 text-left"
              type="button"
              aria-label={selected
                ? t("notebookTree.currentWithCount", { name: node.name, count: node.memoCount })
                : t("notebookTree.switchToWithCount", { name: node.name, count: node.memoCount })}
              aria-current={selected ? "page" : undefined}
              aria-expanded={hasChildren ? open : undefined}
              onClick={() => onSelect(node.id)}
              onKeyDown={(event) => {
                if (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "Home" || event.key === "End") {
                  event.preventDefault();
                  event.stopPropagation();
                  focusNotebookTreeButton(
                    event.currentTarget,
                    event.key === "Home" ? "first" : event.key === "End" ? "last" : event.key === "ArrowDown" ? "next" : "previous"
                  );
                  return;
                }

                if (event.key === "*" || event.key === "Multiply") {
                  event.preventDefault();
                  event.stopPropagation();
                  onExpandSiblings(node.parentId);
                  return;
                }

                if (event.key === "ArrowRight" && hasChildren && !open) {
                  event.preventDefault();
                  event.stopPropagation();
                  onOpenChange(node.id, true);
                  return;
                }

                if (event.key === "ArrowLeft" && hasChildren && open) {
                  event.preventDefault();
                  event.stopPropagation();
                  onOpenChange(node.id, false);
                  return;
                }
              }}
            >
              <NotebookIcon className={cn("h-4 w-4 shrink-0 transition-colors duration-200", selected ? "text-[var(--sidebar-active-accent)]" : hasSelectedDescendant ? "text-slate-700" : "text-slate-500")} />
              <span
                className={cn(
                  "truncate font-medium transition-colors duration-200",
                  selected ? "text-slate-950" : hasSelectedDescendant ? "text-slate-900" : "text-slate-800 group-hover:text-slate-950"
                )}
              >
                {node.name}
              </span>
              <span
                className={cn(
                  "shrink-0 rounded-full bg-[var(--sidebar-count-bg)] px-1.5 py-0.5 text-xs font-normal leading-none tabular-nums transition-colors duration-200",
                  selected ? "font-medium text-slate-600" : "text-slate-500"
                )}
                aria-hidden="true"
              >
                {node.memoCount}
              </span>
            </button>
            <div ref={actionsRef} className="relative shrink-0">
                <button
                  className={cn(
                    "hidden h-6 w-6 items-center justify-center rounded-full group-focus-within:flex group-hover:flex transition-colors duration-150",
                    selected ? "hover:bg-emerald-200/60" : "hover:bg-[var(--sidebar-row-hover)]"
                  )}
                  type="button"
                  title={t("notebookTree.actions")}
                  aria-label={t("notebookTree.actionsAria", { name: node.name })}
                  aria-expanded={actionsOpen}
                  onClick={(event) => {
                    event.stopPropagation();
                    setActionsOpen((openValue) => !openValue);
                  }}
                >
                  <MoreHorizontal className="h-3.5 w-3.5" />
                </button>
              {actionsOpen && (
                <m.div className="absolute right-0 top-8 z-50 w-44 overflow-hidden rounded-md border border-slate-200 bg-card p-1 text-slate-950 shadow-lg" {...contentEnterMotion}>
                  <button
                    className="flex h-9 w-full items-center gap-2 rounded-sm px-2 text-left text-sm outline-none hover:bg-slate-100"
                    type="button"
                    onClick={(event) => {
                      event.stopPropagation();
                      setActionsOpen(false);
                      onCreateNotebook(node.id);
                    }}
                  >
                    <Plus className="h-4 w-4" />
                    {t("notebookTree.newChild")}
                  </button>
                  <button
                    className="flex h-9 w-full items-center gap-2 rounded-sm px-2 text-left text-sm outline-none hover:bg-slate-100"
                    type="button"
                    onClick={(event) => {
                      event.stopPropagation();
                      setActionsOpen(false);
                      onRenameNotebook(node);
                    }}
                  >
                    <Pencil className="h-4 w-4" />
                    {t("notebookTree.rename")}
                  </button>
                {!isInbox && (
                  <>
                    <div className="-mx-1 my-1 h-px bg-slate-100" />
                    <button
                      className="flex h-9 w-full items-center gap-2 rounded-sm px-2 text-left text-sm text-rose-700 outline-none hover:bg-rose-50"
                      type="button"
                      onClick={(event) => {
                        event.stopPropagation();
                        setActionsOpen(false);
                        onDeleteNotebook(node);
                      }}
                    >
                      <Trash2 className="h-4 w-4" />
                      {t("notebookTree.deleteNotebook")}
                    </button>
                  </>
                )}
                </m.div>
              )}
            </div>
            {dropPosition === "before" && (
              <div className="absolute top-0 right-2 h-[3px] bg-slate-400 rounded-full z-30 animate-pulse" style={{ left: `${20 + depth * 14}px` }} />
            )}
            {dropPosition === "after" && (
              <div className="absolute bottom-0 right-2 h-[3px] bg-slate-400 rounded-full z-30 animate-pulse" style={{ left: `${20 + depth * 14}px` }} />
            )}
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent className="w-48 bg-card border border-slate-200 rounded-md py-1 shadow-md">
          {onCreateMemo ? (
            <ContextMenuSub>
              <ContextMenuSubTrigger
                className="flex h-9 items-center gap-2 px-3 text-sm text-slate-700 hover:bg-slate-50 data-[state=open]:bg-slate-50 cursor-pointer outline-none"
                onClick={(event) => {
                  event.preventDefault();
                  setContextMenuOpen(false);
                  onCreateMemo(node.id);
                }}
              >
                <FileText className="h-4 w-4" />
                {t("notebookPane.newMemo")}
              </ContextMenuSubTrigger>
              <ContextMenuSubContent className="w-44 bg-card border border-slate-200 rounded-md py-1 shadow-md">
                <ContextMenuItem
                  className="flex h-9 items-center gap-2 px-3 text-sm text-slate-700 hover:bg-slate-50 cursor-pointer outline-none"
                  onSelect={() => onCreateMemo(node.id)}
                >
                  <FileText className="h-4 w-4" />
                  {t("diagram.normalNote")}
                </ContextMenuItem>
                <ContextMenuItem
                  className="flex h-9 items-center gap-2 px-3 text-sm text-slate-700 hover:bg-slate-50 cursor-pointer outline-none"
                  onSelect={() => onCreateMemo(node.id, "handwriting")}
                >
                  <PenLine className="h-4 w-4" />
                  {t("diagram.handwritingNote")}
                </ContextMenuItem>
                <ContextMenuItem
                  className="flex h-9 items-center gap-2 px-3 text-sm text-slate-700 hover:bg-slate-50 cursor-pointer outline-none"
                  onSelect={() => onCreateMemo(node.id, "mind-map")}
                >
                  <Network className="h-4 w-4" />
                  {t("diagram.mindMap")}
                </ContextMenuItem>
                <ContextMenuItem
                  className="flex h-9 items-center gap-2 px-3 text-sm text-slate-700 hover:bg-slate-50 cursor-pointer outline-none"
                  onSelect={() => onCreateMemo(node.id, "flowchart")}
                >
                  <Workflow className="h-4 w-4" />
                  {t("diagram.flowchart")}
                </ContextMenuItem>
                <ContextMenuItem
                  className="flex h-9 items-center gap-2 px-3 text-sm text-slate-700 hover:bg-slate-50 cursor-pointer outline-none"
                  onSelect={() => onCreateMemo(node.id, "architecture")}
                >
                  <Boxes className="h-4 w-4" />
                  {t("diagram.architecture")}
                </ContextMenuItem>
              </ContextMenuSubContent>
            </ContextMenuSub>
          ) : null}
          <ContextMenuItem
            className="flex h-9 items-center gap-2 px-3 text-sm text-slate-700 hover:bg-slate-50 cursor-pointer outline-none"
            onClick={() => onCreateNotebook(node.id)}
          >
            <Plus className="h-4 w-4" />
            {t("notebookTree.newChild")}
          </ContextMenuItem>
          <ContextMenuItem
            className="flex h-9 items-center gap-2 px-3 text-sm text-slate-700 hover:bg-slate-50 cursor-pointer outline-none"
            onClick={() => onRenameNotebook(node)}
          >
            <Pencil className="h-4 w-4" />
            {t("notebookTree.rename")}
          </ContextMenuItem>
          {!isInbox && (
            <>
              <ContextMenuSeparator className="my-1 h-px bg-slate-100" />
              <ContextMenuItem
                className="flex h-9 items-center gap-2 px-3 text-sm text-rose-700 hover:bg-rose-50 cursor-pointer outline-none"
                onClick={() => onDeleteNotebook(node)}
              >
                <Trash2 className="h-4 w-4" />
                {t("notebookTree.deleteNotebook")}
              </ContextMenuItem>
            </>
          )}
        </ContextMenuContent>
      </ContextMenu>

      {hasChildren && open ? (
        <m.div className="mt-1 space-y-1" {...treeEnterMotion}>
          {node.children.map((child) => (
            <NotebookTreeItem
              key={child.id}
              node={child}
              depth={depth + 1}
              selectedNotebookId={selectedNotebookId}
              onSelect={onSelect}
              onCreateNotebook={onCreateNotebook}
              onCreateMemo={onCreateMemo}
              onRenameNotebook={onRenameNotebook}
              onDeleteNotebook={onDeleteNotebook}
              onMoveNotebook={onMoveNotebook}
              onMoveMemos={onMoveMemos}
              onDragScroll={onDragScroll}
              expandedNotebookIds={expandedNotebookIds}
              onOpenChange={onOpenChange}
              expandSiblingsRequest={expandSiblingsRequest}
              onExpandSiblings={onExpandSiblings}
            />
          ))}
        </m.div>
      ) : null}
    </div>
  );
};
