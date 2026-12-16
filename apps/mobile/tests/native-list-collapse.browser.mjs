// node apps/mobile/tests/native-list-collapse.browser.mjs
// Run the WebView code with real taps, without booting Expo or accessing a user's notes.
import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readdir, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium, expect } from "@playwright/test";
import { build } from "esbuild";

const mobile = fileURLToPath(new URL("../", import.meta.url));
const paragraph = text => ({ type: "paragraph", content: [{ type: "text", text }] });
const task = (text, ...children) => ({ type: "taskItem", content: [paragraph(text), ...children] });
const taskList = (...content) => ({ type: "taskList", content });
const doc = {
  type: "doc",
  content: [
    taskList(
      task("Parent", paragraph("Description"), taskList(task("Nested", paragraph("Details")))),
      task("Sibling"),
    ),
    { type: "orderedList", attrs: { start: 10 }, content: [
      { type: "listItem", content: [paragraph("Ordered"), { type: "bulletList", content: [
        { type: "listItem", content: [paragraph("Bullet"), paragraph("Inner paragraph")] },
        { type: "listItem", content: [paragraph("Leaf")] },
      ] }] },
    ] },
    paragraph("Outside"),
  ],
};

async function mountAndroid(page) {
  const result = await build({
    absWorkingDir: mobile, bundle: true, write: false, jsx: "automatic", outdir: "fixture",
    define: { "process.env.NODE_ENV": '"production"' },
    loader: { ".woff": "dataurl", ".woff2": "dataurl", ".ttf": "dataurl" },
    plugins: [{
      name: "expo-bridge",
      setup(builder) {
        builder.onResolve({ filter: /^expo(-clipboard|\/dom)$/ }, ({ path }) => ({ path, namespace: "bridge" }));
        builder.onLoad({ filter: /.*/, namespace: "bridge" }, () => ({
          contents: 'export { useImperativeHandle as useDOMImperativeHandle } from "react"; export const setStringAsync = async () => {};',
          resolveDir: mobile,
        }));
      },
    }],
    stdin: { resolveDir: mobile, loader: "tsx", contents: `
      import { createRoot } from "react-dom/client";
      import LocalTiptapEditor from "./src/components/LocalTiptapEditor";
      const root = createRoot(document.getElementById("root"));
      window.bridge = { current: null };
      window.renderEditor = (mode, locale = "zh-CN") => root.render(<LocalTiptapEditor
        ref={window.bridge} content={window.fixtureDoc} baseUrl="https://example.invalid"
        theme="light" locale={locale} mode={mode} onLoadResource={async () => null}
        onChange={async content => window.changes.push(content)}
        onReady={async () => { window.ready = true; }} />);
      window.renderEditor("editor");
    ` },
  });
  await page.setContent('<meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>');
  for (const file of result.outputFiles) {
    if (file.path.endsWith(".css")) await page.addStyleTag({ content: file.text });
    if (file.path.endsWith(".js")) await page.addScriptTag({ content: file.text });
  }
  await page.waitForFunction(() => window.ready);
}

