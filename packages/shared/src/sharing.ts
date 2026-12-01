import type { TiptapDoc, TiptapNode, TiptapTextNode } from "./content";
import type { MemoStatus } from "./types";
import { parseMemoLinkHref } from "./note-links";

/** A reachable base URL for this instance, optionally named for the picker. */
export type ShareServerEntry = {
  url: string;
  label: string | null;
};

export type ShareServerConfig = {
  servers: ShareServerEntry[];
  /** Configured default; falls back to the first server when unset. */
  defaultUrl: string | null;
};

export type MemoShare = {
  memoId: string;
  token: string;
  createdAt: string;
  updatedAt: string;
  passwordProtected: boolean;
  /** False when the share exists only because another note included it. */
  independent?: boolean;
  /** Plaintext is returned only immediately after the owner enables or regenerates a password. */
  password?: string;
};

export type PublicMemoShare = {
  title: string | null;
  /** Per-note editor theme; `null`/missing renders with the viewer's default. */
  theme?: string | null;
  status?: MemoStatus | null;
  contentJson: TiptapDoc;
  contentMarkdown: string;
  tags: string[];
  updatedAt: string;
  sharedByName?: string | null;
  memoShareTokens: Record<string, string>;
};

export type PublicLinkedMemoShare =
  | { token: string }
  | {
      token: null;
      memoTitle: string | null;
      authorName: string | null;
      authorEmail: string | null;
      messageTemplate: string | null;
    };

const RESOURCE_URL_PATTERN = /^\/api\/v1\/resources\/([^/?#]+)\/blob(?:[?#].*)?$/;

const rewriteAttributeValue = (
  value: unknown,
  token: string,
) => {
  if (typeof value !== "string") return value;
  const match = value.match(RESOURCE_URL_PATTERN);
  if (match) {
    return `/api/public/shares/${encodeURIComponent(token)}/resources/${encodeURIComponent(match[1])}/blob`;
  }

  const memoId = parseMemoLinkHref(value);
  return memoId ? `/share/${encodeURIComponent(token)}/linked/${encodeURIComponent(memoId)}` : value;
};

/** Rewrites owned resources and routes note links through the source share's access check. */
export const rewriteMemoResourcesForShare = (
  doc: TiptapDoc,
  token: string,
  _memoShareTokens: Readonly<Record<string, string>> = {},
): TiptapDoc => {
  const visit = (node: TiptapNode | TiptapTextNode): TiptapNode | TiptapTextNode => {
    const attrs = "attrs" in node && node.attrs
      ? Object.fromEntries(Object.entries(node.attrs).map(([key, value]) => [key, rewriteAttributeValue(value, token)]))
      : undefined;
    const marks = "marks" in node && node.marks
      ? node.marks.map((mark) => ({
          ...mark,
          attrs: mark.attrs
            ? Object.fromEntries(Object.entries(mark.attrs).map(([key, value]) => [key, rewriteAttributeValue(value, token)]))
            : undefined,
        }))
      : undefined;

    return {
      ...node,
      ...(attrs ? { attrs } : {}),
      ...(marks ? { marks } : {}),
      ...("content" in node && node.content ? { content: node.content.map(visit) } : {}),
    } as TiptapNode | TiptapTextNode;
  };

  return visit(doc) as TiptapDoc;
};
