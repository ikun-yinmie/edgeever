import assert from "node:assert/strict";
import { build } from "esbuild";
import { chromium } from "@playwright/test";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const output = process.env.EDGE_EVER_TASK_TEST_OUTPUT ?? path.join(process.env.TMPDIR, "edgeever-task-media");
await mkdir(output, { recursive: true });
const bundled = await build({
  stdin: {
    resolveDir: root,
    contents: `
      import { Editor } from '@tiptap/core';
      import { createEdgeEverDocumentExtensions } from '@edgeever/shared';
      import { CollapsibleTaskItem } from './apps/web/src/components/editor/CollapsibleTaskItem';
      import { handleConsecutiveListEnter, splitTaskItemWithoutInheritedMarks, wrapIndentedParagraphInList, sinkListItemPreservingAttrs } from './apps/web/src/lib/editor-shortcuts';
      window.resetTaskEditor = content => {
        window.taskTestEditor?.destroy();
        document.getElementById('host').replaceChildren();
        window.taskTestEditor = new Editor({
          element: document.getElementById('host'), content,
          extensions: createEdgeEverDocumentExtensions({ mathematics: [], taskItem: CollapsibleTaskItem.configure({ nested: true }) }),
          editorProps: { handleKeyDown(view, event) {
            if (event.key === 'Enter' && !event.shiftKey) return handleConsecutiveListEnter(view.state, view.dispatch) || splitTaskItemWithoutInheritedMarks(view.state, view.dispatch);
            if (event.key === 'Tab' && !event.shiftKey) return wrapIndentedParagraphInList(view.state, view.dispatch) || sinkListItemPreservingAttrs(view.state, view.dispatch);
            return false;
          } },
        });
        return window.taskTestEditor.getJSON();
      };
      window.taskFixtureReady = true;
    `,
  },
  absWorkingDir: root, bundle: true, write: false, format: "iife", platform: "browser",
});
const css = await readFile(path.join(root, "apps/web/src/styles/globals.css"), "utf8");
const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
  const pathname = new URL(request.url).pathname;
  if (pathname === "/bundle.js") return new Response(bundled.outputFiles[0].contents, { headers: { "Content-Type": "text/javascript" } });
  if (pathname === "/style.css") return new Response(css, { headers: { "Content-Type": "text/css" } });
  return new Response('<!doctype html><html><head><link rel="stylesheet" href="/style.css"><style>body{font-family:system-ui;margin:16px} .ProseMirror{outline:0} img{width:80px;height:40px}</style></head><body><div id="host"></div><script src="/bundle.js"></script></body></html>', { headers: { "Content-Type": "text/html" } });
} });
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
const errors = [];
page.on("pageerror", error => errors.push(error.message));
const paragraph = (text = "") => ({ type: "paragraph", ...(text ? { content: [{ type: "text", text }] } : {}) });
const task = (text, children = [], attrs = {}) => ({ type: "taskItem", attrs, content: [paragraph(text), ...children] });
const list = content => ({ type: "taskList", attrs: { numbered: true }, content });
let count = 0;
try {
  await page.goto(`http://127.0.0.1:${server.port}`);
  await page.waitForFunction(() => window.taskFixtureReady);
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 850 });
    for (const kind of ["image", "file", "pdf"]) {
      for (const nested of [false, true]) {
        for (const existing of [false, true]) {
          const label = `${width}/${kind}/nested=${nested}/existing=${existing}`;
          const media = kind === "image"
            ? { type: "image", attrs: { src: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='80' height='40'%3E%3Crect width='80' height='40' fill='green'/%3E%3C/svg%3E" } }
            : { type: "paragraph", content: [{ type: kind === "file" ? "edgeeverFileAttachment" : "edgeeverPdfAttachment", attrs: { url: "/evidence", filename: `Evidence.${kind === "file" ? "zip" : "pdf"}` } }] };
          const parent = task("Parent", [media, ...(existing ? [list([task("Existing child", [list([task("Grandchild")])])])] : [])], { checked: true, statusSource: "manual" });
          const content = list([task("Previous"), parent]);
          const original = await page.evaluate(doc => window.resetTaskEditor(doc), { type: "doc", content: [nested ? list([task("Outer", [content])]) : content, paragraph("Outside")] });
          const getList = doc => nested ? doc.content[0].content[0].content[1] : doc.content[0];
          const originalParent = getList(original).content[1];
          assert.equal(await page.locator('.edgeever-task-add-child').count(), 0, label);
          await page.evaluate(({ kind }) => {
            const editor = window.taskTestEditor;
            editor.state.doc.descendants((node, pos) => {
              if (kind === 'image' && node.type.name === 'image') editor.commands.setNodeSelection(pos);
              if (kind !== 'image' && node.type.name === 'paragraph' && node.firstChild?.type.name === (kind === 'file' ? 'edgeeverFileAttachment' : 'edgeeverPdfAttachment')) editor.commands.setTextSelection(pos + 1 + node.content.size);
            });
            editor.view.focus();
          }, { kind });
          await page.keyboard.press("Enter");
          const beforeTab = await page.evaluate(() => window.taskTestEditor.getJSON());
          await page.keyboard.press("Tab");
          const afterTab = await page.evaluate(() => window.taskTestEditor.getJSON());
          const updated = getList(afterTab).content[1];
          assert.equal(getList(afterTab).content.length, 2, label);
          assert.deepEqual(updated.attrs, originalParent.attrs, label);
          assert.deepEqual(updated.content[0], originalParent.content[0], label);
          assert.deepEqual(updated.content[1], originalParent.content[1], label);
          assert.equal(updated.content[2].type, "taskList", label);
          assert.equal(updated.content[2].content[0].content[0].type, "paragraph", label);
          if (existing) {
            const children = updated.content.slice(2).filter(node => node.type === "taskList").flatMap(node => node.content);
            assert.equal(children.length, 2, label);
            assert.deepEqual(children[1], originalParent.content[2].content[0], label);
          }
          const caret = await page.evaluate(() => {
            const { $from } = window.taskTestEditor.state.selection;
            return { type: $from.node(-1).type.name, empty: $from.parent.content.size === 0, depth: $from.depth };
          });
          assert.equal(caret.type, "taskItem", label);
          assert.equal(caret.empty, true, label);
          await page.evaluate(() => window.taskTestEditor.commands.undo());
          // Enter and Tab may form one history group, but undo must never lose media.
          assert.deepEqual(getList(await page.evaluate(() => window.taskTestEditor.getJSON())).content[1].content[1], originalParent.content[1], label);
          await page.evaluate(doc => window.resetTaskEditor(doc), afterTab);
          assert.deepEqual(await page.evaluate(() => window.taskTestEditor.getJSON()), afterTab, label);
          assert.equal(await page.locator('.edgeever-task-add-child').count(), 0, label);
          if (kind === "image" && !nested && existing) await page.screenshot({ path: path.join(output, `task-media-${width}.png`) });
          count++;
          console.log(`PASS ${label}`);
        }
      }
    }
  }
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ passed: count, failed: 0, browserErrors: errors, output }));
} finally {
  await browser.close();
  server.stop(true);
}
