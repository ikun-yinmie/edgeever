import { test, expect } from "bun:test";
import { translateMobileText } from "./mobile-locale";

// These are the six labels exposed by NotesActionsModal. Exercise the real
// translator; the component host fixture intentionally stubs LocalizedText.
const choices = [
  ["updated-desc", "最近更新", "Recently updated", "最近の更新"],
  ["updated-asc", "最早更新", "Oldest updated", "更新が古い順"],
  ["created-desc", "最近创建", "Recently created", "作成が新しい順"],
  ["created-asc", "最早创建", "Oldest created", "作成が古い順"],
  ["title-asc", "标题 A-Z", "Title A-Z", "タイトル A-Z"],
  ["title-desc", "标题 Z-A", "Title Z-A", "タイトル Z-A"],
] as const;

for (const [mode, chinese, english, japanese] of choices) {
  for (const [locale, expected] of [["zh-CN", chinese], ["en-US", english], ["ja", japanese]] as const) {
    test(`${mode} has its exact ${locale} label through translateMobileText`, () => {
      expect(translateMobileText(chinese, locale)).toBe(expected);
    });
  }
}
