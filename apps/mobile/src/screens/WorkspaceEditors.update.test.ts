import { afterAll, beforeAll, expect, test } from "bun:test";
import { chromium, type Browser, type Page } from "@playwright/test";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../../../", import.meta.url));
const require = createRequire(new URL("../../../../package.json", import.meta.url));
let browser: Browser;
let fixture: string;

beforeAll(async () => {
  // Keep the actual standalone modal, controller, drafts and update guard. These
  // UI/native substitutes mount in React DOM, not on an Android device.
  const boundaries: Record<string, string> = {
    "expo-file-system": "export class File {}",
    "react-native": `import React from "react";
      export const Platform = { OS: "android" };
      export const BackHandler = { addEventListener() { return { remove() {} }; } };
      export const View = ({ children }) => <div>{children}</div>;
      export const KeyboardAvoidingView = View;`,
    "react-native-safe-area-context": "export { View as SafeAreaView } from 'react-native';",
    "../components/LocalizedText": `import React from "react";
      export const Alert = { alert() {} };
      export const Text = ({ children }) => <span>{children}</span>;
      export const TextInput = ({ value, onChangeText }) => <input value={value} onChange={event => onChangeText(event.target.value)} />;
      export const Pressable = ({ children, onPress, accessibilityLabel, disabled }) =>
        <button aria-label={accessibilityLabel} disabled={disabled} onClick={onPress}>{children}</button>;`,
    "../components/icons": "export const ActivityIndicator = () => null; export const Check = ActivityIndicator; export const ChevronDown = ActivityIndicator; export const ChevronLeft = ActivityIndicator; export const RotateCcw = ActivityIndicator;",
    "../lib/mobile-locale": "export const useMobileLocale = () => ({ resolvedLocale: 'en-US', translate: value => value });",
    "../lib/mobile-theme": "export const useMobileTheme = () => ({ resolvedTheme: 'light' });",
    "../lib/session": "export const useSession = () => ({ client: null, session: { baseUrl: 'https://fixture.invalid' } });",
    "../lib/startup-performance": "export const recordEditorStartup = () => {};",
    "../../modules/edgeever-keyboard": "export const showEdgeEverKeyboard = () => {};",
    "../hooks/useMobileEditorResourceActions": "export const useMobileEditorResourceActions = () => ({});",
    "../hooks/useMobileEditorUploadAsset": "export const useMobileEditorUploadAsset = () => ({ pickUploadAssets: async () => [], uploadSourcePicker: null });",
    "../hooks/useMobileSelectionAi": "export const useMobileSelectionAi = () => ({ aiPromptsJson: '[]', cancelSelectionAi() {}, requestSelectionAi() {} });",
    "../lib/mobile-image-upload": "export const prepareUploadAsset = async value => value;",
    "../lib/mobile-dom": "export const SAFE_DOM_WEBVIEW_PROPS = {};",
    "./workspace-styles": "export const styles = {};",
    "./WorkspacePickers": `const h = globalThis.__modalUpdate;
      export const NotebookPickerModal = props => { h.changeNotebook = value => props.onSelect(value); return null; };
      export const TagPickerModal = props => { h.changeTags = value => props.onChange(value.split(', ')); return null; };
      export const SmartTagButton = () => null;`,
    "../components/MobileResourceActions": "export const MobileResourceActions = () => null;",
    "../components/MobileTemplatePicker": "export const MobileTemplatePickerModal = () => null;",
    "../components/MobileWebClipCapture": "export default () => null;",
    "../lib/sync-queue": "export const queueMobileMemoCreate = () => {}; export const queueMobileMemoUpdate = () => {};",
    "../lib/local-mirror": "export const createMobileDataScope = () => 'fixture-scope'; export const upsertLocalMemo = () => {};",
    "../components/LocalTiptapEditor": `import React, { forwardRef, useEffect, useImperativeHandle } from 'react';
      const h = globalThis.__modalUpdate;
      export default forwardRef(function NativeEditor(props, ref) {
        useImperativeHandle(ref, () => ({
          flush() { h.bridgeFlushes++; if (!h.suppressAck) void props.onChange(h.content); }, setContent() {},
        }));
        useEffect(() => { props.onReady(0); }, []);
        return <div data-native-bridge />;
      });`,
    "@react-native-async-storage/async-storage": `const h = globalThis.__modalUpdate;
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
    import React, { useState } from "react";
    import { createRoot } from "react-dom/client";
    import { markdownToDoc } from "@edgeever/shared";
    import { RichEditorModal } from "actual-modal";
    import { useMobileClientUpdateGuard } from "actual-guard";
    import { mobileClientUpdateSafety as safety } from "actual-safety";
    import { hasMobileLocalDrafts, readMobileMemoDraft, writeMobileMemoDraft } from "actual-drafts";
    const h = globalThis.__modalUpdate;
    h.content = markdownToDoc("Saved body");
    h.memo = { id: "memo-modal", revision: 7, notebookId: "nb-modal", title: "Saved title",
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
      useMobileClientUpdateGuard({
        hasActiveEditor: () => active || safety.hasActiveEditor(),
        flushActiveEditor: () => safety.flushActiveEditors(),
        hasLocalDrafts: () => hasMobileLocalDrafts("fixture-scope", async id => id === h.memo.id),
        verifyOnline: async () => { h.onlineCalls++; },
        syncAllPending: async () => { h.syncCalls++; },
        readSummary: async () => ({ total: 0, pending: 0, syncing: 0, error: 0, conflict: 0 }),
      });
      h.active = active; h.detach = () => setActive(false);
      h.typeInDom = value => { h.content = markdownToDoc(value); };
      return active ? <RichEditorModal baseUrl="https://fixture.invalid" memo={h.memo} initialDraft={h.initialDraft ?? null}
        initialFocus="title" imageCompressionEnabled={true} notebooks={[{ id: "nb-modal", name: "Notebook" }]}
        updateMutation={mutation} onClose={() => { h.closed++; setActive(false); }} /> : null;
    }
    const mounted = createRoot(document.getElementById("root"));
    h.prepare = () => safety.prepare(); h.hasActiveEditor = () => safety.hasActiveEditor();
    h.readDraft = () => readMobileMemoDraft(h.memo.id);
    h.seedDraft = draft => writeMobileMemoDraft(draft);
    h.unmount = () => mounted.unmount();
    mounted.render(<Workspace />);
  `;
  const aliases: Record<string, string> = {
    "actual-modal": fileURLToPath(new URL("./WorkspaceEditors.tsx", import.meta.url)),
    "actual-guard": fileURLToPath(new URL("../hooks/useMobileClientUpdateGuard.ts", import.meta.url)),
    "actual-safety": fileURLToPath(new URL("../lib/mobile-update-safety.ts", import.meta.url)),
    "actual-drafts": fileURLToPath(new URL("../lib/mobile-drafts.ts", import.meta.url)),
  };
  const built = await Bun.build({
    entrypoints: ["modal-update-fixture"], target: "browser", format: "iife", write: false,
    plugins: [{ name: "mounted-modal-update", setup(build) {
      build.onResolve({ filter: /^react(?:-dom)?(?:\/|$)/ }, ({ path }) => ({ path: require.resolve(path) }));
      build.onResolve({ filter: /^@edgeever\/shared$/ }, () => ({ path: `${root}packages/shared/src/index.ts` }));
      build.onResolve({ filter: /^modal-update-fixture$/ }, () => ({ path: "entry", namespace: "fixture" }));
      build.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({ loader: "tsx", contents: entry, resolveDir: root }));
      build.onResolve({ filter: /^actual-/ }, ({ path }) => ({ path: aliases[path] }));
      build.onResolve({ filter: /.*/ }, ({ path }) => Object.hasOwn(boundaries, path) ? { path, namespace: "native-boundary" } : undefined);
      build.onLoad({ filter: /.*/, namespace: "native-boundary" }, ({ path }) => ({ loader: "tsx", contents: boundaries[path], resolveDir: root }));
    } }],
  });
  if (!built.success) throw Error(built.logs.map(String).join("\n"));
  fixture = await built.outputs[0]!.text();
  browser = await chromium.launch({ headless: true });
});
afterAll(async () => { await browser?.close(); });

