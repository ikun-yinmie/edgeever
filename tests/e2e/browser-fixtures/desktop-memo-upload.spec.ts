import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { build } from "esbuild";
import postcss from "postcss";
import tailwindcss from "tailwindcss";
import webTailwind from "../../../apps/web/tailwind.config";

let script: string;
let css: string;
const origin = "https://desktop.test";
const memoId = `memo_${"a".repeat(32)}`;
const otherId = `memo_${"b".repeat(32)}`;
const memoPath = `/api/v1/memos/${memoId}`;
const checkMemo = `GET ${memoPath}?includeDeleted=1`;

test.beforeAll(async () => {
  // Compile the workspace's actual sync props into a small host. Mount the full
  // sidebar, lazy dialog, query client and desktop sync module without app startup.
  const workspace = readFileSync("apps/web/src/components/WorkspaceApp.tsx", "utf8");
  const props = workspace.match(/<NotebookPane\s[\s\S]*?(syncSummary=\{syncSummary\}[\s\S]*?)onOpenAssets=/)?.[1];
  if (!props) throw new Error("Missing workspace sync controls");
  const { outputFiles } = await build({
    stdin: {
      resolveDir: process.cwd(), loader: "tsx",
      contents: `
        import { useState } from 'react';
        import { createRoot } from 'react-dom/client';
        import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
        import { I18nextProvider } from 'react-i18next';
        import i18next from 'i18next';
        import { zhCN, enUS, ja } from '@edgeever/shared/i18n';
        import { NotebookPane } from '@/components/NotebookPane';
        import { TooltipProvider } from '@/components/ui/tooltip';
        import { useSyncPreferences } from '@/hooks/useSyncPreferences';
        import { setActiveSyncScope } from '@/lib/sync-preferences';
        import { localDb } from '@/lib/local-db';
        import { readWebRefreshState } from '@/lib/refresh-state';

        import './apps/web/src/styles/globals.css';
        const locale = i18next.createInstance();
        await locale.init({ lng: 'zh-CN', resources: {
          'zh-CN': { translation: zhCN }, 'en-US': { translation: enUS }, ja: { translation: ja },
        }, interpolation: { escapeValue: false } });
        const localDataScope = 'desktop.test/user';
        setActiveSyncScope(localDataScope);
        await localDb.syncQueue.clear();
        await localDb.drafts.clear();
        await localDb.memos.clear();
        const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        const fixture = window.fixture = { rpc: [], queued: 0, items: [], nativeMemos: [], deletedMemoIds: [], openedMemo: null, locale: lang => locale.changeLanguage(lang) };
        fixture.readWebState = () => readWebRefreshState(localDataScope);

        window.addEventListener('edgeever:sync-queue-changed', () => fixture.queued++);
        const memo = fixture.memo = {
          id: '${memoId}', title: '本地周报', notebookId: 'nb_${'c'.repeat(32)}', isDeleted: false, isArchived: false, isPinned: false,
          contentMarkdown: 'local body', contentText: 'local body', revision: 3, contentHash: 'a'.repeat(64),
          contentJson: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'local body' }] }] },
          tags: [], createdAt: '2026-10-01T00:00:00.000Z', updatedAt: '2026-11-30T00:00:00.000Z', deletedAt: null,
        };
        fixture.nativeMemos = [memo];
        fixture.seedWebState = async ({ queueStatus = 'pending', queueCount = 1, draftCount = 1 } = {}) => {
          await localDb.syncQueue.clear();
          await localDb.drafts.clear();
          await localDb.memos.clear();
          const now = new Date().toISOString();
          await localDb.memos.bulkPut(Array.from({ length: Math.max(queueCount, draftCount) }, (_, index) => ({
            id: 'web_' + index, scope: localDataScope,
          })));
          await localDb.syncQueue.bulkPut(Array.from({ length: queueCount }, (_, index) => ({
            id: 'web_queue_' + index, memoId: 'web_' + index, scope: localDataScope, kind: 'memo.update', status: queueStatus,
            payload: {}, attemptCount: 0, lastError: null, nextAttemptAt: null, claimId: null, createdAt: now, updatedAt: now,
          })));
          await localDb.drafts.bulkPut(Array.from({ length: draftCount }, (_, index) => ({
            memoId: 'web_' + index, title: 'recovery copy', tagsText: '', contentJson: { type: 'doc', content: [] }, updatedAt: now,
          })));
        };
        for (const key of [['memo', memo.id, 'notebook'], ['memo', '${otherId}', 'notebook'], ['memos']]) {
          queryClient.setQueryData(key, {});
        }
        fixture.invalidated = () => queryClient.getQueryCache().getAll().filter(q => q.state.isInvalidated).map(q => q.queryKey);
        const summary = { total: 0, syncing: 0, pending: 0, error: 0, conflict: 0 };
        window.edgeeverDesktop = {
          isAvailable: true, apiBaseUrl: location.origin, getSessionToken: () => '',
          updateStatus: async () => ({ state: 'idle' }), systemInfo: async () => ({ platform: 'linux' }),
          listStagedResources: async () => [],
          sidecarRequest: async (method, params) => {
            fixture.rpc.push({ method, params });
            if (method === 'sync.outbox.list') return { items: structuredClone(fixture.items) };
            if (method === 'memo.list') {
              if (fixture.failMemoList) throw new Error('fixture local-state read failure');
              const memos = params.trash ? [] : structuredClone(fixture.nativeMemos);
              return { memos, totalCount: memos.length };
            }
            if (method === 'memo.deletedForDraftRecovery') {
              const deletedMemoIds = params.memoIds.filter(id => fixture.deletedMemoIds.includes(id));
              return { deletedMemoIds, discardableMemoIds: deletedMemoIds };
            }
            if (method === 'sync.status') return { ...summary, pending: fixture.items.length };
            if (method === 'memo.get' && params.memoId === memo.id) return { memo: structuredClone(memo) };
            if (method === 'sync.apply') return { applied: 1 };
            if (method === 'sync.outbox.ack') {
              fixture.items = fixture.items.filter(item => item.id !== params.id || item.version !== params.version);
              return { ok: true, memo: params.remoteMemo };
            }
            throw new Error('Unexpected RPC ' + method);
          },
        };
        fixture.seedDraftForMemo = async () => {
          await localDb.drafts.put({ memoId: memo.id, title: memo.title, tagsText: '', contentJson: structuredClone(memo.contentJson), updatedAt: new Date().toISOString() });
        };
        fixture.seedDeletedRecoveryDrafts = async () => {
          const blankId = 'memo_local_1793232423805729800';
          const savedId = 'memo_deleted_with_recovery';
          const blank = { memoId: blankId, title: '', tagsText: '', updatedAt: '2026-10-29T00:07:04.429Z',
            contentJson: { type: 'doc', content: [{ type: 'paragraph' }] } };
          await localDb.memos.put({ id: blankId, scope: localDataScope });
          await localDb.drafts.bulkPut([blank, { ...blank, memoId: savedId, title: '离线编辑的内容' }]);
          fixture.deletedMemoIds = [blankId, savedId];
          window.dispatchEvent(new CustomEvent('edgeever:desktop-memo-availability-changed'));
        };
        const plugins = { extensions: [], panels: [], commands: [] };
        const repository = { listNotebooks: async () => ({ notebooks: [] }) };
        const runQueuedSync = () => fixture.queued++;
        const handleOpenMemoFromSyncDialog = memoId => { fixture.openedMemo = memoId; };
        function Fixture() {
          const [options, setOptions] = useState({});
          fixture.update = setOptions;
          const { selectedMemo = memo, selectedMemoId = memo.id, rightView = 'editor', memoView = 'notebook',
            memberNotesActive = false, memoSelectionModeActive = false, memoAccess = null, isTrashRoute = false,
            shouldRenderRightPane = true,
            isOnline = true, isSyncingQueuedChanges = false, user = { id: 'user', accountType: 'user' } } = options;
          const [syncSummary, setSyncSummary] = useState(summary);
          fixture.setSummary = setSyncSummary;
          const preferences = useSyncPreferences(localDataScope);
          const syncPaused = { pull: preferences.pausePull, push: preferences.pausePush };
          return <aside style={{width: 280, height: '100vh'}}><NotebookPane repository={repository}
            user={user} view={memoView} pluginHost={{ subscribe: () => () => {}, getSnapshot: () => plugins }}
            ${props} /></aside>;
        }
        createRoot(document.querySelector('#root')).render(<QueryClientProvider client={queryClient}>
          <I18nextProvider i18n={locale}><TooltipProvider><Fixture /></TooltipProvider></I18nextProvider>
        </QueryClientProvider>);
      `,
    },
    bundle: true, write: false, format: "esm", platform: "browser", outdir: "fixture", jsx: "automatic",
    tsconfig: "apps/web/tsconfig.json", define: {
      "process.env.NODE_ENV": '"development"', __EDGEEVER_DESKTOP_BUILD__: "true",
      __EDGEEVER_RELEASE_SUMMARY__: JSON.stringify({ version: "fixture", changes: {} }),
    },
  });
  script = outputFiles.find(file => file.path.endsWith(".js"))!.text;
  const rawCss = outputFiles.find(file => file.path.endsWith(".css"))!.text;
  css = (await postcss([tailwindcss({ ...webTailwind, content: [
    "./apps/web/src/components/{NotebookPane,DesktopSyncIssuesDialog,dialogs/ConfirmDialogs,settings/SyncControlCard}.tsx",
    "./apps/web/src/components/ui/{button,dialog,card,switch,tooltip}.tsx",
  ] })]).process(rawCss, { from: undefined })).css;
});

