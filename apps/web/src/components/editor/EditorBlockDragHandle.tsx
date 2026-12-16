import { useEffect, useRef, useState } from "react";
import type { DragHandleRule, NestedOptions } from "@tiptap/extension-drag-handle";
import type { ResolvedPos } from "@tiptap/pm/model";
import type { Editor } from "@tiptap/react";
import { ensureCodeBlockTrailingParagraph } from "@edgeever/shared";
import DragHandle from "@tiptap/extension-drag-handle-react";
import {
  Braces,
  ChevronsDownUp,
  Clapperboard,
  Copy,
  CornerDownLeft,
  GripVertical,
  Heading1,
  Heading2,
  Heading3,
  Heading4,
  Heading5,
  Heading6,
  IndentDecrease,
  IndentIncrease,
  List,
  ListOrdered,
  ListTodo,
  MoreVertical,
  Palette,
  Pilcrow,
  Plus,
  Quote,
  RefreshCw,
  Scissors,
  Sparkles,
  StickyNote,
  Trash2,
} from "lucide-react";
import { wrapInList } from "@tiptap/pm/schema-list";
import { useTranslation } from "react-i18next";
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
import {
  ContextMenuItem,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from "@/components/ui/context-menu";
import { cn } from "@/lib/utils";

const BLOCK_DRAG_HANDLE_CLASS_NAME = "edgeever-block-drag-handle";
const BLOCK_MENU_TRIGGER_CLASS_NAME = "edgeever-block-menu-trigger";

const LIST_ITEM_NODE_TYPES: readonly string[] = ["listItem", "taskItem"];

/** Depth of the innermost list item that contains the resolved position. */
const enclosingListItemDepth = ($pos: ResolvedPos) => {
  for (let depth = $pos.depth; depth > 0; depth -= 1) {
    if (LIST_ITEM_NODE_TYPES.includes($pos.node(depth).type.name)) return depth;
  }
  return -1;
};

/**
 * A row keeps its handle even while the pointer is over the chrome in front of
 * its text (collapse chevron, checkbox). That chrome is not editable content,
 * so the position lookup lands on the row's boundary and the scoring hands the
 * row's sub-tree to the enclosing item: the handle then jumps up to the parent
 * row, away from the pointer, and the ⋮ next to the row can never be clicked.
 * Excluding the blocks that wrap the row's list keeps the handle on the row the
 * pointer is in.
 */
const nestedItemRowRule: DragHandleRule = {
  id: "edgeeverNestedItemRow",
  evaluate: ({ node, pos, $pos }) => {
    const itemDepth = enclosingListItemDepth($pos);
    if (itemDepth < 1) return 0;
    const itemPos = $pos.before(itemDepth);
    const containsItem = pos < itemPos && itemPos + $pos.node(itemDepth).nodeSize <= pos + node.nodeSize;
    return containsItem ? 1000 : 0;
  },
};

/**
 * Keep top-edge parent targeting, but reserve the left edge for reaching the
 * floating handle. A depth-scaled left-edge penalty otherwise switches a
 * nested code block to its enclosing item just before the pointer gets there.
 * Soften the remaining top-edge penalty so nested list rows stay eligible.
 */
const NESTED_DRAG_HANDLE_OPTIONS: NestedOptions = {
  edgeDetection: { edges: ["top"], strength: 100 },
  rules: [nestedItemRowRule],
};

const isBlockHandleEvent = (event: DragEvent, className: string) => {
  const target = event.target;
  return target instanceof Element && Boolean(target.closest(`.${className}`));
};

/** TipTap clears dataTransfer during dragstart; Chrome then refuses the drop unless a type remains. */
const retainBlockDragDataTransfer = (event: DragEvent) => {
  if (!isBlockHandleEvent(event, BLOCK_DRAG_HANDLE_CLASS_NAME) || !event.dataTransfer) {
    return;
  }
  event.dataTransfer.effectAllowed = "move";
  if (![...event.dataTransfer.types].includes("text/plain")) {
    event.dataTransfer.setData("text/plain", " ");
  }
};

type TransformOption = {
  id: string;
  icon: typeof Pilcrow;
  label: string;
  run: (editor: Editor) => boolean;
};

/** Theme (highlight) block kinds, mirroring ThemeBlock.tsx. */
const THEME_BLOCK_KINDS: Array<{ kind: string; icon: typeof Palette }> = [
  { kind: "intro", icon: StickyNote },
  { kind: "key-point", icon: Sparkles },
  { kind: "callout", icon: CornerDownLeft },
  { kind: "chapter", icon: Heading2 },
];

const HEADING_TRANSFORMS: Array<{ level: 1 | 2 | 3 | 4 | 5 | 6; icon: typeof Heading1 }> = [
  { level: 1, icon: Heading1 },
  { level: 2, icon: Heading2 },
  { level: 3, icon: Heading3 },
  { level: 4, icon: Heading4 },
  { level: 5, icon: Heading5 },
  { level: 6, icon: Heading6 },
];

/**
 * Transform helpers run against the target block before the transform:
 * with a caret, re-anchor the selection onto the hovered block; with a
 * selection, keep it so multi-block transforms still apply.
 */
const focusBlockRange = (editor: Editor, range: { from: number; to: number }) => {
  if (!editor.state.selection.empty) return;
  editor.chain().focus().setNodeSelection(range.from).run();
};

const getBlockTransformOptions = (t: (key: string) => string): TransformOption[] => [
  {
    id: "paragraph",
    icon: Pilcrow,
    label: t("editorToolbar.paragraph"),
    run: (editor) => editor.chain().focus().setParagraph().run(),
  },
  ...HEADING_TRANSFORMS.map(({ level, icon }) => ({
    id: `heading-${level}`,
    icon,
    label: t(`editorToolbar.heading${level}` as const),
    run: (editor: Editor) => editor.chain().focus().setHeading({ level }).run(),
  })),
  {
    id: "bullet-list",
    icon: List,
    label: t("editorToolbar.bulletList"),
    run: (editor) => editor.chain().focus().toggleBulletList().run(),
  },
  {
    id: "ordered-list",
    icon: ListOrdered,
    label: t("editorToolbar.orderedList"),
    run: (editor) => editor.chain().focus().toggleOrderedList().run(),
  },
  {
    id: "task-list",
    icon: ListTodo,
    label: t("editorToolbar.taskList"),
    run: (editor) => editor.chain().focus().toggleTaskList().run(),
  },
  {
    id: "blockquote",
    icon: Quote,
    label: t("editorToolbar.quote"),
    run: (editor) => editor.chain().focus().toggleBlockquote().run(),
  },
  {
    id: "code-block",
    icon: Braces,
    label: t("editorToolbar.codeBlock"),
    run: (editor) => editor.chain().focus().setCodeBlock().run(),
  },
  {
    id: "fold",
    icon: ChevronsDownUp,
    label: t("editorToolbar.fold"),
    run: (editor) => editor.chain().focus().setDetails().run(),
  },
  ...THEME_BLOCK_KINDS.map(({ kind, icon }) => ({
    id: `theme-block-${kind}`,
    icon,
    label: t(`editorToolbar.themeBlocks.${kind}` as const),
    run: (editor: Editor) => {
      const { from, to } = editor.state.selection;
      const selectedText = editor.state.doc.textBetween(from, to, "\n", "\n").trim();
      return editor
        .chain()
        .focus()
        .insertContentAt(
          { from, to },
          {
            type: "edgeeverThemeBlock",
            attrs: { kind },
            content: [{ type: "paragraph", content: selectedText ? [{ type: "text", text: selectedText }] : undefined }],
          },
        )
        .run();
    },
  })),
];

/**
 * Resolve the block range the menu operates on.
 * - With a multi-block selection: the whole selected span.
 * - Otherwise: the block the handle is floating next to.
 */
const resolveBlockRange = (editor: Editor, hoveredBlockPos: number | null) => {
  const { from, to, empty } = editor.state.selection;
  if (!empty) {
    const $from = editor.state.doc.resolve(from);
    const $to = editor.state.doc.resolve(to);
    const sharedDepth = Math.min($from.sharedDepth($to.pos), $from.depth);
    const depth = sharedDepth > 0 ? sharedDepth - 1 : 0;
    return {
      from: $from.before(depth + 1),
      to: $to.after(depth + 1),
    };
  }
  if (hoveredBlockPos !== null && hoveredBlockPos >= 0) {
    const node = editor.state.doc.nodeAt(hoveredBlockPos);
    if (node?.isBlock) {
      return { from: hoveredBlockPos, to: hoveredBlockPos + node.nodeSize };
    }
  }
  // Fallback: the block around the caret.
  const { $from } = editor.state.selection;
  const depth = $from.depth > 0 ? $from.depth - 1 : 0;
  const node = $from.node(depth + 1);
  return {
    from: $from.before(depth + 1),
    to: $from.before(depth + 1) + (node?.nodeSize ?? 0),
  };
};

const LIST_NODE_TYPES = ["bulletList", "orderedList", "taskList"];

const canSinkOrLift = (editor: Editor, action: "sink" | "lift") => {
  for (const type of LIST_NODE_TYPES) {
    if (action === "sink" ? editor.can().sinkListItem(type) : editor.can().liftListItem(type)) {
      return true;
    }
  }
  // Plain blocks can always be indented by wrapping them in a temporary list.
  return true;
};

const indentListItem = (editor: Editor, action: "sink" | "lift") => {
  for (const type of LIST_NODE_TYPES) {
    const chain = editor.chain().focus();
    const command = action === "sink" ? chain.sinkListItem(type) : chain.liftListItem(type);
    if (command.run()) {
      return true;
    }
  }
  return false;
};

/** Indent a non-list block by wrapping it in a bullet list; reduce by unwrapping one level. */
const indentPlainBlock = (editor: Editor, action: "sink" | "lift") => {
  const listType = editor.schema.nodes.bulletList;
  if (!listType) return false;
  return wrapInList(listType)(editor.state, editor.view.dispatch) && action === "sink";
};

const runIndent = (editor: Editor, action: "sink" | "lift") => {
  if (indentListItem(editor, action)) return true;
  return indentPlainBlock(editor, action);
};

type AddBelowOption = {
  id: string;
  icon: typeof Pilcrow;
  label: string;
  insert: (editor: Editor, position: number) => boolean;
};

const getAddBelowOptions = (t: (key: string) => string): AddBelowOption[] => [
  {
    id: "paragraph",
    icon: Pilcrow,
    label: t("editorToolbar.paragraph"),
    insert: (editor, position) => editor.chain().focus().insertContentAt(position, { type: "paragraph" }).run(),
  },
  {
    id: "heading-1",
    icon: Heading1,
    label: t("editorToolbar.heading1"),
    insert: (editor, position) =>
      editor.chain().focus().insertContentAt(position, { type: "heading", attrs: { level: 1 } }).run(),
  },
  {
    id: "heading-2",
    icon: Heading2,
    label: t("editorToolbar.heading2"),
    insert: (editor, position) =>
      editor.chain().focus().insertContentAt(position, { type: "heading", attrs: { level: 2 } }).run(),
  },
  {
    id: "heading-3",
    icon: Heading3,
    label: t("editorToolbar.heading3"),
    insert: (editor, position) =>
      editor.chain().focus().insertContentAt(position, { type: "heading", attrs: { level: 3 } }).run(),
  },
  {
    id: "bullet-list",
    icon: List,
    label: t("editorToolbar.bulletList"),
    insert: (editor, position) =>
      editor
        .chain()
        .focus()
        .insertContentAt(position, { type: "bulletList", content: [{ type: "listItem", content: [{ type: "paragraph" }] }] })
        .run(),
  },
  {
    id: "ordered-list",
    icon: ListOrdered,
    label: t("editorToolbar.orderedList"),
    insert: (editor, position) =>
      editor
        .chain()
        .focus()
        .insertContentAt(position, { type: "orderedList", content: [{ type: "listItem", content: [{ type: "paragraph" }] }] })
        .run(),
  },
  {
    id: "task-list",
    icon: ListTodo,
    label: t("editorToolbar.taskList"),
    insert: (editor, position) =>
      editor
        .chain()
        .focus()
        .insertContentAt(position, {
          type: "taskList",
          content: [{ type: "taskItem", attrs: { checked: false }, content: [{ type: "paragraph" }] }],
        })
        .run(),
  },
  {
    id: "blockquote",
    icon: Quote,
    label: t("editorToolbar.quote"),
    insert: (editor, position) =>
      editor
        .chain()
        .focus()
        .insertContentAt(position, { type: "blockquote", content: [{ type: "paragraph" }] })
        .run(),
  },
  {
    id: "code-block",
    icon: Braces,
    label: t("editorToolbar.codeBlock"),
    insert: (editor, position) =>
      editor.chain().focus().insertContentAt(position, { type: "codeBlock" }).command(ensureCodeBlockTrailingParagraph).run(),
  },
  {
    id: "divider",
    icon: CornerDownLeft,
    label: t("editorToolbar.horizontalRule"),
    insert: (editor, position) =>
      editor.chain().focus().insertContentAt(position, { type: "horizontalRule" }).run(),
  },
  {
    id: "fold",
    icon: ChevronsDownUp,
    label: t("editorToolbar.fold"),
    insert: (editor, position) =>
      editor
        .chain()
        .focus()
        .insertContentAt(position, { type: "details", content: [{ type: "detailsSummary" }, { type: "detailsContent", content: [{ type: "paragraph" }] }] })
        .run(),
  },
  {
    id: "video-embed",
    icon: Clapperboard,
    label: t("editorToolbar.videoEmbed"),
    insert: (editor, position) =>
      editor
        .chain()
        .focus()
        .insertContentAt(position, { type: "edgeeverVideoEmbed", attrs: { url: "", provider: "bilibili", videoId: "", start: 0 } })
        .run(),
  },
  ...THEME_BLOCK_KINDS.map(({ kind, icon }) => ({
    id: `theme-block-${kind}`,
    icon,
    label: t(`editorToolbar.themeBlocks.${kind}` as const),
    insert: (editor: Editor, position: number) =>
      editor
        .chain()
        .focus()
        .insertContentAt(position, {
          type: "edgeeverThemeBlock",
          attrs: { kind },
          content: [{ type: "paragraph" }],
        })
        .run(),
  })),
];

/** Clone the whole block right below itself. */
const duplicateBlock = (editor: Editor, hoveredBlockPos: number | null) => {
  const { from, to } = resolveBlockRange(editor, hoveredBlockPos);
  if (to >= editor.state.doc.content.size) return false;
  const content = editor.state.doc.slice(from, to).content;
  return editor.chain().focus().insertContentAt(to, content).run();
};

/** Clone the block below, then remove the original. */
const cutBlock = (editor: Editor, hoveredBlockPos: number | null) => {
  const { from, to } = resolveBlockRange(editor, hoveredBlockPos);
  const blockLength = to - from;
  if (to + blockLength > editor.state.doc.content.size) return false;
  const content = editor.state.doc.slice(from, to).content;
  const duplicated = editor.chain().focus().insertContentAt(to, content).run();
  if (!duplicated) return false;
  return editor.chain().focus().deleteRange({ from, to }).run();
};

export const EditorBlockTransformMenu = ({ editor, context = false, getTargetPosition }: {
  editor: Editor;
  context?: boolean;
  getTargetPosition?: () => number | null;
}) => {
  const { t } = useTranslation();
  const Sub = context ? ContextMenuSub : DropdownMenuSub;
  const Trigger = context ? ContextMenuSubTrigger : DropdownMenuSubTrigger;
  const Content = context ? ContextMenuSubContent : DropdownMenuSubContent;
  const Item = context ? ContextMenuItem : DropdownMenuItem;

  return (
    <Sub>
      <Trigger className="gap-2">
        <RefreshCw className="h-4 w-4 text-slate-500" aria-hidden="true" />
        <span>{t("editor.blockMenu.transform")}</span>
      </Trigger>
      <Content className="max-h-80 min-w-44 overflow-y-auto">
        {getBlockTransformOptions(t).map((option) => {
          const Icon = option.icon;
          return (
            <Item
              key={option.id}
              className="gap-2"
              onSelect={() => {
                if (editor.isDestroyed || !editor.isEditable) return;
                focusBlockRange(editor, resolveBlockRange(editor, getTargetPosition?.() ?? null));
                option.run(editor);
              }}
            >
              <Icon className="h-4 w-4 text-slate-500" aria-hidden="true" />
              {option.label}
            </Item>
          );
        })}
      </Content>
    </Sub>
  );
};

export const EditorBlockDragHandle = ({ editor }: { editor: Editor }) => {
  const { t } = useTranslation();
  const [menuOpen, setMenuOpen] = useState(false);
  const [collapsibleHandleTarget, setCollapsibleHandleTarget] = useState<"block" | "list" | null>(null);
  const hoveredBlockPosRef = useRef<number | null>(null);

  useEffect(() => {
    document.addEventListener("dragstart", retainBlockDragDataTransfer);
    return () => document.removeEventListener("dragstart", retainBlockDragDataTransfer);
  }, []);

  if (editor.isDestroyed || !editor.isEditable) {
    return null;
  }

  /** The plugin hides the floating handle on editor mouseleave/keydown; lock it while the menu is open. */
  const setHandleLocked = (locked: boolean) => {
    editor.view.dispatch(editor.state.tr.setMeta("lockDragHandle", locked));
  };

  const handleMenuOpenChange = (open: boolean) => {
    setMenuOpen(open);
    setHandleLocked(open);
  };

  const deleteBlock = () => {
    const { from, to } = resolveBlockRange(editor, hoveredBlockPosRef.current);
    editor.chain().focus().deleteRange({ from, to }).run();
  };

  const addBelow = (insert: (position: number) => boolean) => {
    const { to } = resolveBlockRange(editor, hoveredBlockPosRef.current);
    if (to <= 0 || to > editor.state.doc.content.size) return;
    if (!insert(to)) return;
    window.requestAnimationFrame(() => editor.commands.focus(to));
  };

  const addBelowOptions = getAddBelowOptions(t);

  return (
    <DragHandle
      editor={editor}
      className={cn(
        BLOCK_DRAG_HANDLE_CLASS_NAME,
        collapsibleHandleTarget && "edgeever-block-drag-handle-shift",
        collapsibleHandleTarget === "list" && "edgeever-block-drag-handle-list-shift",
      )}
      nested={NESTED_DRAG_HANDLE_OPTIONS}
      onNodeChange={({ node, pos }) => {
        hoveredBlockPosRef.current = pos >= 0 ? pos : null;
        const dom = pos >= 0 ? editor.view.nodeDOM(pos) : null;
        // Native list titles put their fold button outside the list marker;
        // task-item controls live in the row and already leave the handle clear.
        const listTitle = dom instanceof HTMLElement && (dom.closest(".edgeever-list-item-title")
          || (node?.type.name === "listItem" && dom.firstElementChild?.classList.contains("edgeever-list-item-title")));
        const collapsibleBlock = node?.type.name === "details"
          || (dom instanceof HTMLElement && Boolean(dom.closest('[data-type="details"], .edgeever-heading-collapsible')));
        setCollapsibleHandleTarget(listTitle ? "list" : collapsibleBlock ? "block" : null);
      }}
    >
      <span className="sr-only">{t("editor.dragHandle")}</span>
      <GripVertical aria-hidden="true" className="h-4 w-4" />
      <DropdownMenu open={menuOpen} onOpenChange={handleMenuOpenChange}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            className={BLOCK_MENU_TRIGGER_CLASS_NAME}
            aria-label={t("editor.blockMenu.trigger")}
            aria-haspopup="menu"
            onMouseDown={(event) => event.preventDefault()}
            draggable={false}
          >
            <MoreVertical aria-hidden="true" className="h-4 w-4" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" side="right" sideOffset={6} className="min-w-52">
          <EditorBlockTransformMenu editor={editor} getTargetPosition={() => hoveredBlockPosRef.current} />
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={deleteBlock}>
            <Trash2 className="h-4 w-4 text-slate-500" aria-hidden="true" />
            {t("editor.blockMenu.delete")}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => duplicateBlock(editor, hoveredBlockPosRef.current)}>
            <Copy className="h-4 w-4 text-slate-500" aria-hidden="true" />
            {t("editor.blockMenu.duplicate")}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => cutBlock(editor, hoveredBlockPosRef.current)}>
            <Scissors className="h-4 w-4 text-slate-500" aria-hidden="true" />
            {t("editor.blockMenu.cut")}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuSub>
            <DropdownMenuSubTrigger
              className="gap-2"
              disabled={!canSinkOrLift(editor, "sink") && !canSinkOrLift(editor, "lift")}
            >
              <IndentIncrease className="h-4 w-4 text-slate-500" aria-hidden="true" />
              <span>{t("editor.blockMenu.indent")}</span>
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="min-w-40">
              <DropdownMenuItem
                disabled={!canSinkOrLift(editor, "sink")}
                onSelect={() => {
                  focusBlockRange(editor, resolveBlockRange(editor, hoveredBlockPosRef.current));
                  runIndent(editor, "sink");
                }}
              >
                <IndentIncrease className="h-4 w-4 text-slate-500" aria-hidden="true" />
                {t("editor.blockMenu.indentMore")}
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={!canSinkOrLift(editor, "lift")}
                onSelect={() => {
                  focusBlockRange(editor, resolveBlockRange(editor, hoveredBlockPosRef.current));
                  runIndent(editor, "lift");
                }}
              >
                <IndentDecrease className="h-4 w-4 text-slate-500" aria-hidden="true" />
                {t("editor.blockMenu.indentLess")}
              </DropdownMenuItem>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger className="gap-2">
              <Plus className="h-4 w-4 text-slate-500" aria-hidden="true" />
              <span>{t("editor.blockMenu.addBelow")}</span>
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="max-h-80 min-w-44 overflow-y-auto">
              {addBelowOptions.map((option) => {
                const Icon = option.icon;
                return (
                  <DropdownMenuItem
                    key={option.id}
                    onSelect={() => addBelow((position) => option.insert(editor, position))}
                  >
                    <Icon className="h-4 w-4 text-slate-500" aria-hidden="true" />
                    {option.label}
                  </DropdownMenuItem>
                );
              })}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        </DropdownMenuContent>
      </DropdownMenu>
    </DragHandle>
  );
};