const withModal = async (run: (page: Page) => Promise<void>, options: {
  initialDraft?: { memoId: string; expectedRevision: number; title: string; contentMarkdown: string; notebookId: string; tagsText: string; updatedAt: string };
} = {}) => {
  const page = await browser.newPage();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  page.setDefaultTimeout(5000);
  try {
    await page.setContent('<div id="root"></div>');
    await page.evaluate(options => {
      (globalThis as any).__DEV__ = false;
      (globalThis as any).__modalUpdate = {
        ...options, storage: new Map(), storageWrites: 0, storageRemoves: 0, bridgeFlushes: 0,
        serverWrites: 0, closed: 0, onlineCalls: 0, syncCalls: 0,
      };
    }, options);
    await page.addScriptTag({ content: fixture });
    await page.waitForFunction(() => (globalThis as any).__modalUpdate.hasActiveEditor());
    await run(page);
    await page.evaluate(() => (globalThis as any).__modalUpdate.unmount());
    expect(errors).toEqual([]);
  } finally { await page.close(); }
};

const snapshot = (page: Page) => page.evaluate(async () => {
  const h = (globalThis as any).__modalUpdate;
  return {
    active: h.active, closed: h.closed, serverWrites: h.serverWrites,
    storageWrites: h.storageWrites, storageRemoves: h.storageRemoves, durableDrafts: h.storage.size,
    onlineCalls: h.onlineCalls, syncCalls: h.syncCalls, draft: await h.readDraft(),
  };
});

