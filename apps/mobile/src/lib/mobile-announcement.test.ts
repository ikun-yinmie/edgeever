import { expect, test } from "bun:test";

const load = async (): Promise<Record<string, any>> => import("./mobile-announcement").catch(() => ({}));
const notice = { revision: "r1", title: "Notice", content: "<script>plain text</script>\nKeep editing", clientVersion: null, updatedAt: "2026-12-09T00:00:00Z" };

test("announcement polling coalesces requests, honors null and dismisses only the current revision", async () => {
  const { createMobileAnnouncementController } = await load();
  expect(createMobileAnnouncementController).toBeFunction();
  let resolve!: (value: { announcement: typeof notice | null }) => void;
  let calls = 0;
  const states: any[] = [];
  const controller = createMobileAnnouncementController({
    fetchAnnouncement: () => { calls++; return new Promise((done) => { resolve = done; }); },
    onChange: (state: any) => states.push(state),
  });
  const first = controller.refresh();
  const second = controller.refresh();
  expect(calls).toBe(1);
  resolve({ announcement: notice });
  await Promise.all([first, second]);
  expect(states.at(-1).announcement).toEqual(notice);
  controller.dismiss();
  expect(states.at(-1).visible).toBe(false);
  const again = controller.refresh();
  resolve({ announcement: notice });
  await again;
  expect(states.at(-1).visible).toBe(false);
  const changed = controller.refresh();
  resolve({ announcement: { ...notice, revision: "r2" } });
  await changed;
  expect(states.at(-1).visible).toBe(true);
  const hidden = controller.refresh();
  resolve({ announcement: null });
  await hidden;
  expect(states.at(-1).announcement).toBeNull();
  expect(states.at(-1).visible).toBe(false);
});

test.each([
  ["1.2.3", null, false], ["1.2.3", "1.2.3", false], ["1.3.0", "1.2.3", false],
  ["1.2.3", "1.3.0", true], [null, "1.3.0", false], ["1.2.3", "https://evil.invalid/app.apk", false],
  ["1.2.3", " 1.3.0", false], ["1.2.3", "1.3.0\n", false],
])("client prompt compares only actual local %s with explicit client target %s", async (current, target, expected) => {
  const { isMobileClientUpdateNeeded } = await load();
  expect(isMobileClientUpdateNeeded).toBeFunction();
  expect(isMobileClientUpdateNeeded(current, target)).toBe(expected);
});

test("only stable canonical X.Y.Z targets may suggest a client update", async () => {
  const { isMobileClientUpdateNeeded } = await load();
  for (const target of ["1.3.0-beta.1", "1.3.0+build.2", "v1.3.0", "01.3.0"]) {
    expect(isMobileClientUpdateNeeded("1.2.3", target)).toBe(false);
  }
});

test("disposing a notice controller ignores late responses and future refreshes", async () => {
  const { createMobileAnnouncementController } = await load();
  let resolve!: (value: { announcement: typeof notice }) => void;
  const states: any[] = [];
  const controller = createMobileAnnouncementController({
    fetchAnnouncement: () => new Promise((done) => { resolve = done; }),
    onChange: (state: any) => states.push(state),
  });
  const request = controller.refresh();
  expect(controller.dispose).toBeFunction();
  controller.dispose();
  const count = states.length;
  resolve({ announcement: notice });
  await request;
  await controller.refresh();
  expect(states).toHaveLength(count);
});

test("a failed announcement read retains content and retry recovers without an upgrade claim", async () => {
  const { createMobileAnnouncementController } = await load();
  const states: any[] = [];
  let fail = false;
  const controller = createMobileAnnouncementController({
    fetchAnnouncement: async () => { if (fail) throw new Error("offline"); return { announcement: notice }; },
    onChange: (state: any) => states.push(state),
  });
  await controller.refresh();
  fail = true;
  await controller.refresh();
  expect(states.at(-1)).toMatchObject({ announcement: notice, error: true, refreshing: false });
  fail = false;
  await controller.refresh();
  expect(states.at(-1)).toMatchObject({ error: false, refreshing: false });
});
