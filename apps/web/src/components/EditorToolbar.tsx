import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Editor } from "@tiptap/react";
import { NodeSelection } from "@tiptap/pm/state";
import { ensureCodeBlockTrailingParagraph, type MemoStatus } from "@edgeever/shared";
import { MemoStatusMenu } from "@/components/MemoStatusMenu";
import { setMemoTaskMark } from "@/lib/memo-task-editor";
import { useTranslation } from "react-i18next";
import {
  Undo2,
  Redo2,
  Bold,
  Italic,
  Strikethrough,
  Code2,
  List,
  ListPlus,
  ListTodo,
  ListChecks,
  ListOrdered,
  Quote,
  SquareCode,
  SquareX,
  ChartNoAxesCombined,
  Minus,
  Paperclip,
  Link,
  Link2,
  PenLine,
  Sigma,
  ChevronDown,
  ChevronUp,
  ListChevronsDownUp,
  ListChevronsUpDown,
  ListCollapse,
  ListTree,
  Baseline,
  Highlighter,
  Paintbrush,
  Copy,
  ClipboardCopy,
  ClipboardType,
  ClipboardPaste,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { MEMO_EDITOR_TOOLBAR_COLLAPSED_CLASS_NAME } from "@/components/MemoEditorChromeDensity";
import { MemoEditorToolbarDivider, MemoEditorToolbarRow } from "@/components/MemoEditorToolbarChrome";
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from "@/components/ui/select";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  useFormatPainter,
  copySelectionAsPlainText,
  copySelectionWithFormat,
  pasteClipboardAsPlainText,
} from "@/lib/format-painter";
import {
  EDITOR_HEADING_LEVELS,
  formatShortcutBinding,
  getActiveBlockValue,
  parseHeadingBlockValue,
  readEditorToolbarExpandedPreference,
  writeEditorToolbarExpandedPreference,
  type ShortcutBinding,
} from "@/lib/app-helpers";
import { CODE_BLOCK_LANGUAGES, getCodeBlockLanguageValue } from "@/lib/code-block";
import { EditorTableMenu } from "@/components/EditorTableMenu";
import {
  EditorFontSizeMenu,
  EditorFontSizeStepButtons,
  EditorHighlightColorMenu,
  EditorTextColorMenu,
} from "@/components/EditorInlineStyleMenu";
import {
  setHeadingWithSelectionBoundary, wrapIndentedParagraphInList, addChildTaskItemAtSelection,
  convertNestedRowsToTasks, nearestListDepth,
} from "@/lib/editor-shortcuts";
import { EditorParagraphFormatMenu } from "./EditorParagraphFormatMenu";
import { EditorHeadingNumberMenu } from "./EditorHeadingNumberMenu";
import {
  EDITOR_THEME_NAMES,
  MARKDOWN_THEME_PREFERENCES,
  localizeStoredCustomThemeName,
  useEditorTheme,
  useMarkdownTheme,
} from "@/components/ThemeProvider";

const NATIVE_EDITOR_THEME = "default";

const EditorToolbarButton = ({
  active = false,
  children,
  disabled = false,
  onClick,
  onDoubleClick,
  title,
}: {
  active?: boolean;
  children: ReactNode;
  disabled?: boolean;
  onClick: () => void;
  onDoubleClick?: () => void;
  title: string;
}) => (
  <Tooltip>
    <TooltipTrigger asChild>
      <button
        className={cn(
          "flex h-8 w-8 shrink-0 items-center justify-center rounded-md border text-slate-700 transition disabled:pointer-events-none disabled:opacity-40",
          active
            ? "border-emerald-200 bg-emerald-50 text-emerald-800"
            : "border-transparent bg-transparent hover:border-slate-200 hover:bg-slate-50"
        )}
        type="button"
        aria-label={title}
        aria-pressed={active || undefined}
        disabled={disabled}
        onMouseDown={(event) => event.preventDefault()}
        onClick={onClick}
        onDoubleClick={onDoubleClick}
      >
        {children}
      </button>
    </TooltipTrigger>
    <TooltipContent side="top">{title}</TooltipContent>
  </Tooltip>
);