const details = (page: Page) => page.getByRole("dialog", { name: "同步详情", exact: true });
const upload = (page: Page) => details(page).getByRole("button", { name: "重新上传当前笔记", exact: true });
const update = (page: Page, options: object) => page.evaluate(value => (window as any).fixture.update(value), options);

test.beforeEach(async ({ page }) => {
  page.on("pageerror", error => { throw error; });
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    switch (url.pathname) {
      case "/": return route.fulfill({ contentType: "text/html", body: '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/fixture.css"><div id="root"></div><script type="module" src="/fixture.js"></script>' });
      case "/fixture.js": return route.fulfill({ contentType: "text/javascript", body: script });
      case "/fixture.css": return route.fulfill({ contentType: "text/css", body: css });
      case "/api/v1/shared-with-me": return route.fulfill({ json: { groups: [], notebooks: [], memos: [] } });
      case "/api/v1/memo-link-shares": return route.fulfill({ json: { shares: [] } });
      case "/api/health": case "/api/release": return route.fulfill({ json: { version: "fixture" } });
      default: return route.abort();
    }
  });
  await page.goto(origin);
  const initialSyncStatus = page.getByRole("status").filter({ has: page.getByRole("button", { name: "已同步", exact: true }) });
  await expect(initialSyncStatus).toBeVisible();
  await initialSyncStatus.getByRole("button", { name: "已同步", exact: true }).click();
  await expect(details(page)).toContainText("同步维护");
  for (const name of ["同步控制", "同步维护"]) {
    const header = details(page).getByRole("button", { name, exact: true });
    if (await header.getAttribute("aria-expanded") === "false") await header.click();
  }
});

