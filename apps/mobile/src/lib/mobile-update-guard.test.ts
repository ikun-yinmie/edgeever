import { expect, test } from "bun:test";
import { chromium } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
const require = createRequire(new URL("../../../../package.json", import.meta.url));

test("mounted workspace guards use latest editor/draft state, keep editing and release ownership on unmount", async () => {
  const hook = new URL("../hooks/useMobileClientUpdateGuard.ts", import.meta.url);
  expect(await Bun.file(hook).exists()).toBe(true);
  const result = await Bun.build({entrypoints:["guard-fixture"],target:"browser",format:"iife",write:false,
    plugins:[{name:"mounted-guard",setup(build){
      build.onResolve({filter:/^react(?:-dom)?(?:\/|$)/},({path})=>({path:require.resolve(path)}));
      build.onResolve({filter:/^guard-fixture$/},()=>({path:"entry",namespace:"fixture"}));
      build.onResolve({filter:/^guard-hooks$/},()=>({path:fileURLToPath(hook)}));
      build.onResolve({filter:/^update-safety$/},()=>({path:fileURLToPath(new URL("./mobile-update-safety.ts",import.meta.url))}));
      build.onLoad({filter:/.*/,namespace:"fixture"},()=>({loader:"tsx",resolveDir:fileURLToPath(new URL("../../",import.meta.url)),contents:`
        import React from "react";import {createRoot} from "react-dom/client";
        import {useMobileClientUpdateGuard,useMobileUpdateEditor} from "guard-hooks";
        import {mobileClientUpdateSafety as safety} from "update-safety";
        const h=globalThis.__guard;
        function Editor(){useMobileUpdateEditor(h.active,async()=>{h.events.push("flush");h.draft="latest body/title";});return <input id="editor" defaultValue="unsaved body"/>;}
        function Workspace(){useMobileClientUpdateGuard({
          hasActiveEditor:()=>h.active||safety.hasActiveEditor(),
          flushActiveEditor:()=>safety.flushActiveEditors(),
          hasLocalDrafts:async()=>h.durable,
          verifyOnline:async()=>{h.events.push("online");if(h.offline)throw Error("offline");},
          syncAllPending:async()=>{h.events.push("sync");},
          readSummary:async()=>h.summary,
        });return <Editor/>;}
        const root=createRoot(document.getElementById("root"));
        h.prepare=()=>safety.prepare();h.render=()=>root.render(<Workspace/>);h.unmount=()=>root.unmount();h.render();`}));
    }}]});
  if(!result.success)throw new Error(result.logs.map(String).join("\n"));
  const browser=await chromium.launch({headless:true});
  try{
    const page=await browser.newPage();page.setDefaultTimeout(4000);
    await page.setContent('<div id="root"></div>');
    await page.evaluate(()=>{(globalThis as any).__guard={active:true,durable:false,events:[],summary:{total:0,pending:0,syncing:0,conflict:0,error:0}};});
    await page.addScriptTag({content:await result.outputs[0]!.text()});
    await page.locator("#editor").waitFor();
    await page.waitForFunction(()=>(globalThis as any).__guard.prepare);
    // Let real mounted effects attach, without using SSR as lifecycle evidence.
    await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
    expect(await page.evaluate(()=>(globalThis as any).__guard.prepare())).toBe("pending");
    expect(await page.evaluate(()=>(globalThis as any).__guard.events)).toEqual(["flush"]);
    expect(await page.locator("#editor").inputValue()).toBe("unsaved body");
    await page.evaluate(()=>{const h=(globalThis as any).__guard;h.active=false;h.render();});
    await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
    expect(await page.evaluate(()=>(globalThis as any).__guard.prepare())).toBeNull();
    expect(await page.evaluate(()=>(globalThis as any).__guard.events)).toEqual(["flush","online","sync"]);
    await page.evaluate(()=>{const h=(globalThis as any).__guard;h.summary={...h.summary,total:1,conflict:1};});
    expect(await page.evaluate(()=>(globalThis as any).__guard.prepare())).toBe("conflict");
    await page.evaluate(()=>{const h=(globalThis as any).__guard;h.summary={total:0,pending:0,syncing:0,conflict:0,error:0};h.durable=true;});
    expect(await page.evaluate(()=>(globalThis as any).__guard.prepare())).toBe("pending");
    await page.evaluate(()=>{const h=(globalThis as any).__guard;h.durable=false;h.offline=true;});
    expect(await page.evaluate(()=>(globalThis as any).__guard.prepare())).toBe("offline");
    await page.evaluate(()=>(globalThis as any).__guard.unmount());
    expect(await page.evaluate(()=>(globalThis as any).__guard.prepare())).toBe("pending");
  }finally{await browser.close();}
},30000);
