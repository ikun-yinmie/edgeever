import { expect, test } from "bun:test";
const storage = () => { const values = new Map(); return {getItem:k=>values.get(k)??null,setItem:(k,v)=>values.set(k,v),removeItem:k=>values.delete(k)}; };
test("success receipt is one-shot and only claims upgrade for a changed running version", async () => {
 const {recordAnnouncementRefresh,consumeAnnouncementRefresh} = await import("./announcement-notice.ts");
 const store = storage();
 recordAnnouncementRefresh(store,"scope",{version:"1.0.0",revision:"r1"});
 expect(consumeAnnouncementRefresh(store,"other","1.1.0")).toBeNull();
 expect(consumeAnnouncementRefresh(store,"scope","1.0.0")).toMatchObject({kind:"refreshed"});
 expect(consumeAnnouncementRefresh(store,"scope","1.1.0")).toBeNull();
 recordAnnouncementRefresh(store,"scope",{version:"1.0.0",revision:"r2"});
 expect(consumeAnnouncementRefresh(store,"scope","1.1.0")).toEqual({kind:"upgraded",version:"1.1.0"});
});
test("native update receipt survives same-version restarts and a long voluntary download", async () => {
 const {recordAnnouncementRefresh,consumeAnnouncementRefresh} = await import("./announcement-notice.ts");
 const store = storage();
 recordAnnouncementRefresh(store,"native",{version:"1.0.0",revision:"r1"});
 expect(consumeAnnouncementRefresh(store,"native","1.0.0",{native:true})).toBeNull();
 const key = "edgeever.announcement-refresh:native";
 store.setItem(key, JSON.stringify({...JSON.parse(store.getItem(key)),createdAt:Date.now()-24*60*60_000}));
 expect(consumeAnnouncementRefresh(store,"native","1.1.0",{native:true})).toEqual({kind:"upgraded",version:"1.1.0"});
 expect(consumeAnnouncementRefresh(store,"native","1.1.0",{native:true})).toBeNull();
});

test("client updates use installed versions, not server revisions", async () => {
 const {isAnnouncementClientUpdateNeeded} = await import("./announcement-notice.ts");
 expect(isAnnouncementClientUpdateNeeded("1.0.0","1.1.0")).toBe(true);
 expect(isAnnouncementClientUpdateNeeded("1.1.0","1.1.0")).toBe(false);
 expect(isAnnouncementClientUpdateNeeded("2.0.0","1.1.0")).toBe(false);
 expect(isAnnouncementClientUpdateNeeded("1.0.0",null)).toBe(false);
});
