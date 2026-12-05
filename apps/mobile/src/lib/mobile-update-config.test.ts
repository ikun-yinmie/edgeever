import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const { expo } = JSON.parse(readFileSync(new URL("../../app.json", import.meta.url), "utf8"));
const { version } = JSON.parse(readFileSync(new URL("../../../../package.json", import.meta.url), "utf8"));

test("disables upstream Expo OTA at native configuration level, not just automatic checks", () => {
  expect(expo.updates.enabled).toBe(false);
  expect(expo.updates.url).toBeUndefined();
  expect(expo.updates.requestHeaders).toBeUndefined();
  expect(expo.updates.checkAutomatically).toBe("NEVER");
});

test("matches the root release version while preserving Android identity and EAS ownership", () => {
  expect(expo.android.package).toBe("org.edgeever.mobile");
  expect(expo.version).toBe(version);
  expect(expo.owner).toBe("tianma-if-edgeever");
  expect(expo.extra.eas.projectId).toBe("59d2a8c8-fe8f-4e59-874f-a5887f584a20");
  expect(expo.android.permissions ?? []).not.toContain("android.permission.REQUEST_INSTALL_PACKAGES");
});

test("increments Android build code for the rebuilt native OTA policy", () => {
  expect(expo.android.versionCode).toBe(206);
});
