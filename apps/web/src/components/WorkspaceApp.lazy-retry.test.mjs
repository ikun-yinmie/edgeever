import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const workspaceSource = readFileSync(new URL("./WorkspaceApp.tsx", import.meta.url), "utf8");

describe("chunk reload retry", () => {
  test("workspace panes load through the retry helper instead of bare lazy()", () => {
    for (const pane of ["EditorPane", "SettingsPane", "SharedWithMePane", "NotebookPane"]) {
      expect(workspaceSource).toContain(`lazyWithChunkRetry("${pane}"`);
    }
    expect(workspaceSource).not.toContain("lazy(() => import(");
    expect(workspaceSource).toContain('from "@/lib/lazy-retry"');
  });

  test("uses the shared loading surface for lazy workspace panes", () => {
    expect(workspaceSource).toContain('from "@/components/ui/LoadingSurface"');
    expect(workspaceSource).toContain('<LoadingSurface label={label} variant={variant}');
    expect(workspaceSource).toContain('variant={rightView === "tasks" ? "tasks" : "pane"}');
  });

  test("loads the public share page through the retry helper", () => {
    const appSource = readFileSync(new URL("../app/App.tsx", import.meta.url), "utf8");

    expect(appSource).toContain('lazyWithChunkRetry("PublicSharePage"');
    expect(appSource).toContain('from "@/lib/lazy-retry"');
  });
});
