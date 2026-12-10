import { expect, test } from "bun:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const load = async () => {
  const built = await Bun.build({entrypoints:[fileURLToPath(new URL("./mobile-drafts.ts",import.meta.url))],target:"bun",format:"esm",write:false,
    plugins:[{name:"draft-storage",setup(build){
      build.onResolve({filter:/^@react-native-async-storage\/async-storage$/},()=>({path:"storage",namespace:"fixture"}));
      build.onLoad({filter:/.*/,namespace:"fixture"},()=>({loader:"js",contents:`export default globalThis.__updateDraftStorage;`}));
    }}]});
  if(!built.success)throw new Error(built.logs.map(String).join("\n"));
  const directory = mkdtempSync(join(tmpdir(), "edgeever-update-drafts-"));
  try {
    const file = join(directory, "drafts.mjs");
    writeFileSync(file, await built.outputs[0]!.text());
    return await import(pathToFileURL(file).href);
  } finally { rmSync(directory, { recursive: true, force: true }); }
};

test("update draft scan covers persisted edits and isolates current instance new drafts",async()=>{
  const values = new Map<string,string>();
  (globalThis as any).__updateDraftStorage={
    getAllKeys:async()=>[...values.keys()],getItem:async(key:string)=>values.get(key)??null,
    setItem:async(key:string,value:string)=>{values.set(key,value);},removeItem:async(key:string)=>{values.delete(key);},
  };
  try {
    const drafts=await load();
    expect(drafts.hasMobileLocalDrafts).toBeFunction();
    const scope="https://one.invalid:user";
    const belongs=async(id:string)=>id==="memo-one";
    const draft={memoId:"memo-one",expectedRevision:1,title:"Draft",contentMarkdown:"unsaved",notebookId:"nb",tagsText:"",updatedAt:"now"};
    expect(await drafts.hasMobileLocalDrafts(scope,belongs)).toBe(false);
    await drafts.writeMobileMemoDraft({...draft,memoId:"memo-other"});
    expect(await drafts.hasMobileLocalDrafts(scope,belongs)).toBe(false);
    await drafts.writeMobileMemoDraft(draft);
    expect(await drafts.hasMobileLocalDrafts(scope,belongs)).toBe(true);
    await drafts.clearMobileMemoDraft("memo-one");
    await drafts.writeMobileNewMemoDraft("other",draft);
    expect(await drafts.hasMobileLocalDrafts(scope,belongs)).toBe(false);
    await drafts.writeMobileNewMemoDraft(scope,draft);
    expect(await drafts.hasMobileLocalDrafts(scope,belongs)).toBe(true);
  } finally { delete (globalThis as any).__updateDraftStorage; }
});
