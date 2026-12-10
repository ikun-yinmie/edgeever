import { flattenExtensions, type MarkdownParseHelpers, type MarkdownToken, type Node } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { Table, TableKit } from "@tiptap/extension-table";
import { normalizeParagraphAlignment } from "./paragraph-format";
import { EdgeEverTextStyle, styleToTextStyleAttrs } from "./text-style";

// Reuse StarterKit's installed nodes rather than adding parallel dependencies.
const starterKitNodes = flattenExtensions([StarterKit]).filter(
  (extension): extension is Node => extension.type === "node",
);

// Versioned block metadata stays in the ordinary inline token stream, avoiding
// HTML's DOM-only block parser. Only the first unescaped text token qualifies;
// a horizontal separator (or the end of an empty block) is mandatory. Literal
// brackets are escaped by TipTap's stock serializer, so user text is reversible.
const ALIGNMENT_PREFIX = /^\[edgeever:align:v1:(left|center|right)\](?:[ \t]|$)/;
const alignmentPrefix = (token: MarkdownToken) => token.tokens?.[0]?.type === "text"
  // End-of-token is not end-of-paragraph: `[marker]**body**` lacks the
  // required separator even though Marked splits it into two inline tokens.
  ? ALIGNMENT_PREFIX.exec(token.tokens.map((inline) => inline.raw ?? "").join(""))
  : null;

// The stock HTML fallback needs DOMParser. Recognize the exact span wrapper
// emitted by EdgeEverTextStyle so aligned text retains its existing colors,
// even when labelAlignment and bold are nested inside or outside that span.
export const EdgeEverAlignmentTextStyle = EdgeEverTextStyle.extend({
  markdownTokenizer: {
    name: "textStyle",
    level: "inline",
    start: (source) => source.indexOf('<span style="'),
    tokenize(source, _tokens, lexer) {
      const opening = /^<span style="([^"]*)">/.exec(source);
      if (!opening || !Object.values(styleToTextStyleAttrs(opening[1])).some(Boolean)) return undefined;
      const tags = /<\/?span\b[^>]*>/g;
      tags.lastIndex = opening[0].length;
      let depth = 1;
      let tag: RegExpExecArray | null;
      while ((tag = tags.exec(source))) {
        depth += tag[0].startsWith("</") ? -1 : 1;
        if (depth === 0) {
          return {
            type: "textStyle",
            raw: source.slice(0, tags.lastIndex),
            attrs: { style: opening[1] },
            tokens: lexer.inlineTokens(source.slice(opening[0].length, tag.index)),
          };
        }
      }
      return undefined;
    },
  },
});

/** Containers that synthesize paragraphs must opt into the same block parser. */
export const parseAlignedParagraphMarkdown = (token: MarkdownToken, helpers: MarkdownParseHelpers) => {
  return alignmentPrefix(token)
    ? helpers.parseChildren([{ ...token, type: "paragraph" }])[0]
    : undefined;
};

const withAlignmentMarkdown = (base: Node) => base.extend({
  parseMarkdown(token, helpers) {
    const first = token.tokens?.[0];
    const prefix = alignmentPrefix(token);
    if (!prefix) return base.config.parseMarkdown!.call(this, token, helpers);
    const text = (first!.text ?? "").slice(prefix[0].length);
    const tokens = [
      ...(text ? [{ ...first!, raw: first!.raw!.slice(prefix[0].length), text }] : []),
      ...token.tokens!.slice(1),
    ];
    const parsed = base.config.parseMarkdown!.call(this, { ...token, tokens }, helpers);
    if (Array.isArray(parsed) || !("type" in parsed) || parsed.type !== base.name) return parsed;
    return { ...parsed, attrs: { ...parsed.attrs, textAlign: prefix[1] } };
  },
  renderMarkdown(node, helpers, context) {
    const body = base.config.renderMarkdown!.call(this, node, helpers, context);
    const alignment = normalizeParagraphAlignment(node.attrs?.textAlign);
    if (alignment === null) return body;
    const prefix = `[edgeever:align:v1:${alignment}] `;
    if (base.name === "heading") {
      return body
        ? body.replace(/^(#+ )/, `$1${prefix}`)
        : `${"#".repeat(Number(node.attrs?.level) || 1)} ${prefix.trimEnd()}`;
    }
    return `${prefix}${body || "&nbsp;"}`;
  },
});

export const EdgeEverParagraph = withAlignmentMarkdown(starterKitNodes.find((node) => node.name === "paragraph")!);
export const EdgeEverHeading = withAlignmentMarkdown(starterKitNodes.find((node) => node.name === "heading")!);

const ListItem = starterKitNodes.find((node) => node.name === "listItem")!;
export const EdgeEverAlignedListItem = ListItem.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      collapsed: {
        default: false,
        keepOnSplit: false,
        parseHTML: (element: HTMLElement) => element.getAttribute("data-collapsed") === "true",
        renderHTML: (attrs: { collapsed?: unknown }) => attrs.collapsed === true ? { "data-collapsed": "true" } : {},
      },
    };
  },
  parseMarkdown(token, helpers) {
    const first = token.tokens?.[0];
    // Tight list items use a nested "text" token and bypass Paragraph's
    // parser. Route only an annotated first block through the stock block path.
    const annotated = first?.type === "text" && alignmentPrefix(first);
    return ListItem.config.parseMarkdown!.call(this, annotated
      ? { ...token, tokens: [{ ...first, type: "paragraph" }, ...token.tokens!.slice(1)] }
      : token, helpers);
  },
});

export const EdgeEverAlignedTableKit = TableKit.extend({
  addExtensions() {
    return this.parent!().map((extension) => extension.name !== "table" ? extension : (extension as Node).extend({
      parseMarkdown(token, helpers) {
        const parsed = Table.config.parseMarkdown!.call(this, token, helpers);
        if (Array.isArray(parsed) || !("type" in parsed) || parsed.type !== "table") return parsed;
        const tokenRows: MarkdownToken[][] = [
          ...(Array.isArray(token.header) ? [token.header] : []),
          ...(Array.isArray(token.rows) ? token.rows : []),
        ];
        // GFM cells synthesize their paragraph instead of calling its parser.
        // Keep the stock table structure and column attrs; replace only the
        // paragraph belonging to a cell with a validated leading annotation.
        return {
          ...parsed,
          content: parsed.content?.map((row, rowIndex) => ({
            ...row,
            content: row.content?.map((cell, cellIndex) => {
              const aligned = parseAlignedParagraphMarkdown(tokenRows[rowIndex]?.[cellIndex] ?? {}, helpers);
              return aligned ? { ...cell, content: [aligned] } : cell;
            }),
          })),
        };
      },
    }));
  },
});
