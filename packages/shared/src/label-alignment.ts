import { Mark } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { EditorState, Transaction } from "@tiptap/pm/state";

export const LABEL_ALIGNMENT_MARK = "labelAlignment";
const MAX_LABEL_WIDTH = 40;
type Range = { from: number; to: number };

export const normalizeLabelWidth = (value: unknown): number | null => {
  if ((typeof value !== "number" && typeof value !== "string") || value === "") return null;
  const width = Number(value);
  return Number.isFinite(width) && width >= 1 && width <= MAX_LABEL_WIDTH ? width : null;
};

/** Keep the label outside other marks so mixed bold/color still forms one column. */
export const LabelAlignment = Mark.create({
  name: LABEL_ALIGNMENT_MARK,
  priority: 1100,
  inclusive: false,
  addAttributes() {
    return {
      width: {
        default: 4,
        parseHTML: (element: HTMLElement) => normalizeLabelWidth(element.getAttribute("data-label-alignment")) ?? 4,
        renderHTML: (attributes: Record<string, unknown>) => {
          const width = normalizeLabelWidth(attributes.width) ?? 4;
          return {
            "data-label-alignment": String(width),
            style: `display: inline-block; width: ${width}em; max-width: 100%; text-align: justify; text-align-last: justify; text-indent: 0; white-space: pre-wrap`,
          };
        },
      },
    };
  },
  parseHTML() { return [{ tag: "span[data-label-alignment]" }]; },
  renderHTML({ HTMLAttributes }) { return ["span", HTMLAttributes, 0]; },
  markdownTokenizer: {
    name: LABEL_ALIGNMENT_MARK,
    level: "inline",
    start: (source) => source.indexOf("<span"),
    tokenize(source, _tokens, lexer) {
      const opening = /^<span\b[^>]*\bdata-label-alignment=["']([^"']*)["'][^>]*>/i.exec(source);
      if (!opening) return undefined;
      const width = normalizeLabelWidth(opening[1]);
      if (width === null) return undefined;
      const tags = /<\/?span\b[^>]*>/gi;
      tags.lastIndex = opening[0].length;
      let depth = 1;
      let tag: RegExpExecArray | null;
      while ((tag = tags.exec(source))) {
        depth += /^<\//.test(tag[0]) ? -1 : 1;
        if (depth === 0) {
          return { type: LABEL_ALIGNMENT_MARK, raw: source.slice(0, tags.lastIndex), width, tokens: lexer.inlineTokens(source.slice(opening[0].length, tag.index)) };
        }
      }
      return undefined;
    },
  },
  parseMarkdown(token, helpers) {
    return helpers.applyMark(LABEL_ALIGNMENT_MARK, helpers.parseInline(token.tokens ?? []), { width: normalizeLabelWidth(token.width) ?? 4 });
  },
  renderMarkdown(node, helpers) {
    const width = normalizeLabelWidth(node.attrs?.width) ?? 4;
    return `<span data-label-alignment="${width}" style="display: inline-block; width: ${width}em; max-width: 100%; text-align: justify; text-align-last: justify; text-indent: 0; white-space: pre-wrap">${helpers.renderChildren(node.content ?? [])}</span>`;
  },
});

type LabelRange = Range & { text: string };
/** hardBreak separates logical lines; a range ending at the next start excludes it. */
const findLogicalLines = (doc: ProseMirrorNode, range: Range): LabelRange[] => {
  const lines: LabelRange[] = [];
  doc.nodesBetween(range.from, range.to, (node, position) => {
    if (node.type.name !== "paragraph" && node.type.name !== "heading") return;
    let text = "";
    node.forEach((child) => {
      text += child.isText ? child.text : child.type.name === "hardBreak" ? "\n" : "\uFFFC".repeat(child.nodeSize);
    });
    let from = position + 1;
    for (const line of text.split("\n")) {
      const to = from + line.length;
      const intersects = range.from === range.to
        ? range.from >= from && range.from <= to
        : range.from <= to && range.to > from;
      if (intersects) lines.push({ from, to, text: line });
      from = to + 1;
    }
    return false;
  });
  return lines;
};

const findLabels = (doc: ProseMirrorNode, range: Range, separator: string): LabelRange[] => {
  const labels: LabelRange[] = [];
  const separators = separator === ":" || separator === "：" ? [":", "："] : [separator];
  for (const { from, text: line } of findLogicalLines(doc, range)) {
    const indexes = separators.map((value) => line.indexOf(value)).filter((index) => index >= 0);
    const index = indexes.length ? Math.min(...indexes) : -1;
    const label = line.slice(0, index);
    const isWebAddress = separators.includes(":") && /^[a-z][a-z\d+.-]*$/i.test(label.trim()) && line.slice(index, index + 3) === "://";
    if (index > 0 && label.trim() && !label.includes("\uFFFC") && !isWebAddress) {
      labels.push({ from, to: from + index, text: label });
    }
  }
  return labels;
};

const labelWidth = (text: string): number => Math.max(1, Array.from(text).reduce((width, character) => {
  if (/\p{Mark}/u.test(character)) return width;
  // CJK fallback fonts can render full-width glyphs up to 1.5em in the app's
  // cross-platform font stack. Reserve that space so mixed bold/color spans do
  // not wrap onto another line before the separator.
  return width + (/^[\x00-\xff]$/.test(character) || /^[\uFF61-\uFF9F]$/.test(character) ? 0.6 : 1.5);
}, 0));

/** Format labels, not their separators or values; text and existing marks stay intact. */
export const updateLabelAlignment = (
  state: EditorState,
  dispatch: ((transaction: Transaction) => void) | undefined,
  options: { separator?: string } = {},
  range: Range = state.selection.empty ? { from: 0, to: state.doc.content.size } : state.selection,
): boolean => {
  const markType = state.schema.marks[LABEL_ALIGNMENT_MARK];
  const separator = options.separator ?? ":";
  if (!markType || !separator.trim() || separator.length > 8 || /[\r\n]/.test(separator)) return false;
  const labels = findLabels(state.doc, range, separator);
  if (!labels.length) return false;
  const width = Math.ceil(Math.max(...labels.map((label) => labelWidth(label.text))) * 10) / 10;
  if (width > MAX_LABEL_WIDTH) return false;
  const transaction = state.tr;
  const mark = markType.create({ width });
  for (const label of labels) transaction.addMark(label.from, label.to, mark);
  if (!transaction.docChanged) return false;
  if (state.storedMarks !== null) transaction.setStoredMarks(state.storedMarks);
  dispatch?.(transaction);
  return true;
};

/** Clear only this layout mark; leave characters and all other formatting alone. */
export const clearLabelAlignment = (
  state: EditorState,
  dispatch: ((transaction: Transaction) => void) | undefined,
  range: Range = state.selection.empty ? { from: 0, to: state.doc.content.size } : state.selection,
): boolean => {
  const markType = state.schema.marks[LABEL_ALIGNMENT_MARK];
  if (!markType) return false;
  const transaction = state.tr;
  for (const line of findLogicalLines(state.doc, range)) {
    transaction.removeMark(line.from, line.to, markType);
  }
  if (!transaction.docChanged) return false;
  if (state.storedMarks) transaction.setStoredMarks(state.storedMarks.filter((mark) => mark.type !== markType));
  dispatch?.(transaction);
  return true;
};
