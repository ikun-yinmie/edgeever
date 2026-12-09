import type { Editor } from "@tiptap/react";
import {
  diagramDocumentToMermaid,
  diagramFallbackMarkdown,
  docToMarkdown,
  FILE_ATTACHMENT_NODE_TYPE,
  getResourceIdFromUrl,
  PDF_ATTACHMENT_NODE_TYPE,
  type PublicMemoShare,
  type TiptapDoc,
  type TiptapMark,
  type TiptapNode,
  type TiptapTextNode,
} from "@edgeever/shared";
import { renderMermaidSVG } from "beautiful-mermaid";
import { serializeNoteDocumentForPrint } from "./note-print";
import { resolvePublicShareBody } from "./public-share-body";

export type PublicShareExportContent = { bodyHtml: string; markdown: string };

const withPortablePublicUrls = (document: TiptapDoc, token: string): TiptapDoc => {
  const rewriteValue = (value: unknown) => {
    if (typeof value !== "string") return value;
    const resourceId = getResourceIdFromUrl(value);
    const path = resourceId
      ? `/api/public/shares/${encodeURIComponent(token)}/resources/${encodeURIComponent(resourceId)}/blob`
      : value;
    return path.startsWith("/api/public/shares/") || path.startsWith("/share/")
      ? new URL(path, window.location.href).href
      : path;
  };
  const rewriteAttrs = (attrs: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(attrs).map(([key, value]) => [key, rewriteValue(value)]));
  const visit = (node: TiptapNode | TiptapTextNode): TiptapNode | TiptapTextNode => ({
    ...node,
    ...("attrs" in node && node.attrs ? { attrs: rewriteAttrs(node.attrs) } : {}),
    ...("marks" in node && node.marks ? {
      marks: node.marks.map((mark) => ({ ...mark, ...(mark.attrs ? { attrs: rewriteAttrs(mark.attrs) } : {}) })),
    } : {}),
    ...("content" in node && node.content ? { content: node.content.map(visit) } : {}),
  });
  return visit(document) as TiptapDoc;
};

/** Export-only projection: attachment NodeViews are not part of DOMSerializer output. */
const withVisibleAttachments = (document: TiptapDoc): TiptapDoc => {
  const visit = (node: (TiptapNode | TiptapTextNode) & { marks?: TiptapMark[] }): TiptapNode | TiptapTextNode => {
    if (node.type === PDF_ATTACHMENT_NODE_TYPE || node.type === FILE_ATTACHMENT_NODE_TYPE) {
      const attrs = "attrs" in node ? node.attrs : undefined;
      const label = [attrs?.label, attrs?.filename].find((value) => typeof value === "string" && value.trim());
      let href: string | undefined;
      try {
        if (typeof attrs?.url === "string" && attrs.url.trim()) {
          const url = new URL(attrs.url, window.location.href);
          if (url.protocol === "https:" || url.protocol === "http:") href = url.href;
        }
      } catch { /* An invalid attachment URL still has a visible label. */ }
      return {
        type: "text",
        text: typeof label === "string" ? label : node.type === PDF_ATTACHMENT_NODE_TYPE ? "PDF" : "Attachment",
        marks: [
          ...(node.marks?.filter((mark) => mark.type !== "link") ?? []),
          ...(href ? [{ type: "link", attrs: { href } }] : []),
        ],
      };
    }
    return "content" in node && node.content ? { ...node, content: node.content.map(visit) } : node;
  };
  return visit(document) as TiptapDoc;
};

/**
 * Serialize the public page's resolved document rather than downloading its Markdown mirror.
 * Rich text requires a live editor schema and browser DOM; diagrams do not.
 * Throws when rich text is not ready (or the existing serializer/renderer rejects the content).
 */
export const buildPublicShareExportContent = (
  share: PublicMemoShare,
  token: string,
  editor: Editor | null,
): PublicShareExportContent => {
  const body = resolvePublicShareBody(share, token);
  if (body.type === "diagram") {
    return {
      bodyHtml: renderMermaidSVG(diagramDocumentToMermaid(body.diagram), { transparent: true }),
      markdown: diagramFallbackMarkdown(body.diagram),
    };
  }
  if (!editor || editor.isDestroyed) {
    throw new Error("Shared note content is not ready for export");
  }
  const document = withPortablePublicUrls(body.content, token);
  return {
    bodyHtml: serializeNoteDocumentForPrint(editor, withVisibleAttachments(document)),
    markdown: docToMarkdown(document),
  };
};