test("shows scoped web work and recovery drafts without native conflict actions", async ({ page }) => {
  expect(await page.evaluate(() => (window as any).fixture.rpc.filter(({ method }: { method: string }) => method === "memo.list").length)).toBe(2);
  await page.evaluate(() => (window as any).fixture.seedWebState({ queueCount: 2, draftCount: 1 }));
  expect(await page.evaluate(() => (window as any).fixture.readWebState())).toMatchObject({ summary: { total: 2 }, unqueuedDrafts: 1 });
  await details(page).getByRole("button", { name: "关闭", exact: true }).click();
  const status = page.getByRole("status").filter({ hasText: "本地有" });
  await expect(status).toContainText("本地有 3 项同步工作");
  await expect(status.getByRole("button", { name: "已同步", exact: true })).toHaveCount(0);

  await status.getByRole("button").first().click();
  await expect(details(page)).toContainText("本地还有 3 项同步工作");
  await expect(details(page)).toContainText("1 份本地恢复草稿尚未确认已保存到服务器");
  await expect(details(page)).toContainText("recovery copy");
  await expect(details(page).getByRole("list", { name: "本地恢复草稿", exact: true })).toContainText("recovery copy");
  await expect(details(page).getByRole("button", { name: "上传这些本地草稿", exact: true })).toBeVisible();
  await expect(details(page)).not.toContainText("当前没有需要处理的同步项");
  await details(page).getByRole("button", { name: "关闭", exact: true }).click();

  await page.evaluate(() => (window as any).fixture.seedWebState({ queueStatus: "conflict", queueCount: 1, draftCount: 0 }));
  const conflictStatus = page.getByRole("status").filter({ hasText: "同步冲突" });
  await expect(conflictStatus).toContainText("1 项同步冲突");
  await expect(conflictStatus.getByRole("button", { name: "采用云端版本", exact: true })).toHaveCount(0);
  await expect(conflictStatus.getByRole("button", { name: "上传本地版本", exact: true })).toHaveCount(0);
});

