import { afterAll, beforeAll, expect, test } from "bun:test";
import { chromium, type Browser, type Page } from "@playwright/test";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../../../", import.meta.url));
const require = createRequire(new URL("../../../../package.json", import.meta.url));
let browser: Browser;
let fixture: string;

// Mount the production hooks/registry/storage scanner. Only the native bridge,
// AsyncStorage and unrelated native services are substituted, not the draft or
// update safety logic. This is lifecycle coverage, NOT Android device coverage.
const buildFixture = async () => {
  const boundaries: Record<string, string> = {
    "expo-file-system": "export class File {}",
    "react-native": `export const Platform = { OS: "android" };
      export const BackHandler = { addEventListener() { return { remove() {} }; } };`,
    "../components/LocalizedText": "export const Alert = { alert() {} };",
    "../lib/mobile-locale": "export const useMobileLocale = () => ({ resolvedLocale: 'en-US' });",
    "../lib/session": "export const useSession = () => ({ client: null, session: { baseUrl: 'https://fixture.invalid' } });",
    "../lib/startup-performance": "export const recordEditorStartup = () => {};",
    "../../modules/edgeever-keyboard": "export const showEdgeEverKeyboard = () => {};",
    "./useMobileEditorResourceActions": "export const useMobileEditorResourceActions = () => ({});",
    "./useMobileEditorUploadAsset": "export const useMobileEditorUploadAsset = () => ({ pickUploadAssets: async () => [], uploadSourcePicker: null });",
    "./useMobileSelectionAi": "export const useMobileSelectionAi = () => ({ aiPromptsJson: '[]', cancelSelectionAi() {}, requestSelectionAi() {} });",
    "../lib/mobile-image-upload": "export const prepareUploadAsset = async value => value;",
    "@react-native-async-storage/async-storage": `const h = globalThis.__editorUpdate;
      export default {
        getAllKeys: async () => [...h.storage.keys()],
        getItem: async key => h.storage.get(key) ?? null,
        setItem: async (key, value) => {
          if (h.holdWrite) { h.writeEntered = true; await new Promise(resolve => { h.releaseWrite = resolve; }); }
          h.storage.set(key, value); h.storageWrites++;
        },
        removeItem: async key => {
          if (h.rejectClearBeforeApply) throw Error("draft clear failed before apply");
          h.storage.delete(key); h.storageRemoves++;
          if (h.holdClear) { h.clearApplied = true; await new Promise(resolve => { h.releaseClear = resolve; }); }
          if (h.rejectClear) throw Error("draft clear failed");
        },
      };`,
  };
  const entry = `
    import React, { useRef, useState } from "react";
    import { createRoot } from "react-dom/client";
    import { markdownToDoc } from "@edgeever/shared";
    import { useMobileRichEditor } from "actual-hook";
    import { useMobileClientUpdateGuard } from "actual-guard";
    import { mobileClientUpdateSafety as safety } from "actual-safety";
    import { hasMobileLocalDrafts, readMobileMemoDraft, writeMobileMemoDraft } from "actual-drafts";
    const h = globalThis.__editorUpdate;
    h.content = markdownToDoc("Saved body");
    h.memo = { id: "memo-fixture", revision: 7, notebookId: "nb-fixture", title: "Saved title",
      tags: [], contentJson: h.content, contentMarkdown: "Saved body" };
    const mutation = { mutateAsync: async ({ payload }) => {
      h.serverWrites++;
      if (h.rejectSave) throw Error("revision conflict");
      if (h.holdSave) { h.saveEntered = true; await new Promise(resolve => { h.releaseSave = resolve; }); }
      h.memo = { ...h.memo, ...payload, revision: h.memo.revision + 1 };
      return h.memo;
    } };
    function Workspace() {
      const [active, setActive] = useState(true);
      const [editorReady, setEditorReady] = useState(h.alreadyReady !== false);
      const editorRef = useRef(null);
      const editor = useMobileRichEditor({ active, alreadyReady: editorReady,
        baseUrl: "https://fixture.invalid", editorRef, handleHardwareBack: false,
        imageCompressionEnabled: true, initialDraft: h.initialDraft ?? null, initialFocus: "title",
        memo: h.memo, notebooks: [{ id: "nb-fixture", name: "Notebook" }],
        onClose: () => { h.closed++; setActive(false); }, updateMutation: mutation,
      });
      // LocalTiptapEditor.flush acknowledges even an unchanged document. Read
      // current DOM content at flush time, not the last React dirty state.
      editorRef.current = {
        flush() { h.bridgeFlushes++; if (!h.suppressAck) void editor.persistDraft(h.content); },
        setContent(serialized) { h.setContentCalls++; h.setContentDoc = JSON.parse(serialized); },
      };
      useMobileClientUpdateGuard({
        hasActiveEditor: () => active || safety.hasActiveEditor(),
        flushActiveEditor: () => safety.flushActiveEditors(),
        hasLocalDrafts: () => hasMobileLocalDrafts("fixture-scope", async id => id === h.memo.id),
        verifyOnline: async () => { h.onlineCalls++; },
        syncAllPending: async () => { h.syncCalls++; },
        readSummary: async () => h.summary,
      });
      h.active = active; h.dirty = editor.dirty; h.error = editor.error;
      h.close = () => editor.requestClose();
      h.markEditorReady = () => setEditorReady(true);
      h.changeTitle = value => { editor.setTitle(value); editor.markDirty(); };
      h.changeTags = value => { editor.setTagsText(value); editor.markDirty(); };
      h.changeNotebook = value => { editor.setNotebookId(value); editor.markDirty(); };
      h.typeInDom = value => { h.content = markdownToDoc(value); };
      h.persist = () => editor.persistDraft(h.content);
      h.detach = () => setActive(false);
      return <output>{String(active)}:{String(editor.dirty)}</output>;
    }
    const mounted = createRoot(document.getElementById("root"));
    h.prepare = () => safety.prepare();
    h.hasActiveEditor = () => safety.hasActiveEditor();
    h.readDraft = () => readMobileMemoDraft(h.memo.id);
    h.seedDraft = draft => writeMobileMemoDraft(draft);
    h.unmount = () => mounted.unmount();
    mounted.render(<Workspace />);
  `;
  const aliases: Record<string, string> = {
    "actual-hook": fileURLToPath(new URL("./useMobileRichEditor.ts", import.meta.url)),
    "actual-guard": fileURLToPath(new URL("./useMobileClientUpdateGuard.ts", import.meta.url)),
    "actual-safety": fileURLToPath(new URL("../lib/mobile-update-safety.ts", import.meta.url)),
    "actual-drafts": fileURLToPath(new URL("../lib/mobile-drafts.ts", import.meta.url)),
  };
  const built = await Bun.build({
    entrypoints: ["editor-update-fixture"], target: "browser", format: "iife", write: false,
    plugins: [{ name: "mounted-editor-update", setup(build) {
      build.onResolve({ filter: /^react(?:-dom)?(?:\/|$)/ }, ({ path }) => ({ path: require.resolve(path) }));
      build.onResolve({ filter: /^@edgeever\/shared$/ }, () => ({ path: `${root}packages/shared/src/index.ts` }));
      build.onResolve({ filter: /^editor-update-fixture$/ }, () => ({ path: "entry", namespace: "fixture" }));
      build.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({ loader: "tsx", contents: entry, resolveDir: root }));
      build.onResolve({ filter: /^actual-/ }, ({ path }) => ({ path: aliases[path] }));
      build.onResolve({ filter: /.*/ }, ({ path }) => Object.hasOwn(boundaries, path) ? { path, namespace: "native-boundary" } : undefined);
      build.onLoad({ filter: /.*/, namespace: "native-boundary" }, ({ path }) => ({ loader: "js", contents: boundaries[path] }));
    } }],
  });
  if (!built.success) throw Error(built.logs.map(String).join("\n"));
  return built.outputs[0]!.text();
};

