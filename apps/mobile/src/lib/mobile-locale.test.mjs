import { describe, expect, test } from "bun:test";
import { translateMobileText } from "./mobile-locale.tsx";

describe("mobile locale translation", () => {
  test("keeps Chinese copy unchanged for the Chinese locale", () => {
    expect(translateMobileText("正在同步笔记", "zh-CN")).toBe("正在同步笔记");
  });

  test("names the independent canvas note consistently in all three locales", () => {
    expect(translateMobileText("画布笔记", "zh-CN")).toBe("画布笔记");
    expect(translateMobileText("画布笔记", "en-US")).toBe("Canvas note");
    expect(translateMobileText("画布笔记", "ja")).toBe("キャンバスノート");
  });

  test("translates mobile-only static copy", () => {
    expect(translateMobileText("正在同步笔记", "en-US")).toBe("Syncing your notes");
    expect(translateMobileText("从相册选择", "en-US")).toBe("Choose from library");
    expect(translateMobileText("正在同步笔记", "ja")).toBe("ノートを同期しています");
    expect(translateMobileText("从相册选择", "ja")).toBe("ライブラリから選ぶ");
    expect(translateMobileText("进行中", "en-US")).toBe("In progress");
    expect(translateMobileText("无状态", "ja")).toBe("状態なし");
  });

  test.each([
    ["本地草稿版本冲突", "Local draft version conflict", "ローカル下書きのバージョンが競合しています"],
    ["编辑器内容确认超时", "Editor content acknowledgement timed out", "エディター内容の確認がタイムアウトしました"],
  ])("translates safe-update error %s through the production translator", (source, english, japanese) => {
    expect(translateMobileText(source, "zh-CN")).toBe(source);
    expect(translateMobileText(source, "en-US")).toBe(english);
    expect(translateMobileText(source, "ja")).toBe(japanese);
  });

  test("prefers specific mobile-only templates over broader templates", () => {
    expect(translateMobileText("已加载 12 / 40 条笔记", "en-US")).toBe("Loaded 12 of 40 notes");
    expect(translateMobileText("筛选：Pinned · 3 条", "en-US")).toBe("Filter: Pinned · 3 notes");
  });

  test("prefers specific shared templates over broader mobile-only templates", () => {
    expect(translateMobileText("永久删除 3 条笔记", "en-US")).toBe("Delete 3 notes permanently");
    expect(translateMobileText("当前：Inbox，3 条笔记", "en-US")).toBe("Current: Inbox, 3 notes");
  });
});
