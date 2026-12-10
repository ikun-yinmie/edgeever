import { parseIndentedBlocks, renderNestedMarkdownContent, wrappingInputRule, type AnyExtension } from "@tiptap/core";
import Image from "@tiptap/extension-image";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import type { TableKit } from "@tiptap/extension-table";
import { Markdown } from "@tiptap/markdown";
import StarterKit from "@tiptap/starter-kit";
import { BlockTypeSelection } from "./block-type-selection";
import { createEdgeEverDetailsExtensions } from "./details";
import { createHeadingCollapseExtension, type HeadingCollapseOptions } from "./heading-collapse";
import { VideoEmbed } from "./video-embed";
import { FileAttachment } from "./file-attachment";
import { ImageGallery } from "./image-gallery";
import { MergeDivider } from "./merge-divider";
import { PdfAttachment } from "./pdf-attachment";
import { PluginEmbed } from "./plugin-embed";
import { createEdgeEverCodeBlock } from "./code-block-meta";
import { HandwritingCanvas, type HandwritingCanvasOptions } from "./handwriting";
import { ParagraphFormat } from "./paragraph-format";
import { LabelAlignment } from "./label-alignment";
import { ListItemCollapse } from "./list-item-collapse";
import {
  EdgeEverAlignedListItem,
  EdgeEverAlignedTableKit,
  EdgeEverAlignmentTextStyle,
  EdgeEverHeading,
  EdgeEverParagraph,
  parseAlignedParagraphMarkdown,
} from "./paragraph-alignment-markdown";

export type CreateEdgeEverDocumentExtensionsOptions = {
  mathematics: AnyExtension[];
  starterKit?: Parameters<typeof StarterKit.configure>[0];
  image?: AnyExtension | false;
  taskList?: AnyExtension | false;
  taskItem?: AnyExtension | false;
  gallery?: AnyExtension | false;
  pdf?: AnyExtension | false;
  file?: AnyExtension | false;
  pluginEmbed?: AnyExtension | false;
  /** Keep handwriting canvases enabled by default; override built-in labels per editor. */
  handwriting?: HandwritingCanvasOptions | false;
  table?: Parameters<typeof TableKit.configure>[0];
  /** Replace the EdgeEver codeBlock codec (meta attrs + markdown round-trip). */
  codeBlock?: AnyExtension | false;
  headingCollapse?: HeadingCollapseOptions | false;
  markdown?: boolean;
};

const normalizeTaskStatusSource = (value: unknown): "manual" | "auto" | null =>
  value === "manual" || value === "auto" ? value : null;

// Only a complete, leading marker is metadata; escaped/code examples and
// unknown or malformed comments must continue through ordinary inline parsing.
const TASK_STATUS_SOURCE_PREFIX = /^<!-- edgeever:task-status (manual|auto) -->(?:[ \t]+|$)/;

/**
 * Task lists keep the stock schema and add an optional numbered rendering.
 * The flag lives on the list node so one note can mix numbered and plain
 * checklists; the web layer renders the numbers with CSS counters.
 */
