import { afterEach, describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { MEMO_ID_REMAPPED_EVENT } from "./sync-events.ts";
import { setActiveSyncScope } from "./sync-preferences.ts";

class MemoryStorage {
  values = new Map();

  getItem(key) {
    return this.values.get(key) ?? null;
  }

  setItem(key, value) {
    this.values.set(key, String(value));
  }

  removeItem(key) {
    this.values.delete(key);
  }

  clear() {
    this.values.clear();
  }
}

const previousWindow = globalThis.window;
const cleanups = [];
let moduleId = 0;
const loadPreferences = () => import(`./arithmetic-hints-preferences.ts?case=${++moduleId}`);
const installWindow = (storage = new MemoryStorage()) => {
  const target = Object.assign(new EventTarget(), { localStorage: storage });
  target.listeners = new Map();
  const add = target.addEventListener.bind(target);
  const remove = target.removeEventListener.bind(target);
  target.addEventListener = (type, listener, options) => {
    if (!target.listeners.has(type)) target.listeners.set(type, new Set());
    target.listeners.get(type).add(listener);
    add(type, listener, options);
  };
  target.removeEventListener = (type, listener, options) => {
    target.listeners.get(type)?.delete(listener);
    remove(type, listener, options);
  };
  globalThis.window = target;
  return target;
};
const listenerCount = (target) => [...target.listeners.values()].reduce((sum, set) => sum + set.size, 0);
const dispatchStorage = (target, key, storageArea = target.localStorage) => {
  target.dispatchEvent(Object.assign(new Event("storage"), { key, storageArea }));
};

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  setActiveSyncScope(null);
  globalThis.window = previousWindow;
});

