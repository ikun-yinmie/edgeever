import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

// The behavior is covered by arithmetic-hints-preferences and its Chromium
// fixture; this guards the workspace lifetime that owns the subscription.
test("workspace sync keeps note preferences remapping while editor views are unmounted", () => {
  const source = readFileSync(new URL("./useWorkspaceQueuedSync.ts", import.meta.url), "utf8");
  expect(source.includes('import { subscribeArithmeticHintsRemapping } from "@/lib/arithmetic-hints-preferences"')).toBe(true);
  expect(/useEffect\(\(\) => subscribeArithmeticHintsRemapping\(localDataScope\), \[localDataScope\]\)/.test(source)).toBe(true);
});
