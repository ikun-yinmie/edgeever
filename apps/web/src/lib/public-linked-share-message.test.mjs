import { describe, expect, test } from "bun:test";
import { formatPublicLinkedShareMessage } from "./public-linked-share-message";

describe("unshared linked-note message", () => {
  const values = { memoTitle: "项目计划", authorName: "分享者" };

  test("uses the localized default for an unset or empty template", () => {
    for (const template of [null, "", "  \n "]) {
      expect(formatPublicLinkedShareMessage(template, values, "默认提示")).toBe("默认提示");
    }
  });

  test("replaces supported placeholders while preserving custom text and line breaks", () => {
    expect(formatPublicLinkedShareMessage(" 《{memoTitle}》尚未分享。\n请联系{authorName}。{memoTitle} ", values, "默认提示"))
      .toBe("《项目计划》尚未分享。\n请联系分享者。项目计划");
  });

  test("does not interpret replacement values or unsupported placeholders", () => {
    expect(formatPublicLinkedShareMessage("{memoTitle}：{authorName} {email}", {
      memoTitle: "{authorName} $& <script>example</script>",
      authorName: "Someone",
    }, "Default"))
      .toBe("{authorName} $& <script>example</script>：Someone {email}");
  });
});
