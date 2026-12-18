import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { build } from "esbuild";
import postcss from "postcss";
import tailwindcss from "tailwindcss";
import webTailwind from "../../../apps/web/tailwind.config";

let script: string;
let styles: string;

test.beforeAll(async () => {
  // Mount the actual sizing wrappers from EditorPane around a real TipTap document.
  // The surrounding workspace, persistence and API are not needed for layout.
  const pane = readFileSync("apps/web/src/components/EditorPane.tsx", "utf8");
  const start = pane.indexOf("className={cn(", pane.indexOf('data-handwriting-wrapper="true"'));
  const end = pane.indexOf("{useMobilePlainTextEditor ? (", start);
  if (start < 0 || end < 0) throw new Error("Missing editor content wrappers");
  const { outputFiles } = await build({
    stdin: { loader: "tsx", resolveDir: process.cwd(), contents: `
      import { useState } from 'react';
      import { createRoot } from 'react-dom/client';
      import { EditorContent, useEditor } from '@tiptap/react';
      import StarterKit from '@tiptap/starter-kit';
      import i18next from 'i18next';
      import { initReactI18next } from 'react-i18next';
      import { zhCN } from '@/i18n/resources/zh-CN';
      import { cn } from '@/lib/utils';
      import { EDITOR_CONTENT_MAX_WIDTH, EDITOR_CONTENT_MAX_WIDTH_COLLAPSED } from '@/lib/workspace-ui';
      import { EditorOutline } from '@/components/EditorOutline';
      import '@/styles/globals.css';
      i18next.use(initReactI18next).init({ lng: 'zh', resources: { zh: { translation: zhCN } } });
      const desktopFocusMode = false, useMarkdownSourceEditor = false, editorContentAlignment = 'center';
      const content = Array.from({ length: 40 }, (_, i) =>
        '<h2>Section ' + i + '</h2><p>Reading a long note at section ' + i + '.</p>').join('');
      function Fixture() {
        const editor = useEditor({ extensions: [StarterKit], content });
        const [scrollContainer, setScrollContainer] = useState(null);
        const [editorOutlineCollapsed, setCollapsed] = useState(false);
        return <main className="edgeever-workspace-grid edgeever-workspace-grid--editor grid h-screen" style={{'--memo-list-width':'360px'}}>
          <div /><div />
          <div className="flex min-h-0 min-w-0">
            <div className="relative flex min-h-0 min-w-0 flex-1">
              <div ref={setScrollContainer} className="edgeever-editor relative min-h-0 min-w-0 flex-1 overflow-y-auto lg:[scrollbar-gutter:stable_both-edges]">
                <div ${pane.slice(start, end)}
                    <EditorContent editor={editor} />
                  </div>
                </div>
              </div>
            </div>
            <EditorOutline docked editor={editor} scrollContainer={scrollContainer}
              collapsed={editorOutlineCollapsed} onCollapsedChange={setCollapsed} />
          </div>
        </main>;
      }
      createRoot(document.getElementById('root')).render(<Fixture />);
    ` },
    bundle: true, write: false, format: "iife", jsx: "automatic", outdir: "outline-fixture",
    define: { "process.env.NODE_ENV": '"production"' },
  });
  script = outputFiles.find(file => file.path.endsWith(".js"))!.text;
  const css = outputFiles.find(file => file.path.endsWith(".css"))!.text;
  styles = (await postcss([tailwindcss({ ...webTailwind, content: [
    "apps/web/src/components/Editor{Outline,Pane}.tsx", "tests/e2e/browser-fixtures/editor-outline-layout.spec.ts",
  ] })]).process(css, { from: undefined })).css;
});

type Frame = { dock: number; pane: number; width: number; left: number; scroll: number; top: number };
declare global { interface Window { outlineFrames: Promise<Frame[]> } }

async function toggle(page: Page, collapse: boolean) {
  await page.evaluate(() => {
    const dock = document.querySelector("aside")!;
    const pane = document.querySelector(".edgeever-editor")!;
    const editor = pane.querySelector(".ProseMirror")!;
    const column = editor.closest("[data-handwriting-wrapper]")!;
    const heading = editor.querySelectorAll("h2")[12];
    window.outlineFrames = new Promise(resolve => {
      const frames: Frame[] = [];
      const sample = () => {
        const rect = editor.getBoundingClientRect();
        const box = pane.getBoundingClientRect();
        frames.push({ dock: dock.getBoundingClientRect().width, pane: box.width, width: rect.width,
          left: rect.left - box.left, scroll: pane.scrollTop, top: heading.getBoundingClientRect().top - box.top });
        if (frames.length >= 4 && !dock.getAnimations().length && !column.getAnimations().length) resolve(frames);
        else requestAnimationFrame(sample);
      };
      document.addEventListener("click", sample, { capture: true, once: true });
    });
  });
  await page.getByRole("button", { name: collapse ? "隐藏文档大纲" : "显示文档大纲" }).click();
  const frames = await page.evaluate(() => window.outlineFrames);
  await test.info().attach(collapse ? "collapse" : "reopen", { contentType: "application/json", body: JSON.stringify(frames) });
  return frames;
}

test("reduced motion settles both the dock and the article immediately", async ({ page }) => {
  await page.setViewportSize({ width: 2160, height: 800 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setContent('<!doctype html><div id="root"></div>');
  await page.addStyleTag({ content: styles });
  await page.addScriptTag({ content: script });
  await expect(page.getByRole("navigation")).toBeVisible();
  for (const collapse of [true, false]) {
    const frames = await toggle(page, collapse);
    expect(frames.at(-1)!.dock).toBe(collapse ? 0 : 300);
    expect(new Set(frames.map(frame => frame.width)).size, JSON.stringify(frames.map(frame => frame.width))).toBe(2);
  }
});

for (const width of [1440, 2160]) {
  test(`docked outline and article move together in a scrolled note at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.setContent('<!doctype html><div id="root"></div>');
    await page.addStyleTag({ content: styles });
    await page.addScriptTag({ content: script });
    await expect(page.getByRole("navigation")).toBeVisible();
    await page.locator(".ProseMirror h2").nth(12).evaluate(node => node.scrollIntoView({ block: "start" }));
    const closing = await toggle(page, true);
    await expect(page.getByRole("navigation")).toBeHidden();
    const opening = await toggle(page, false);
    await expect(page.getByRole("navigation")).toBeVisible();
    expect(closing[0].scroll).toBeGreaterThan(0);
    expect(closing[0].dock).toBe(300);
    expect(closing.at(-1)!.dock).toBe(0);
    expect(opening.at(-1)).toEqual(closing[0]);
    for (const frames of [closing, opening.toReversed()]) {
      const widths = frames.map(frame => frame.dock);
      // The outline collapse must not animate layout geometry. Intermediate
      // widths reflow the article repeatedly and make the whole editor shake.
      expect(new Set(widths.filter(w => w > 0 && w < 300)).size, JSON.stringify(widths)).toBe(0);
      for (const [i, frame] of frames.entries()) {
        expect(frame.dock + frame.pane).toBeCloseTo(closing[0].dock + closing[0].pane, 0);
        expect(frame.scroll).toBe(closing[0].scroll);
        expect(frame.top).toBeCloseTo(closing[0].top, 0);
        if (i === 0) continue;
        expect(frame.dock).toBeLessThanOrEqual(frames[i - 1].dock);
        expect(frame.width).toBeGreaterThanOrEqual(frames[i - 1].width);
        expect(frame.left).toBeGreaterThanOrEqual(frames[i - 1].left - 0.1);
      }
    }
  });
}