async function mountIOS(page) {
  const ios = fileURLToPath(new URL("../../ios/EditorSource/", import.meta.url));
  const scratch = await mkdtemp(join(tmpdir(), "edgeever-ios-list-"));
  const workspace = join(scratch, "apps/ios/EditorSource");
  const dependencies = join(workspace, "node_modules");
  try {
    // Use the checked-out workspace package even when Bun's file: dependency
    // still points to an older copy. Keep Vite output outside tracked bundles.
    await mkdir(join(dependencies, "@edgeever"), { recursive: true });
    for (const path of ["src", "index.html", "vite.config.ts", "package.json"]) {
      await cp(join(ios, path), join(workspace, path), { recursive: true });
    }
    await symlink(mobile, join(scratch, "apps/mobile"), "dir");
    await symlink(join(mobile, "../../packages/shared"), join(dependencies, "@edgeever/shared"), "dir");
    for (const name of await readdir(join(ios, "node_modules"))) {
      if (!name.startsWith(".") && name !== "@edgeever") {
        await symlink(join(ios, "node_modules", name), join(dependencies, name), "dir");
      }
    }
    execFileSync(process.execPath, ["node_modules/vite/bin/vite.js", "build", "--logLevel", "error"], { cwd: workspace });
    await page.addInitScript(content => {
      window.fixtureDoc = content;
      window.changes = [];
      window.webkit = { messageHandlers: { edgeever: { postMessage(message) {
        if (message.type === "change") window.changes.push(JSON.parse(message.contentJson));
        if (message.type === "error") throw new Error(message.message);
      } } } };
    }, doc);
    await page.goto(pathToFileURL(join(workspace, "../EditorBundle/index.html")).href);
    await page.waitForFunction(() => Boolean(window.EdgeEverEditor));
    await page.evaluate(() => {
      const api = window.EdgeEverEditor;
      window.bridge = { current: api };
      window.renderEditor = (mode, locale = "zh-CN") => api.configure({ mode, locale });
      window.renderEditor("editor");
      api.setDocumentFromJSON(JSON.stringify(window.fixtureDoc));
    });
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

const snapshot = page => page.evaluate(() => document.querySelector(".ProseMirror").editor.getJSON());
async function checkTaskCollapse(page) {
  const prose = page.locator(".ProseMirror");
  const parent = prose.locator('li[data-checked]').first();
  const toggle = parent.locator('button[aria-expanded]').first();
  const checkbox = parent.locator('input[type="checkbox"]').first();
  await expect(prose.getByText("Details", { exact: true })).toBeVisible();
  const original = await snapshot(page);
  await expect(toggle).toBeVisible();
  await expect(toggle).toBeInViewport({ ratio: 1 });
  await toggle.evaluate(button => {
    button.addEventListener("click", event => { window.trustedTap = event.isTrusted; }, { once: true });
  });
  const control = await toggle.boundingBox();
  const check = await checkbox.boundingBox();
  expect(control.width).toBeGreaterThanOrEqual(32);
  expect(control.height).toBeGreaterThanOrEqual(32);
  expect(control.x + control.width <= check.x || control.x >= check.x + check.width).toBe(true);
  await toggle.tap();
  expect(await page.evaluate(() => window.trustedTap)).toBe(true);
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(checkbox).not.toBeChecked();
  await expect(prose.getByText("Description", { exact: true })).toBeHidden();
  await expect(prose.getByText("Details", { exact: true })).toBeHidden();
  await expect(prose.getByText("Sibling", { exact: true })).toBeVisible();
  const folded = structuredClone(original);
  const item = folded.content[0].content[0];
  item.attrs = { ...item.attrs, collapsed: true };
  expect(await snapshot(page)).toEqual(folded);
  await toggle.tap();
  await expect(prose.getByText("Details", { exact: true })).toBeVisible();
  expect(await snapshot(page)).toEqual(original);
}

async function checkNestedTasks(page) {
  const prose = page.locator(".ProseMirror");
  const toggles = prose.locator('li[data-checked] > div > p button[aria-expanded]');
  const parent = toggles.first();
  const child = toggles.nth(1);
  const details = prose.getByText("Details", { exact: true });
  const original = await snapshot(page);
  const caret = () => prose.evaluate(el => el.editor.state.selection.$from.parent.textContent);
  await details.tap();
  await expect.poll(caret).toBe("Details");
  await child.tap();
  await expect(details).toBeHidden();
  await expect.poll(caret).toBe("Nested");
  await parent.tap();
  await expect(child).toBeHidden();
  await expect.poll(caret).toBe("Parent");
  await parent.tap();
  await expect(child).toHaveAttribute("aria-expanded", "false");
  await expect(details).toBeHidden();
  await child.tap();
  await expect(details).toBeVisible();
  expect(await snapshot(page)).toEqual(original);
}

async function checkNestedLists(page) {
  const prose = page.locator(".ProseMirror");
  const ordered = prose.locator('ol > li > p button[aria-expanded]');
  const bullet = prose.locator('ol ul > li > p button[aria-expanded]');
  const inner = prose.getByText("Inner paragraph", { exact: true });
  const leaf = prose.getByText("Leaf", { exact: true });
  const original = await snapshot(page);
  for (const toggle of [ordered, bullet]) {
    await expect(toggle).toHaveCount(1);
    await expect(toggle).toBeInViewport({ ratio: 1 });
    const box = await toggle.boundingBox();
    expect(box.width).toBeGreaterThanOrEqual(32);
    expect(box.height).toBeGreaterThanOrEqual(32);
  }
  await bullet.tap();
  await expect(inner).toBeHidden();
  await expect(leaf).toBeVisible();
  await ordered.tap();
  await expect(leaf).toBeHidden();
  await expect(ordered).toHaveAttribute("aria-expanded", "false");
  await ordered.tap();
  await expect(leaf).toBeVisible();
  await expect(inner).toBeHidden();
  await bullet.tap();
  await expect(inner).toBeVisible();
  expect(await snapshot(page)).toEqual(original);
}

async function switchMode(page, mode, locale = "zh-CN") {
  await page.evaluate(({ mode, locale }) => window.renderEditor(mode, locale), { mode, locale });
  await expect(page.locator(".ProseMirror")).toHaveAttribute("contenteditable", String(mode === "editor"));
}

async function checkViewer(page) {
  const prose = page.locator(".ProseMirror");
  const taskToggle = prose.locator('li[data-checked] > div > p button[aria-expanded]').first();
  const details = prose.getByText("Details", { exact: true });
  await taskToggle.tap();
  const saved = await snapshot(page);
  // Feed the acknowledged draft back as the memo prop, just as the detail screen does.
  const acknowledged = await page.evaluate(() => {
    window.bridge.current.flush();
    window.fixtureDoc = window.changes.at(-1);
    return window.fixtureDoc;
  });
  expect(acknowledged).toEqual(saved);
  await switchMode(page, "viewer");
  await page.evaluate(() => { window.changes = []; });
  await expect(taskToggle).toHaveAttribute("aria-expanded", "false");
  await taskToggle.tap();
  await expect(details).toBeVisible();
  await checkNestedLists(page);
  await expect(prose.locator("button[aria-expanded]")).toHaveCount(4);
  await expect(prose.locator("input").first()).not.toBeChecked();
  expect(await snapshot(page)).toEqual(saved);
  expect(await page.evaluate(() => window.changes)).toEqual([]);
  await switchMode(page, "editor");
  await expect(details).toBeHidden();
  await taskToggle.tap();
  await expect(details).toBeVisible();
}

async function checkFoldedEnter(page) {
  const prose = page.locator(".ProseMirror");
  const toggle = prose.locator('li[data-checked] > div > p button[aria-expanded]').first();
  await prose.getByText("Parent", { exact: true }).tap();
  await page.keyboard.press("End");
  await toggle.tap();
  await expect(prose).toBeFocused();
  const folded = await snapshot(page);
  const [parent, sibling] = folded.content[0].content;
  await page.keyboard.press("Enter");
  const items = (await snapshot(page)).content[0].content;
  expect(items).toHaveLength(3);
  expect(items[0]).toEqual(parent);
  expect(items[1].content).toHaveLength(1);
  expect(items[1].attrs.collapsed).toBe(false);
  expect(items[2]).toEqual(sibling);
  await page.keyboard.press("Control+z");
  expect(await snapshot(page)).toEqual(folded);
  await toggle.tap();
}

async function checkLocaleAndCheckbox(page) {
  const prose = page.locator(".ProseMirror");
  const toggles = prose.locator("button[aria-expanded]");
  const checkbox = prose.locator("input[type=checkbox]").first();
  const baseline = await snapshot(page);
  await switchMode(page, "editor", "en-US");
  await expect.poll(() => toggles.evaluateAll(buttons => buttons.map(button => button.ariaLabel)))
    .toEqual(Array(4).fill("Collapse"));
  await switchMode(page, "editor", "zh-CN");
  await expect.poll(() => toggles.evaluateAll(buttons => buttons.map(button => button.ariaLabel)))
    .toEqual(Array(4).fill("收起"));
  await toggles.first().tap();
  await expect(toggles.first()).toHaveAccessibleName("展开");
  await checkbox.tap();
  await expect(checkbox).toBeChecked();
  await expect(toggles.first()).toHaveAttribute("aria-expanded", "false");
  await toggles.first().tap();
  await expect(checkbox).toBeChecked();
  await checkbox.tap();
  expect(await snapshot(page)).toEqual(baseline);
}

async function checkKeyboardToggle(page) {
  const prose = page.locator(".ProseMirror");
  const before = await snapshot(page);
  for (const [title, body] of [["Parent", "Details"], ["Ordered", "Bullet"]]) {
    await prose.getByText(title, { exact: true }).tap();
    await expect.poll(() => prose.evaluate(el => el.editor.state.selection.$from.parent.textContent)).toBe(title);
    await page.keyboard.press("Control+Alt+t");
    await expect(prose.getByText(body, { exact: true })).toBeHidden();
    await page.keyboard.press("Control+Alt+t");
    await expect(prose.getByText(body, { exact: true })).toBeVisible();
    expect(await snapshot(page)).toEqual(before);
  }
}

async function checkIndentUnderFold(page) {
  const prose = page.locator(".ProseMirror");
  const toggle = prose.locator('li[data-checked] > div > p button[aria-expanded]').first();
  const sibling = prose.getByText("Sibling", { exact: true });
  await toggle.tap();
  await sibling.tap();
  await page.getByRole("toolbar").getByRole("button", { name: /^增加列表/ }).tap();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(sibling).toBeVisible();
  const items = (await snapshot(page)).content[0].content;
  expect(items).toHaveLength(1);
  expect(items[0].content.at(-1).content.map(task => task.content[0].content[0].text)).toEqual(["Nested", "Sibling"]);
}

async function checkLargeNote(page) {
  const blockCount = 640;
  const first = `LONG_NOTE_HEAD ${"long body text ".repeat(12)}`;
  const middle = `LONG_NOTE_MIDDLE ${"long body text ".repeat(12)}`;
  const tail = `LONG_NOTE_TAIL_SENTINEL ${"long body text ".repeat(12)}`;
  const longDoc = {
    type: "doc",
    content: Array.from({ length: blockCount }, (_, index) => paragraph(
      index === 0 ? first : index === Math.floor(blockCount / 2) ? middle : index === blockCount - 1 ? tail : `Paragraph ${index} ${"long body text ".repeat(12)}`
    )),
  };
  const prose = page.locator(".ProseMirror");
  await page.evaluate(content => {
    window.fixtureDoc = content;
    window.changes = [];
    const bridge = window.bridge.current;
    const serialized = JSON.stringify(content);
    if (typeof bridge.setContent === "function") bridge.setContent(serialized);
    else bridge.setDocumentFromJSON(serialized);
  }, longDoc);
  await expect(prose.getByText(first, { exact: true })).toBeVisible();
  await expect(prose.getByText(middle, { exact: true })).toBeVisible();
  const tailText = prose.getByText("LONG_NOTE_TAIL_SENTINEL", { exact: false });
  await expect(tailText).toBeVisible();
  expect((await snapshot(page)).content).toHaveLength(blockCount);

  await prose.evaluate(element => element.editor.commands.focus("end"));
  await page.keyboard.type(" EDITED_END_SENTINEL");
  await expect.poll(async () => (await snapshot(page)).content.at(-1).content[0].text)
    .toContain("EDITED_END_SENTINEL");
  await tailText.scrollIntoViewIfNeeded();
  await expect(tailText).toBeInViewport();

  await page.evaluate(() => window.bridge.current.flush());
  await expect.poll(() => page.evaluate(() => window.changes.at(-1)?.content?.length)).toBe(blockCount);
  const saved = await page.evaluate(() => window.changes.at(-1));
  expect(saved.content.at(-1).content[0].text).toContain("EDITED_END_SENTINEL");
  await page.evaluate(content => { window.fixtureDoc = content; }, saved);
  await switchMode(page, "viewer");
  await expect(prose.getByText(first, { exact: true })).toBeVisible();
  await expect(prose.getByText(middle, { exact: true })).toBeVisible();
  await expect(prose.getByText(/LONG_NOTE_TAIL_SENTINEL.*EDITED_END_SENTINEL/)).toBeVisible();
  expect((await snapshot(page)).content).toHaveLength(blockCount);
  await switchMode(page, "editor");
  await expect(prose.getByText(/LONG_NOTE_TAIL_SENTINEL.*EDITED_END_SENTINEL/)).toBeVisible();
}

const targets = [["Android", mountAndroid], ["iOS", mountIOS]];
if (process.argv[2] && !targets.some(([name]) => name === process.argv[2])) {
  throw new Error("Expected Android or iOS, or no argument to run both");
}
const browser = await chromium.launch();
try {
  for (const [name, mount] of targets) {
    if (process.argv[2] && process.argv[2] !== name) continue;
    const page = await browser.newPage({ viewport: { width: 360, height: 720 }, hasTouch: true, isMobile: true });
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.evaluate(content => { window.fixtureDoc = content; window.changes = []; }, doc);
    await mount(page);
    await checkTaskCollapse(page);
    await checkNestedTasks(page);
    await checkNestedLists(page);
    await checkViewer(page);
    await checkFoldedEnter(page);
    await checkLocaleAndCheckbox(page);
    await checkKeyboardToggle(page);
    await checkIndentUnderFold(page);
    await checkLargeNote(page);
    expect(errors).toEqual([]);
    console.log(`${name} editor and viewer task + nested list collapse passed`);
    await page.close();
  }
} finally {
  await browser.close();
}