export const EdgeEverTaskList = TaskList.extend({
  // Extend the stock tokenizer to accept a red cross without rewriting Markdown
  // text globally (which would also change fenced code and escaped examples).
  markdownTokenizer: {
    name: "taskList",
    level: "block",
    // Marked probes start() after removing the first character of a paragraph.
    // Only advertise a new line here, or an escaped "\\- [❌]" splits into a task.
    // tokenize() still handles tasks at the beginning of a block.
    start: (src) => {
      const match = /\n[ \t]*[-+*][ \t]+\[([ xX❌-])\](?:[ \t]+|(?=\n|$))/.exec(src);
      return match ? match.index + 1 : -1;
    },
    tokenize(src, _tokens, lexer) {
      // Let Marked handle indented code before considering task metadata.
      if (/^(?: {4}| {0,3}\t)/.test(src)) return undefined;
      const parseList = (source: string) => parseIndentedBlocks(source, {
        itemPattern: /^([ \t]*)([-+*])[ \t]+\[([ xX❌-])\](?:[ \t]+(.*))?$/,
        extractItemData: (match) => {
          const text = match[4] ?? "";
          const sourcePrefix = TASK_STATUS_SOURCE_PREFIX.exec(text);
          return {
            indentLevel: match[1].length,
            mainContent: sourcePrefix ? text.slice(sourcePrefix[0].length) : text,
            checked: match[3].toLowerCase() === "x",
            rejected: match[3] === "❌" || match[3] === "-",
            statusSource: normalizeTaskStatusSource(sourcePrefix?.[1]),
          };
        },
        createToken: (data, nestedTokens) => ({
          type: "taskItem",
          raw: "",
          ...data,
          text: data.mainContent,
          tokens: lexer.inlineTokens(data.mainContent),
          nestedTokens,
        }),
        customNestedParser: parseNested,
      }, lexer);
      function parseNested(source: string): ReturnType<typeof lexer.blockTokens> {
        const result = parseList(source);
        if (!result) return lexer.blockTokens(source);
        const list = { type: "taskList", raw: result.raw, items: result.items };
        const remainder = source.slice(result.raw.length);
        return remainder.trim() ? [list, ...lexer.blockTokens(remainder)] : [list];
      }
      const result = parseList(src);
      return result ? { type: "taskList", raw: result.raw, items: result.items } : undefined;
    },
  },
  addAttributes() {
    return {
      ...this.parent?.(),
      numbered: {
        default: false,
        keepOnSplit: false,
        parseHTML: (element: HTMLElement) => element.getAttribute("data-task-numbered") === "true",
        renderHTML: (attributes: { numbered?: unknown }) =>
          attributes.numbered ? { "data-task-numbered": "true" } : {},
      },
    };
  },
});

export const EdgeEverTaskItem = TaskItem.extend({
  parseMarkdown(token, helpers) {
    const parsed = TaskItem.config.parseMarkdown!.call(this, token, helpers);
    if (Array.isArray(parsed)) return parsed;
    // Marked's mixed/loose-list path can create task tokens without going
    // through EdgeEverTaskList's tokenizer. Strip its known source prefix only
    // for an annotated paragraph; legacy unannotated parsing stays unchanged.
    const sourcePrefix = TASK_STATUS_SOURCE_PREFIX.exec(token.text ?? "");
    const alignedParagraph = parseAlignedParagraphMarkdown(sourcePrefix && helpers.tokenizeInline
      ? { ...token, tokens: helpers.tokenizeInline(token.text!.slice(sourcePrefix[0].length)) }
      : token, helpers);
    return {
      ...parsed,
      ...(alignedParagraph ? { content: [alignedParagraph, ...(parsed.content ?? []).slice(1)] } : {}),
      attrs: {
        ...parsed.attrs,
        rejected: token.rejected === true,
        statusSource: normalizeTaskStatusSource(token.statusSource ?? (alignedParagraph ? sourcePrefix?.[1] : null)),
      },
    };
  },
  renderMarkdown(node, helpers) {
    const marker = node.attrs?.rejected === true ? "❌" : node.attrs?.checked ? "x" : " ";
    const statusSource = normalizeTaskStatusSource(node.attrs?.statusSource);
    const sourcePrefix = statusSource ? `<!-- edgeever:task-status ${statusSource} --> ` : "";
    return renderNestedMarkdownContent(node, helpers, `- [${marker}] ${sourcePrefix}`);
  },
  addInputRules() {
    return [
      ...this.parent!(),
      wrappingInputRule({
        find: /^\s*(\[(❌|-)\])\s$/,
        type: this.type,
        getAttributes: () => ({ checked: false, rejected: true }),
      }),
    ];
  },
  addAttributes() {
    return {
      ...this.parent?.(),
      statusSource: {
        // Legacy marks remain unclassified; business logic protects non-empty
        // marks while allowing an unmarked pending task to aggregate.
        default: null,
        keepOnSplit: false,
        parseHTML: (element: HTMLElement) =>
          normalizeTaskStatusSource(element.getAttribute("data-task-status-source")),
        renderHTML: (attributes: { statusSource?: unknown }) => {
          const statusSource = normalizeTaskStatusSource(attributes.statusSource);
          return statusSource ? { "data-task-status-source": statusSource } : {};
        },
      },
      rejected: {
        default: false,
        keepOnSplit: false,
        parseHTML: (element: HTMLElement) => element.getAttribute("data-rejected") === "true",
        renderHTML: (attributes: { rejected?: unknown }) =>
          attributes.rejected === true ? { "data-rejected": "true" } : {},
      },
      collapsed: {
        default: false,
        keepOnSplit: false,
        parseHTML: (element: HTMLElement) => element.getAttribute("data-collapsed") === "true",
        renderHTML: (attributes: { collapsed?: unknown }) =>
          attributes.collapsed ? { "data-collapsed": "true" } : {},
      },
    };
  },
});