describe("local arithmetic hints preferences", () => {
  test("keeps remapping active after the note editor unsubscribes", async () => {
    installWindow();
    setActiveSyncScope("scope-a");
    const preferences = await loadPreferences();
    preferences.writeArithmeticHintsPreference("scope-a", "local-hidden", true);
    preferences.writeArithmeticHintsPreference("scope-b", "local-hidden", false);
    // The workspace remains mounted while Settings/diagram views unmount the note.
    const stopWorkspace = preferences.subscribeArithmeticHintsRemapping("scope-a");
    cleanups.push(stopWorkspace);
    const stopEditor = preferences.subscribeArithmeticHintsPreference("scope-a", "local-hidden", () => {});
    stopEditor();
    window.dispatchEvent(new CustomEvent(MEMO_ID_REMAPPED_EVENT, {
      detail: new Map([["local-hidden", "server-hidden"]]),
    }));
    expect(preferences.readArithmeticHintsPreference("scope-a", "server-hidden")).toBe(true);
    expect(preferences.readArithmeticHintsPreference("scope-b", "server-hidden")).toBe(false);
    stopWorkspace();
  });

  test("starts off and persists the note's explicit switch across reloads", async () => {
    const target = installWindow();
    const preferences = await loadPreferences();
    expect(preferences.readArithmeticHintsPreference("instance/account", "memo-a")).toBe(false);
    preferences.writeArithmeticHintsPreference("instance/account", "memo-a", true);
    expect(preferences.readArithmeticHintsPreference("instance/account", "memo-a")).toBe(true);
    expect(target.localStorage.values.size).toBe(1);

    const reloaded = await loadPreferences();
    expect(reloaded.readArithmeticHintsPreference("instance/account", "memo-a")).toBe(true);
    reloaded.writeArithmeticHintsPreference("instance/account", "memo-a", false);
    const reloadedAgain = await loadPreferences();
    expect(reloadedAgain.readArithmeticHintsPreference("instance/account", "memo-a")).toBe(false);
    expect([...target.localStorage.values.values()]).toEqual(["false"]);
  });

  test("requires an explicit nonempty account scope and memo id", async () => {
    const target = installWindow();
    const preferences = await loadPreferences();
    for (const [scope, memoId] of [[null, "memo-a"], ["", "memo-a"], ["scope-a", null], ["scope-a", ""]]) {
      preferences.writeArithmeticHintsPreference(scope, memoId, true);
      expect(preferences.readArithmeticHintsPreference(scope, memoId)).toBe(false);
    }
    expect(target.localStorage.values.size).toBe(0);
  });

  test("isolates two notes, accounts, instances and delimiter-shaped ids", async () => {
    installWindow();
    const preferences = await loadPreferences();
    preferences.writeArithmeticHintsPreference("instance-a/account-a", "memo-a", true);
    expect(preferences.readArithmeticHintsPreference("instance-a/account-a", "memo-b")).toBe(false);
    expect(preferences.readArithmeticHintsPreference("instance-a/account-b", "memo-a")).toBe(false);
    expect(preferences.readArithmeticHintsPreference("instance-b/account-a", "memo-a")).toBe(false);
    preferences.writeArithmeticHintsPreference("scope:a", "b", true);
    expect(preferences.readArithmeticHintsPreference("scope", "a:b")).toBe(false);
    preferences.writeArithmeticHintsPreference("instance-a/account-a", "memo-b", true);
    preferences.writeArithmeticHintsPreference("instance-a/account-a", "memo-a", false);
    expect(preferences.readArithmeticHintsPreference("instance-a/account-a", "memo-b")).toBe(true);
  });

  test("keeps session toggles when writes fail but stale storage is readable", async () => {
    const target = installWindow();
    const preferences = await loadPreferences();
    preferences.writeArithmeticHintsPreference("scope-a", "memo-a", false);
    const [key] = target.localStorage.values.keys();
    target.localStorage.setItem = () => { throw new Error("quota exceeded"); };
    expect(() => preferences.writeArithmeticHintsPreference("scope-a", "memo-a", true)).not.toThrow();
    expect(target.localStorage.getItem(key)).toBe("false");
    expect(preferences.readArithmeticHintsPreference("scope-a", "memo-a")).toBe(true);
    expect(preferences.readArithmeticHintsPreference("scope-a", "memo-b")).toBe(false);
    expect(preferences.readArithmeticHintsPreference("scope-b", "memo-a")).toBe(false);
    preferences.writeArithmeticHintsPreference("scope-a", "memo-a", false);
    expect(preferences.readArithmeticHintsPreference("scope-a", "memo-a")).toBe(false);
  });

  test("keeps a per-note session fallback when storage access or reads throw", async () => {
    const target = installWindow();
    const preferences = await loadPreferences();
    preferences.writeArithmeticHintsPreference("scope-a", "memo-a", true);
    target.localStorage.getItem = () => { throw new Error("reads blocked"); };
    expect(preferences.readArithmeticHintsPreference("scope-a", "memo-a")).toBe(true);
    Object.defineProperty(target, "localStorage", { get() { throw new Error("storage blocked"); } });
    preferences.writeArithmeticHintsPreference("scope-a", "memo-b", true);
    expect(preferences.readArithmeticHintsPreference("scope-a", "memo-b")).toBe(true);
    expect(preferences.readArithmeticHintsPreference("scope-b", "memo-b")).toBe(false);
    preferences.writeArithmeticHintsPreference("scope-a", "memo-b", false);
    expect(preferences.readArithmeticHintsPreference("scope-a", "memo-b")).toBe(false);
  });

  test("works without a browser and never invents a default account", async () => {
    globalThis.window = undefined;
    const preferences = await loadPreferences();
    expect(preferences.readArithmeticHintsPreference("scope-a", "memo-a")).toBe(false);
    preferences.writeArithmeticHintsPreference("scope-a", "memo-a", true);
    expect(preferences.readArithmeticHintsPreference("scope-a", "memo-a")).toBe(true);
    expect(preferences.readArithmeticHintsPreference(null, "memo-a")).toBe(false);
  });

  test("notifies only the matching same-tab note and removes every listener", async () => {
    const target = installWindow();
    const preferences = await loadPreferences();
    const seen = [];
    const unsubscribe = preferences.subscribeArithmeticHintsPreference("scope-a", "memo-a", () => {
      seen.push(preferences.readArithmeticHintsPreference("scope-a", "memo-a"));
    });
    cleanups.push(unsubscribe);
    preferences.writeArithmeticHintsPreference("scope-b", "memo-a", true);
    preferences.writeArithmeticHintsPreference("scope-a", "memo-b", true);
    target.dispatchEvent(new CustomEvent(preferences.ARITHMETIC_HINTS_PREFERENCE_CHANGED_EVENT));
    expect(seen).toEqual([]);
    preferences.writeArithmeticHintsPreference("scope-a", "memo-a", true);
    preferences.writeArithmeticHintsPreference("scope-a", "memo-a", false);
    target.localStorage.setItem = () => { throw new Error("quota exceeded"); };
    preferences.writeArithmeticHintsPreference("scope-a", "memo-a", true);
    expect(seen).toEqual([true, false, true]);
    unsubscribe();
    unsubscribe();
    preferences.writeArithmeticHintsPreference("scope-a", "memo-a", false);
    expect(seen).toEqual([true, false, true]);
    expect(listenerCount(target)).toBe(0);
  });

  test("filters storage events and follows cross-tab writes, removals and clear", async () => {
    const target = installWindow();
    const preferences = await loadPreferences();
    preferences.writeArithmeticHintsPreference("scope-a", "memo-a", true);
    const [key] = target.localStorage.values.keys();
    const seen = [];
    const unsubscribe = preferences.subscribeArithmeticHintsPreference("scope-a", "memo-a", () => {
      seen.push(preferences.readArithmeticHintsPreference("scope-a", "memo-a"));
    });
    cleanups.push(unsubscribe);
    target.localStorage.setItem(key, "false");
    dispatchStorage(target, "unrelated-key");
    dispatchStorage(target, key, new MemoryStorage());
    expect(seen).toEqual([]);
    dispatchStorage(target, key);
    expect(seen).toEqual([false]);
    target.localStorage.setItem(key, "true");
    dispatchStorage(target, key);
    target.localStorage.removeItem(key);
    dispatchStorage(target, key);
    expect(seen).toEqual([false, true, false]);

    target.localStorage.setItem = () => { throw new Error("quota exceeded"); };
    preferences.writeArithmeticHintsPreference("scope-a", "memo-a", true);
    expect(seen.at(-1)).toBe(true);
    target.localStorage.clear();
    dispatchStorage(target, null);
    expect(seen.at(-1)).toBe(false);
    unsubscribe();
    const count = seen.length;
    dispatchStorage(target, key);
    expect(seen.length).toBe(count);
    expect(listenerCount(target)).toBe(0);
  });

  test("does not subscribe without a memo, account or browser", async () => {
    const target = installWindow();
    const preferences = await loadPreferences();
    for (const [scope, memoId] of [[null, "memo-a"], ["scope-a", null], ["", "memo-a"], ["scope-a", ""]]) {
      const unsubscribe = preferences.subscribeArithmeticHintsPreference(scope, memoId, () => {
        throw new Error("disabled preferences must not notify");
      });
      unsubscribe();
    }
    expect(listenerCount(target)).toBe(0);
    globalThis.window = undefined;
    expect(() => preferences.subscribeArithmeticHintsPreference("scope-a", "memo-a", () => {})()).not.toThrow();
  });

  test("moves a temporary id durably and keeps stale readers on the same note", async () => {
    const target = installWindow();
    const preferences = await loadPreferences();
    preferences.writeArithmeticHintsPreference("scope-a", "local-old", true);
    const [oldKey] = target.localStorage.values.keys();
    preferences.writeArithmeticHintsPreference("scope-b", "local-old", false);
    preferences.remapArithmeticHintsPreferences("scope-a", new Map([["local-old", "server-new"]]));
    expect(preferences.readArithmeticHintsPreference("scope-a", "server-new")).toBe(true);
    expect(preferences.readArithmeticHintsPreference("scope-a", "local-old")).toBe(true);
    expect(preferences.readArithmeticHintsPreference("scope-b", "server-new")).toBe(false);
    expect(target.localStorage.getItem(oldKey)).toBe(null);
    const reloaded = await loadPreferences();
    expect(reloaded.readArithmeticHintsPreference("scope-a", "server-new")).toBe(true);
    expect(reloaded.readArithmeticHintsPreference("scope-a", "local-old")).toBe(false);
    preferences.writeArithmeticHintsPreference("scope-a", "local-old", false);
    expect(preferences.readArithmeticHintsPreference("scope-a", "server-new")).toBe(false);
    expect(target.localStorage.getItem(oldKey)).toBe(null);
  });

  test("preserves an explicit target setting and migrates explicit off", async () => {
    const target = installWindow();
    const preferences = await loadPreferences();
    preferences.writeArithmeticHintsPreference("scope-a", "old-on", true);
    preferences.writeArithmeticHintsPreference("scope-a", "new-off", false);
    preferences.writeArithmeticHintsPreference("scope-a", "old-off", false);
    preferences.remapArithmeticHintsPreferences("scope-a", new Map([
      ["old-on", "new-off"], ["old-off", "new-missing"], ["absent", "still-absent"], ["new-off", "new-off"],
    ]));
    expect(preferences.readArithmeticHintsPreference("scope-a", "new-off")).toBe(false);
    expect(preferences.readArithmeticHintsPreference("scope-a", "new-missing")).toBe(false);
    expect([...target.localStorage.values.values()]).toEqual(["false", "false"]);
    preferences.remapArithmeticHintsPreferences(null, new Map([["new-off", "other"]]));
    expect(target.localStorage.values.size).toBe(2);
  });

  test("migrates synchronously on remap events without an off flash or account leakage", async () => {
    const target = installWindow();
    setActiveSyncScope("scope-a");
    const preferences = await loadPreferences();
    preferences.writeArithmeticHintsPreference("scope-a", "local-old", true);
    preferences.writeArithmeticHintsPreference("scope-a", "local-background", true);
    preferences.writeArithmeticHintsPreference("scope-b", "local-old", true);
    const seen = [];
    for (const memoId of ["local-old", "server-new"]) {
      cleanups.push(preferences.subscribeArithmeticHintsPreference("scope-a", memoId, () => {
        seen.push(preferences.readArithmeticHintsPreference("scope-a", memoId));
      }));
    }
    cleanups.push(preferences.subscribeArithmeticHintsPreference("scope-b", "local-old", () => {}));
    target.dispatchEvent(new CustomEvent(MEMO_ID_REMAPPED_EVENT, { detail: { bad: true } }));
    target.dispatchEvent(new CustomEvent(MEMO_ID_REMAPPED_EVENT, {
      detail: new Map([["local-old", "server-new"], ["local-background", "server-background"]]),
    }));
    expect(preferences.readArithmeticHintsPreference("scope-a", "server-new")).toBe(true);
    expect(preferences.readArithmeticHintsPreference("scope-a", "server-background")).toBe(true);
    expect(preferences.readArithmeticHintsPreference("scope-b", "server-new")).toBe(false);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every(Boolean)).toBe(true);
    for (const cleanup of cleanups.splice(0)) cleanup();
    expect(listenerCount(target)).toBe(0);
    preferences.writeArithmeticHintsPreference("scope-a", "not-listened", true);
    target.dispatchEvent(new CustomEvent(MEMO_ID_REMAPPED_EVENT, {
      detail: new Map([["not-listened", "not-migrated"]]),
    }));
    expect(preferences.readArithmeticHintsPreference("scope-a", "not-migrated")).toBe(false);
  });

  test("retains remapped session settings when storage writes and removals fail", async () => {
    const target = installWindow();
    const preferences = await loadPreferences();
    preferences.writeArithmeticHintsPreference("scope-a", "local-old", true);
    target.localStorage.setItem = () => { throw new Error("quota exceeded"); };
    target.localStorage.removeItem = () => { throw new Error("storage unavailable"); };
    preferences.remapArithmeticHintsPreferences("scope-a", new Map([["local-old", "server-new"]]));
    expect(preferences.readArithmeticHintsPreference("scope-a", "server-new")).toBe(true);
    expect(preferences.readArithmeticHintsPreference("scope-a", "local-old")).toBe(true);
    preferences.writeArithmeticHintsPreference("scope-a", "server-new", false);
    expect(preferences.readArithmeticHintsPreference("scope-a", "local-old")).toBe(false);
    expect(preferences.readArithmeticHintsPreference("scope-b", "server-new")).toBe(false);
  });

  test("rejects malformed values rather than treating them as enabled", async () => {
    const target = installWindow();
    const preferences = await loadPreferences();
    preferences.writeArithmeticHintsPreference("scope-a", "memo-a", true);
    const [key] = target.localStorage.values.keys();
    for (const invalid of ["1", "null", "{", '"true"', '{"enabled":true}', "TRUE", " true ", ""]) {
      target.localStorage.setItem(key, invalid);
      expect(preferences.readArithmeticHintsPreference("scope-a", "memo-a")).toBe(false);
    }
  });
});

