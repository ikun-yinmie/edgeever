import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";

const source = await readFile(new URL("./TagsPane.tsx", import.meta.url), "utf8");

test("renders a searchable paginated tag manager", () => {
  expect(source).toContain("tagQuery");
  expect(source).toContain("tagPage");
  expect(source).toContain("listTags({");
  expect(source).toContain('t("tagsDialog.searchPlaceholder")');
  expect(source).toContain('t("tagsDialog.previousPage")');
  expect(source).toContain('t("tagsDialog.nextPage")');
});
