import { expect, test } from "bun:test";
import { chromium } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(new URL("../../../../package.json", import.meta.url));

// Real React mounts and effects, DOM hosts in place of Android native views.
// This does not replace USB-device verification.
test("mounted announcement is nonblocking, revision-aware and polls on 60s/focus without locale races", async () => {
  const component = new URL("../components/MobileAnnouncement.tsx", import.meta.url);
  expect(await Bun.file(component).exists()).toBe(true);
  const modules: Record<string, string> = {
    "react-native": `import React from "react";
      const h = globalThis.__notice;
      export const View = ({children, ...p}) => React.createElement("div", {"data-testid": p.testID}, children);
      export const Text = ({children}) => React.createElement("span", {style:{whiteSpace:"pre-wrap"}}, children);
      export const ScrollView = View;
      export const Pressable = ({children,onPress,disabled,accessibilityLabel}) => React.createElement("button", {onClick:onPress,disabled,"aria-label":accessibilityLabel}, children);
      export const StyleSheet = {create:x=>x,absoluteFillObject:{}};
      export const AppState = {currentState:"active",addEventListener(event,cb){(h.listeners[event]??=[]).push(cb);return {remove(){h.listeners[event]=h.listeners[event].filter(x=>x!==cb);}};}};`,
    "react-native-safe-area-context": `export const useSafeAreaInsets = () => ({top:0,bottom:0,left:0,right:0});`,
    "../lib/mobile-theme": `export const useMobileTheme=()=>({resolvedTheme:"light"}); export const resolveMobileThemeStyles=x=>x;`,
    "../lib/session": `export const useSession=()=>({client:globalThis.__notice.client,session:{baseUrl:"https://one.invalid",user:{id:"one"}}});`,
    "../lib/mobile-locale": `export const useMobileLocale=()=>({resolvedLocale:globalThis.__notice.locale});`,
    "../lib/mobile-update": `export const useMobileUpdate=()=>({installedVersion:"1.2.3",status:"idle",checkForUpdate:async()=>{globalThis.__notice.updates++;}});`,
  };
  const result = await Bun.build({
    entrypoints: ["notice-fixture"], target: "browser", format: "iife", write: false,
    plugins: [{ name: "notice-native-boundaries", setup(build) {
      build.onResolve({filter:/^react(?:-dom)?(?:\/|$)/}, ({path})=>({path:require.resolve(path)}));
      build.onResolve({filter:/^notice-fixture$/}, () => ({path:"entry",namespace:"fixture"}));
      build.onResolve({filter:/^\.\/MobileAnnouncement$/}, () => ({path:fileURLToPath(component)}));
      build.onLoad({filter:/.*/,namespace:"fixture"}, () => ({loader:"tsx",resolveDir:fileURLToPath(new URL("../components/", import.meta.url)),contents:`
        import React from "react"; import {createRoot} from "react-dom/client";
        import {MobileAnnouncement} from "./MobileAnnouncement";
        const h=globalThis.__notice; const root=createRoot(document.getElementById("root"));
        h.render=()=>root.render(<><input id="editor" defaultValue="unsaved note"/><MobileAnnouncement/></>);
        h.unmount=()=>root.unmount();h.render();`}));
      build.onResolve({filter:/^(react-native|react-native-safe-area-context|\.\.\/lib\/(mobile-theme|session|mobile-locale|mobile-update))$/}, ({path})=>({path,namespace:"native"}));
      build.onLoad({filter:/.*/,namespace:"native"}, ({path})=>({loader:"tsx",contents:modules[path],resolveDir:fileURLToPath(new URL("../../", import.meta.url))}));
    }}],
  });
  if (!result.success) throw new Error(result.logs.map(String).join("\n"));
  const browser = await chromium.launch({headless:true});
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(4000);
    page.on("pageerror", (error) => console.error("announcement fixture:", error.message));
    await page.setContent('<div id="root"></div>');
    await page.evaluate(() => {
      const h = (globalThis as any).__notice = {locale:"en-US",listeners:{},updates:0,calls:0,pending:[],timers:new Map(),intervals:[]};
      h.client={getInstanceAnnouncement(){h.calls++;return new Promise(resolve=>h.pending.push(resolve));}};
      window.setInterval=((cb:()=>void,ms:number)=>{h.intervals.push(ms);h.timers.set(h.intervals.length,cb);return h.intervals.length;}) as any;
      window.clearInterval=((id:number)=>h.timers.delete(id)) as any;
      h.reply=(announcement:any)=>h.pending.shift()({announcement});
      h.tick=()=>{for(const cb of h.timers.values())cb();};
      h.focus=()=>{for(const cb of h.listeners.change??[])cb("active");for(const cb of h.listeners.focus??[])cb();};
    });
    await page.addScriptTag({content:await result.outputs[0]!.text()});
    await page.waitForFunction(()=>(globalThis as any).__notice.calls===1);
    await page.evaluate(()=>{const h=(globalThis as any).__notice;h.locale="ja";h.render();h.tick();h.focus();});
    expect(await page.evaluate(()=>(globalThis as any).__notice.calls)).toBe(1);
    const notice={revision:"r1",title:"Notice",content:"<script>window.compromised=true</script>\nKeep editing",clientVersion:"1.3.0",updatedAt:"2026-12-09T00:00:00Z"};
    await page.evaluate(n=>(globalThis as any).__notice.reply(n),notice);
    await page.getByRole("button",{name:"後で",exact:true}).waitFor();
    expect(await page.locator("body").innerText()).toContain(notice.content);
    expect(await page.locator("#root script").count()).toBe(0);
    expect(await page.evaluate(()=>(globalThis as any).compromised)).toBeUndefined();
    await page.locator("#editor").fill("draft kept while notice is visible");
    await page.getByRole("button",{name:"クライアントの更新を確認",exact:true}).click();
    expect(await page.evaluate(()=>(globalThis as any).__notice.updates)).toBe(1);
    await page.getByRole("button",{name:"後で",exact:true}).click();
    expect(await page.locator("#editor").inputValue()).toBe("draft kept while notice is visible");
    await page.evaluate(()=>{const h=(globalThis as any).__notice;h.tick();});
    await page.waitForFunction(()=>(globalThis as any).__notice.calls===2);
    await page.evaluate(n=>(globalThis as any).__notice.reply(n),notice);
    await page.waitForFunction(()=>(globalThis as any).__notice.pending.length===0);
    expect(await page.getByRole("button",{name:"後で",exact:true}).count()).toBe(0);
    await page.evaluate(()=>{(globalThis as any).__notice.focus();});
    await page.waitForFunction(()=>(globalThis as any).__notice.calls===3);
    await page.evaluate(n=>(globalThis as any).__notice.reply({...n,revision:"r2",clientVersion:null}),notice);
    await page.getByRole("button",{name:"後で",exact:true}).waitFor();
    expect(await page.getByRole("button",{name:"クライアントの更新を確認",exact:true}).count()).toBe(0);
    await page.evaluate(()=>{(globalThis as any).__notice.tick();});
    await page.waitForFunction(()=>(globalThis as any).__notice.calls===4);
    await page.evaluate(()=>(globalThis as any).__notice.reply(null));
    await page.getByRole("button",{name:"後で",exact:true}).waitFor({state:"detached"});
    expect(await page.evaluate(()=>(globalThis as any).__notice.intervals)).toEqual([60000]);
    await page.evaluate(()=>(globalThis as any).__notice.unmount());
    expect(await page.evaluate(()=>{const h=(globalThis as any).__notice;return {timers:h.timers.size,listeners:Object.values(h.listeners).flat().length};})).toEqual({timers:0,listeners:0});
  } finally { await browser.close(); }
},30000);
