import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { build } from "esbuild";
import { expect, test } from "@playwright/test";
import type {} from "../../../apps/web/src/components/editor/ArithmeticHints";

declare global {
  interface Window {
    arithmeticEditor: import("@tiptap/core").Editor;
    mountArithmeticHints: (text?: string, resultLabel?: string) => void;
    closeArithmeticHistory: () => void;
    getArithmeticHintsEnabled: () => boolean | undefined;
  }
}

let server: Server;
let url: string;
let fixtureScript: string;
let fixtureStyles: string;

const port = (server: Server) => {
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Arithmetic fixture server is not listening");
  return address.port;
};

test.beforeAll(async () => {
  const scratch = process.env.TMPDIR;
  if (!scratch) throw new Error("TMPDIR must point to the configured scratch directory");
  const { outputFiles } = await build({
    stdin: {
      contents: `
        import { Editor } from '@tiptap/core';
        import { closeHistory } from '@tiptap/pm/history';
        import StarterKit from '@tiptap/starter-kit';
        import { ArithmeticHints, ARITHMETIC_HINTS_PLUGIN_KEY } from './apps/web/src/components/editor/ArithmeticHints.ts';

        declare global {
          interface Window {
            arithmeticEditor: Editor;
            mountArithmeticHints: (text?: string, resultLabel?: string) => void;
            closeArithmeticHistory: () => void;
            getArithmeticHintsEnabled: () => boolean | undefined;
          }
        }

        window.mountArithmeticHints = (text = '', resultLabel = '计算结果') => {
          window.arithmeticEditor?.destroy();
          window.arithmeticEditor = new Editor({
            element: document.querySelector('#editor')!,
            extensions: [StarterKit, ArithmeticHints.configure({ resultLabel })],
            content: { type: 'doc', content: [{
              type: 'paragraph',
              ...(text ? { content: [{ type: 'text', text }] } : {}),
            }] },
          });
          const toggle = document.querySelector<HTMLButtonElement>('#toggle-hints')!;
          toggle.setAttribute('aria-pressed', 'false');
          toggle.onclick = () => {
            const enabled = toggle.getAttribute('aria-pressed') !== 'true';
            window.arithmeticEditor.commands.setArithmeticHintsEnabled(enabled);
            toggle.setAttribute('aria-pressed', String(enabled));
          };
        };

        window.getArithmeticHintsEnabled = () => ARITHMETIC_HINTS_PLUGIN_KEY
          .getState(window.arithmeticEditor.state)?.enabled;
        window.mountArithmeticHints();
        window.closeArithmeticHistory = () => {
          const editor = window.arithmeticEditor;
          editor.view.dispatch(closeHistory(editor.state.tr));
        };
      `,
      resolveDir: process.cwd(),
      loader: "ts",
    },
    bundle: true,
    write: false,
    outdir: join(scratch, "edgeever-arithmetic-hints-fixture"),
    format: "iife",
    platform: "browser",
  });
  const javascript = outputFiles.find((file) => file.path.endsWith(".js"));
  const stylesheet = outputFiles.find((file) => file.path.endsWith(".css"));
  if (!javascript) throw new Error("esbuild did not produce the arithmetic fixture script");
  if (!stylesheet) throw new Error("esbuild did not produce the imported arithmetic stylesheet");
  fixtureScript = javascript.text;
  fixtureStyles = stylesheet.text;

  server = createServer((request, response) => {
    if (request.url === "/fixture.js") {
      response.setHeader("Content-Type", "text/javascript; charset=utf-8");
      response.end(fixtureScript);
      return;
    }
    if (request.url === "/fixture.css") {
      response.setHeader("Content-Type", "text/css; charset=utf-8");
      response.end(fixtureStyles);
      return;
    }
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    response.end(`<!doctype html><html lang="zh-CN"><meta charset="utf-8">
      <link rel="stylesheet" href="/fixture.css">
      <style>
        * { box-sizing: border-box; }
        :root { --primary: 158 76% 36%; }
        html, body { margin: 0; min-height: 100%; }
        body { padding: 12px; font: 14px/1.6 system-ui, sans-serif; color: #1f2937; background: #fff; }
        #fixture { width: 100%; max-width: 100%; }
        #toggle-hints { margin-bottom: 12px; }
        #editor { width: 100%; max-width: 100%; }
        .ProseMirror { min-height: 2rem; outline: none; overflow-wrap: anywhere; }
        .dark body { color: #e5e7eb; background: #111827; }
      </style>
      <main id="fixture">
        <button id="toggle-hints" type="button" aria-pressed="false">切换算式提示</button>
        <div id="editor"></div>
      </main>
      <script src="/fixture.js"></script></html>`);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${port(server)}`;
});

test.afterAll(async () => {
  if (server) await new Promise<void>((resolve, reject) =>
    server.close((error) => error ? reject(error) : resolve()));
});

test("hard-break results remain beside their expression on the same visual line", async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 900 });
  await page.goto(url);
  await page.evaluate(() => {
    window.arithmeticEditor.commands.setContent({
      type: "doc",
      content: [{
        type: "paragraph",
        content: [
          { type: "text", text: "合计：1+2=" },
          { type: "hardBreak" },
          { type: "text", text: "费用 (10+2)*3＝" },
        ],
      }],
    });
    (window.arithmeticEditor.commands as any).setArithmeticHintsEnabled(true);
  });
  await expect(page.locator(".ee-arithmetic-hint")).toHaveCount(2);
  await expect(page.locator(".ee-arithmetic-hint")).toHaveText(["3", "36"]);

  const layout = await page.evaluate(() => {
    const paragraph = document.querySelector(".ProseMirror p")!;
    const textNodes = Array.from(paragraph.childNodes).filter((node) => node.nodeType === Node.TEXT_NODE) as Text[];
    const hints = Array.from(paragraph.querySelectorAll<HTMLElement>(".ee-arithmetic-hint"));
    const hardBreak = paragraph.querySelector("br")!;
    const firstTextRange = document.createRange();
    firstTextRange.selectNodeContents(textNodes[0]!);
    const secondTextRange = document.createRange();
    secondTextRange.selectNodeContents(textNodes[1]!);
    const firstHintRect = hints[0]!.getBoundingClientRect();
    const secondHintRect = hints[1]!.getBoundingClientRect();
    const firstTextRect = firstTextRange.getBoundingClientRect();
    const secondTextRect = secondTextRange.getBoundingClientRect();
    return {
      firstHintTop: firstHintRect.top,
      firstHintLeft: firstHintRect.left,
      firstTextTop: firstTextRect.top,
      firstTextRight: firstTextRect.right,
      secondHintTop: secondHintRect.top,
      secondTextTop: secondTextRect.top,
      hintBeforeBreak: Array.from(paragraph.childNodes).indexOf(hints[0]!)
        < Array.from(paragraph.childNodes).indexOf(hardBreak),
    };
  });

  expect(layout.hintBeforeBreak).toBe(true);
  expect(Math.abs(layout.firstHintTop - layout.firstTextTop)).toBeLessThan(6);
  expect(layout.firstHintLeft).toBeGreaterThanOrEqual(layout.firstTextRight - 1);
  expect(layout.secondHintTop).toBeGreaterThan(layout.firstHintTop + 8);
  expect(layout.secondHintTop).toBeGreaterThan(layout.secondTextTop - 6);
});

test("prefixed hints sit immediately after equals before trailing spaces", async ({ page }) => {
  await page.goto(url);
  await page.evaluate(() => {
    window.mountArithmeticHints("合计：1+2=  ");
    window.arithmeticEditor.commands.setArithmeticHintsEnabled(true);
  });
  const hint = page.locator(".ee-arithmetic-hint");
  await expect(hint).toHaveText("3");
  expect(await hint.evaluate(element => ({
    before: element.previousSibling?.textContent,
    after: element.nextSibling?.textContent,
  }))).toEqual({ before: "合计：1+2=", after: "  " });
  expect(await page.evaluate(() => window.arithmeticEditor.getText())).toBe("合计：1+2=  ");
});

test("only eligible prefixed arithmetic receives a result in a mixed document", async ({ page }) => {
  await page.goto(url);
  const before = await page.evaluate(() => {
    const lines = [
      "合计：1+2=", "• 1+2=", "费用 (10+2)*3=",
      "合计（含税）：1+2=", "￥1+2=", "💰 1+2=", "合计1+2=",
      "1/0+2=", "foo(2)=", "foo(2+3)=", "foo1+2=", "foo(bar):1+2=", "💰1/0+2=",
      "x+1+2=", "price + 1+2=", "https://example.invalid/sum:1+2=", "2026-03-08=",
      "合计：1+2= 费用：3+4=",
    ];
    window.arithmeticEditor.commands.setContent({
      type: "doc",
      content: [
        ...lines.map(text => ({ type: "paragraph", content: [{ type: "text", text }] })),
        { type: "codeBlock", content: [{ type: "text", text: "合计：1+2=" }] },
        { type: "paragraph", content: [
          { type: "text", text: "subtotal ", marks: [{ type: "code" }] },
          { type: "text", text: "1+2=" },
        ] },
        { type: "paragraph", content: [
          { type: "text", text: "subtotal ", marks: [{ type: "link", attrs: { href: "https://example.invalid" } }] },
          { type: "text", text: "1+2=" },
        ] },
      ],
    });
    return window.arithmeticEditor.getJSON();
  });
  await expect(page.locator(".ee-arithmetic-hint")).toHaveCount(0);
  await page.evaluate(() => window.arithmeticEditor.commands.setArithmeticHintsEnabled(true));
  await expect(page.locator(".ee-arithmetic-hint")).toHaveText(["3", "3", "36", "3", "3", "3", "3"]);
  expect(await page.evaluate(() => window.arithmeticEditor.getJSON())).toEqual(before);
});

test("uses the configured result label and exports current plugin state", async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 900 });
  await page.goto(url);
  expect(await page.evaluate(() => window.getArithmeticHintsEnabled())).toBe(false);
  await page.evaluate(() => {
    window.mountArithmeticHints("1+2=", "算式结果");
    (window.arithmeticEditor.commands as any).setArithmeticHintsEnabled(true);
  });

  const hint = page.locator(".ee-arithmetic-hint");
  await expect(hint).toHaveText("3");
  await expect(hint).toHaveAttribute("aria-label", "算式结果：3");
  expect(await page.evaluate(() => window.getArithmeticHintsEnabled())).toBe(true);
});

test("updates the rendered result label when the interface language changes", async ({ page }) => {
  await page.goto(url);
  await page.evaluate(() => {
    window.mountArithmeticHints("合计：1+2=", "计算结果");
    window.arithmeticEditor.commands.setArithmeticHintsEnabled(true);
  });
  const hint = page.locator(".ee-arithmetic-hint");
  await expect(hint).toHaveAttribute("aria-label", "计算结果：3");
  const original = await page.evaluate(() => ({
    document: window.arithmeticEditor.getJSON(),
    selection: window.arithmeticEditor.state.selection.toJSON(),
  }));

  await page.evaluate(() => window.arithmeticEditor.commands.setArithmeticHintsResultLabel("Calculation result"));
  await expect(hint).toHaveAttribute("aria-label", "Calculation result：3");
  await expect(hint).toHaveText("3");
  await page.evaluate(() => window.arithmeticEditor.commands.setArithmeticHintsResultLabel("計算結果"));
  await expect(hint).toHaveAttribute("aria-label", "計算結果：3");
  expect(await page.evaluate(() => ({
    document: window.arithmeticEditor.getJSON(),
    selection: window.arithmeticEditor.state.selection.toJSON(),
  }))).toEqual(original);
  expect(await page.evaluate(() => window.getArithmeticHintsEnabled())).toBe(true);
});

test("real typing of a prefixed expression updates decorations without editing or copying the result", async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 900 });
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(url);

  const editor = page.locator("#editor .ProseMirror");
  await expect(editor).toBeVisible();
  await editor.click();
  await page.keyboard.type("Total: 1+2=");
  await expect(editor).toContainText("Total: 1+2=");
  await expect(page.locator(".ee-arithmetic-hint")).toHaveCount(0);

  const originalDocument = await page.evaluate(() => window.arithmeticEditor.getJSON());
  const originalSelection = await page.evaluate(() => ({
    from: window.arithmeticEditor.state.selection.from,
    to: window.arithmeticEditor.state.selection.to,
  }));
  await page.evaluate(() => window.closeArithmeticHistory());
  const toggle = page.getByRole("button", { name: "切换算式提示", exact: true });
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  expect(await page.evaluate(() => window.getArithmeticHintsEnabled())).toBe(true);

  const hint = page.locator(".ee-arithmetic-hint");
  await expect(hint).toBeVisible();
  await expect(hint).toHaveText("3");
  expect(await page.evaluate(() => window.arithmeticEditor.getJSON())).toEqual(originalDocument);
  expect(await page.evaluate(() => ({
    from: window.arithmeticEditor.state.selection.from,
    to: window.arithmeticEditor.state.selection.to,
  }))).toEqual(originalSelection);
  expect(await hint.evaluate((element) => ({
    text: element.textContent,
    contentEditable: (element as HTMLElement).contentEditable,
    ariaLabel: element.getAttribute("aria-label"),
    title: element.getAttribute("title"),
  }))).toEqual({
    text: "3",
    contentEditable: "false",
    ariaLabel: "计算结果：3",
    title: null,
  });

  await page.evaluate(() => window.arithmeticEditor.commands.focus("end"));
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.type("0");
  await expect(hint).toHaveText("21");
  expect(await page.evaluate(() => window.arithmeticEditor.getText())).toBe("Total: 1+20=");
  const changedDocument = await page.evaluate(() => window.arithmeticEditor.getJSON());
  expect(JSON.stringify(changedDocument)).not.toContain("21");

  await page.keyboard.press("Control+A");
  await page.keyboard.press("Control+C");
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe("Total: 1+20=");
  await page.keyboard.press("Control+Z");
  expect(await page.evaluate(() => (window as any).arithmeticEditor.getText())).toBe("Total: 1+2=");
  await expect(hint).toHaveText("3");
  expect(await page.evaluate(() => window.arithmeticEditor.getJSON())).toEqual(originalDocument);

  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  expect(await page.evaluate(() => window.getArithmeticHintsEnabled())).toBe(false);
  await expect(page.locator(".ee-arithmetic-hint")).toHaveCount(0);
  expect(await page.evaluate(() => window.arithmeticEditor.getJSON())).toEqual(originalDocument);
  expect(errors).toEqual([]);
});

for (const [theme, viewport] of [
  ["light", { width: 1200, height: 900 }],
  ["light", { width: 390, height: 844 }],
  ["dark", { width: 1200, height: 900 }],
  ["dark", { width: 390, height: 844 }],
] as const) {
  test(`${theme} arithmetic hint fits the ${viewport.width}px editor viewport`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto(url);
    await page.evaluate((selectedTheme) => {
      document.documentElement.classList.toggle("dark", selectedTheme === "dark");
      window.mountArithmeticHints("合计：1+2=");
      (window.arithmeticEditor.commands as any).setArithmeticHintsEnabled(true);
    }, theme);

    const hint = page.locator(".ee-arithmetic-hint");
    await expect(hint).toHaveText("3");
    const layout = await page.evaluate(() => {
      const element = document.querySelector<HTMLElement>(".ee-arithmetic-hint")!;
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return {
        viewportWidth: window.innerWidth,
        documentWidth: document.documentElement.scrollWidth,
        left: rect.left,
        right: rect.right,
        display: style.display,
        background: style.backgroundColor,
        color: style.color,
        editable: element.contentEditable,
      };
    });

    expect(layout.viewportWidth).toBe(viewport.width);
    expect(layout.documentWidth).toBeLessThanOrEqual(viewport.width);
    expect(layout.left).toBeGreaterThanOrEqual(0);
    expect(layout.right).toBeLessThanOrEqual(viewport.width);
    expect(layout.display).toBe("inline-block");
    expect(layout.background).not.toBe("rgba(0, 0, 0, 0)");
    expect(layout.color).not.toBe("");
    expect(layout.editable).toBe("false");
    await test.info().attach(`layout-${theme}-${viewport.width}.json`, {
      contentType: "application/json",
      body: JSON.stringify(layout),
    });
  });
}