test("unknown local state is explicit and never enables native conflict actions", async ({ page }) => {
  await details(page).getByRole("button", { name: "关闭", exact: true }).click();
  await page.evaluate(() => {
    const fixture = (window as any).fixture;
    fixture.failMemoList = true;
    fixture.setSummary({ total: 1, pending: 0, syncing: 0, conflict: 1, error: 0 });
    window.dispatchEvent(new CustomEvent("edgeever:memo-id-remapped", { detail: new Map([["old", "new"]]) }));
  });
  const status = page.getByRole("status");
  await expect(status).toContainText("无法确认本地同步状态");
  await expect(status.getByRole("button", { name: "采用云端版本", exact: true })).toHaveCount(0);
  await expect(status.getByRole("button", { name: "上传本地版本", exact: true })).toHaveCount(0);
  await status.getByRole("button", { name: "无法确认本地同步状态；检查完成前不会显示已同步。" }).click();
  await expect(details(page)).toContainText("无法确认本地同步状态");
  await expect(details(page)).not.toContainText("当前没有需要处理的同步项");
  await expect(details(page).getByRole("button", { name: "采用云端版本", exact: true })).toHaveCount(0);
  await expect(details(page).getByRole("button", { name: "上传本地版本", exact: true })).toHaveCount(0);
});

test("only the current personal note can be uploaded, even without conflicts", async ({ page }) => {
  await expect(upload(page)).toBeEnabled();
  await expect(details(page)).toContainText("本地周报");
  for (const options of [
    { selectedMemoId: "memo_local_1", selectedMemo: { id: "memo_local_1", title: "尚未创建" } },
    { shouldRenderRightPane: false },
    { selectedMemoId: null }, { selectedMemoId: otherId }, { selectedMemo: null }, { rightView: "recent" },
    { memberNotesActive: true }, { memoSelectionModeActive: true }, { memoView: "trash" }, { isTrashRoute: true },
    { selectedMemo: { id: memoId, isDeleted: true } }, { selectedMemo: { id: memoId, snapshot: {} } },
    { memoAccess: { shared: true, canEdit: false } }, { memoAccess: { shared: true, canEdit: true } },
    { user: { accountType: "group" } },
  ]) {
    await update(page, options);
    await expect(upload(page)).toBeDisabled();
    await expect(details(page)).toContainText("请先打开一篇个人笔记");
    await expect(details(page)).not.toContainText("本地周报");
    await update(page, {});
    await expect(upload(page)).toBeEnabled();
  }
  await update(page, { selectedMemo: { id: memoId, title: "  " } });
  await expect(details(page)).toContainText("无标题笔记");
  await update(page, { isOnline: false });
  await expect(upload(page)).toBeDisabled();
  await update(page, { isSyncingQueuedChanges: true });
  await expect(upload(page)).toBeDisabled();
  await update(page, {});
  const push = details(page).getByRole("switch", { name: "向服务器上传" });
  await push.check();
  await expect(upload(page)).toBeDisabled();
  await push.uncheck();
  await details(page).getByRole("switch", { name: "从服务器拉取" }).check();
  await expect(upload(page)).toBeEnabled();
});

const gate = () => {
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  return { wait, release };
};

const state = (page: Page) => page.evaluate(() => {
  const { rpc, queued, invalidated } = (window as any).fixture;
  return { methods: rpc.map(({ method }: { method: string }) => method), queued, invalidated: invalidated() };
});

