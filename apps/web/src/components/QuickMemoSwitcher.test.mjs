import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";

const source = await readFile(new URL("./QuickMemoSwitcher.tsx", import.meta.url), "utf8");

test("offers tags as an independent advanced search field", () => {
  expect(source).toContain('"searchTags"');
  expect(source).toContain('"tagsField"');
  expect(source).toContain("searchTags: false");
  expect(source).toContain("searchTags: mode === \"search\"");
});
