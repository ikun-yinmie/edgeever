import { defineConfig } from "@playwright/test";

// Isolated production-editor fixtures: no app bootstrap or account state.
export default defineConfig({
  testDir: ".", testMatch: "**/*.spec.ts", fullyParallel: false, workers: 1,
  timeout: 30_000, expect: { timeout: 5_000 },
  outputDir: "../../../test-results/browser",
  use: { browserName: "chromium", headless: true, screenshot: "only-on-failure", trace: "retain-on-failure" },
});
