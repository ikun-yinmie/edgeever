import { describe, expect, test } from "bun:test";
import { createInstance } from "i18next";
import { readFileSync } from "node:fs";
import { enUS } from "../../../../../packages/shared/src/i18n/en-US.ts";
import { ja } from "../../../../../packages/shared/src/i18n/ja.ts";
import { zhCN } from "../../../../../packages/shared/src/i18n/zh-CN.ts";

const load = () => import("./announcement-settings.ts");
const valid = {
  announcementEnabled: true, announcementTitle: " Update ",
  announcementContent: " New features\nare ready. ", announcementClientVersion: "1.2.3",
  announcementRefreshToastSeconds: 10, releaseNoticeEnabled: true,
};

describe("announcement admin draft", () => {
  test("saves only the rendered announcement fields, preserving line breaks", async () => {
    const { getAnnouncementSettingsPayload } = await load();
    expect(getAnnouncementSettingsPayload({ ...valid, siteName: "Unrelated", smtpPassword: "not-to-be-sent", announcementRevision: "server-owned" })).toEqual({
      announcementEnabled: true, announcementTitle: "Update",
      announcementContent: "New features\nare ready.", announcementClientVersion: "1.2.3",
      announcementRefreshToastSeconds: 10, releaseNoticeEnabled: true,
    });
  });
  test("allows an empty hidden draft and treats a blank target version as ordinary notice", async () => {
    const { getAnnouncementSettingsError, getAnnouncementSettingsPayload } = await load();
    const draft = { ...valid, announcementEnabled: false, announcementContent: "  ", announcementClientVersion: "  " };
    expect(getAnnouncementSettingsError(draft)).toBeNull();
    expect(getAnnouncementSettingsPayload(draft).announcementClientVersion).toBeNull();
  });
  test("does not publish an empty announcement", async () => {
    const { getAnnouncementSettingsError } = await load();
    expect(getAnnouncementSettingsError({ ...valid, announcementContent: " \n " })).toBe("adminConsole.announcementContentRequired");
  });
  test.each(["v1.2.3", "1.2", "01.2.3", "1.2.3-beta", "1.2.3 <script>"])("rejects invalid target %s without silently changing it", async (version) => {
    const { getAnnouncementSettingsError } = await load();
    expect(getAnnouncementSettingsError({ ...valid, announcementClientVersion: version })).toBe("adminConsole.announcementVersionInvalid");
  });
  test("enforces the backend text limits", async () => {
    const { getAnnouncementSettingsError } = await load();
    expect(getAnnouncementSettingsError({ ...valid, announcementTitle: "x".repeat(121) })).toBe("adminConsole.announcementTitleTooLong");
    expect(getAnnouncementSettingsError({ ...valid, announcementContent: "x".repeat(5001) })).toBe("adminConsole.announcementContentTooLong");
    expect(getAnnouncementSettingsError({ ...valid, announcementTitle: "x".repeat(120), announcementContent: "x".repeat(5000) })).toBeNull();
  });
  test("accepts only whole toast durations from 1 to 60 seconds", async () => {
    const { getAnnouncementSettingsError } = await load();
    for (const seconds of [1, 5, 10, 60]) {
      expect(getAnnouncementSettingsError({ ...valid, announcementRefreshToastSeconds: seconds })).toBeNull();
    }
    for (const seconds of [0, -1, 61, 2.5, Number.NaN]) {
      expect(getAnnouncementSettingsError({ ...valid, announcementRefreshToastSeconds: seconds }))
        .toBe("adminConsole.announcementRefreshToastSecondsInvalid");
    }
  });
});

describe("announcement settings reachability and copy", () => {
  test("has a separate accessible admin tab and private partial save", () => {
    const source = readFileSync(new URL("../AdminConsolePane.tsx", import.meta.url), "utf8");
    expect(source).toContain('case "announcement":');
    expect(source).toContain("<AnnouncementSettingsCard />");
    const card = readFileSync(new URL("./AnnouncementSettingsCard.tsx", import.meta.url), "utf8");
    expect(card).toContain("getAnnouncementSettingsPayload(draft)");
    expect(card).toContain("getAnnouncementSettingsError(draft)");
    expect(card).toContain('aria-labelledby="announcement-visible-label"');
    expect(card).toContain('aria-labelledby="release-notice-visible-label"');
    expect(card).toContain('id="announcement-toast-seconds"');
    expect(card).not.toContain("dangerouslySetInnerHTML");
  });
  test.each([["zh-CN", zhCN], ["en-US", enUS], ["ja", ja]])("provides announcement and admin text in %s", async (locale, catalog) => {
    const i18n = createInstance();
    await i18n.init({ lng: locale, resources: { [locale]: { translation: catalog } } });
    for (const key of ["navAnnouncement", "announcementSection", "announcementDescription", "announcementEnabled", "announcementEnabledHint", "announcementRefreshToastSeconds", "announcementRefreshToastSecondsHint", "announcementRefreshToastSecondsInvalid", "releaseNoticeEnabled", "releaseNoticeEnabledHint", "announcementTitle", "announcementContent", "announcementClientVersion", "announcementClientVersionHint", "announcementContentRequired", "announcementVersionInvalid", "announcementTitleTooLong", "announcementContentTooLong", "announcementPreview", "announcementPublishHint"]) {
      expect(i18n.exists(`adminConsole.${key}`)).toBe(true);
    }
    for (const key of ["title", "refresh", "refreshing", "later", "retry", "blocked", "conflict", "offline", "pending", "failed", "refreshed", "upgraded", "updateClient", "clientHint", "currentClient", "close", "refreshHint", "resourceFailed"]) {
      expect(i18n.exists(`announcement.${key}`)).toBe(true);
    }
    expect(i18n.t("announcement.upgraded", { version: "1.2.3" })).toContain("1.2.3");
  });
});
