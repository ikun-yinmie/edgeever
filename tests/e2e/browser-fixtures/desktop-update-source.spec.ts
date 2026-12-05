import { createServer, type Server } from "node:http";
import { build } from "esbuild";
import postcss from "postcss";
import tailwindcss from "tailwindcss";
import webTailwind from "../../../apps/web/tailwind.config";
import { expect, test, type Page } from "@playwright/test";

// Mount the production card and bridge contract without an account or API.
// Local storage belongs to this isolated fixture origin, never a user profile.
let server: Server;
let url: string;

test.beforeAll(async () => {
  const { outputFiles } = await build({
    stdin: {
      contents: `
        import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
        import i18next from 'i18next';
        import { I18nextProvider } from 'react-i18next';
        import { zhCN } from './apps/web/src/i18n/resources/zh-CN';
        import { enUS } from './apps/web/src/i18n/resources/en-US';
        import { ja } from './apps/web/src/i18n/resources/ja';
        import { DesktopUpdateCard } from './apps/web/src/components/settings/DesktopUpdateCard';
        import './apps/web/src/styles/globals.css';
        const params = new URLSearchParams(location.search);
        const legacy = params.has('legacy');
        let prefs = JSON.parse(localStorage.getItem('fixture-update-prefs') || 'null') || {
          autoUpdateSupported: true, autoUpdateEnabled: true, windowEnabled: false,
          windowStart: '22:00', windowEnd: '06:00', downloadSource: 'auto',
        };
        if (legacy) delete prefs.downloadSource;
        let failSave = false;
        const saves = [];
        const status = { state: 'idle', currentVersion: '1.116.0', version: null, latestVersion: '1.116.0' };
        window.updateSourceFixture = {
          snapshot: () => ({ prefs: { ...prefs }, saves: saves.map(value => ({ ...value })) }),
          failSave: value => { failSave = value; },
        };
        window.edgeeverDesktop = {
          isAvailable: true,
          updatePreferences: async () => ({ ...prefs }),
          updateStatus: async () => ({ ...status }),
          setUpdatePreferences: async value => {
            saves.push({ ...value });
            if (failSave) throw new Error('Fixture save failure');
            prefs = { ...prefs, ...value };
            localStorage.setItem('fixture-update-prefs', JSON.stringify(prefs));
            return { ...prefs };
          },
          checkUpdate: async () => ({ ...status }),
          getProxySettings: () => ({ mode: 'off', protocol: 'http', host: '', port: 0 }),
          setProxySettings: async value => value,
          onUpdateStatus: () => () => {},
        };
        const i18n = i18next.createInstance();
        await i18n.init({ lng: params.get('locale') || 'zh-CN', resources: {
          'zh-CN': { translation: zhCN }, 'en-US': { translation: enUS }, ja: { translation: ja },
        }, interpolation: { escapeValue: false } });
        createRoot(document.querySelector('#root')).render(
          <I18nextProvider i18n={i18n}><QueryClientProvider client={new QueryClient({
            defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
          })}><DesktopUpdateCard /></QueryClientProvider></I18nextProvider>
        );
      `,
      resolveDir: process.cwd(), loader: "tsx",
    },
    bundle: true, write: false, format: "esm", platform: "browser", outdir: "update-source-fixture",
    jsx: "automatic", define: { "process.env.NODE_ENV": '"development"', __EDGEEVER_APP_VERSION__: '"1.116.0"' },
  });
  const script = outputFiles.find(file => file.path.endsWith(".js"))!.text;
  const rawCss = outputFiles.find(file => file.path.endsWith(".css"))!.text;
  const css = (await postcss([tailwindcss({
    ...webTailwind, content: [
      "./apps/web/src/components/settings/DesktopUpdateCard.tsx", "./apps/web/src/components/settings/settings-ui.ts",
      "./apps/web/src/components/ui/{button,card,collapsible,input,switch}.tsx",
    ],
  })]).process(rawCss, { from: undefined })).css;
  server = createServer((request, response) => {
    if (request.url === "/fixture.js") { response.setHeader("Content-Type", "text/javascript"); response.end(script); }
    else if (request.url === "/fixture.css") { response.setHeader("Content-Type", "text/css"); response.end(css); }
    else { response.setHeader("Content-Type", "text/html"); response.end('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/fixture.css"><div id="root"></div><script type="module" src="/fixture.js"></script></html>'); }
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Update source fixture did not bind");
  url = `http://127.0.0.1:${address.port}`;
});

test.afterAll(async () => {
  if (server) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
});
const openCard = async (page: Page, query = "") => {
  await page.goto(`${url}/${query}`);
  await expect(page.getByRole("button").first()).toBeVisible();
  await page.getByRole("button").first().click();
  await expect(page.getByRole("switch").first()).toBeEnabled();
};
const snapshot = (page: Page) => page.evaluate(() => (window as any).updateSourceFixture.snapshot());

test("existing update scheduling remains editable", async ({ page }) => {
  await openCard(page);
  await page.getByRole("switch", { name: "自动检查更新", exact: true }).click();
  await expect.poll(async () => (await snapshot(page)).prefs.autoUpdateEnabled).toBe(false);
});

test("selects and persists each mirror policy without resetting scheduling", async ({ page }) => {
  await openCard(page);
  const source = page.getByRole("combobox", { name: "更新下载来源", exact: true });
  await expect(source).toHaveValue("auto");
  await source.selectOption("gh-proxy");
  await expect(source).toBeEnabled();
  await expect.poll(async () => (await snapshot(page)).prefs.downloadSource).toBe("gh-proxy");
  await page.getByRole("switch", { name: "仅在指定时间段自动检查", exact: true }).click();
  await expect.poll(async () => (await snapshot(page)).prefs.windowEnabled).toBe(true);
  expect((await snapshot(page)).prefs).toMatchObject({ downloadSource: "gh-proxy", windowStart: "22:00", windowEnd: "06:00" });
  await page.reload();
  await page.getByRole("button").first().click();
  await expect(source).toHaveValue("gh-proxy");
  for (const value of ["ghproxy", "direct", "auto"]) {
    await source.selectOption(value);
    await expect(source).toBeEnabled();
    await expect.poll(async () => (await snapshot(page)).prefs.downloadSource).toBe(value);
    expect((await snapshot(page)).prefs.windowEnabled).toBe(true);
  }
  await page.getByRole("switch", { name: "自动检查更新", exact: true }).click();
  await expect.poll(async () => (await snapshot(page)).prefs.autoUpdateEnabled).toBe(false);
  expect((await snapshot(page)).prefs.downloadSource).toBe("auto");
});

test("source help distinguishes mirror downloads from the authoritative release check", async ({ page }) => {
  await openCard(page);
  await expect(page.getByRole("combobox", { name: "更新下载来源", exact: true })).toHaveAccessibleDescription(/GitHub API/);
  await expect(page.getByText("无应用内代理（使用所选更新来源）", { exact: true })).toBeVisible();
});

test("failed source save retains the confirmed selection and displays an error", async ({ page }) => {
  await openCard(page);
  await page.evaluate(() => (window as any).updateSourceFixture.failSave(true));
  const source = page.getByRole("combobox", { name: "更新下载来源", exact: true });
  await source.selectOption("ghproxy");
  await expect(page.getByRole("alert")).toContainText("更新偏好保存失败");
  await expect(source).toHaveValue("auto");
  expect((await snapshot(page)).prefs.downloadSource).toBe("auto");
});

test("old bridges do not advertise unsupported mirror controls", async ({ page }) => {
  await openCard(page, "?legacy=1");
  await expect(page.getByRole("combobox", { name: "更新下载来源", exact: true })).toHaveCount(0);
  await page.getByRole("switch", { name: "自动检查更新", exact: true }).click();
  await expect.poll(async () => (await snapshot(page)).saves.length).toBe(1);
  expect((await snapshot(page)).saves[0]).not.toHaveProperty("downloadSource");
});

for (const width of [1200, 390]) for (const locale of ["zh-CN", "en-US", "ja"]) {
  test(`source policy is keyboard accessible and fits ${width}px ${locale}`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.setViewportSize({ width, height: 900 });
    await openCard(page, `?locale=${locale}`);
    const source = page.getByRole("combobox").first();
    await expect(source).toHaveValue("auto");
    await source.focus();
    await expect(source).toBeFocused();
    await source.press("End");
    await source.press("Enter");
    await expect(source).toBeEnabled();
    await expect(source).toHaveValue("ghproxy");
    await expect.poll(async () => (await snapshot(page)).prefs.downloadSource).toBe("ghproxy");
    await source.evaluate(element => (element as HTMLSelectElement).blur());
    await expect(source).not.toBeFocused();
    expect(await source.locator("option").allTextContents()).toHaveLength(4);
    await expect(source).not.toContainText("desktopUpdate.");
    const fits = await source.evaluate(element => {
      const rect = element.getBoundingClientRect();
      return rect.left >= 0 && rect.right <= innerWidth && document.documentElement.scrollWidth <= innerWidth;
    });
    expect(fits).toBe(true);
    await page.screenshot({ path: test.info().outputPath(`source-${width}-${locale}.png`), fullPage: true });
    expect(errors).toEqual([]);
  });
}
