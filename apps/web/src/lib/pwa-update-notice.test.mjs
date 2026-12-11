import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { hasUnseenDeployedUpdate, markDeployedUpdateSeen } from "./pwa-update-notice";

const values = new Map();
let originalWindow;

beforeEach(() => {
  originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  values.clear();
  globalThis.window = {
    dispatchEvent: () => true,
    localStorage: {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => values.set(key, String(value)),
    },
  };
});

afterEach(() => {
  if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
  else delete globalThis.window;
});

test("PWA activation waits for controller handoff and never reloads on its own", async () => {
  const { activateWaitingServiceWorker } = await import("./pwa-update-notice");
  const events = new EventTarget();
  const messages = [];
  const waiting = {postMessage: message => {messages.push(message); queueMicrotask(() => events.dispatchEvent(new Event("controllerchange")));}};
  await activateWaitingServiceWorker({waiting}, events, 100);
  expect(messages).toEqual([{type:"SKIP_WAITING"}]);
  await expect(activateWaitingServiceWorker({waiting:{postMessage:()=>{}}}, events, 5)).rejects.toThrow();
});
test("an already downloaded waiting worker is applied without another network update check", async () => {
  const { activateWaitingServiceWorker } = await import("./pwa-update-notice");
  const main = readFileSync(new URL("../main.tsx", import.meta.url), "utf8");
  const body = main.match(/registerServiceWorkerApplication\(async \(\) => \{([\s\S]*?)\n      \}\);/)?.[1];
  expect(body).toBeDefined();
  const events = new EventTarget();
  let checks = 0, applications = 0;
  const registration = {
    update: async () => { checks++; throw new Error("Network check unavailable"); },
    installing: null,
    waiting: { postMessage: () => { applications++; queueMicrotask(() => events.dispatchEvent(new Event("controllerchange"))); } },
  };
  // Execute the actual registered production callback, with only browser and
  // network boundaries replaced. A ready worker must not require the network.
  const callback = new Bun.Transpiler({ loader: "ts" }).transformSync(`async function apply() {${body}}`);
  const apply = new Function("registration", "navigator", "window", "activateWaitingServiceWorker", `${callback}; return apply();`);
  await apply(registration, { serviceWorker: events }, globalThis, activateWaitingServiceWorker);
  expect(checks).toBe(0);
  expect(applications).toBe(1);
});

test("all reload-capable entry points join the safe guard", () => {
  const main = readFileSync(new URL("../main.tsx", import.meta.url), "utf8");
  const config = readFileSync(new URL("../../vite.config.ts", import.meta.url), "utf8");
  expect(config).toContain('registerType: "prompt"');
  expect(main.match(/onNeedReload\(\) \{([\s\S]*?)\n    \}/)?.[1]).not.toContain("location.reload");
  expect(readFileSync(new URL("../mobile-edit.tsx", import.meta.url), "utf8")).toContain("InstanceAnnouncementNotice");
  expect(readFileSync(new URL("../components/MobileStandaloneTiptapEditor.tsx", import.meta.url), "utf8")).toContain("registerEditorUpdateFlush");
  expect(readFileSync(new URL("../components/DiagramEditorPane.tsx", import.meta.url), "utf8")).toContain("registerEditorUpdateFlush");
});
describe("deployed update notice", () => {
  test("uses the first observed release as a read baseline", () => {
    expect(hasUnseenDeployedUpdate("v1.0.0")).toBe(false);
    expect(hasUnseenDeployedUpdate("v1.0.0")).toBe(false);
  });

  test("stays visible after the formal release changes until the user views it", () => {
    expect(hasUnseenDeployedUpdate("v1.0.0")).toBe(false);
    expect(hasUnseenDeployedUpdate("v1.1.0")).toBe(true);
    expect(hasUnseenDeployedUpdate("v1.1.0")).toBe(true);

    markDeployedUpdateSeen("v1.1.0");
    expect(hasUnseenDeployedUpdate("v1.1.0")).toBe(false);
  });

  test("tracks each connected instance independently", () => {
    expect(hasUnseenDeployedUpdate("v1.0.0", "https://first.example.com")).toBe(false);
    expect(hasUnseenDeployedUpdate("v2.0.0", "https://second.example.com")).toBe(false);
    expect(hasUnseenDeployedUpdate("v1.1.0", "https://first.example.com")).toBe(true);
    expect(hasUnseenDeployedUpdate("v2.0.0", "https://second.example.com")).toBe(false);
  });
});