const withOptional = (value: AnyExtension | false | undefined, fallback: AnyExtension) => {
  if (value === false) return [];
  return [value ?? fallback];
};

/**
 * Document-schema TipTap extensions shared by Markdown codecs and editors.
 * Pass KaTeX math from `@edgeever/shared/mathematics` in browsers; Worker
 * codecs must keep using `createEdgeEverMarkdownMathematics()`.
 */
export const createEdgeEverDocumentExtensions = (
  options: CreateEdgeEverDocumentExtensionsOptions,
): AnyExtension[] => {
  // First registration wins each Markdown token. Disable the stock nodes we
  // replace, then forward their caller options to the shared codec extensions.
  const starterKitConfig = {
    codeBlock: false,
    ...options.starterKit,
    paragraph: false,
    heading: false,
    listItem: false,
  } as NonNullable<CreateEdgeEverDocumentExtensionsOptions["starterKit"]>;
  return [
    StarterKit.configure(starterKitConfig),
    ...(options.starterKit?.paragraph === false ? [] : [EdgeEverParagraph.configure(options.starterKit?.paragraph)]),
    ...(options.starterKit?.heading === false ? [] : [EdgeEverHeading.configure(options.starterKit?.heading)]),
    ...(options.starterKit?.listItem === false ? [] : [
      EdgeEverAlignedListItem.configure(options.starterKit?.listItem),
      ListItemCollapse,
    ]),
    EdgeEverAlignmentTextStyle,
    ParagraphFormat,
    LabelAlignment,
    ...withOptional(options.taskList, EdgeEverTaskList),
    ...withOptional(options.taskItem, EdgeEverTaskItem.configure({ nested: true })),
    options.table === undefined ? EdgeEverAlignedTableKit : EdgeEverAlignedTableKit.configure(options.table),
    ...withOptional(options.image, Image),
    ...withOptional(options.gallery, ImageGallery),
    ...withOptional(options.pdf, PdfAttachment),
    ...withOptional(options.file, FileAttachment),
    ...withOptional(options.codeBlock, createEdgeEverCodeBlock()),
    MergeDivider,
    ...createEdgeEverDetailsExtensions(),
    ...(options.headingCollapse === false ? [] : [createHeadingCollapseExtension(options.headingCollapse)]),
    ...withOptional(options.pluginEmbed, PluginEmbed),
    ...(options.handwriting === false
      ? []
      : [HandwritingCanvas.configure(options.handwriting ?? {})]),
    VideoEmbed,
    ...options.mathematics,
    BlockTypeSelection,
    ...(options.markdown
      ? [Markdown.configure({ markedOptions: { gfm: true } })]
      : []),
  ];
};
