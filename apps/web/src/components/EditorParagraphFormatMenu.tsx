import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Editor } from "@tiptap/react";
import { closeHistory } from "@tiptap/pm/history";
import type { Transaction } from "@tiptap/pm/state";
import { AlignCenter, AlignJustify, AlignLeft, AlignRight, ChevronDown, IndentDecrease, IndentIncrease, ListOrdered } from "lucide-react";
import { useTranslation } from "react-i18next";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ContextMenuItem, ContextMenuLabel, ContextMenuSeparator } from "@/components/ui/context-menu";
import { cn } from "@/lib/utils";
import { LINE_HEIGHTS, LINE_SPACING_MIN, LINE_SPACING_MAX, normalizeLineSpacing, updateParagraphLineSpacing, updateParagraphAlignment, updateLabelAlignment, clearLabelAlignment, type ParagraphFormatAttrs } from "@edgeever/shared";

type Props = { editor: Editor | null; readOnly: boolean };

const run = (editor: Editor | null, readOnly: boolean, command: (editor: Editor) => void) => {
  if (!editor || editor.isDestroyed || !editor.isEditable || readOnly) return;
  editor.chain().focus();
  command(editor);
};

const updateBlocks = (editor: Editor, attrs: Record<string, unknown>) => {
  editor.chain().focus().updateAttributes("paragraph", attrs).updateAttributes("heading", attrs).run();
};