test("missing note is only recreated after confirmation and refreshes just that note", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 540 });
  const check = gate();
  const write = gate();
  const calls: string[] = [];
  const local = await page.evaluate(() => (window as any).fixture.memo);
  await page.route(`${origin}/api/v1/memos/**`, async route => {
    const req = route.request();
    calls.push(`${req.method()} ${req.url().slice(origin.length)}`);
    if (req.method() === "GET") {
      await check.wait;
      return route.fulfill({ status: 404, json: { error: { code: "memo_not_found", message: "Memo not found" } } });
    }
    expect(req.postDataJSON()).toMatchObject({ title: local.title, contentMarkdown: local.contentMarkdown });
    await write.wait;
    return route.fulfill({ json: { memo: local } });
  });
  await upload(page).dblclick();
  await expect.poll(() => calls).toEqual([checkMemo]);
  await expect(upload(page)).toBeDisabled();
  await expect(details(page).getByRole("switch", { name: "向服务器上传" })).toBeDisabled();
  await expect(details(page)).toContainText("正在检查服务器上的笔记");
  await expect(details(page).getByRole("button", { name: "从服务器拉取全部" })).toBeDisabled();
  await expect(details(page).getByRole("button", { name: "重新上传全部到服务器" })).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(details(page)).toBeVisible();
  check.release();
  const confirm = page.getByRole("dialog", { name: "在服务器上重建这篇笔记？" });
  await expect(confirm).toContainText("本地周报");
  await expect(confirm).toContainText("服务器上找不到这篇笔记");
  await confirm.getByRole("button", { name: "取消" }).click();
  await expect(upload(page)).toBeEnabled();
  expect(calls).toEqual([checkMemo]);
  expect((await state(page)).invalidated).toEqual([]);

  await upload(page).click();
  await confirm.getByRole("button", { name: "确认重建" }).dblclick();
  await expect.poll(() => calls.filter(call => call.startsWith("POST"))).toEqual([`POST ${memoPath}/reupload`]);
  await expect(upload(page)).toBeDisabled();
  await expect(details(page)).toContainText("正在上传这篇笔记");
  await expect(details(page).getByRole("button", { name: "关闭", exact: true })).toBeDisabled();
  const before = await state(page);
  write.release();
  await expect(details(page).getByRole("status").filter({ hasText: "已上传" })).toContainText("本地周报");
  await expect(details(page).getByRole("status").filter({ hasText: "已上传" })).toBeInViewport();
  await expect(upload(page)).toBeEnabled();
  const after = await state(page);
  expect(after.methods.slice(before.methods.length)).toContain("sync.status");
  expect(after.methods.slice(before.methods.length)).not.toContain("memo.list");
  expect(after.invalidated).toEqual([["memo", memoId, "notebook"]]);
  expect(after.queued).toBe(0);
  expect(calls.filter(call => !call.startsWith("GET"))).toEqual([`POST ${memoPath}/reupload`]);
});

test("rebuilding clears the resolved missing-note warning in the open dialog", async ({ page }) => {
  await details(page).getByRole("button", { name: "关闭", exact: true }).click();
  const memo = await page.evaluate(() => {
    const { items, memo } = (window as any).fixture;
    items.push({ id: 3, version: 6, kind: "memo.update", entityId: memo.id, status: "error",
      attemptCount: 1, lastErrorCode: "memo_not_found", lastError: "Memo not found", payload: { ...memo, memoId: memo.id } });
    return memo;
  });
  await page.getByRole("status").getByRole("button", { name: "已同步" }).click();
  await expect(details(page)).toContainText("Memo not found");
  await page.route(`${origin}/api/v1/memos/**`, route => route.request().method() === "GET"
    ? route.fulfill({ status: 404, json: { error: { code: "not_found", message: "Memo not found" } } })
    : route.fulfill({ status: 201, json: { memo } }));
  await upload(page).click();
  await page.getByRole("button", { name: "确认重建" }).click();
  await expect(details(page)).toContainText("已上传");
  await expect(details(page)).not.toContainText("Memo not found");
  await expect(details(page)).toContainText("当前没有需要处理的同步项");
  expect((await state(page)).queued).toBe(0);
});