test("clean standalone modal closes normally and allows update retry without a synthetic draft", async () => {
  await withModal(async page => {
    expect(await page.evaluate(() => (globalThis as any).__modalUpdate.prepare())).toBe("pending");
    await page.getByRole("button", { name: "完成编辑" }).click();
    await page.waitForFunction(() => !(globalThis as any).__modalUpdate.hasActiveEditor());
    expect(await page.evaluate(() => (globalThis as any).__modalUpdate.prepare())).toBeNull();
    expect(await snapshot(page)).toEqual({
      active: false, closed: 1, serverWrites: 0, storageWrites: 0, storageRemoves: 0,
      durableDrafts: 0, onlineCalls: 1, syncCalls: 1, draft: null,
    });
  });
}, 30000);

test("standalone modal persists newly flushed DOM edits and keeps a rejected close blocked", async () => {
  await withModal(async page => {
    await page.evaluate(() => {
      const h = (globalThis as any).__modalUpdate;
      h.rejectSave = true;
      h.typeInDom("Standalone unsent keystroke");
    });
    expect(await page.evaluate(() => (globalThis as any).__modalUpdate.prepare())).toBe("pending");
    const flushed = await snapshot(page);
    expect(flushed.draft).toMatchObject({ expectedRevision: 7, contentMarkdown: "Standalone unsent keystroke" });
    expect(flushed.durableDrafts).toBe(1);
    expect(flushed.closed).toBe(0);
    await page.getByRole("button", { name: "完成编辑" }).click();
    await page.getByText("revision conflict", { exact: true }).waitFor();
    expect((await snapshot(page)).active).toBe(true);
    expect((await snapshot(page)).closed).toBe(0);
    expect((await snapshot(page)).storageRemoves).toBe(0);
    await page.evaluate(() => (globalThis as any).__modalUpdate.detach());
    await page.waitForFunction(() => !(globalThis as any).__modalUpdate.hasActiveEditor());
    expect(await page.evaluate(() => (globalThis as any).__modalUpdate.prepare())).toBe("pending");
    const detached = await snapshot(page);
    expect(detached.draft).toMatchObject({ expectedRevision: 7, contentMarkdown: "Standalone unsent keystroke" });
    expect(detached.onlineCalls).toBe(0);
  });
}, 30000);

