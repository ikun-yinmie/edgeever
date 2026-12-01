import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createInstance } from "i18next";
import { enUS } from "../../../../../packages/shared/src/i18n/en-US.ts";
import { ja } from "../../../../../packages/shared/src/i18n/ja.ts";
import { zhCN } from "../../../../../packages/shared/src/i18n/zh-CN.ts";

const source = readFileSync(new URL("./MessagesSettingsCard.tsx", import.meta.url), "utf8");

describe("admin share message settings card", () => {
  test("edits both messages and keeps each textarea limited to 500 characters", () => {
    expect(source.match(/<textarea\b/g)).toHaveLength(2);
    expect(source.match(/maxLength=\{500\}/g)).toHaveLength(2);
    for (const field of ["shareMissingMessage", "shareLinkedMissingMessage"]) {
      expect(source).toContain(`label={t("adminConsole.${field}")}`);
      expect(source).toContain(`update({ ${field}: event.target.value || null })`);
      expect(source).toContain(`value={draft.${field} ?? ""}`);
      expect(source).toContain(`t("adminConsole.${field}Hint")`);
    }
  });

  test("saves only the two rendered message fields", () => {
    const savePayload = source.match(/onSave=\{\(\) => save\(\{([\s\S]*?)\}\)\}/)?.[1];
    expect(savePayload).toBeDefined();
    expect(savePayload.match(/\b\w+(?=:)/g)).toEqual(["shareMissingMessage", "shareLinkedMissingMessage"]);
    expect(savePayload).toContain("shareMissingMessage: draft.shareMissingMessage");
    expect(savePayload).toContain("shareLinkedMissingMessage: draft.shareLinkedMissingMessage");
  });

  test.each([["zh-CN", zhCN], ["en-US", enUS], ["ja", ja]])("preserves admin placeholders and interpolates public copy in %s", async (locale, catalog) => {
    const i18n = createInstance();
    await i18n.init({ lng: locale, resources: { [locale]: { translation: catalog } } });
    const placeholder = i18n.t("adminConsole.shareLinkedMissingMessagePlaceholder");
    expect(placeholder).toContain("{memoTitle}");
    expect(placeholder).toContain("{authorName}");
    expect(placeholder).not.toContain("{{");
    const hint = i18n.t("adminConsole.shareLinkedMissingMessageHint");
    expect(hint).toContain("{memoTitle}");
    expect(hint).toContain("{authorName}");
    const publicMessage = i18n.t("sharing.linkedUnavailableHint", { memoTitle: "Linked note", authorName: "Alice" });
    expect(publicMessage).toContain("Linked note");
    expect(publicMessage).toContain("Alice");
    expect(publicMessage).not.toContain("{memoTitle}");
    expect(publicMessage).not.toContain("{authorName}");
    for (const key of ["linkedUnavailableTitle", "linkedAuthorFallback", "linkedContactEmail", "linkedBackToSource", "independentShareHint", "keepIndependent", "linkedRevokeHint"]) {
      expect(i18n.exists(`sharing.${key}`)).toBe(true);
    }
  });
});