test("existing server note shows its title and time before a conditional overwrite", async ({ page }) => {
  const local = await page.evaluate(() => (window as any).fixture.memo);
  const remote = { ...local, title: "线上计划", revision: 7, contentHash: "b".repeat(64), updatedAt: "2026-12-01T11:22:33.000Z" };
  const calls: string[] = [];
  const editSession = { id: "edit-session", memoId, baseRevision: remote.revision, baseContentHash: remote.contentHash };
  await page.route(`${origin}/api/v1/memos/**`, route => {
    const req = route.request();
    calls.push(`${req.method()} ${req.url().slice(origin.length)}`);
    if (req.method() === "GET") return route.fulfill({ json: { memo: remote } });
    if (req.method() === "POST") return route.fulfill({ json: { editSession } });
    expect(req.postDataJSON()).toMatchObject({
      title: local.title, expectedRevision: remote.revision, expectedContentHash: remote.contentHash, editSessionId: editSession.id,
    });
    return route.fulfill({ json: { memo: { ...local, revision: 8 } } });
  });
  await upload(page).click();
  const confirm = page.getByRole("dialog", { name: "覆盖服务器上的笔记？" });
  await expect(confirm).toContainText("本地周报");
  await expect(confirm).toContainText("线上计划");
  const updated = await page.evaluate(time => new Intl.DateTimeFormat("zh-CN", {
    dateStyle: "short", timeStyle: "medium",
  }).format(new Date(time)), remote.updatedAt);
  await expect(confirm).toContainText(updated);
  expect(calls).toEqual([checkMemo]);
  await confirm.getByRole("button", { name: "确认覆盖" }).click();
  await expect(details(page).getByRole("status").filter({ hasText: "已上传" })).toContainText(local.title);
  expect(calls).toEqual([checkMemo, checkMemo, `POST ${memoPath}/edit-sessions`, `PATCH ${memoPath}`]);
  expect((await state(page)).queued).toBe(0);
});

test("trashed or shared notes and unexpected errors never offer a write", async ({ page }) => {
  const local = await page.evaluate(() => (window as any).fixture.memo);
  const responses = [
    { json: { memo: { ...local, isDeleted: true, deletedAt: "2026-12-01T11:22:33.000Z" } } },
    { json: { memo: local, access: { shared: true, canEdit: false } } },
    { status: 404, json: { error: { code: "instance_not_found", message: "Unknown instance" } } },
  ];
  const methods: string[] = [];
  await page.route(`${origin}/api/v1/memos/**`, route => {
    methods.push(route.request().method());
    return route.fulfill(responses.shift()!);
  });
  for (const message of ["回收站", "无法单独上传", "Unknown instance"]) {
    await upload(page).click();
    await expect(details(page).getByRole("alert")).toContainText(message);
    await expect(upload(page)).toBeEnabled();
  }
  expect(methods).toEqual(["GET", "GET", "GET"]);
  expect((await state(page)).invalidated).toEqual([]);
});

test("staged resources, blocked work, offline and edits during confirmation prevent uploads", async ({ page }) => {
  const requests: string[] = [];
  await page.route(`${origin}/api/v1/memos/**`, route => {
    requests.push(route.request().method());
    return route.fulfill({ status: 404, json: { error: { code: "not_found", message: "Missing" } } });
  });
  const error = details(page).getByRole("alert");
  await page.context().setOffline(true);
  await upload(page).click();
  await expect(error).toContainText("离线");
  await page.context().setOffline(false);
  await page.evaluate(() => { (window as any).fixture.memo.contentMarkdown = "![img](edgeever-staged://pending)"; });
  await upload(page).click();
  await expect(error).toContainText("附件");
  await page.evaluate(() => {
    const { items, memo } = (window as any).fixture;
    memo.contentMarkdown = "local body";
    items.push({ id: 1, version: 1, kind: "memo.create", status: "pending", entityId: memo.id, payload: { memoId: memo.id } });
  });
  await upload(page).click();
  await expect(error).toContainText("待处理的更改");
  expect(requests).toEqual([]);
  await page.evaluate(() => { (window as any).fixture.items = []; });
  await upload(page).click();
  const confirm = page.getByRole("button", { name: "确认重建" });
  await expect(confirm).toBeVisible();
  await page.evaluate(() => { (window as any).fixture.memo.title = "新的标题"; });
  await confirm.click();
  await expect(error).toContainText("重新检查并确认上传");
  await expect(upload(page)).toBeEnabled();
  expect(requests).toEqual(["GET"]);
  expect((await state(page)).queued).toBe(0);
});