const openHookFixture = async () => {
  const { build } = await import("esbuild");
  const { chromium } = await import("@playwright/test");
  const source = `
    import React from "react";
    import { createRoot } from "react-dom/client";
    import { flushSync } from "react-dom";
    import { useArithmeticHintsPreference } from ${JSON.stringify(fileURLToPath(new URL("../hooks/useArithmeticHintsPreference.ts", import.meta.url)))};
    import { getActiveSyncScope, setActiveSyncScope } from ${JSON.stringify(fileURLToPath(new URL("./sync-preferences.ts", import.meta.url)))};
    import { notifyMemoIdRemapped, MEMO_ID_REMAPPED_EVENT } from ${JSON.stringify(fileURLToPath(new URL("./sync-events.ts", import.meta.url)))};
    import { readArithmeticHintsPreference, writeArithmeticHintsPreference, ARITHMETIC_HINTS_PREFERENCE_CHANGED_EVENT } from ${JSON.stringify(fileURLToPath(new URL("./arithmetic-hints-preferences.ts", import.meta.url)))};
    const trackedTypes = new Set(["storage", MEMO_ID_REMAPPED_EVENT, ARITHMETIC_HINTS_PREFERENCE_CHANGED_EVENT]);
    const listeners = new Map();
    const add = window.addEventListener.bind(window);
    const remove = window.removeEventListener.bind(window);
    window.addEventListener = (type, listener, options) => {
      if (trackedTypes.has(type)) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(listener);
      }
      add(type, listener, options);
    };
    window.removeEventListener = (type, listener, options) => {
      listeners.get(type)?.delete(listener);
      remove(type, listener, options);
    };
    const root = createRoot(document.getElementById("root"));
    const savedSetters = new Map();
    let currentSetter;
    const fixture = window.fixture = {
      renders: [],
      read: readArithmeticHintsPreference,
      write: writeArithmeticHintsPreference,
      render(scope, memoId) {
        setActiveSyncScope(scope);
        flushSync(() => root.render(React.createElement(Fixture, { memoId })));
      },
      set(enabled) { flushSync(() => currentSetter(enabled)); },
      saveSetter(name) { savedSetters.set(name, currentSetter); },
      invokeSaved(name, enabled) { flushSync(() => savedSetters.get(name)(enabled)); },
      remap(entries) { flushSync(() => notifyMemoIdRemapped(new Map(entries))); },
      listenerCount() { return [...listeners.values()].reduce((sum, set) => sum + set.size, 0); },
      unmount() { flushSync(() => root.unmount()); },
    };
    function Fixture({ memoId }) {
      const [enabled, setEnabled] = useArithmeticHintsPreference(memoId);
      currentSetter = setEnabled;
      fixture.renders.push({ scope: getActiveSyncScope(), memoId, enabled });
      return React.createElement("output", { "data-memo-id": memoId ?? "", "data-scope": getActiveSyncScope() ?? "" }, String(enabled));
    }
    fixture.render("scope-a", "memo-a");
    window.fixtureReady = true;
  `;
  const result = await build({
    stdin: { contents: source, resolveDir: fileURLToPath(new URL(".", import.meta.url)), loader: "js" },
    bundle: true,
    write: false,
    format: "esm",
    platform: "browser",
    logLevel: "silent",
    tsconfig: fileURLToPath(new URL("../../../../tsconfig.json", import.meta.url)),
    define: { "process.env.NODE_ENV": '"test"' },
  });
  const bundle = result.outputFiles[0].text;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      return new URL(request.url).pathname === "/fixture.js"
        ? new Response(bundle, { headers: { "content-type": "text/javascript" } })
        : new Response('<!doctype html><html><head><link rel="icon" href="data:,"></head><body><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>', { headers: { "content-type": "text/html" } });
    },
  });
  let browser;
  try {
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext();
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
    await page.goto(`http://127.0.0.1:${server.port}/`);
    await page.waitForFunction(() => window.fixtureReady === true, undefined, { timeout: 10000 });
    return { browser, page, server, errors };
  } catch (error) {
    await browser?.close();
    server.stop(true);
    throw error;
  }
};

