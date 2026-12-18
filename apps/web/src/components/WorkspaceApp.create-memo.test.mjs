import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const workspaceSource = readFileSync(new URL("./WorkspaceApp.tsx", import.meta.url), "utf8");
const editorSource = readFileSync(new URL("./EditorPane.tsx", import.meta.url), "utf8");
const searchControllerSource = readFileSync(new URL("./editor/useEditorNoteSearchController.ts", import.meta.url), "utf8");
const queuedSyncSource = readFileSync(new URL("../hooks/useWorkspaceQueuedSync.ts", import.meta.url), "utf8");

describe("desktop create-note wiring", () => {
  test("ignores a second new-note request while the first create is still in flight", () => {
    expect(workspaceSource).toContain("createMemoInFlightRef");
    expect(workspaceSource).toContain("createMemoInFlightRef.current || createMemoMutation.isPending");
    expect(workspaceSource).toContain("createMemoInFlightRef.current = false");
  });

  test("remaps the memo list when a local create id becomes the durable id", () => {
    expect(queuedSyncSource).toContain("remapMemoIdsInLists(queryClient, memoIdMappings)");
    expect(queuedSyncSource).toContain("MEMO_ID_REMAPPED_EVENT");
  });

  test("resets in-note search on editor instance changes, not local-to-remote id remaps", () => {
    expect(searchControllerSource).toContain("editorInstanceKey");
    expect(searchControllerSource).toContain("shouldResetNoteSearchForMemoChange(previousEditorInstanceKeyRef.current, editorInstanceKey)");
    expect(editorSource).toContain("editorInstanceKey: editorInstanceMemoKey");
  });

  test("reuses the TipTap view when switching memos and resets the document instead of remounting", () => {
    expect(editorSource).toContain("resetEditorDocument");
    expect(editorSource).toContain("is reused across memo switches");
    expect(editorSource).toContain("resets via resetEditorDocument");
    expect(editorSource).not.toContain("an actual memo switch still receives a fresh undo history.");
  });

  test("remounts the TipTap view only when entering or leaving realtime collaboration", () => {
    expect(editorSource).toContain("collabBinding,");
    expect(editorSource).toContain("Entering or");
    expect(editorSource).toContain("realtime mode is the only remount, because the Collaboration");
  });

  test("prefetches memo detail when a list card is pressed", () => {
    expect(workspaceSource).toContain("prefetchMemoDetail");
    expect(workspaceSource).toContain("onPrefetchMemo={prefetchMemoDetail}");
    expect(workspaceSource).toContain("queryClient.prefetchQuery");
  });

  test("evicts idle memo bodies when switching notes", () => {
    expect(workspaceSource).toContain("evictIdleMemoDetails(queryClient, detailMemoId)");
  });

  test("restores the last memo after a renderer hibernate reload", () => {
    expect(workspaceSource).toContain("readDesktopWorkspaceRestoreState");
    expect(workspaceSource).toContain("writeDesktopWorkspaceRestoreState");
    expect(workspaceSource).toContain("useWorkspaceSelection(isInitialMobileEditorReturn");
    expect(workspaceSource).toContain(": workspaceRestore);");
    expect(editorSource).toContain("onHibernatePrepare");
  });

  test("hibernation saves scroll without creating a clean recovery draft and awaits unsaved input", async () => {
    const start = editorSource.indexOf("const persistBeforeSuspend =");
    const end = editorSource.indexOf("return () => {", start);
    const block = new Bun.Transpiler({ loader: "tsx" }).transformSync(editorSource.slice(start, end));
    const dirty = { current: false };
    const realtime = { current: false };
    const events = [];
    let prepare, pagehide, finishWrite;
    const register = (canSaveCopy) => {
      const deps = {
        window: {
          addEventListener: (name, handler) => { if (name === "pagehide") pagehide = handler; },
          edgeeverDesktop: { onHibernatePrepare: fn => { prepare = fn; } },
        },
        document: { addEventListener() {} },
        persistEditorScrollRef: { current: () => events.push("scroll") },
        hasUnsavedChangesRef: dirty, collabRealtimeBoundRef: realtime,
        canSaveCopy,
        title: "Title", tagsText: "tag", getMobilePlainTextValue: () => "input",
        persistCurrentDraft: async (...args) => {
          events.push(args);
          if (dirty.current) await new Promise(resolve => { finishWrite = resolve; });
        },
      };
      new Function(...Object.keys(deps), block)(...Object.values(deps));
    };
    register(true);
    await prepare();
    expect(events).toEqual(["scroll"]);
    dirty.current = true;
    const saving = prepare().then(() => events.push("ready"));
    await Promise.resolve();
    expect(events).toEqual(["scroll", "scroll", ["Title", "tag", "input"]]);
    finishWrite();
    await saving;
    expect(events.at(-1)).toBe("ready");
    dirty.current = false;
    realtime.current = true;
    await prepare();
    expect(events.slice(-2)).toEqual(["scroll", ["Title", "tag", "input"]]);

    // Shared notes that forbid copies must not write full-document recovery
    // drafts during hibernation or pagehide, even if a realtime edit is active.
    register(false);
    dirty.current = true;
    const beforeHibernate = events.length;
    await prepare();
    expect(events.slice(beforeHibernate)).toEqual(["scroll"]);
    const beforePagehide = events.length;
    pagehide();
    expect(events.slice(beforePagehide)).toEqual(["scroll"]);
  });

  test("keeps retrying create-note autofocus until the editor is editable and focused", () => {
    expect(editorSource).toContain("shouldRetryCreatedMemoFocus");
    expect(editorSource).toContain("isCreatedMemoEditorFocused");
    expect(editorSource).toContain("currentEditor.isEditable");
  });

  test("creates canvas notes in page mode with an editable paragraph while regular creation stays empty", () => {
    const create = workspaceSource.split("const handleCreateMemoInNotebook =")[1]?.split("const handleCreateMemo =")[0] ?? "";
    expect(create).toContain('kind === "handwriting" ? createHandwritingCanvasAttributes([], { layout: "page" }) : null');
    expect(create).toContain('{ type: HANDWRITING_CANVAS_NODE_TYPE, attrs: handwriting },\n            { type: "paragraph" }');
    expect(create).toContain(': diagram ? markdownToDoc(diagramFallbackMarkdown(diagram)) : undefined');
    expect(create).toContain(': diagram ? serializeDiagramDocument(diagram) : ""');
  });

  test("creates notes inside the right-clicked notebook from the sidebar tree", () => {
    expect(workspaceSource).toContain('const handleCreateMemoInNotebook = (targetNotebookId: string, kind?: DiagramKind | "handwriting") => {');
    expect(workspaceSource).toContain("handleCreateMemoInNotebook(targetNotebookId, kind)");
    expect(workspaceSource).toContain("onCreateMemoInNotebook={handleCreateMemoInNotebook}");
  });
});