beforeAll(async () => {
  fixture = await buildFixture();
  browser = await chromium.launch({ headless: true });
});
afterAll(async () => { await browser?.close(); });

const withEditor = async (run: (page: Page) => Promise<void>, options: {
  alreadyReady?: boolean;
  initialDraft?: { memoId: string; expectedRevision: number; title: string; contentMarkdown: string; notebookId: string; tagsText: string; updatedAt: string };
} = {}) => {
  const page = await browser.newPage();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  page.setDefaultTimeout(5000);
  try {
    await page.setContent('<div id="root"></div>');
    await page.evaluate(options => {
      (globalThis as any).__editorUpdate = {
        ...options,
        storage: new Map(), storageWrites: 0, storageRemoves: 0, bridgeFlushes: 0,
        serverWrites: 0, closed: 0, onlineCalls: 0, syncCalls: 0, setContentCalls: 0,
        summary: { total: 0, pending: 0, syncing: 0, error: 0, conflict: 0 },
      };
    }, options);
    await page.addScriptTag({ content: fixture });
    await page.waitForFunction(() => (globalThis as any).__editorUpdate.hasActiveEditor());
    await run(page);
    await page.evaluate(() => (globalThis as any).__editorUpdate.unmount());
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

const snapshot = (page: Page) => page.evaluate(async () => {
  const h = (globalThis as any).__editorUpdate;
  return {
    active: h.active, dirty: h.dirty, closed: h.closed, serverWrites: h.serverWrites,
    storageWrites: h.storageWrites, storageRemoves: h.storageRemoves, durableDrafts: h.storage.size,
    bridgeFlushes: h.bridgeFlushes, onlineCalls: h.onlineCalls, syncCalls: h.syncCalls,
    draft: await h.readDraft(),
  };
});

test("clean mounted memo closes normally and allows an update retry without a synthetic draft", async () => {
  await withEditor(async page => {
    expect((await snapshot(page)).dirty).toBe(false);
    expect(await page.evaluate(() => (globalThis as any).__editorUpdate.prepare())).toBe("pending");
    await page.evaluate(() => (globalThis as any).__editorUpdate.close());
    await page.waitForFunction(() => {
      const h = (globalThis as any).__editorUpdate;
      return !h.active && !h.hasActiveEditor();
    });
    expect(await page.evaluate(() => (globalThis as any).__editorUpdate.prepare())).toBeNull();
    expect(await snapshot(page)).toEqual({
      active: false, dirty: false, closed: 1, serverWrites: 0,
      storageWrites: 0, storageRemoves: 0, durableDrafts: 0, draft: null,
      bridgeFlushes: 2, onlineCalls: 1, syncCalls: 1,
    });
  });
}, 30000);

test("update flush captures unsubmitted DOM edits and a rejected save keeps the durable draft blocking", async () => {
  await withEditor(async page => {
    await page.evaluate(() => {
      const h = (globalThis as any).__editorUpdate;
      h.rejectSave = true;
      h.typeInDom("Last unsent DOM edit");
    });
    expect((await snapshot(page)).dirty).toBe(false);
    expect(await page.evaluate(() => (globalThis as any).__editorUpdate.prepare())).toBe("pending");
    await page.waitForFunction(() => (globalThis as any).__editorUpdate.dirty);
    const flushed = await snapshot(page);
    expect(flushed.draft).toMatchObject({ expectedRevision: 7, contentMarkdown: "Last unsent DOM edit" });
    expect(flushed.durableDrafts).toBe(1);
    expect(flushed.closed).toBe(0);
    expect(flushed.serverWrites).toBe(0);
    await page.evaluate(() => (globalThis as any).__editorUpdate.close());
    const rejected = await snapshot(page);
    expect(rejected.active).toBe(true);
    expect(rejected.closed).toBe(0);
    expect(rejected.dirty).toBe(true);
    expect(rejected.storageRemoves).toBe(0);
    expect(rejected.draft).toEqual(flushed.draft);
    // Even if navigation detaches the editor, the durable scanner still blocks.
    await page.evaluate(() => (globalThis as any).__editorUpdate.detach());
    await page.waitForFunction(() => !(globalThis as any).__editorUpdate.hasActiveEditor());
    expect(await page.evaluate(() => (globalThis as any).__editorUpdate.prepare())).toBe("pending");
    expect((await snapshot(page)).onlineCalls).toBe(0);
  }, { alreadyReady: false });
}, 30000);

test.each([
  ["title", "changeTitle", "Changed title"],
  ["tagsText", "changeTags", "unsynced, tags"],
  ["notebookId", "changeNotebook", "nb-unsynced"],
])("dirty %s metadata is persisted and blocks update after editor detaches", async (field: string, action: string, value: string) => {
  await withEditor(async page => {
    await page.evaluate(({ action, value }) => (globalThis as any).__editorUpdate[action](value), { action, value });
    await page.waitForFunction(() => (globalThis as any).__editorUpdate.dirty);
    expect(await page.evaluate(() => (globalThis as any).__editorUpdate.prepare())).toBe("pending");
    const state = await snapshot(page);
    expect(state.draft).toMatchObject({ [field]: value, expectedRevision: 7, contentMarkdown: "Saved body" });
    expect(state.storageWrites).toBeGreaterThan(0);
    expect(state.storageRemoves).toBe(0);
    expect(state.closed).toBe(0);
    await page.evaluate(() => (globalThis as any).__editorUpdate.detach());
    await page.waitForFunction(() => !(globalThis as any).__editorUpdate.hasActiveEditor());
    expect(await page.evaluate(() => (globalThis as any).__editorUpdate.prepare())).toBe("pending");
    expect((await snapshot(page)).onlineCalls).toBe(0);
  }, { alreadyReady: false });
}, 30000);

test("a clean editor never overwrites or clears an existing conflicting draft", async () => {
  await withEditor(async page => {
    const conflictingDraft = {
      memoId: "memo-fixture", expectedRevision: 6, title: "Recovery title",
      contentMarkdown: "Unresolved older revision", notebookId: "nb-fixture", tagsText: "recovery",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    await page.evaluate(draft => (globalThis as any).__editorUpdate.seedDraft(draft), conflictingDraft);
    expect((await snapshot(page)).dirty).toBe(false);
    expect(await page.evaluate(() => (globalThis as any).__editorUpdate.prepare())).toBe("pending");
    expect((await snapshot(page)).draft).toEqual(conflictingDraft);
    await page.evaluate(() => (globalThis as any).__editorUpdate.close());
    await page.waitForFunction(() => !(globalThis as any).__editorUpdate.hasActiveEditor());
    expect(await page.evaluate(() => (globalThis as any).__editorUpdate.prepare())).toBe("pending");
    const state = await snapshot(page);
    expect(state.draft).toEqual(conflictingDraft);
    expect(state.storageWrites).toBe(1);
    expect(state.storageRemoves).toBe(0);
    expect(state.serverWrites).toBe(0);
    expect(state.closed).toBe(1);
    expect(state.onlineCalls).toBe(0);
  });
}, 30000);

test("missing DOM acknowledgement does not authorize an update or hide later DOM edits", async () => {
  await withEditor(async page => {
    await page.evaluate(() => {
      const h = (globalThis as any).__editorUpdate;
      h.suppressAck = true;
      h.typeInDom("Unacknowledged keystroke");
    });
    expect(await page.evaluate(() => (globalThis as any).__editorUpdate.prepare())).toBe("pending");
    const unacknowledged = await snapshot(page);
    expect(unacknowledged.active).toBe(true);
    expect(unacknowledged.closed).toBe(0);
    expect(unacknowledged.onlineCalls).toBe(0);
    expect(unacknowledged.syncCalls).toBe(0);
    await page.evaluate(() => { (globalThis as any).__editorUpdate.suppressAck = false; });
    expect(await page.evaluate(() => (globalThis as any).__editorUpdate.prepare())).toBe("pending");
    expect((await snapshot(page)).draft).toMatchObject({ contentMarkdown: "Unacknowledged keystroke" });
  }, { alreadyReady: false });
}, 30000);

test("a restored memo draft is applied when the detail editor becomes ready after edit opens", async () => {
  const recovery = { memoId: "memo-fixture", expectedRevision: 7, title: "Recovered title",
    contentMarkdown: "RECOVERED_LONG_NOTE_SENTINEL", notebookId: "nb-fixture", tagsText: "recovered",
    updatedAt: "2026-12-16T00:00:00.000Z" };
  await withEditor(async page => {
    expect(await page.evaluate(() => (globalThis as any).__editorUpdate.setContentCalls)).toBe(0);
    await page.evaluate(() => (globalThis as any).__editorUpdate.markEditorReady());
    await page.waitForFunction(() => (globalThis as any).__editorUpdate.setContentCalls === 1);
    const applied = await page.evaluate(() => (globalThis as any).__editorUpdate.setContentDoc);
    expect(applied.content[0].content[0].text).toBe("RECOVERED_LONG_NOTE_SENTINEL");
    expect(await page.evaluate(() => (globalThis as any).__editorUpdate.dirty)).toBe(true);
  }, { alreadyReady: false, initialDraft: recovery });
}, 30000);

test("auto-save keeps the confirmed draft and does not submit after a large DOM flush times out", async () => {
  const confirmedBody = `confirmed:${"a".repeat(20_000)}`;
  const unacknowledgedBody = `newest:${"b".repeat(20_000)}`;
  const recovery = { memoId: "memo-fixture", expectedRevision: 7, title: "Saved title",
    contentMarkdown: confirmedBody, notebookId: "nb-fixture", tagsText: "", updatedAt: "2026-12-16T00:00:00.000Z" };
  await withEditor(async page => {
    await page.waitForFunction(async () =>
      (await (globalThis as any).__editorUpdate.readDraft())?.contentMarkdown === `confirmed:${"a".repeat(20_000)}`);
    await page.evaluate(body => {
      const h = (globalThis as any).__editorUpdate;
      h.suppressAck = true;
      h.typeInDom(body);
    }, unacknowledgedBody);
    await page.waitForFunction(() => {
      const h = (globalThis as any).__editorUpdate;
      return h.serverWrites > 0 || h.error === "编辑器内容确认超时";
    }, { timeout: 5000 });

    const result = await page.evaluate(async () => {
      const h = (globalThis as any).__editorUpdate;
      return { active: h.active, serverWrites: h.serverWrites, savedBody: h.memo.contentMarkdown, draft: await h.readDraft() };
    });
    expect(result).toMatchObject({ active: true, serverWrites: 0, savedBody: "Saved body",
      draft: { memoId: recovery.memoId, expectedRevision: recovery.expectedRevision, title: recovery.title,
        contentMarkdown: recovery.contentMarkdown, notebookId: recovery.notebookId, tagsText: recovery.tagsText } });
    expect((await page.evaluate(() => (globalThis as any).__editorUpdate.error))).toBe("编辑器内容确认超时");
  }, { initialDraft: recovery });
}, 30000);

test("clean close does not bypass an unrelated sync conflict", async () => {
  await withEditor(async page => {
    expect(await page.evaluate(() => (globalThis as any).__editorUpdate.prepare())).toBe("pending");
    await page.evaluate(() => (globalThis as any).__editorUpdate.close());
    await page.waitForFunction(() => !(globalThis as any).__editorUpdate.hasActiveEditor());
    await page.evaluate(() => {
      (globalThis as any).__editorUpdate.summary = { total: 1, pending: 0, syncing: 0, error: 0, conflict: 1 };
    });
    expect(await page.evaluate(() => (globalThis as any).__editorUpdate.prepare())).toBe("conflict");
    expect((await snapshot(page)).durableDrafts).toBe(0);
  });
}, 30000);

test("update flush during saved draft deletion cannot recreate the saved snapshot", async () => {
  await withEditor(async page => {
    await page.evaluate(() => {
      const h = (globalThis as any).__editorUpdate;
      h.holdClear = true; h.typeInDom("Saved during close"); h.closePromise = h.close();
    });
    await page.waitForFunction(() => (globalThis as any).__editorUpdate.clearApplied);
    expect(await page.evaluate(() => (globalThis as any).__editorUpdate.prepare())).toBe("pending");
    await page.evaluate(async () => {
      const h = (globalThis as any).__editorUpdate;
      h.releaseClear(); await h.closePromise;
    });
    await page.waitForFunction(() => !(globalThis as any).__editorUpdate.hasActiveEditor());
    expect(await page.evaluate(() => (globalThis as any).__editorUpdate.prepare())).toBeNull();
    expect(await snapshot(page)).toMatchObject({ closed: 1, serverWrites: 1, durableDrafts: 0, draft: null });
  }, { alreadyReady: false });
}, 30000);

test.each([
  ["DOM without update", "typeInDom", "New DOM during clear", "contentMarkdown", false],
  ["DOM with update", "typeInDom", "Flushed DOM during clear", "contentMarkdown", true],
  ["title", "changeTitle", "New title during clear", "title", true],
  ["tags", "changeTags", "new, tags", "tagsText", true],
  ["notebook", "changeNotebook", "nb-new", "notebookId", true],
])("new %s during clear remains durable and prevents a false successful close", async (_label: string, action: string, value: string, field: string, update: boolean) => {
  await withEditor(async page => {
    await page.evaluate(() => {
      const h = (globalThis as any).__editorUpdate;
      h.holdClear = true; h.typeInDom("Submitted body"); h.closePromise = h.close();
    });
    await page.waitForFunction(() => (globalThis as any).__editorUpdate.clearApplied);
    await page.evaluate(async ({ action, value, update }) => {
      const h = (globalThis as any).__editorUpdate;
      h[action](value);
      const preparing = update ? h.prepare() : null;
      h.releaseClear(); await h.closePromise; await preparing;
    }, { action, value, update });
    expect(await snapshot(page)).toMatchObject({
      active: true, dirty: true, closed: 0, serverWrites: 1, durableDrafts: 1,
      draft: { expectedRevision: 8, [field]: value },
    });
    await page.evaluate(() => (globalThis as any).__editorUpdate.detach());
    await page.waitForFunction(() => !(globalThis as any).__editorUpdate.hasActiveEditor());
    expect(await page.evaluate(() => (globalThis as any).__editorUpdate.prepare())).toBe("pending");
  }, { alreadyReady: false });
}, 30000);

test("close drains an in-flight native draft put before saving and deleting", async () => {
  await withEditor(async page => {
    await page.evaluate(() => {
      const h = (globalThis as any).__editorUpdate;
      h.holdWrite = true; h.typeInDom("Queued native put"); h.persistPromise = h.persist();
    });
    await page.waitForFunction(() => (globalThis as any).__editorUpdate.writeEntered);
    await page.evaluate(() => { const h = (globalThis as any).__editorUpdate; h.closePromise = h.close(); });
    expect((await snapshot(page)).serverWrites).toBe(0);
    await page.evaluate(async () => {
      const h = (globalThis as any).__editorUpdate;
      h.holdWrite = false; h.releaseWrite(); await h.persistPromise; await h.closePromise;
    });
    await page.waitForFunction(() => !(globalThis as any).__editorUpdate.hasActiveEditor());
    expect(await snapshot(page)).toMatchObject({ closed: 1, serverWrites: 1, durableDrafts: 0 });
  }, { alreadyReady: false });
}, 30000);

test("a recovery draft arriving during save is neither overwritten nor deleted", async () => {
  await withEditor(async page => {
    const recovery = { memoId: "memo-fixture", expectedRevision: 6, title: "Recovery",
      contentMarkdown: "Older conflicting recovery", notebookId: "nb-fixture", tagsText: "old",
      updatedAt: "2026-01-01T00:00:00.000Z" };
    await page.evaluate(() => {
      const h = (globalThis as any).__editorUpdate;
      h.holdSave = true; h.typeInDom("Submitted body"); h.closePromise = h.close();
    });
    await page.waitForFunction(() => (globalThis as any).__editorUpdate.saveEntered);
    await page.evaluate(async recovery => {
      const h = (globalThis as any).__editorUpdate;
      await h.seedDraft(recovery); h.releaseSave(); await h.closePromise;
    }, recovery);
    expect((await snapshot(page)).draft).toEqual(recovery);
    expect((await snapshot(page)).storageRemoves).toBe(0);
    await page.waitForFunction(() => !(globalThis as any).__editorUpdate.hasActiveEditor());
    expect(await page.evaluate(() => (globalThis as any).__editorUpdate.prepare())).toBe("pending");
  }, { alreadyReady: false });
}, 30000);

test("a failed native draft clear does not report a successful close", async () => {
  await withEditor(async page => {
    await page.evaluate(async () => {
      const h = (globalThis as any).__editorUpdate;
      h.rejectClear = true; h.typeInDom("Saved but clear rejected"); await h.close();
    });
    await page.waitForFunction(() => (globalThis as any).__editorUpdate.error === "draft clear failed");
    expect(await snapshot(page)).toMatchObject({ active: true, closed: 0, dirty: true, serverWrites: 1 });
    expect(await page.evaluate(() => (globalThis as any).__editorUpdate.prepare())).toBe("pending");
    await page.evaluate(async () => {
      const h = (globalThis as any).__editorUpdate;
      h.rejectClear = false; await h.close();
    });
    expect(await snapshot(page)).toMatchObject({ closed: 1, durableDrafts: 0 });
  }, { alreadyReady: false });
}, 30000);

test("retry clears its owned saved draft after native deletion fails before applying", async () => {
  await withEditor(async page => {
    await page.evaluate(async () => {
      const h = (globalThis as any).__editorUpdate;
      h.rejectClearBeforeApply = true; h.typeInDom("Saved before native delete failed"); await h.close();
    });
    await page.waitForFunction(() => (globalThis as any).__editorUpdate.error === "draft clear failed before apply");
    expect(await snapshot(page)).toMatchObject({ active: true, closed: 0, serverWrites: 1, storageRemoves: 0,
      durableDrafts: 1, draft: { expectedRevision: 7, contentMarkdown: "Saved before native delete failed" } });
    await page.evaluate(async () => {
      const h = (globalThis as any).__editorUpdate;
      h.rejectClearBeforeApply = false; await h.close();
    });
    await page.waitForFunction(() => !(globalThis as any).__editorUpdate.hasActiveEditor());
    expect(await snapshot(page)).toMatchObject({ closed: 1, serverWrites: 2, durableDrafts: 0, draft: null });
    expect(await page.evaluate(() => (globalThis as any).__editorUpdate.prepare())).toBeNull();
  }, { alreadyReady: false });
}, 30000);

test("retry after a failed deletion preserves a replacement recovery draft", async () => {
  await withEditor(async page => {
    await page.evaluate(async () => {
      const h = (globalThis as any).__editorUpdate;
      h.rejectClearBeforeApply = true; h.typeInDom("Submitted body"); await h.close();
    });
    const recovery = { memoId: "memo-fixture", expectedRevision: 6, title: "Recovery", contentMarkdown: "Recovery must survive",
      notebookId: "nb-fixture", tagsText: "old", updatedAt: "2026-01-01T00:00:00.000Z" };
    await page.evaluate(async recovery => {
      const h = (globalThis as any).__editorUpdate;
      await h.seedDraft(recovery); h.rejectClearBeforeApply = false; await h.close();
    }, recovery);
    expect((await snapshot(page)).draft).toEqual(recovery);
    expect((await snapshot(page)).storageRemoves).toBe(0);
    await page.waitForFunction(() => !(globalThis as any).__editorUpdate.hasActiveEditor());
    expect(await page.evaluate(() => (globalThis as any).__editorUpdate.prepare())).toBe("pending");
  }, { alreadyReady: false });
}, 30000);

test("close cannot succeed without a DOM acknowledgement", async () => {
  await withEditor(async page => {
    await page.evaluate(async () => {
      const h = (globalThis as any).__editorUpdate;
      h.suppressAck = true; h.typeInDom("Unacknowledged close edit"); await h.close();
    });
    expect(await snapshot(page)).toMatchObject({ active: true, closed: 0, serverWrites: 0, storageRemoves: 0 });
  }, { alreadyReady: false });
}, 30000);