const isToolbarEditorReady = (editor: Editor | null): editor is Editor =>
  Boolean(editor && !editor.isDestroyed && (editor as { extensionManager?: unknown }).extensionManager);

const toggleCodeBlock = (editor: Editor) => {
  const { from, to, empty } = editor.state.selection;
  const selectedText = editor.state.doc.textBetween(from, to, "\n", "\n");

  if (empty || !selectedText.includes("\n")) {
    editor.chain().focus().toggleCodeBlock().run();
    return;
  }

  editor
    .chain()
    .focus()
    .insertContentAt(
      { from, to },
      {
        type: "codeBlock",
        content: selectedText ? [{ type: "text", text: selectedText }] : undefined,
      }
    )
    .command(ensureCodeBlockTrailingParagraph)
    .run();
};

const insertMermaidDiagram = (editor: Editor) => {
  if (editor.isActive("codeBlock")) {
    editor.chain().focus().updateAttributes("codeBlock", { language: "mermaid" }).run();
    return;
  }

  const { from, to } = editor.state.selection;
  const selectedText = editor.state.doc.textBetween(from, to, "\n", "\n").trim();
  const source = selectedText || "flowchart LR\n  A[Start] --> B[End]";

  editor
    .chain()
    .focus()
    .insertContentAt(
      { from, to },
      {
        type: "codeBlock",
        attrs: { language: "mermaid" },
        content: [{ type: "text", text: source }],
      }
    )
    .command(ensureCodeBlockTrailingParagraph)
    .run();
};

const activeList = (editor: Editor) => {
  const selection = editor.state.selection;
  if (selection instanceof NodeSelection && selection.node.type.name === "taskList") return selection.node;
  const { $from } = selection;
  return $from.node(nearestListDepth($from));
};

const toggleListAtSelection = (editor: Editor, listType: "bulletList" | "orderedList" | "taskList", numbered = false) => {
  editor.commands.focus();
  const listAttributes = listType === "taskList" ? { numbered } : undefined;
  if (wrapIndentedParagraphInList(editor.state, editor.view.dispatch, listType, listAttributes)) return;

  if (listType === "bulletList") {
    editor.commands.toggleBulletList();
  } else if (listType === "orderedList") {
    editor.commands.toggleOrderedList();
  } else if (editor.isActive("taskList")) {
    const list = activeList(editor);
    if (list.type.name !== "taskList") {
      convertNestedRowsToTasks(editor, numbered);
    } else if (numbered || list.attrs.numbered) {
      const { selection, tr } = editor.state;
      if (selection instanceof NodeSelection && selection.node === list) {
        editor.view.dispatch(tr.setNodeAttribute(selection.from, "numbered", !list.attrs.numbered));
      } else {
        editor.commands.updateAttributes("taskList", { numbered: !list.attrs.numbered });
      }
    } else {
      editor.commands.toggleTaskList();
    }
  } else if (editor.commands.toggleTaskList() && numbered) {
    editor.commands.updateAttributes("taskList", { numbered: true });
  }
};

const toggleNumberedTaskList = (editor: Editor) => toggleListAtSelection(editor, "taskList", true);

