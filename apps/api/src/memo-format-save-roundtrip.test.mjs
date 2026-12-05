import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { getSchema } from "@tiptap/core";
import { EditorState } from "@tiptap/pm/state";
import { closeHistory, history, undo } from "@tiptap/pm/history";
import { Database } from "bun:sqlite";
import { globSync, readFileSync } from "node:fs";
import { docToMarkdown, markdownToDoc } from "@edgeever/shared";
import { clearLabelAlignment, updateLabelAlignment } from "../../../packages/shared/src/label-alignment.ts";
import { updateParagraphAlignment } from "../../../packages/shared/src/paragraph-format.ts";
import {
  createMemoRecord,
  getMemoDetail,
  updateMemoRecord,
} from "./memo-service.ts";
import { createEdgeEverDocumentExtensions } from "../../../packages/shared/src/document-extensions.ts";
import { createSelfHostedStorageAdapter } from "./self-hosted-storage-adapter.ts";

const WORKSPACE_ID = "ws_default";
const ACTOR = { actorType: "user", actorId: "format-author" };
const ACTOR_LABEL = "Format test";
const LABEL_TEXT = "Name";
const HEADING_TEXT = "Heading aligns center";
const RIGHT_TEXT = "Right aligned content";
const THEME_TEXT = "Theme default content";
const CODE_TEXT = `const example = '<span data-label-alignment="5">literal</span>';`;

const schema = getSchema(createEdgeEverDocumentExtensions({ mathematics: [] }));

const initialDocument = () => ({
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [
        { type: "text", text: LABEL_TEXT, marks: [{ type: "bold" }] },
        { type: "text", text: ": Value" },
      ],
    },
    {
      type: "heading",
      attrs: { level: 2 },
      content: [{ type: "text", text: HEADING_TEXT }],
    },
    {
      type: "paragraph",
      content: [{ type: "text", text: RIGHT_TEXT }],
    },
    {
      type: "paragraph",
      attrs: { textAlign: "center" },
      content: [{ type: "text", text: THEME_TEXT }],
    },
    {
      type: "image",
      attrs: { src: "https://example.test/media.png", alt: "Round-trip media", title: null },
    },
    {
      type: "codeBlock",
      attrs: { language: "javascript" },
      content: [{ type: "text", text: CODE_TEXT }],
    },
  ],
});

let sqlite;
let db;
let notebookId;
let target;
let sibling;

const create = (title, contentJson) => createMemoRecord(db, WORKSPACE_ID, {
  notebookId,
  title,
  contentJson,
  contentMarkdown: docToMarkdown(contentJson),
  tags: ["keep-me"],
}, ACTOR, ACTOR_LABEL);

beforeEach(async () => {
  sqlite = new Database(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON");
  for (const path of globSync("migrations/*.sql").sort()) sqlite.exec(readFileSync(path, "utf8"));
  db = createSelfHostedStorageAdapter(sqlite, "/unused-test-resources").db;
  notebookId = sqlite.query(
    "SELECT id FROM notebooks WHERE workspace_id = ? AND is_deleted = 0 LIMIT 1",
  ).get(WORKSPACE_ID).id;
  target = await create("Alignment target", initialDocument());
  sibling = await create("Untouched sibling", {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text: "Sibling must not change" }] }],
  });
});

afterEach(() => sqlite.close());

const findTextblock = (doc, text) => {
  let found;
  doc.descendants((node, position) => {
    if ((node.type.name === "paragraph" || node.type.name === "heading") && node.textContent === text) {
      found = { node, position };
      return false;
    }
  });
  if (!found) throw new Error(`Text block not found: ${text}`);
  return found;
};

const runCommand = (state, command) => {
  let transaction;
  const handled = command(state, (next) => { transaction = next; });
  expect(handled).toBe(true);
  expect(transaction).toBeDefined();
  return state.apply(transaction);
};

const applyTextAlignment = (state, text, alignment) => {
  const { node, position } = findTextblock(state.doc, text);
  return runCommand(state, (current, dispatch) => updateParagraphAlignment(
    current,
    dispatch,
    alignment,
    { from: position, to: position + node.nodeSize },
  ));
};

const formatDocument = (memo) => {
  let state = EditorState.create({ schema, doc: schema.nodeFromJSON(memo.contentJson) });
  state = applyTextAlignment(state, LABEL_TEXT + ": Value", "left");
  state = applyTextAlignment(state, HEADING_TEXT, "center");
  state = applyTextAlignment(state, RIGHT_TEXT, "right");
  state = applyTextAlignment(state, THEME_TEXT, null);
  const { node: labelParagraph, position: labelPosition } = findTextblock(state.doc, LABEL_TEXT + ": Value");
  state = runCommand(state, (current, dispatch) => updateLabelAlignment(
    current,
    dispatch,
    {},
    { from: labelPosition, to: labelPosition + labelParagraph.nodeSize },
  ));
  return state.doc.toJSON();
};

const saveJsonOnly = async (memo, contentJson) => {
  const result = await updateMemoRecord(db, WORKSPACE_ID, memo.id, {
    expectedRevision: memo.revision,
    contentJson,
  }, ACTOR, ACTOR_LABEL);
  expect(result.error).toBeUndefined();
  return getMemoDetail(db, WORKSPACE_ID, memo.id);
};

