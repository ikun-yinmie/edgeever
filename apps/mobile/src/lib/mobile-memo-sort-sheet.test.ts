import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import type { MemoSortMode } from "@edgeever/client";

// Exercise the real component and its press handlers, replacing only native
// host components/decoration so the fixture runs in Bun without a device.
const nativeModules: Record<string, string> = {
  "react-native": 'export const Modal = "Modal", ScrollView = "ScrollView", View = "View";',
  "../components/LocalizedText": 'export const Pressable = "Pressable", Text = "Text";',
  "../components/icons": 'export const Check = "Check", CheckSquare = "CheckSquare", FileText = "FileText", Folder = "Folder", List = "List", MoreVertical = "MoreVertical", Sparkles = "Sparkles", Tag = "Tag", Trash2 = "Trash2", X = "X";',
  "./workspace-styles": "export const styles = {};",
};
const build = await Bun.build({
  entrypoints: [fileURLToPath(new URL("../screens/WorkspaceActionSheets.tsx", import.meta.url))],
  target: "bun",
  plugins: [{
    name: "native-action-sheet-hosts",
    setup(builder) {
      builder.onResolve({ filter: /^(react-native|\.\.\/components\/(LocalizedText|icons)|\.\/workspace-styles)$/ }, ({ path }) => ({
        path,
        namespace: "test-native",
      }));
      builder.onLoad({ filter: /.*/, namespace: "test-native" }, ({ path }) => ({ contents: nativeModules[path], loader: "js" }));
    },
  }],
});
if (!build.success) throw new AggregateError(build.logs, "Could not build the action sheet fixture");
const { NotesActionsModal } = await import(
  `data:text/javascript;base64,${Buffer.from(await build.outputs[0].text()).toString("base64")}`
) as typeof import("../screens/WorkspaceActionSheets");

type HostNode = { type: unknown; props: Record<string, any> };
const hostNodes = (node: unknown): HostNode[] => {
  if (Array.isArray(node)) return node.flatMap(hostNodes);
  if (!node || typeof node !== "object" || !("type" in node) || !("props" in node)) return [];
  const element = node as HostNode;
  if (typeof element.type === "function") return hostNodes(element.type(element.props));
  const children = hostNodes(element.props.children);
  return typeof element.type === "string" ? [element, ...children] : children;
};
const text = (node: unknown): string => {
  if (typeof node === "string") return node;
  if (Array.isArray(node)) return node.map(text).join("");
  if (node && typeof node === "object" && "props" in node) return text((node as HostNode).props.children);
  return "";
};
const choices = [
  ["updated-desc", "最近更新"],
  ["updated-asc", "最早更新"],
  ["created-desc", "最近创建"],
  ["created-asc", "最早创建"],
  ["title-asc", "标题 A-Z"],
  ["title-desc", "标题 Z-A"],
] as const;
const noop = () => {};
const renderSortRows = (memoSortMode: MemoSortMode, onSortModeChange: (mode: MemoSortMode) => void) => {
  const nodes = hostNodes(NotesActionsModal({
    bottomOffset: 0,
    canEnterSelection: true,
    listDescription: "8 条笔记",
    listTitle: "全部笔记",
    memoListDensity: "preview",
    memoFilterMode: "all",
    memoSortMode,
    onClose: noop,
    onEnterSelection: noop,
    onFilterModeChange: noop,
    onMemoListDensityChange: noop,
    onOpenTagFilter: noop,
    onSortModeChange,
    selectionMode: false,
    visible: true,
  }));
  // Status/density rows precede sorting; keep only radio controls after the
  // section heading instead of inferring choices from source-code strings.
  const heading = nodes.findIndex((node) => node.type === "Text" && text(node) === "排序方式");
  expect(heading).toBeGreaterThanOrEqual(0);
  return nodes.slice(heading + 1).filter((node) => node.props.accessibilityRole === "radio");
};

test("the sort action sheet exposes all six directional choices", () => {
  const rows = renderSortRows("updated-desc", noop);
  expect(rows.map(text)).toEqual(choices.map(([, label]) => label));
});

for (const [mode, label] of choices) {
  test(`the ${mode} option submits its exact ID and reflects the selected state`, () => {
    const selected: MemoSortMode[] = [];
    const rows = renderSortRows(mode, (value) => selected.push(value));
    const row = rows.find((node) => text(node) === label);
    expect(row).toBeDefined();
    expect(rows.filter((node) => node.props.accessibilityState.checked).map(text)).toEqual([label]);
    row!.props.onPress();
    expect(selected).toEqual([mode]);
  });
}