describe("arithmetic hints React hook in Chromium", () => {
  // The normal Bun gate does not install browser binaries. Run this fixture with
  // EDGE_EVER_ARITHMETIC_HINTS_BROWSER_TEST=1 after Playwright Chromium is installed.
  const browserTest = process.env.EDGE_EVER_ARITHMETIC_HINTS_BROWSER_TEST === "1" ? test : test.skip;
  browserTest("reads the current note on every render and captures setters by account and note", async () => {
    const { browser, page, server, errors } = await openHookFixture();
    try {
      expect(await page.locator("output").textContent()).toBe("false");
      const transitions = await page.evaluate(() => {
        const f = window.fixture;
        f.set(true);
        f.saveSetter("memo-a");
        const start = f.renders.length;
        f.render("scope-a", "memo-b");
        const noteSwitch = f.renders.slice(start);
        f.set(true);
        const accountStart = f.renders.length;
        f.render("scope-b", "memo-a");
        const accountSwitch = f.renders.slice(accountStart);
        f.invokeSaved("memo-a", false);
        const staleSetter = [f.read("scope-a", "memo-a"), f.read("scope-a", "memo-b"), f.read("scope-b", "memo-a")];
        f.invokeSaved("memo-a", true);
        const keyCount = localStorage.length;
        f.render(null, "memo-a");
        f.set(true);
        const noAccount = document.querySelector("output").textContent;
        f.render("scope-a", null);
        f.set(true);
        const noMemo = document.querySelector("output").textContent;
        const disabledKeyCount = localStorage.length;
        f.render("scope-a", "memo-a");
        return { noteSwitch, accountSwitch, staleSetter, noAccount, noMemo, keyCount, disabledKeyCount };
      });
      expect(transitions.noteSwitch.length).toBeGreaterThan(0);
      expect(transitions.noteSwitch.every((render) => render.memoId === "memo-b" && render.enabled === false)).toBe(true);
      expect(transitions.accountSwitch.length).toBeGreaterThan(0);
      expect(transitions.accountSwitch.every((render) => render.scope === "scope-b" && render.enabled === false)).toBe(true);
      expect(transitions.staleSetter).toEqual([false, true, false]);
      expect(transitions.noAccount).toBe("false");
      expect(transitions.noMemo).toBe("false");
      expect(transitions.disabledKeyCount).toBe(transitions.keyCount);
      await page.reload();
      await page.waitForFunction(() => window.fixtureReady === true);
      expect(await page.locator("output").textContent()).toBe("true");

      const otherTab = await page.context().newPage();
      await otherTab.goto(page.url());
      await otherTab.waitForFunction(() => window.fixtureReady === true);
      await otherTab.evaluate(() => window.fixture.set(false));
      await page.waitForFunction(() => document.querySelector("output").textContent === "false");
      expect(await page.locator("output").textContent()).toBe("false");
      await otherTab.close();

      const remappedRenders = await page.evaluate(() => {
        const f = window.fixture;
        f.render("scope-a", "local-old");
        f.set(true);
        f.saveSetter("old-id");
        const start = f.renders.length;
        f.remap([["local-old", "server-new"]]);
        f.render("scope-a", "server-new");
        const renders = f.renders.slice(start);
        f.invokeSaved("old-id", false);
        return { renders, target: f.read("scope-a", "server-new"), displayed: document.querySelector("output").textContent };
      });
      expect(remappedRenders.renders.length).toBeGreaterThan(0);
      expect(remappedRenders.renders.every((render) => render.enabled)).toBe(true);
      expect(remappedRenders.target).toBe(false);
      expect(remappedRenders.displayed).toBe("false");

      const blocked = await page.evaluate(() => {
        const f = window.fixture;
        Object.defineProperty(window, "localStorage", { get() { throw new Error("storage blocked"); } });
        f.render("scope-a", "blocked-note");
        f.set(true);
        const enabled = document.querySelector("output").textContent;
        f.render("scope-a", "other-note");
        const other = document.querySelector("output").textContent;
        f.unmount();
        return { enabled, other, listeners: f.listenerCount() };
      });
      expect(blocked).toEqual({ enabled: "true", other: "false", listeners: 0 });
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
      server.stop(true);
    }
  }, 30000);
});
