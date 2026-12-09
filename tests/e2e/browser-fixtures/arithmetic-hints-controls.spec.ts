import { createServer, type Server } from "node:http";
import { build } from "esbuild";
import postcss from "postcss";
import tailwindcss from "tailwindcss";
import webTailwind from "../../../apps/web/tailwind.config";
import { expect, test, type Page } from "@playwright/test";

// Real menu, React preference hook, controller, Tiptap extension and CSS.
// This fixture has no API, credentials, or writes to a user database.
let server: Server;
let url: string;

test.beforeAll(async () => {
  const { outputFiles } = await build({
    stdin: {
      contents: `
        import React, { useEffect, useState } from 'react';
        import { createRoot } from 'react-dom/client';
        import { EditorContent, useEditor } from '@tiptap/react';
        import { EditorState } from '@tiptap/pm/state';
        import StarterKit from '@tiptap/starter-kit';
        import i18next from 'i18next';
        import { I18nextProvider } from 'react-i18next';
        import { zhCN } from './apps/web/src/i18n/resources/zh-CN';
        import { ArithmeticHints } from './apps/web/src/components/editor/ArithmeticHints';
        import { ArithmeticHintsMenuItem } from './apps/web/src/components/editor/ArithmeticHintsMenuItem';
        import { useEditorArithmeticHints } from './apps/web/src/components/editor/useEditorArithmeticHints';
        import { setActiveSyncScope } from './apps/web/src/lib/sync-preferences';
        import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent } from './apps/web/src/components/ui/dropdown-menu';
        import './apps/web/src/styles/globals.css';
        const locale = i18next.createInstance();
        locale.init({ lng: 'zh-CN', resources: { 'zh-CN': { translation: zhCN } }, interpolation: { escapeValue: false } });
        setActiveSyncScope('fixture-instance|account-a');
        const docs = {
          a: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '合计：1 + 2 =' }] }] },
          b: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '• 4 × 5 =' }] }] },
        };
        let updates = 0;
        function Fixture() {
          const [memoId, setMemoId] = useState('a');
          const [scope, setScope] = useState('fixture-instance|account-a');
          const [hydratedMemoId, setHydratedMemoId] = useState(null);
          const [version, setVersion] = useState(0);
          const [rich, setRich] = useState(true);
          const editor = useEditor({
            extensions: [StarterKit, ArithmeticHints], content: docs.a,
            onUpdate: () => { updates++; },
          }, []);
          const [enabled, setEnabled] = useEditorArithmeticHints({
            editor, memoId, hydratedMemoId, documentVersion: version, richTextVisible: rich,
          });
          const reset = () => {
            if (!editor) return;
            editor.view.updateState(EditorState.create({ schema: editor.schema,
              doc: editor.schema.nodeFromJSON(docs[memoId]), plugins: editor.state.plugins }));
            setHydratedMemoId(memoId);
            setVersion(value => value + 1);
          };
          useEffect(reset, [editor, memoId]);
          const switchMemo = id => { setHydratedMemoId(null); setMemoId(id); };
          const switchScope = () => {
            const next = scope.endsWith('account-a') ? 'fixture-instance|account-b' : 'fixture-instance|account-a';
            setActiveSyncScope(next); setScope(next);
          };
          useEffect(() => {
            window.arithmeticControls = { editor, snapshot: () => ({ doc: editor.getJSON(), updates }),
              ready: Boolean(editor && hydratedMemoId === memoId), memoId, scope, enabled };
          });
          return <div className="p-4">
            <div className="flex flex-wrap gap-3 mb-4">
              <button onClick={() => switchMemo('a')}>笔记 A</button>
              <button onClick={() => switchMemo('b')}>笔记 B</button>
              <button onClick={switchScope}>切换账号</button>
              <button onClick={() => setRich(value => !value)}>切换源码</button>
              <button onClick={() => { editor.setEditable(!editor.isEditable); }}>切换只读</button>
              <button onClick={reset}>重置文档</button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild><button>更多</button></DropdownMenuTrigger>
                <DropdownMenuContent className="w-44 rounded-md" align="end">
                  <ArithmeticHintsMenuItem checked={enabled} onCheckedChange={setEnabled} />
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
            <div className="edgeever-editor min-w-0"><EditorContent editor={editor} /></div>
          </div>;
        }
        createRoot(document.querySelector('#root')).render(<I18nextProvider i18n={locale}><Fixture /></I18nextProvider>);
      `,
      resolveDir: process.cwd(), loader: "tsx",
    },
    bundle: true, write: false, format: "iife", platform: "browser", outdir: "arithmetic-controls",
    jsx: "automatic", define: { "process.env.NODE_ENV": '"development"' },
  });
  const script = outputFiles.find(file => file.path.endsWith(".js"))!.text;
  const rawCss = outputFiles.find(file => file.path.endsWith(".css"))!.text;
  const css = (await postcss([tailwindcss({
    ...webTailwind, content: ["./apps/web/src/components/editor/ArithmeticHintsMenuItem.tsx", "./apps/web/src/components/ui/dropdown-menu.tsx", { raw: "p-4 flex flex-wrap gap-3 mb-4 w-44 rounded-md min-w-0" }],
  })]).process(rawCss, { from: undefined })).css;
  server = createServer((request, response) => {
    if (request.url === "/fixture.js") { response.setHeader("Content-Type", "text/javascript"); response.end(script); }
    else if (request.url === "/fixture.css") { response.setHeader("Content-Type", "text/css"); response.end(css); }
    else { response.setHeader("Content-Type", "text/html"); response.end('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><link rel="stylesheet" href="/fixture.css"><div id="root"></div><script src="/fixture.js"></script></html>'); }
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Control fixture did not bind");
  url = `http://127.0.0.1:${address.port}`;
});

test.afterAll(async () => {
  if (server) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
});
const ready = async (page: Page) => {
  await page.goto(url);
  await expect.poll(() => page.evaluate(() => (window as any).arithmeticControls?.ready)).toBe(true);
};
const snapshot = (page: Page) => page.evaluate(() => (window as any).arithmeticControls.snapshot());
const toggle = async (page: Page) => {
  await page.getByRole("button", { name: "更多", exact: true }).click();
  await page.getByRole("menuitemcheckbox", { name: "计算结果提示", exact: true }).click();
};

test("real menu remembers only this note and leaves the document and save callbacks unchanged", async ({ page }) => {
  await ready(page);
  await expect(page.locator(".ee-arithmetic-hint")).toHaveCount(0);
  const before = await snapshot(page);
  await toggle(page);
  await expect(page.locator(".ee-arithmetic-hint")).toHaveText("3");
  expect(await snapshot(page)).toEqual(before);
  await page.getByRole("button", { name: "笔记 B", exact: true }).click();
  await expect(page.locator(".ProseMirror")).toContainText("• 4 × 5 =");
  await expect(page.locator(".ee-arithmetic-hint")).toHaveCount(0);
  await toggle(page);
  await expect(page.locator(".ee-arithmetic-hint")).toHaveText("20");
  await page.getByRole("button", { name: "笔记 A", exact: true }).click();
  await expect(page.locator(".ee-arithmetic-hint")).toHaveText("3");
  await page.reload();
  await expect(page.locator(".ee-arithmetic-hint")).toHaveText("3");
  await toggle(page);
  await expect(page.locator(".ee-arithmetic-hint")).toHaveCount(0);
  await page.getByRole("button", { name: "笔记 B", exact: true }).click();
  await expect(page.locator(".ee-arithmetic-hint")).toHaveText("20");
  await page.getByRole("button", { name: "笔记 A", exact: true }).click();
  await expect(page.locator(".ee-arithmetic-hint")).toHaveCount(0);
  await page.reload();
  await expect(page.locator(".ProseMirror")).toContainText("合计：1 + 2 =");
  await expect(page.locator(".ee-arithmetic-hint")).toHaveCount(0);
});

test("isolates accounts, suspends hidden source mode and restores hints after EditorState hydration", async ({ page }) => {
  await ready(page);
  await toggle(page);
  await expect(page.locator(".ee-arithmetic-hint")).toHaveText("3");
  await page.getByRole("button", { name: "切换账号", exact: true }).click();
  await expect(page.locator(".ee-arithmetic-hint")).toHaveCount(0);
  await page.getByRole("button", { name: "切换账号", exact: true }).click();
  await expect(page.locator(".ee-arithmetic-hint")).toHaveText("3");
  await page.getByRole("button", { name: "切换源码", exact: true }).click();
  await expect(page.locator(".ee-arithmetic-hint")).toHaveCount(0);
  await page.getByRole("button", { name: "切换源码", exact: true }).click();
  await expect(page.locator(".ee-arithmetic-hint")).toHaveText("3");
  const before = await snapshot(page);
  await page.getByRole("button", { name: "重置文档", exact: true }).click();
  await expect(page.locator(".ee-arithmetic-hint")).toHaveText("3");
  expect(await snapshot(page)).toEqual(before);
  await page.getByRole("button", { name: "切换只读", exact: true }).click();
  await expect(page.locator(".ProseMirror")).toHaveAttribute("contenteditable", "false");
  await expect(page.locator(".ee-arithmetic-hint")).toHaveText("3");
  // Tiptap setEditable emits its own update; isolate the hint-toggle boundary.
  const readonlyBefore = await snapshot(page);
  expect(readonlyBefore.doc).toEqual(before.doc);
  await toggle(page);
  await expect(page.locator(".ee-arithmetic-hint")).toHaveCount(0);
  await toggle(page);
  await expect(page.locator(".ee-arithmetic-hint")).toHaveText("3");
  expect(await snapshot(page)).toEqual(readonlyBefore);
});

for (const width of [1200, 390]) for (const dark of [false, true]) {
  test(`menu is keyboard-accessible and fits ${width}px ${dark ? "dark" : "light"}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await ready(page);
    await page.evaluate(dark => document.documentElement.classList.toggle("dark", dark), dark);
    const more = page.getByRole("button", { name: "更多", exact: true });
    await more.focus();
    await more.press("Enter");
    const item = page.getByRole("menuitemcheckbox", { name: "计算结果提示", exact: true });
    await expect(item).toBeVisible();
    await expect(item).toHaveAttribute("aria-checked", "false");
    await expect(item).toHaveAccessibleDescription(/仅本机当前笔记生效.*富文本/);
    await expect(item).toHaveAccessibleDescription(/前缀.*每行仅一个 =/);
    const menu = page.getByRole("menu");
    const rect = (await menu.boundingBox())!;
    expect(rect.x).toBeGreaterThanOrEqual(0);
    expect(rect.x + rect.width).toBeLessThanOrEqual(width);
    expect(await menu.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    await page.screenshot({ path: test.info().outputPath(`menu-${width}-${dark ? "dark" : "light"}.png`) });
    await item.focus();
    await item.press("Enter");
    await expect(item).toBeHidden();
    const hint = page.locator(".ee-arithmetic-hint");
    await expect(hint).toHaveText("3");
    const hintStyle = await hint.evaluate(element => {
      const style = getComputedStyle(element);
      return { background: style.backgroundColor, color: style.color };
    });
    // The production theme exposes --primary as HSL channels, not a CSS color.
    expect(hintStyle.background).not.toBe("rgba(0, 0, 0, 0)");
    expect(hintStyle.color).not.toBe(await page.locator(".ProseMirror").evaluate(element => getComputedStyle(element).color));
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await expect(hint).not.toHaveAttribute("title");
    await page.screenshot({ path: test.info().outputPath(`hint-${width}-${dark ? "dark" : "light"}.png`) });
    expect(errors).toEqual([]);
  });
}