test("clean standalone modal preserves an existing conflicting recovery draft", async () => {
  await withModal(async page => {
    const recovery = {
      memoId: "memo-modal", expectedRevision: 6, title: "Recovery title",
      contentMarkdown: "Unresolved revision", notebookId: "nb-modal", tagsText: "recovery",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    await page.evaluate(draft => (globalThis as any).__modalUpdate.seedDraft(draft), recovery);
    expect(await page.evaluate(() => (globalThis as any).__modalUpdate.prepare())).toBe("pending");
    expect((await snapshot(page)).draft).toEqual(recovery);
    await page.getByRole("button", { name: "完成编辑" }).click();
    await page.waitForFunction(() => !(globalThis as any).__modalUpdate.hasActiveEditor());
    expect(await page.evaluate(() => (globalThis as any).__modalUpdate.prepare())).toBe("pending");
    const closed = await snapshot(page);
    expect(closed.draft).toEqual(recovery);
    expect(closed.storageWrites).toBe(1);
    expect(closed.storageRemoves).toBe(0);
    expect(closed.serverWrites).toBe(0);
    expect(closed.onlineCalls).toBe(0);
  });
}, 30000);

test("standalone update flush during saved draft deletion cannot recreate the saved snapshot", async () => {
  await withModal(async page => {
    await page.evaluate(() => {
      const h = (globalThis as any).__modalUpdate;
      h.holdClear = true; h.typeInDom("Saved during close");
    });
    await page.getByRole("button", { name: "完成编辑" }).click();
    await page.waitForFunction(() => (globalThis as any).__modalUpdate.clearApplied);
    expect(await page.evaluate(() => (globalThis as any).__modalUpdate.prepare())).toBe("pending");
    await page.evaluate(() => (globalThis as any).__modalUpdate.releaseClear());
    await page.waitForFunction(() => !(globalThis as any).__modalUpdate.hasActiveEditor());
    expect(await page.evaluate(() => (globalThis as any).__modalUpdate.prepare())).toBeNull();
    expect(await snapshot(page)).toMatchObject({ closed: 1, serverWrites: 1, durableDrafts: 0, draft: null });
  });
}, 30000);

test.each([
  ["DOM without update", "typeInDom", "New DOM during clear", "contentMarkdown", false],
  ["DOM with update", "typeInDom", "Flushed DOM during clear", "contentMarkdown", true],
  ["title", "title", "New title during clear", "title", true],
  ["tags", "changeTags", "new, tags", "tagsText", true],
  ["notebook", "changeNotebook", "nb-new", "notebookId", true],
])("standalone new %s during clear remains durable and prevents a false successful close", async (_label: string, action: string, value: string, field: string, update: boolean) => {
  await withModal(async page => {
    await page.evaluate(() => {
      const h = (globalThis as any).__modalUpdate;
      h.holdClear = true; h.typeInDom("Submitted body");
    });
    await page.getByRole("button", { name: "完成编辑" }).click();
    await page.waitForFunction(() => (globalThis as any).__modalUpdate.clearApplied);
    if (action === "title") await page.getByRole("textbox").fill(value);
    await page.evaluate(async ({ action, value, update }) => {
      const h = (globalThis as any).__modalUpdate;
      if (action !== "title") h[action](value);
      h.preparing = update ? h.prepare() : null;
      h.releaseClear(); await h.preparing;
    }, { action, value, update });
    await page.waitForFunction(() => {
      const h = (globalThis as any).__modalUpdate;
      return h.closed > 0 || (h.storage.size === 1 && !document.querySelector('button[aria-label="完成编辑"]')?.hasAttribute("disabled"));
    });
    expect(await snapshot(page)).toMatchObject({ active: true, closed: 0, serverWrites: 1, durableDrafts: 1,
      draft: { expectedRevision: 8, [field]: value } });
    await page.evaluate(() => (globalThis as any).__modalUpdate.detach());
    await page.waitForFunction(() => !(globalThis as any).__modalUpdate.hasActiveEditor());
    expect(await page.evaluate(() => (globalThis as any).__modalUpdate.prepare())).toBe("pending");
  });
}, 30000);

test("standalone close drains an in-flight native draft put before saving and deleting", async () => {
  await withModal(async page => {
    await page.evaluate(() => {
      const h = (globalThis as any).__modalUpdate;
      h.holdWrite = true; h.typeInDom("Queued native put"); h.preparing = h.prepare();
    });
    await page.waitForFunction(() => (globalThis as any).__modalUpdate.writeEntered);
    await page.getByRole("button", { name: "完成编辑" }).click();
    expect((await snapshot(page)).serverWrites).toBe(0);
    await page.evaluate(async () => {
      const h = (globalThis as any).__modalUpdate;
      h.holdWrite = false; h.releaseWrite(); await h.preparing;
    });
    await page.waitForFunction(() => !(globalThis as any).__modalUpdate.hasActiveEditor());
    expect(await snapshot(page)).toMatchObject({ closed: 1, serverWrites: 1, durableDrafts: 0 });
  });
}, 30000);

test("standalone preserves a recovery draft arriving during save", async () => {
  await withModal(async page => {
    const recovery = { memoId: "memo-modal", expectedRevision: 6, title: "Recovery",
      contentMarkdown: "Older conflicting recovery", notebookId: "nb-modal", tagsText: "old",
      updatedAt: "2026-01-01T00:00:00.000Z" };
    await page.evaluate(() => {
      const h = (globalThis as any).__modalUpdate;
      h.holdSave = true; h.typeInDom("Submitted body");
    });
    await page.getByRole("button", { name: "完成编辑" }).click();
    await page.waitForFunction(() => (globalThis as any).__modalUpdate.saveEntered);
    await page.evaluate(async recovery => {
      const h = (globalThis as any).__modalUpdate;
      await h.seedDraft(recovery); h.releaseSave();
    }, recovery);
    await page.waitForFunction(() => !(globalThis as any).__modalUpdate.hasActiveEditor());
    expect((await snapshot(page)).draft).toEqual(recovery);
    expect((await snapshot(page)).storageRemoves).toBe(0);
    expect(await page.evaluate(() => (globalThis as any).__modalUpdate.prepare())).toBe("pending");
  });
}, 30000);

test("standalone failed native clear never reports a successful close", async () => {
  await withModal(async page => {
    await page.evaluate(() => {
      const h = (globalThis as any).__modalUpdate;
      h.rejectClear = true; h.typeInDom("Saved but clear rejected");
    });
    await page.getByRole("button", { name: "完成编辑" }).click();
    await page.getByText("draft clear failed", { exact: true }).waitFor();
    expect(await snapshot(page)).toMatchObject({ active: true, closed: 0, serverWrites: 1 });
    expect(await page.evaluate(() => (globalThis as any).__modalUpdate.prepare())).toBe("pending");
    await page.evaluate(() => { (globalThis as any).__modalUpdate.rejectClear = false; });
    await page.getByRole("button", { name: "完成编辑" }).click();
    // Completion or the persisted error are both observable; assert the result,
    // rather than turning a permanently poisoned queue into a timeout.
    await page.waitForFunction(() => {
      const h = (globalThis as any).__modalUpdate;
      return h.closed > 0 || document.body.textContent?.includes("draft clear failed");
    });
    expect(await snapshot(page)).toMatchObject({ closed: 1, durableDrafts: 0 });
  });
}, 30000);

test("standalone retry clears its owned saved draft after native deletion fails before applying", async () => {
  await withModal(async page => {
    await page.evaluate(() => {
      const h = (globalThis as any).__modalUpdate;
      h.rejectClearBeforeApply = true; h.typeInDom("Saved before native delete failed");
    });
    await page.getByRole("button", { name: "完成编辑" }).click();
    await page.getByText("draft clear failed before apply", { exact: true }).waitFor();
    expect(await snapshot(page)).toMatchObject({ active: true, closed: 0, serverWrites: 1, storageRemoves: 0,
      durableDrafts: 1, draft: { expectedRevision: 7, contentMarkdown: "Saved before native delete failed" } });
    await page.evaluate(() => { (globalThis as any).__modalUpdate.rejectClearBeforeApply = false; });
    await page.getByRole("button", { name: "完成编辑" }).click();
    await page.waitForFunction(() => !(globalThis as any).__modalUpdate.hasActiveEditor());
    expect(await snapshot(page)).toMatchObject({ closed: 1, serverWrites: 2, durableDrafts: 0, draft: null });
    expect(await page.evaluate(() => (globalThis as any).__modalUpdate.prepare())).toBeNull();
  });
}, 30000);

test("standalone retry after a failed deletion preserves a replacement recovery draft", async () => {
  await withModal(async page => {
    await page.evaluate(() => {
      const h = (globalThis as any).__modalUpdate;
      h.rejectClearBeforeApply = true; h.typeInDom("Submitted body");
    });
    await page.getByRole("button", { name: "完成编辑" }).click();
    await page.getByText("draft clear failed before apply", { exact: true }).waitFor();
    const recovery = { memoId: "memo-modal", expectedRevision: 6, title: "Recovery", contentMarkdown: "Recovery must survive",
      notebookId: "nb-modal", tagsText: "old", updatedAt: "2026-01-01T00:00:00.000Z" };
    await page.evaluate(async recovery => {
      const h = (globalThis as any).__modalUpdate;
      await h.seedDraft(recovery); h.rejectClearBeforeApply = false;
    }, recovery);
    await page.getByRole("button", { name: "完成编辑" }).click();
    await page.waitForFunction(() => !(globalThis as any).__modalUpdate.hasActiveEditor());
    expect((await snapshot(page)).draft).toEqual(recovery);
    expect((await snapshot(page)).storageRemoves).toBe(0);
    expect(await page.evaluate(() => (globalThis as any).__modalUpdate.prepare())).toBe("pending");
  });
}, 30000);

test("standalone missing DOM acknowledgement blocks both update and close", async () => {
  await withModal(async page => {
    await page.evaluate(() => {
      const h = (globalThis as any).__modalUpdate;
      h.suppressAck = true; h.typeInDom("Unacknowledged close edit");
    });
    expect(await page.evaluate(() => (globalThis as any).__modalUpdate.prepare())).toBe("pending");
    await page.getByRole("button", { name: "完成编辑" }).click();
    await page.getByText("编辑器内容确认超时", { exact: true }).waitFor();
    expect(await snapshot(page)).toMatchObject({ active: true, closed: 0, serverWrites: 0, storageRemoves: 0 });
  });
}, 30000);

test("standalone auto-save never submits the last confirmed snapshot after a large DOM flush times out", async () => {
  const confirmedBody = `confirmed:${"a".repeat(20_000)}`;
  const unacknowledgedBody = `newest:${"b".repeat(20_000)}`;
  const recovery = { memoId: "memo-modal", expectedRevision: 7, title: "Saved title",
    contentMarkdown: confirmedBody, notebookId: "nb-modal", tagsText: "", updatedAt: "2026-12-16T00:00:00.000Z" };
  await withModal(async page => {
    await page.waitForFunction(async () =>
      (await (globalThis as any).__modalUpdate.readDraft())?.contentMarkdown === `confirmed:${"a".repeat(20_000)}`);
    await page.evaluate(body => {
      const h = (globalThis as any).__modalUpdate;
      h.suppressAck = true;
      h.typeInDom(body);
    }, unacknowledgedBody);
    await page.waitForFunction(() => {
      const h = (globalThis as any).__modalUpdate;
      return h.serverWrites > 0 || document.body.textContent?.includes("编辑器内容确认超时");
    }, { timeout: 5000 });

    const result = await page.evaluate(async () => {
      const h = (globalThis as any).__modalUpdate;
      return { active: h.active, serverWrites: h.serverWrites, savedBody: h.memo.contentMarkdown, draft: await h.readDraft() };
    });
    expect(result).toMatchObject({ active: true, serverWrites: 0, savedBody: "Saved body",
      draft: { memoId: recovery.memoId, expectedRevision: recovery.expectedRevision, title: recovery.title,
        contentMarkdown: recovery.contentMarkdown, notebookId: recovery.notebookId, tagsText: recovery.tagsText } });
    expect(await page.getByText("编辑器内容确认超时", { exact: true }).count()).toBe(1);
  }, { initialDraft: recovery });
}, 30000);
