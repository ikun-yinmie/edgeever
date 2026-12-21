import type { Editor } from "@tiptap/react";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { foldMemoSearchCase, isMemoSearchWordCharacter } from "@edgeever/shared";

export type NoteSearchMatch = {
  from: number;
  to: number;
};

export type NoteSearchOptions = {
  caseSensitive?: boolean;
  wholeWord?: boolean;
};

export const getSearchNavigationIdentity = (
  memoId: string | null,
  source: "note" | "content",
  query: string,
  options?: NoteSearchOptions,
) => JSON.stringify([memoId, source, query, options?.caseSensitive ?? false, options?.wholeWord ?? false]);

export const CLOSED_NOTE_SEARCH_STATE = {
  open: false,
  query: "",
  replaceOpen: false,
  replacement: "",
  index: 0,
} as const;

export const shouldResetNoteSearchForMemoChange = (
  previousMemoId: string | null,
  nextMemoId: string | null,
) => previousMemoId !== nextMemoId;

export const shouldDiscardPluginNoteSearchRequest = (
  request: { noteId: string } | null | undefined,
  selectedMemoId: string | null | undefined,
) => request != null && request.noteId !== selectedMemoId;

export const NOTE_SEARCH_HIGHLIGHT_PLUGIN_KEY = new PluginKey("edgeever-note-search-highlight");

const getCodePointBefore = (value: string, index: number) => {
  if (index <= 0) return undefined;
  const last = value.charCodeAt(index - 1);
  const previous = value.charCodeAt(index - 2);
  return last >= 0xdc00 && last <= 0xdfff && previous >= 0xd800 && previous <= 0xdbff
    ? value.slice(index - 2, index)
    : value.slice(index - 1, index);
};

const getCodePointAt = (value: string, index: number) => {
  if (index >= value.length) return undefined;
  const first = value.charCodeAt(index);
  const next = value.charCodeAt(index + 1);
  return first >= 0xd800 && first <= 0xdbff && next >= 0xdc00 && next <= 0xdfff
    ? value.slice(index, index + 2)
    : value.slice(index, index + 1);
};
export const getSearchMatchesFromDocument = (
  doc: Editor["state"]["doc"],
  query: string,
  options: NoteSearchOptions = {},
): NoteSearchMatch[] => {
  const trimmedQuery = query.trim();
  const needle = options.caseSensitive ? trimmedQuery : foldMemoSearchCase(trimmedQuery);
  if (needle.length === 0) return [];

  const characters: Array<{ char: string; pos: number }> = [];
  let previousTextEnd: number | null = null;
  doc.descendants((node, pos) => {
    if (!node.isText || !node.text) return;
    if (previousTextEnd !== null && pos > previousTextEnd) {
      characters.push({ char: "\u0000", pos: -1 });
    }
    for (let index = 0; index < node.text.length; index += 1) {
      characters.push({ char: node.text[index] ?? "", pos: pos + index });
    }
    previousTextEnd = pos + node.text.length;
  });

  const rawHaystack = characters.map((item) => item.char).join("");
  const haystack = options.caseSensitive ? rawHaystack : foldMemoSearchCase(rawHaystack);
  const matches: NoteSearchMatch[] = [];
  let index = haystack.indexOf(needle);
  while (index !== -1) {
    const start = characters[index];
    const end = characters[index + needle.length - 1];
    const previous = getCodePointBefore(rawHaystack, index);
    const next = getCodePointAt(rawHaystack, index + needle.length);
    const isWholeWord = !options.wholeWord
      || (!isMemoSearchWordCharacter(previous) && !isMemoSearchWordCharacter(next));
    if (isWholeWord && start && end && start.pos >= 0 && end.pos >= 0) {
      matches.push({ from: start.pos, to: end.pos + 1 });
    }
    index = haystack.indexOf(needle, index + (isWholeWord ? needle.length : 1));
  }
  return matches;
};

export const createNoteSearchHighlightPlugin = (options: {
  getQuery: () => string;
  getActiveIndex: () => number;
  getOptions?: () => NoteSearchOptions;
}) => new Plugin({
  key: NOTE_SEARCH_HIGHLIGHT_PLUGIN_KEY,
  props: {
    decorations: (state) => {
      const matches = getSearchMatchesFromDocument(state.doc, options.getQuery(), options.getOptions?.());
      if (matches.length === 0) return DecorationSet.empty;
      const activeIndex = options.getActiveIndex();
      return DecorationSet.create(
        state.doc,
        matches.map((match, index) => Decoration.inline(match.from, match.to, {
          class: index === activeIndex
            ? "edgeever-search-match edgeever-search-match-active"
            : "edgeever-search-match",
        })),
      );
    },
  },
});

export const getNextSearchMatchIndex = (
  current: number,
  direction: 1 | -1,
  matchCount: number,
) => matchCount > 0 ? (current + direction + matchCount) % matchCount : 0;

export const formatNoteSearchMatchLabel = (
  query: string,
  activeIndex: number,
  matchCount: number,
) => query.trim()
  ? `${matchCount > 0 ? activeIndex + 1 : 0}/${matchCount}`
  : "0/0";