const alignmentByText = (doc) => {
  const alignments = {};
  doc.descendants((node) => {
    if (node.type === schema.nodes.paragraph || node.type === schema.nodes.heading) {
      alignments[node.textContent] = node.attrs.textAlign ?? null;
    }
  });
  return alignments;
};

const labelMarkFor = (doc, text) => {
  let marks = [];
  doc.descendants((node) => {
    if (node.isText && node.text === text) marks = node.marks.map((mark) => mark.toJSON());
  });
  return marks.find((mark) => mark.type === "labelAlignment");
};

const unchangedSnapshot = (memo) => ({
  revision: memo.revision,
  contentJson: memo.contentJson,
  contentMarkdown: memo.contentMarkdown,
  contentText: memo.contentText,
  contentHash: memo.contentHash,
  tags: memo.tags,
});

describe("memo paragraph-format save round trips", () => {
  test("JSON-only API saves retain alignment and labels, generate Markdown, and hydrate without touching a sibling", async () => {
    const siblingBefore = await getMemoDetail(db, WORKSPACE_ID, sibling.id);
    const nextDocument = formatDocument(target);

    const saved = await saveJsonOnly(target, nextDocument);
    expect(saved).toBeDefined();
    expect(saved.revision).toBe(target.revision + 1);
    expect(saved.contentMarkdown).toBe(docToMarkdown(nextDocument));
    expect(saved.contentMarkdown).toContain(HEADING_TEXT);
    expect(saved.contentMarkdown).toContain(RIGHT_TEXT);
    expect(saved.contentMarkdown).toContain(CODE_TEXT);
    expect(saved.contentMarkdown).toContain("media.png");

    const hydrated = schema.nodeFromJSON(saved.contentJson);
    expect(hydrated.toJSON()).toEqual(nextDocument);
    expect(alignmentByText(hydrated)).toMatchObject({
      [LABEL_TEXT + ": Value"]: "left",
      [HEADING_TEXT]: "center",
      [RIGHT_TEXT]: "right",
      [THEME_TEXT]: null,
    });
    const savedLabelMark = labelMarkFor(hydrated, LABEL_TEXT);
    expect(savedLabelMark).toBeDefined();
    expect(savedLabelMark.attrs.width).toEqual(expect.any(Number));
    expect(savedLabelMark.attrs.width).toBeGreaterThan(0);
    expect(hydrated.child(0).textContent).toBe(LABEL_TEXT + ": Value");
    expect(hydrated.child(4).type.name).toBe("image");
    expect(hydrated.child(4).attrs.alt).toBe("Round-trip media");
    expect(hydrated.child(5).type.name).toBe("codeBlock");
    expect(hydrated.child(5).textContent).toBe(CODE_TEXT);

    const siblingAfter = await getMemoDetail(db, WORKSPACE_ID, sibling.id);
    expect(unchangedSnapshot(siblingAfter)).toEqual(unchangedSnapshot(siblingBefore));
  });

  test("generated Markdown hydrates paragraph alignment and label alignment", async () => {
    const saved = await saveJsonOnly(target, formatDocument(target));
    const markdownHydrated = schema.nodeFromJSON(markdownToDoc(saved.contentMarkdown));
    expect(alignmentByText(markdownHydrated)).toMatchObject({
      [LABEL_TEXT + ": Value"]: "left",
      [HEADING_TEXT]: "center",
      [RIGHT_TEXT]: "right",
      [THEME_TEXT]: null,
    });
    expect(labelMarkFor(markdownHydrated, LABEL_TEXT)).toMatchObject({ type: "labelAlignment" });
    expect(markdownHydrated.child(4).type.name).toBe("image");
    expect(markdownHydrated.child(5).textContent).toBe(CODE_TEXT);
  });

  test("clearing a label and undoing that clear can each be saved through the memo service", async () => {
    let state = EditorState.create({ schema, doc: schema.nodeFromJSON(target.contentJson), plugins: [history()] });
    const { node: paragraph, position } = findTextblock(state.doc, LABEL_TEXT + ": Value");
    state = runCommand(state, (current, dispatch) => updateLabelAlignment(
      current,
      dispatch,
      {},
      { from: position, to: position + paragraph.nodeSize },
    ));
    const formatted = await saveJsonOnly(target, state.doc.toJSON());
    expect(labelMarkFor(schema.nodeFromJSON(formatted.contentJson), LABEL_TEXT)).toBeDefined();

    state = state.apply(closeHistory(state.tr));
    state = runCommand(state, (current, dispatch) => clearLabelAlignment(current, dispatch));
    const cleared = await saveJsonOnly(formatted, state.doc.toJSON());
    expect(cleared.revision).toBe(formatted.revision + 1);
    expect(labelMarkFor(schema.nodeFromJSON(cleared.contentJson), LABEL_TEXT)).toBeUndefined();
    expect(cleared.contentMarkdown).toBe(docToMarkdown(state.doc.toJSON()));

    state = runCommand(state, (current, dispatch) => undo(current, dispatch));
    const restored = await saveJsonOnly(cleared, state.doc.toJSON());
    expect(restored.revision).toBe(cleared.revision + 1);
    expect(labelMarkFor(schema.nodeFromJSON(restored.contentJson), LABEL_TEXT)).toBeDefined();
    expect(restored.contentMarkdown).toBe(docToMarkdown(state.doc.toJSON()));
  });
});
