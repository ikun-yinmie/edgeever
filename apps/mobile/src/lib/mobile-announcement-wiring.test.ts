import { expect, test } from "bun:test";
import ts from "typescript";

const source = async (relative: string) => ts.createSourceFile(relative, await Bun.file(new URL(relative, import.meta.url)).text(), ts.ScriptTarget.Latest, true, relative.endsWith("tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
const walk = (root: ts.Node, match: (node: ts.Node) => boolean): ts.Node[] => {
  const found: ts.Node[] = []; const visit = (node: ts.Node) => { if (match(node)) found.push(node); ts.forEachChild(node, visit); }; visit(root); return found;
};
const calls = (file: ts.SourceFile, name: string) => walk(file, (node) => ts.isCallExpression(node) && node.expression.getText(file) === name) as ts.CallExpression[];

test("root mounts the real announcement within the authenticated session boundary", async () => {
  const file = await source("../../app/_layout.tsx");
  const notices = walk(file, (node) => ts.isJsxSelfClosingElement(node) && node.tagName.getText(file) === "MobileAnnouncement");
  expect(notices).toHaveLength(1);
  let parent: ts.Node | undefined = notices[0]?.parent;
  const ancestors: string[] = [];
  while (parent) { if (ts.isJsxElement(parent)) ancestors.push(parent.openingElement.tagName.getText(file)); parent = parent.parent; }
  expect(ancestors).toContain("SessionProvider");
  expect(ancestors).toContain("MobileUpdateProvider");
});

test("workspace guard is unconditional and uses real queue, online probe, draft scan and mounted editor registry", async () => {
  const file = await source("../screens/WorkspaceScreen.tsx");
  const guards = calls(file,"useMobileClientUpdateGuard");
  expect(guards).toHaveLength(1);
  const guard = guards[0]!.getText(file);
  for (const required of ["client.getInstanceHealth", "runForcedSync", "loadMobileSyncQueueSummary(syncQueueScope)", "hasMobileLocalDrafts(dataScope", "mobileClientUpdateSafety.flushActiveEditors", "mobileClientUpdateSafety.hasActiveEditor", "createOpen", "richEditingSession"]) expect(guard).toContain(required);
  expect(calls(file,"hasMobileLocalDrafts")[0]!.getText(file)).toContain("resolveLocalMemo(dataScope");
  const owner = guards[0]!.parent;
  expect(ts.isExpressionStatement(owner)).toBe(true);
  expect(ts.isBlock(owner.parent)).toBe(true);
  // The full-tree create branch must not unmount guard ownership.
  expect(guards[0]!.pos).toBeLessThan(file.text.indexOf("if (createOpen)"));
});

test("all active editor entry points register flush-only draft preservation without using close navigation", async () => {
  for (const relative of ["../hooks/useMobileRichEditor.ts", "../screens/WorkspaceEditors.tsx"]) {
    const file = await source(relative);
    const registrations = calls(file,"useMobileUpdateEditor");
    expect(registrations).toHaveLength(relative.includes("WorkspaceEditors") ? 2 : 1);
    for (const registration of registrations) {
      const text = registration.getText(file);
      expect(text).toContain("await flushEditor()");
      expect(text).toMatch(/writeMobileMemoDraft|persistCurrentDraft/);
      expect(text).not.toMatch(/onClose\(|onCreated\(|onDismiss\(|requestClose\(/);
    }
  }
});