test("background sync temporarily disables confirmation without dismissing it", async ({ page }) => {
  const requests: string[] = [];
  await page.route(`${origin}/api/v1/memos/**`, route => {
    requests.push(route.request().method());
    return route.fulfill({ status: 404, json: { error: { code: "not_found", message: "Memo not found" } } });
  });
  await upload(page).click();
  const confirm = page.getByRole("button", { name: "确认重建" });
  await expect(confirm).toBeEnabled();
  await update(page, { isSyncingQueuedChanges: true });
  await expect(confirm).toBeDisabled();
  await expect(page.getByRole("dialog", { name: "在服务器上重建这篇笔记？", exact: true })).toContainText("同步中");
  await update(page, {});
  await expect(confirm).toBeEnabled();
  await page.getByRole("button", { name: "取消" }).click();
  expect(requests).toEqual(["GET"]);
});

test("changing note invalidates the confirmation, changing language preserves it", async ({ page }) => {
  const requests: string[] = [];
  await page.route(`${origin}/api/v1/memos/**`, route => {
    requests.push(route.request().method());
    return route.fulfill({ status: 404, json: { error: { code: "not_found", message: "Missing" } } });
  });
  await upload(page).click();
  await expect(page.getByRole("dialog", { name: "在服务器上重建这篇笔记？" })).toBeVisible();
  await page.evaluate(() => (window as any).fixture.locale("en-US"));
  await expect(page.getByRole("button", { name: "Recreate note" })).toBeVisible();
  await page.evaluate(() => (window as any).fixture.locale("ja"));
  await expect(page.getByRole("button", { name: "再作成する" })).toBeVisible();
  await update(page, { selectedMemo: { id: otherId, title: "別のノート" }, selectedMemoId: otherId });
  await expect(page.getByRole("button", { name: "現在のノートを再アップロード" })).toBeEnabled();
  await expect(page.getByRole("dialog")).toContainText("別のノート");
  await update(page, {});
  await expect(page.getByRole("dialog")).toContainText("本地周报");
  await expect(page.getByRole("button", { name: "再作成する" })).toHaveCount(0);
  expect(requests).toEqual(["GET"]);
});

