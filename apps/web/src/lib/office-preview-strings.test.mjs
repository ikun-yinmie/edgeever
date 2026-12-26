import { describe, expect, test } from "bun:test";
import {
  detectOfficePreviewLocale,
  getOfficePreviewStrings,
  matchOfficePreviewLocale,
} from "./office-preview-strings.ts";

describe("office preview standalone strings", () => {
  test("matches supported locale tags", () => {
    expect(matchOfficePreviewLocale("zh-Hans")).toBe("zh-CN");
    expect(matchOfficePreviewLocale("en_GB")).toBe("en-US");
    expect(matchOfficePreviewLocale("ja-JP")).toBe("ja");
    expect(matchOfficePreviewLocale("fr-FR")).toBeNull();
  });

  test("prefers stored app locale, then browser languages", () => {
    expect(detectOfficePreviewLocale(["en-US", "zh-CN"], ["ja-JP"])).toBe("en-US");
    expect(detectOfficePreviewLocale([null, "ja"], ["zh-CN"])).toBe("ja");
    expect(detectOfficePreviewLocale([], ["fr-FR,zh-CN;q=0.8"])).toBe("zh-CN");
    expect(detectOfficePreviewLocale([], ["fr-FR"])).toBe("en-US");
    expect(detectOfficePreviewLocale([], [])).toBe("zh-CN");
  });

  test("formats truncation and sheet labels", () => {
    const zh = getOfficePreviewStrings("zh-CN");
    expect(zh.truncated(500, 60)).toContain("500");
    expect(zh.sheetLabel("Sheet1")).toBe("工作表：Sheet1");
    expect(getOfficePreviewStrings("ja").emptySheet).toContain("ありません");
  });
});