export const EditorParagraphFormatItems = ({ editor, readOnly, context = false }: Props & { context?: boolean }) => {
  const { t } = useTranslation();
  const [selectionOnly] = useState(() => Boolean(editor && !editor.state.selection.empty));
  const selectionBookmark = useRef(editor?.state.selection.getBookmark());
  const [alignmentScope, setAlignmentScope] = useState<"line" | "selection" | "document">(() => selectionOnly ? "selection" : "line");
  const dragTime = useRef<number | null>(null);
  const [separator, setSeparator] = useState(":");
  const [labelResult, setLabelResult] = useState<string | null>(null);
  const disabled = readOnly || !editor || editor.isDestroyed || !editor.isEditable;
  const finishSpacingDrag = () => {
    if (dragTime.current === null) return;
    dragTime.current = null;
    if (editor && !editor.isDestroyed) editor.view.dispatch(closeHistory(editor.state.tr));
  };
  useEffect(() => {
    if (!editor) return;
    const mapSelection = ({ transaction }: { transaction: Transaction }) => {
      selectionBookmark.current = selectionBookmark.current?.map(transaction.mapping);
    };
    editor.on("transaction", mapSelection);
    return () => {
      editor.off("transaction", mapSelection);
      finishSpacingDrag();
    };
  }, [editor]);
  const [spacing, setSpacing] = useState(() => {
    if (!editor) return 0;
    let value: number | undefined;
    const range = selectionOnly && selectionBookmark.current
      ? selectionBookmark.current.resolve(editor.state.doc)
      : { from: 0, to: editor.state.doc.content.size };
    editor.state.doc.nodesBetween(range.from, range.to, (node) => {
      if (value === undefined && (node.type.name === "paragraph" || node.type.name === "heading")) {
        value = normalizeLineSpacing(node.attrs.lineSpacing) ?? 0;
      }
    });
    return value ?? 0;
  });
  const applySpacing = (attrs: Partial<Pick<ParagraphFormatAttrs, "lineHeight" | "lineSpacing">>) => {
    if (!editor || editor.isDestroyed || !editor.isEditable || readOnly) return;
    const range = selectionOnly && selectionBookmark.current
      ? selectionBookmark.current.resolve(editor.state.doc)
      : { from: 0, to: editor.state.doc.content.size };
    updateParagraphLineSpacing(editor.state, (transaction) => {
      // A slow drag still belongs to a single undo event.
      if (dragTime.current !== null) transaction.setTime(dragTime.current);
      editor.view.dispatch(transaction);
    }, attrs, range);
  };
  const applyLayout = (command: (active: Editor, range: { from: number; to: number }, dispatch: (transaction: Transaction) => void) => boolean) => {
    if (!editor || editor.isDestroyed || !editor.isEditable || readOnly) return false;
    const selection = selectionBookmark.current?.resolve(editor.state.doc) ?? editor.state.selection;
    const range = alignmentScope === "document"
      ? { from: 0, to: editor.state.doc.content.size }
      : alignmentScope === "selection" ? selection : { from: selection.head, to: selection.head };
    return command(editor, range, (transaction) => {
      if (!transaction.selection.eq(selection)) {
        const storedMarks = transaction.storedMarks;
        transaction.setSelection(selection.getBookmark().resolve(transaction.doc));
        if (storedMarks !== null) transaction.setStoredMarks(storedMarks);
      }
      editor.view.dispatch(closeHistory(transaction));
    });
  };
  const Item = context ? ContextMenuItem : DropdownMenuItem;
  const Label = context ? ContextMenuLabel : (() => null);
  const Separator = context ? ContextMenuSeparator : DropdownMenuSeparator;
  const apply = (attrs: Record<string, unknown>) => run(editor, readOnly, (active) => updateBlocks(active, attrs));
  const item = (label: string, onSelect: () => void, icon?: ReactNode) => (
    <Item key={label} className="flex cursor-pointer items-center gap-2" disabled={disabled} onSelect={onSelect}>
      {icon}
      <span>{label}</span>
    </Item>
  );

  return (
    <>
      <div
        className="w-64 max-w-full space-y-2 px-2 py-2"
        onPointerDown={(event) => event.stopPropagation()}
        onKeyDown={(event) => { if (event.key !== "Escape" && event.key !== "Tab") event.stopPropagation(); }}
      >
        <label className="grid gap-1 text-xs">
          <span>{t("editorToolbar.alignmentScope")}</span>
          <select
            aria-label={t("editorToolbar.alignmentScope")}
            value={alignmentScope} disabled={disabled}
            className="w-full rounded border border-slate-200 bg-card px-2 py-1 text-sm"
            onChange={(event) => {
              setAlignmentScope(event.target.value as "line" | "selection" | "document");
              setLabelResult(null);
            }}
          >
            <option value="line">{t("editorToolbar.alignmentScopeLine")}</option>
            <option value="selection" disabled={!selectionOnly}>{t("editorToolbar.alignmentScopeSelection")}</option>
            <option value="document">{t("editorToolbar.alignmentScopeDocument")}</option>
          </select>
        </label>
        <p className="text-[11px] text-slate-500">{t("editorToolbar.alignmentScopeHint")}</p>
      </div>
      {item(t("editorToolbar.alignLeft"), () => applyLayout((active, range, dispatch) => updateParagraphAlignment(active.state, dispatch, "left", range)), <AlignLeft className="h-4 w-4" />)}
      {item(t("editorToolbar.alignCenter"), () => applyLayout((active, range, dispatch) => updateParagraphAlignment(active.state, dispatch, "center", range)), <AlignCenter className="h-4 w-4" />)}
      {item(t("editorToolbar.alignRight"), () => applyLayout((active, range, dispatch) => updateParagraphAlignment(active.state, dispatch, "right", range)), <AlignRight className="h-4 w-4" />)}
      {item(t("editorToolbar.alignReset"), () => applyLayout((active, range, dispatch) => updateParagraphAlignment(active.state, dispatch, null, range)))}
      <Separator />
      <div
        className="w-64 max-w-full space-y-2 px-2 py-2"
        onPointerDown={(event) => event.stopPropagation()}
        onKeyDown={(event) => { if (event.key !== "Escape" && event.key !== "Tab") event.stopPropagation(); }}
      >
        <p className="text-xs font-medium">{t("editorToolbar.labelAlignment")}</p>
        <label className="flex items-center gap-2 text-xs">
          <span className="shrink-0">{t("editorToolbar.labelSeparator")}</span>
          <input
            type="text" value={separator} maxLength={8} disabled={disabled}
            className="min-w-0 flex-1 rounded border border-slate-200 bg-transparent px-2 py-1 text-sm outline-none focus:border-emerald-500"
            onChange={(event) => { setSeparator(event.target.value); setLabelResult(null); }}
          />
        </label>
        <p className="text-[11px] text-slate-500">{t("editorToolbar.labelAlignmentHint")}</p>
        <button
          type="button" disabled={disabled || !separator.trim()}
          className="w-full rounded bg-emerald-600 px-2 py-1.5 text-xs text-white hover:bg-emerald-700 disabled:opacity-40"
          onClick={() => {
            const changed = applyLayout((active, range, dispatch) => updateLabelAlignment(active.state, dispatch, { separator }, range));
            setLabelResult(t(changed ? "editorToolbar.labelAlignmentApplied" : "editorToolbar.labelAlignmentUnchanged"));
          }}
        >{t("editorToolbar.labelAlignmentApply")}</button>
        <button
          type="button" disabled={disabled}
          className="w-full rounded border border-slate-200 px-2 py-1.5 text-xs hover:bg-slate-50 disabled:opacity-40"
          onClick={() => {
            const changed = applyLayout((active, range, dispatch) => clearLabelAlignment(active.state, dispatch, range));
            setLabelResult(t(changed ? "editorToolbar.labelAlignmentCleared" : "editorToolbar.labelAlignmentUnchanged"));
          }}
        >{t("editorToolbar.labelAlignmentClear")}</button>
        {labelResult && <p role="status" className="text-[11px] text-slate-500">{labelResult}</p>}
      </div>
      <Separator />
      <Label>{t("editorToolbar.lineSpacing")}</Label>
      <div
        className="w-64 space-y-2 px-2 py-2"
        onPointerDown={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key !== "Escape" && event.key !== "Tab") event.stopPropagation();
        }}
      >
        <p className="text-xs text-slate-500">{t(selectionOnly ? "editorToolbar.lineSpacingSelection" : "editorToolbar.lineSpacingDocument")}</p>
        <label className="grid gap-2 text-xs text-slate-700">
          <span className="flex items-center justify-between gap-3">
            <span>{t("editorToolbar.lineSpacingAdjust")}</span>
            <output className="tabular-nums">{spacing > 0 ? "+" : ""}{spacing} px</output>
          </span>
          <input
            type="range"
            min={LINE_SPACING_MIN}
            max={LINE_SPACING_MAX}
            step={1}
            value={spacing}
            disabled={readOnly || !editor}
            aria-label={t("editorToolbar.lineSpacingAdjust")}
            aria-valuetext={`${spacing > 0 ? "+" : ""}${spacing} px`}
            className="w-full cursor-ew-resize accent-emerald-600"
            onPointerDown={(event) => {
              if (!editor || editor.isDestroyed || !editor.isEditable || readOnly) return;
              event.currentTarget.setPointerCapture(event.pointerId);
              dragTime.current = Date.now();
              editor.view.dispatch(closeHistory(editor.state.tr));
            }}
            onPointerUp={finishSpacingDrag}
            onPointerCancel={finishSpacingDrag}
            onLostPointerCapture={finishSpacingDrag}
            onChange={(event) => {
              const value = Number(event.target.value);
              setSpacing(value);
              applySpacing({ lineSpacing: value });
            }}
          />
        </label>
        <p className="text-[11px] text-slate-500">{t("editorToolbar.lineSpacingAdjustHint")}</p>
      </div>
      {LINE_HEIGHTS.map((height) => item(
        t("editorToolbar.lineSpacingValue", { value: height }),
        () => applySpacing({ lineHeight: height, lineSpacing: null }),
        height === "1.5" ? <AlignJustify className="h-4 w-4" /> : undefined,
      ))}
      {item(t("editorToolbar.lineSpacingReset"), () => applySpacing({ lineHeight: null, lineSpacing: null }))}
      <Separator />
      <Label>{t("editorToolbar.indentation")}</Label>
      {item(t("editorToolbar.indentLess"), () => run(editor, readOnly, (active) => {
        const current = Number(active.getAttributes("paragraph").indentLeft ?? 0);
        updateBlocks(active, { indentLeft: Math.max(0, current - 1) });
      }), <IndentDecrease className="h-4 w-4" />)}
      {item(t("editorToolbar.indentMore"), () => run(editor, readOnly, (active) => {
        const current = Number(active.getAttributes("paragraph").indentLeft ?? 0);
        updateBlocks(active, { indentLeft: Math.min(8, current + 1) });
      }), <IndentIncrease className="h-4 w-4" />)}
      {item(t("editorToolbar.firstLineIndent"), () => apply({ firstLineIndent: 2 }), <ListOrdered className="h-4 w-4" />)}
      {item(t("editorToolbar.clearIndent"), () => apply({ indentLeft: 0, indentRight: 0, firstLineIndent: 0 }))}
    </>
  );
};

export const EditorParagraphFormatMenu = ({ editor, readOnly }: Props) => {
  const { t } = useTranslation();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild disabled={readOnly || !editor || editor.isDestroyed || !editor.isEditable}>
        <button type="button" className={cn("flex h-8 shrink-0 items-center gap-1 rounded-md border border-transparent px-2 text-xs text-slate-700 hover:border-slate-200 hover:bg-slate-50 disabled:pointer-events-none disabled:opacity-40")} aria-label={t("editorToolbar.paragraphFormat")} onMouseDown={(event) => event.preventDefault()}>
          <AlignJustify className="h-4 w-4" />
          <span className="hidden sm:inline">{t("editorToolbar.paragraphFormat")}</span>
          <ChevronDown className="h-3 w-3 opacity-60" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-96 overflow-y-auto">
        <EditorParagraphFormatItems editor={editor} readOnly={readOnly} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
};