test("long unbroken titles fit in the maintenance row and overwrite confirmation", async ({ page }) => {
  const title = "A".repeat(150);
  await page.setViewportSize({ width: 1024, height: 540 });
  const local = await page.evaluate(title => {
    const fixture = (window as any).fixture;
    fixture.memo.title = title;
    fixture.update({ selectedMemo: fixture.memo });
    return fixture.memo;
  }, title);
  await page.route(`${origin}/api/v1/memos/**`, route => route.fulfill({ json: { memo: { ...local, title: "B".repeat(150) } } }));
  await expect(details(page)).toContainText(title);
  expect(await details(page).evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await upload(page).click();
  const confirm = page.getByRole("dialog", { name: "覆盖服务器上的笔记？" });
  await expect(confirm).toContainText(title);
  expect(await confirm.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await confirm.getByRole("button", { name: "取消" }).click();
  await expect(upload(page)).toBeEnabled();
});

test("confirmed recovery drafts clear even when pull is paused", async ({ page }) => {
  const local = await page.evaluate(() => (window as any).fixture.memo);
  await page.evaluate(() => (window as any).fixture.seedDraftForMemo());
  await page.route(`${origin}/api/v1/memos/**`, route => route.request().method() === "GET"
    ? route.fulfill({ json: { memo: local } })
    : route.abort());
  await expect(details(page)).toContainText("1 份本地恢复草稿尚未确认已保存到服务器");
  await details(page).getByRole("switch", { name: "从服务器拉取" }).check();
  await details(page).getByRole("button", { name: "上传这些本地草稿", exact: true }).click();
  // A verification readback is not a pull, so pausing pull must not strand a
  // draft whose content the server already holds.
  await expect(details(page).getByRole("status").filter({ hasText: "草稿处理完成" })).toContainText("1 篇已确认保存到服务器");
  await expect(details(page).getByRole("list", { name: "本地恢复草稿", exact: true })).toHaveCount(0);
  expect(await page.evaluate(async () => (await (window as any).fixture.readWebState()).unqueuedDrafts)).toBe(0);
});

test("sync detail sections collapse and remember the choice", async ({ page }) => {
  await page.evaluate(() => (window as any).fixture.seedWebState({ queueCount: 0, draftCount: 1 }));
  const maintenance = details(page).getByRole("button", { name: "同步维护", exact: true });
  await expect(maintenance).toHaveAttribute("aria-expanded", "true");
  await maintenance.click();
  await expect(maintenance).toHaveAttribute("aria-expanded", "false");
  await expect(details(page)).not.toContainText("本地与云端不一致时使用");
  const drafts = details(page).getByRole("button", { name: /本地同步工作/ });
  await expect(drafts).toHaveAttribute("aria-expanded", "true");
  await drafts.click();
  await expect(details(page)).not.toContainText("1 份本地恢复草稿尚未确认已保存到服务器");
  await details(page).getByRole("button", { name: "关闭", exact: true }).click();
  await page.getByRole("status").filter({ hasText: "本地有" }).getByRole("button").first().click();
  await expect(details(page)).toBeVisible();
  await expect(details(page).getByRole("button", { name: "同步维护", exact: true })).toHaveAttribute("aria-expanded", "false");
  await expect(details(page).getByRole("button", { name: /本地同步工作/ })).toHaveAttribute("aria-expanded", "false");
  await expect(details(page)).not.toContainText("本地与云端不一致时使用");
});

test("sync details keeps the title row pinned while the body scrolls", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 420 });
  await page.evaluate(() => (window as any).fixture.seedWebState({ queueCount: 0, draftCount: 8 }));
  const header = details(page).getByRole("heading", { name: "同步详情" });
  await expect(header).toBeVisible();
  expect(await details(page).evaluate(el => el.scrollHeight > el.clientHeight + 40)).toBe(true);
  const before = (await header.boundingBox())!;
  await details(page).evaluate(el => { el.scrollTop = el.scrollHeight; });
  const after = (await header.boundingBox())!;
  expect(Math.abs(after.y - before.y)).toBeLessThan(2);
  await expect(header).toBeInViewport();
});

test("recovery draft rows open the note and close the dialog", async ({ page }) => {
  await page.evaluate(() => (window as any).fixture.seedDraftForMemo());
  const openButton = details(page).getByRole("button", { name: "打开笔记", exact: true });
  await expect(openButton).toBeVisible();
  await openButton.click();
  await expect(details(page)).toHaveCount(0);
  const opened = await page.evaluate(() => (window as any).fixture.openedMemo);
  expect(opened).toBe(await page.evaluate(() => (window as any).fixture.memo.id));
});

test("deleted blank recovery clears automatically and offline discard requires confirmation", async ({ page }) => {
  await update(page, { isOnline: false });
  await page.evaluate(() => (window as any).fixture.seedDeletedRecoveryDrafts());
  const drafts = details(page).getByRole("list", { name: "本地恢复草稿", exact: true });
  await expect(drafts.getByRole("listitem")).toHaveCount(1);
  await expect(drafts).toContainText("离线编辑的内容");
  await expect(drafts).toContainText("原笔记已删除");
  await expect(drafts.getByRole("button", { name: "打开笔记", exact: true })).toHaveCount(0);
  const discard = drafts.getByRole("button", { name: "放弃草稿", exact: true });
  const confirmation = page.getByRole("dialog", { name: "放弃这份本地恢复草稿？" });
  await discard.click();
  await expect(confirmation).toContainText("离线编辑的内容");
  await confirmation.getByRole("button", { name: "取消", exact: true }).click();
  await expect(drafts).toContainText("离线编辑的内容");
  await discard.click();
  await confirmation.getByRole("button", { name: "放弃草稿", exact: true }).click();
  await expect(drafts).toHaveCount(0);
  expect(await page.evaluate(async () => (await (window as any).fixture.readWebState()).unqueuedDrafts)).toBe(0);
});