export const EditorToolbar = ({
  editor,
  readOnly,
  markdownMode = false,
  onMarkdownModeChange,
  markdownModeShortcut,
  onPickAttachment,
  onPickExternalLink,
  onPickNoteLink,
  onInsertHandwritingCanvas,
  onPickMathFormula,
  externalLinkActive = false,
  memoTheme = null,
  onMemoThemeChange,
  memoStatus = null,
  onMemoStatusChange,
  canToggleAllTasks = false,
  onToggleAllTasks,
  toggleAllTasksLabel,
  allTasksCollapsed = false,
  canToggleAllHeadings = false,
  onToggleAllHeadings,
  toggleAllHeadingsLabel,
  allHeadingsCollapsed = false,
}: {
  editor: Editor | null;
  readOnly: boolean;
  markdownMode?: boolean;
  onMarkdownModeChange?: () => void;
  markdownModeShortcut?: ShortcutBinding;
  onPickAttachment?: () => void;
  /** Insert or edit an external hyperlink (not a note reference). */
  onPickExternalLink?: () => void;
  onPickNoteLink?: () => void;
  onInsertHandwritingCanvas?: () => void;
  onPickMathFormula?: () => void;
  externalLinkActive?: boolean;
  /** Built-in editor theme bound to this note; null means the native theme. */
  memoTheme?: string | null;
  /** When provided, the theme picker edits this note's theme instead of the device preference. */
  onMemoThemeChange?: (theme: string | null) => void;
  memoStatus?: MemoStatus | null;
  onMemoStatusChange?: (status: MemoStatus | null) => void | Promise<unknown>;
  canToggleAllTasks?: boolean;
  onToggleAllTasks?: () => void;
  toggleAllTasksLabel?: string;
  allTasksCollapsed?: boolean;
  canToggleAllHeadings?: boolean;
  onToggleAllHeadings?: () => void;
  toggleAllHeadingsLabel?: string;
  allHeadingsCollapsed?: boolean;
}) => {
  const { t } = useTranslation();
  const { markdownThemePreference, setMarkdownTheme } = useMarkdownTheme();
  const { editorTheme, setEditorTheme, customEditorThemes } = useEditorTheme();
  const namedEditorThemes = EDITOR_THEME_NAMES.filter((theme) => theme !== "custom");
  const memoThemeMode = typeof onMemoThemeChange === "function";
  const themeSelectValue = memoThemeMode ? (memoTheme ?? NATIVE_EDITOR_THEME) : editorTheme;
  const handleThemeSelect = (value: string) => {
    if (!memoThemeMode) {
      setEditorTheme(value);
      return;
    }
    onMemoThemeChange(value);
  };
  const controlsRef = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(readEditorToolbarExpandedPreference);
  const [hasOverflow, setHasOverflow] = useState(false);
  const markdownModeShortcutLabel = markdownModeShortcut ? formatShortcutBinding(markdownModeShortcut) : null;
  const editorReady = isToolbarEditorReady(editor);
  const disabled = readOnly || !editorReady;
  const painter = useFormatPainter(editor);
  const blockValue = getActiveBlockValue(editor);
  const isActive = (name: string, attributes?: Record<string, unknown>) => {
    if (!editorReady) {
      return false;
    }

    try {
      return editor.isActive(name, attributes);
    } catch {
      return false;
    }
  };
  const codeBlockActive = isActive("codeBlock");
  const showCodeLanguageSelector = codeBlockActive;
  const codeBlockLanguage = editorReady
    ? getCodeBlockLanguageValue(editor.getAttributes("codeBlock").language)
    : "plaintext";
  const currentList = editorReady && isActive("taskList") ? activeList(editor) : null;
  const taskListActive = currentList?.type.name === "taskList";
  const numberedTaskListActive = taskListActive && Boolean(currentList.attrs.numbered);

  useEffect(() => {
    const controls = controlsRef.current;
    if (!controls) return;

    const updateOverflow = () => {
      const style = window.getComputedStyle(controls);
      const gap = Number.parseFloat(style.columnGap) || 0;
      const horizontalPadding = (Number.parseFloat(style.paddingLeft) || 0) * 2;
      const visibleItems = Array.from(controls.children).filter(
        (child): child is HTMLElement => child instanceof HTMLElement && child.offsetWidth > 0
      );
      const requiredWidth = visibleItems.reduce((width, item) => width + item.offsetWidth, 0)
        + Math.max(0, visibleItems.length - 1) * gap;
      const availableWidth = Math.max(0, controls.clientWidth - horizontalPadding);
      const next = requiredWidth > availableWidth + 1;
      const firstRowTop = Math.min(...visibleItems.map((item) => item.offsetTop));
      const controlHeight = visibleItems.reduce((max, item) => Math.max(max, item.offsetHeight), 0);
      const wrappedRowStart = firstRowTop + controlHeight * 0.75;

      visibleItems.forEach((item) => {
        const wrapped = !expanded && next && item.offsetTop >= wrappedRowStart;
        item.inert = wrapped;
        item.classList.toggle("invisible", wrapped);
      });

      setHasOverflow((current) => {
        return current === next ? current : next;
      });
    };

    updateOverflow();
    const observer = new ResizeObserver(updateOverflow);
    observer.observe(controls);
    Array.from(controls.children).forEach((child) => observer.observe(child));
    return () => {
      observer.disconnect();
      Array.from(controls.children).forEach((child) => {
        if (child instanceof HTMLElement) {
          child.inert = false;
          child.classList.remove("invisible");
        }
      });
    };
  });

  const toggleExpanded = () => {
    const next = !expanded;
    setExpanded(next);
    writeEditorToolbarExpandedPreference(next);
  };

  const canRun = (command: (editor: Editor) => boolean) => {
    if (!isToolbarEditorReady(editor) || readOnly) {
      return false;
    }

    try {
      return command(editor);
    } catch {
      return false;
    }
  };

  const run = (command: (editor: Editor) => void) => {
    if (!isToolbarEditorReady(editor) || readOnly) {
      return;
    }

    try {
      command(editor);
    } catch {
      return;
    }
  };

  const setBlock = (value: string) => {
    run((current) => {
      const chain = current.chain().focus();

      if (value === "paragraph") {
        chain.setParagraph().run();
        return;
      }

      const headingLevel = parseHeadingBlockValue(value);
      if (headingLevel) {
        setHeadingWithSelectionBoundary(current, headingLevel);
      }
    });
  };

  return (
    <TooltipProvider delayDuration={0} skipDelayDuration={0}>
      <div
        className="relative min-w-0 max-w-full border-t border-slate-100 bg-card"
        role="toolbar"
        aria-label={t("editorToolbar.toolbar")}
      >
        <div className="pointer-events-none absolute inset-y-0 left-0 z-10 w-4 bg-gradient-to-r from-card to-transparent sm:hidden" />
        <MemoEditorToolbarRow
          ref={controlsRef}
          className={cn(
            hasOverflow && "pr-14 sm:pr-16",
            !expanded && MEMO_EDITOR_TOOLBAR_COLLAPSED_CLASS_NAME
          )}
        >
          {onMarkdownModeChange && (
            <>
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    className={cn(
                      "flex h-8 shrink-0 items-center rounded-md border px-2.5 text-xs font-medium transition-colors disabled:pointer-events-none disabled:opacity-40",
                      markdownMode
                        ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                        : "border-slate-200/80 bg-card text-slate-700 hover:border-slate-300 hover:bg-slate-50"
                    )}
                    type="button"
                    aria-label={markdownMode ? t("editorToolbar.richText") : t("editorToolbar.markdown")}
                    aria-pressed={markdownMode}
                    disabled={readOnly}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={onMarkdownModeChange}
                  >
                    {markdownMode ? t("editorToolbar.switchToRichText") : t("editorToolbar.switchToMarkdown")}
                  </button>
                </TooltipTrigger>
                <TooltipContent side="top" className="flex items-center gap-2">
                  <span>{markdownMode ? t("editorToolbar.richText") : t("editorToolbar.markdown")}</span>
                  {markdownModeShortcutLabel && (
                    <kbd className="rounded border border-border/20 bg-card/10 px-1.5 py-0.5 font-mono text-[10px] leading-none">
                      {markdownModeShortcutLabel}
                    </kbd>
                  )}
                </TooltipContent>
              </Tooltip>
              <MemoEditorToolbarDivider className="hidden sm:block" />
            </>
          )}
          {onPickAttachment && (
            <>
              <EditorToolbarButton
                title={t("editorToolbar.attachment")}
                disabled={readOnly}
                onClick={onPickAttachment}
              >
                <Paperclip className="h-4 w-4" />
              </EditorToolbarButton>
              <MemoEditorToolbarDivider className="hidden sm:block" />
            </>
          )}
          {onPickExternalLink && (
            <>
              <EditorToolbarButton
                title={
                  externalLinkActive
                    ? t("editorToolbar.externalLinkEdit")
                    : t("editorToolbar.externalLinkShortcut")
                }
                active={externalLinkActive}
                disabled={readOnly}
                onClick={onPickExternalLink}
              >
                <Link className="h-4 w-4" />
              </EditorToolbarButton>
              <MemoEditorToolbarDivider className="hidden sm:block" />
            </>
          )}
          {onPickNoteLink && (
            <>
              <EditorToolbarButton
                title={t("editorToolbar.noteLink")}
                disabled={readOnly}
                onClick={onPickNoteLink}
              >
                <Link2 className="h-4 w-4" />
              </EditorToolbarButton>
              <MemoEditorToolbarDivider className="hidden sm:block" />
            </>
          )}
          {onInsertHandwritingCanvas && !markdownMode && (
            <>
              <EditorToolbarButton
                title={t("editorToolbar.handwritingCanvas")}
                disabled={readOnly}
                onClick={onInsertHandwritingCanvas}
              >
                <PenLine className="h-4 w-4" />
              </EditorToolbarButton>
              <MemoEditorToolbarDivider className="hidden sm:block" />
            </>
          )}
          {onMemoStatusChange && (
            <>
              <MemoStatusMenu status={memoStatus} disabled={readOnly} onStatusChange={onMemoStatusChange} />
              <MemoEditorToolbarDivider className="hidden sm:block" />
            </>
          )}
          {(onToggleAllTasks || onToggleAllHeadings) && !markdownMode && (
            <>
              <EditorToolbarButton
                title={toggleAllTasksLabel ?? t("editorToolbar.collapseAllTasks")}
                active={allTasksCollapsed}
                disabled={disabled || !canToggleAllTasks}
                onClick={() => onToggleAllTasks?.()}
              >
                {allTasksCollapsed
                  ? <ListChevronsUpDown className="h-4 w-4" />
                  : <ListChevronsDownUp className="h-4 w-4" />}
              </EditorToolbarButton>
              <EditorToolbarButton
                title={toggleAllHeadingsLabel ?? t("editorToolbar.collapseAllHeadings")}
                active={allHeadingsCollapsed}
                disabled={disabled || !canToggleAllHeadings}
                onClick={() => onToggleAllHeadings?.()}
              >
                {allHeadingsCollapsed
                  ? <ListCollapse className="h-4 w-4" />
                  : <ListTree className="h-4 w-4" />}
              </EditorToolbarButton>
              <MemoEditorToolbarDivider className="hidden sm:block" />
            </>
          )}
          {markdownMode ? (
            <Select
              value={markdownThemePreference}
              onValueChange={(value) => setMarkdownTheme(value as typeof markdownThemePreference)}
            >
              <SelectTrigger
                aria-label={t("editorToolbar.markdownTheme")}
                className="h-8 w-[11.5rem] shrink-0 whitespace-nowrap border-slate-200 bg-card text-xs text-slate-800 [&>span]:truncate [&>span]:whitespace-nowrap"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="bg-card border border-slate-200 rounded-md py-1 shadow-md">
                {MARKDOWN_THEME_PREFERENCES.map((theme) => (
                  <SelectItem key={theme} value={theme}>
                    {t(`settings.markdownThemes.${theme}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <>
          <Select
            value={themeSelectValue}
            onValueChange={handleThemeSelect}
          >
            <SelectTrigger
              aria-label={t("editorToolbar.editorTheme")}
              className="h-8 w-[6.5rem] shrink-0 whitespace-nowrap border-slate-200 bg-card text-xs text-slate-800 [&>span]:truncate [&>span]:whitespace-nowrap"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="min-w-[10rem] bg-card border border-slate-200 rounded-md py-1 shadow-md">
              {namedEditorThemes.map((theme) => (
                <SelectItem key={theme} value={theme}>
                  {t(`settings.editorThemes.${theme}`)}
                </SelectItem>
              ))}
              {!memoThemeMode && customEditorThemes.map((theme) => (
                <SelectItem key={theme.id} value={theme.id}>
                  {localizeStoredCustomThemeName(theme.name, {
                    defaultName: t("settings.customEditorTheme.defaultName"),
                    newName: (index) => t("settings.customEditorTheme.newName", { n: index }),
                  })}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <MemoEditorToolbarDivider className="hidden sm:block" />
          <Select
            value={blockValue}
            disabled={disabled}
            onValueChange={(value) => setBlock(value)}
          >
            <SelectTrigger className="h-8 w-20 shrink-0 whitespace-nowrap border-slate-200 bg-card text-xs text-slate-800 [&>span]:truncate [&>span]:whitespace-nowrap">
              <SelectValue placeholder={t("editorToolbar.paragraph")} />
            </SelectTrigger>
            <SelectContent className="bg-card border border-slate-200 rounded-md py-1 shadow-md">
              <SelectItem value="paragraph">{t("editorToolbar.paragraph")}</SelectItem>
              {EDITOR_HEADING_LEVELS.map((level) => (
                <SelectItem key={level} value={`heading-${level}`}>
                  {t(`editorToolbar.heading${level}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

              <MemoEditorToolbarDivider className="hidden sm:block" />
          <EditorToolbarButton
            title={t("editorToolbar.undo")}
            disabled={!canRun((current) => current.can().chain().focus().undo().run())}
            onClick={() => run((current) => current.chain().focus().undo().run())}
          >
            <Undo2 className="h-4 w-4" />
          </EditorToolbarButton>
          <EditorToolbarButton
            title={t("editorToolbar.redo")}
            disabled={!canRun((current) => current.can().chain().focus().redo().run())}
            onClick={() => run((current) => current.chain().focus().redo().run())}
          >
            <Redo2 className="h-4 w-4" />
          </EditorToolbarButton>
          <EditorToolbarButton
            title={painter.isActive ? t("editorToolbar.formatPainterActive") : t("editorToolbar.formatPainter")}
            active={painter.isActive}
            disabled={disabled}
            onClick={() => painter.togglePainter(false)}
            onDoubleClick={() => painter.togglePainter(true)}
          >
            <Paintbrush className={cn("h-4 w-4", painter.isActive && "text-emerald-600")} />
          </EditorToolbarButton>

          <DropdownMenu>
            <Tooltip>
              <TooltipTrigger asChild>
                <DropdownMenuTrigger asChild disabled={disabled}>
                  <button
                    type="button"
                    className="flex h-8 items-center gap-0.5 rounded-md border border-transparent px-1.5 text-xs text-slate-700 transition hover:border-slate-200 hover:bg-slate-50 disabled:pointer-events-none disabled:opacity-40"
                    aria-label={t("editorToolbar.copy")}
                  >
                    <Copy className="h-4 w-4" />
                    <ChevronDown className="h-3 w-3 opacity-60" />
                  </button>
                </DropdownMenuTrigger>
              </TooltipTrigger>
              <TooltipContent side="top">{t("editorToolbar.copy")}</TooltipContent>
            </Tooltip>
            <DropdownMenuContent align="start" className="min-w-36">
              <DropdownMenuItem onSelect={() => editor && void copySelectionWithFormat(editor)}>
                <Copy className="mr-2 h-4 w-4" />
                {t("editorToolbar.copy")}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => editor && void copySelectionAsPlainText(editor)}>
                <ClipboardCopy className="mr-2 h-4 w-4" />
                {t("editorToolbar.copyPlainText")}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => editor && void copySelectionAsPlainText(editor, "singleLine")}>
                <ClipboardType className="mr-2 h-4 w-4" />
                {t("editorToolbar.copyPlainTextSingleLine")}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => editor && void pasteClipboardAsPlainText(editor)}>
                <ClipboardPaste className="mr-2 h-4 w-4" />
                {t("editorToolbar.pastePlainText")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

          <MemoEditorToolbarDivider className="hidden sm:block" />
          <EditorToolbarButton
            title={t("editorToolbar.bold")}
            active={isActive("bold")}
            disabled={!canRun((current) => current.can().chain().focus().toggleBold().run())}
            onClick={() => run((current) => current.chain().focus().toggleBold().run())}
          >
            <Bold className="h-4 w-4" />
          </EditorToolbarButton>
          <EditorToolbarButton
            title={t("editorToolbar.italic")}
            active={isActive("italic")}
            disabled={!canRun((current) => current.can().chain().focus().toggleItalic().run())}
            onClick={() => run((current) => current.chain().focus().toggleItalic().run())}
          >
            <Italic className="h-4 w-4" />
          </EditorToolbarButton>
          <EditorToolbarButton
            title={t("editorToolbar.strike")}
            active={isActive("strike")}
            disabled={!canRun((current) => current.can().chain().focus().toggleStrike().run())}
            onClick={() => run((current) => current.chain().focus().toggleStrike().run())}
          >
            <Strikethrough className="h-4 w-4" />
          </EditorToolbarButton>
          <EditorToolbarButton
            title={t("editorToolbar.inlineCode")}
            active={isActive("code")}
            disabled={!canRun((current) => current.can().chain().focus().toggleCode().run())}
            onClick={() => run((current) => current.chain().focus().toggleCode().run())}
          >
            <Code2 className="h-4 w-4" />
          </EditorToolbarButton>
          <EditorFontSizeMenu editor={editor} readOnly={readOnly} />
          <EditorFontSizeStepButtons editor={editor} readOnly={readOnly} />
          <EditorTextColorMenu editor={editor} readOnly={readOnly} />
           <EditorHighlightColorMenu editor={editor} readOnly={readOnly} />
           <EditorParagraphFormatMenu editor={editor} readOnly={readOnly} />
           <EditorHeadingNumberMenu editor={editor} readOnly={readOnly} />

          <MemoEditorToolbarDivider className="hidden sm:block" />
          <EditorToolbarButton
            title={`${t("editorToolbar.bulletList")} · ${t("editorToolbar.listIndentHint")}`}
            active={isActive("bulletList")}
            disabled={disabled}
            onClick={() => run((current) => toggleListAtSelection(current, "bulletList"))}
          >
            <List className="h-4 w-4" />
          </EditorToolbarButton>
          <EditorToolbarButton
            title={`${t("editorToolbar.orderedList")} · ${t("editorToolbar.listIndentHint")}`}
            active={isActive("orderedList")}
            disabled={disabled}
            onClick={() => run((current) => toggleListAtSelection(current, "orderedList"))}
          >
            <ListOrdered className="h-4 w-4" />
          </EditorToolbarButton>
          <EditorToolbarButton
            title={`${t("editorToolbar.taskList")} · ${t("editorToolbar.listIndentHint")}`}
            active={taskListActive && !numberedTaskListActive}
            disabled={disabled}
            onClick={() => run((current) => toggleListAtSelection(current, "taskList"))}
          >
            <ListTodo className="h-4 w-4" />
          </EditorToolbarButton>
          <EditorToolbarButton
            title={t("editorToolbar.taskAddChild")}
            active={false}
            disabled={!canRun((current) => current.can().command(({ state }) => addChildTaskItemAtSelection(state, undefined)))}
            onClick={() => run((current) => current.chain().focus().command(({ state, dispatch }) => addChildTaskItemAtSelection(state, dispatch)).run())}
          >
            <ListPlus className="h-4 w-4" />
          </EditorToolbarButton>
          <EditorToolbarButton
            title={t("editorToolbar.taskRejected")}
            active={isActive("taskItem", { rejected: true })}
            disabled={disabled || !isActive("taskItem")}
            onClick={() => run((current) => setMemoTaskMark(
              current,
              null,
              isActive("taskItem", { rejected: true }) ? "pending" : "rejected",
            ))}
          >
            <SquareX className="h-4 w-4 text-[#dc2626] dark:text-red-400" />
          </EditorToolbarButton>
          <EditorToolbarButton
            title={`${t("editorToolbar.numberedTaskList")} · ${t("editorToolbar.listIndentHint")}`}
            active={numberedTaskListActive}
            disabled={!editorReady || readOnly}
            onClick={() => run(toggleNumberedTaskList)}
          >
            <ListChecks className="h-4 w-4" />
          </EditorToolbarButton>
          <EditorToolbarButton
            title={t("editorToolbar.quote")}
            active={isActive("blockquote")}
            disabled={disabled}
            onClick={() => run((current) => current.chain().focus().toggleBlockquote().run())}
          >
            <Quote className="h-4 w-4" />
          </EditorToolbarButton>
          <EditorToolbarButton
            title={t("editorToolbar.codeBlock")}
            active={codeBlockActive}
            disabled={disabled}
            onClick={() => run(toggleCodeBlock)}
          >
            <SquareCode className="h-4 w-4" />
          </EditorToolbarButton>
          {showCodeLanguageSelector && (
            <Select
              value={codeBlockLanguage}
              disabled={disabled || !codeBlockActive}
              onValueChange={(value) =>
                run((current) => current.chain().focus().updateAttributes("codeBlock", { language: value }).run())
              }
            >
              <SelectTrigger
                className="h-8 w-32 shrink-0 whitespace-nowrap border-slate-200 bg-card text-xs text-slate-800 [&>span]:truncate [&>span]:whitespace-nowrap"
                aria-label={t("editorToolbar.codeLanguage")}
              >
                <SelectValue placeholder={t("editorToolbar.plainText")} />
              </SelectTrigger>
              <SelectContent className="bg-card border border-slate-200 rounded-md py-1 shadow-md">
                {CODE_BLOCK_LANGUAGES.map((language) => (
                  <SelectItem key={language.value} value={language.value}>
                    {language.value === "plaintext" ? t("editorToolbar.plainText") : language.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          <EditorToolbarButton
            title={t("editorToolbar.mermaidDiagram")}
            active={codeBlockActive && codeBlockLanguage === "mermaid"}
            disabled={disabled}
            onClick={() => run(insertMermaidDiagram)}
          >
            <ChartNoAxesCombined className="h-4 w-4" />
          </EditorToolbarButton>
          {onPickMathFormula && (
            <EditorToolbarButton
              title={t("editorToolbar.math")}
              active={isActive("inlineMath") || isActive("blockMath")}
              disabled={disabled}
              onClick={onPickMathFormula}
            >
              <Sigma className="h-4 w-4" />
            </EditorToolbarButton>
          )}
          <EditorToolbarButton
            title={t("editorToolbar.horizontalRule")}
            disabled={disabled}
            onClick={() => run((current) => current.chain().focus().setHorizontalRule().run())}
          >
            <Minus className="h-4 w-4" />
          </EditorToolbarButton>
          <EditorTableMenu editor={editor} readOnly={readOnly} />
            </>
          )}
        </MemoEditorToolbarRow>
        {hasOverflow && (
          <div className="absolute right-3 top-2 z-20 flex h-8 items-center bg-gradient-to-l from-card via-card to-transparent pl-5 sm:right-4 sm:top-0.5">
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  className="flex h-8 w-8 items-center justify-center rounded-md border border-slate-200 bg-card text-slate-700 shadow-sm transition hover:border-slate-300 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/30"
                  type="button"
                  aria-expanded={expanded}
                  aria-label={t(expanded ? "editorToolbar.showLess" : "editorToolbar.showMore")}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={toggleExpanded}
                >
                  {expanded ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                </button>
              </TooltipTrigger>
              <TooltipContent side="top">
                {t(expanded ? "editorToolbar.showLess" : "editorToolbar.showMore")}
              </TooltipContent>
            </Tooltip>
          </div>
        )}
      </div>
    </TooltipProvider>
  );
};
