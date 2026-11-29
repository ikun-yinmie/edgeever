import { useMemo, useState } from "react";
import { FlatList, RefreshControl, ScrollView, StyleSheet, View } from "react-native";
import type { MemoDetail, Notebook } from "@edgeever/shared";
import { nextMemoTaskMark, type MemoTask, type MemoTaskMark, type MemoTaskStatus } from "@edgeever/shared/memo-tasks";
import {
  getMemoTaskNotebookOptions,
  getVisibleOverviewTasks,
  resolveMemoTaskOverview,
  taskOverviewFoldKey,
} from "@edgeever/shared/memo-task-overview";
import { collectMemoTasks } from "@edgeever/shared/memo-tasks";
import { ActivityIndicator, Check, ChevronDown, ChevronRight, RotateCcw, X } from "../components/icons";
import { Pressable, Text, TextInput } from "../components/LocalizedText";
import { useMobileLocale } from "../lib/mobile-locale";
import { resolveMobileThemeStyles, useMobileTheme } from "../lib/mobile-theme";

const STATUS_OPTIONS: Array<{ value: MemoTaskStatus | "all"; label: string }> = [
  { value: "all", label: "全部" },
  { value: "pending", label: "未开始" },
  { value: "doing", label: "进行中" },
  { value: "done", label: "已完成" },
  { value: "rejected", label: "已叉掉" },
];

export const MobileTasksView = ({ memos, notebooks, isLoading, isRefreshing, isSaving, error, onRefresh, onOpenMemo, onChangeTask }: {
  memos: MemoDetail[];
  notebooks: Notebook[];
  isLoading: boolean;
  isRefreshing: boolean;
  isSaving: boolean;
  error: unknown;
  onRefresh: () => void;
  onOpenMemo: (memoId: string, text: string) => void;
  onChangeTask: (task: MemoTask, mark: MemoTaskMark) => void;
}) => {
  const { resolvedTheme } = useMobileTheme();
  const { translate } = useMobileLocale();
  const styles = useMemo(() => resolveMobileThemeStyles(baseStyles, resolvedTheme), [resolvedTheme]);
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<MemoTaskStatus | "all">("all");
  const [notebookId, setNotebookId] = useState("");
  const [notebookPickerOpen, setNotebookPickerOpen] = useState(false);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const notebookOptions = useMemo(() => getMemoTaskNotebookOptions(notebooks), [notebooks]);
  const tasks = useMemo(() => memos.flatMap(memo => collectMemoTasks(memo.contentJson, memo.id)), [memos]);
  const memoById = useMemo(() => new Map(memos.map(memo => [memo.id, memo])), [memos]);
  const overview = useMemo(() => resolveMemoTaskOverview({
    tasks, sources: memos.map(memo => ({ ...memo, title: memo.title ?? "" })), notebooks, notebookOptions,
    filter: { notebookId, status, query }, unfiledLabel: "未分类",
  }), [tasks, memos, notebooks, notebookOptions, notebookId, status, query]);
  const rows = useMemo(() => getVisibleOverviewTasks(overview, collapsed), [overview, collapsed]);
  const toggle = (key: string) => setCollapsed(current => {
    const next = new Set(current);
    if (!next.delete(key)) next.add(key);
    return next;
  });
  const taskDepth = (task: MemoTask) => {
    let depth = 0;
    for (let parent = task.parentId ? overview.byId.get(task.parentId) : undefined; parent; parent = parent.parentId ? overview.byId.get(parent.parentId) : undefined) depth += 1;
    return Math.min(depth, 8);
  };

  return <View style={styles.body}>
    <View style={styles.header}>
      <Text style={styles.title}>待办总览</Text>
      <Pressable accessibilityRole="button" accessibilityLabel="刷新" onPress={onRefresh} disabled={isRefreshing} style={styles.iconButton}>
        {isRefreshing ? <ActivityIndicator size="small" color="#16a06e" /> : <RotateCcw size={20} color="#16a06e" />}
      </Pressable>
    </View>
    <TextInput accessibilityLabel="搜索待办" placeholder="搜索待办、笔记或笔记本" value={query} onChangeText={setQuery} style={styles.search} />
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.filterScroll} contentContainerStyle={styles.filters}>
      {STATUS_OPTIONS.map(option => <Pressable key={option.value} accessibilityRole="button" accessibilityState={{ selected: status === option.value }} onPress={() => setStatus(option.value)} style={[styles.chip, status === option.value && styles.activeChip]}>
        <Text style={styles.chipText}>{translate(option.label)} · {overview.statusCounts[option.value]}</Text>
      </Pressable>)}
    </ScrollView>
    <Pressable accessibilityRole="button" accessibilityLabel="按笔记本筛选" onPress={() => setNotebookPickerOpen(value => !value)} style={styles.notebookButton}>
      <Text style={styles.secondary}>{notebookOptions.find(option => option.id === notebookId)?.path ?? "全部笔记本"}</Text>
      <ChevronDown size={16} color="#64748b" />
    </Pressable>
    {notebookPickerOpen ? <ScrollView style={styles.notebookPicker}>
      {[{ id: "", path: "全部笔记本" }, ...notebookOptions].map(option => <Pressable key={option.id} accessibilityRole="button" onPress={() => { setNotebookId(option.id); setNotebookPickerOpen(false); }} style={styles.notebookButton}>
        <Text style={styles.text}>{option.path}</Text>
        {option.id === notebookId ? <Check color="#16a06e" size={18} /> : null}
      </Pressable>)}
    </ScrollView> : null}
    {error ? <View accessibilityRole="alert" style={styles.error}>
      <Text style={styles.errorText}>{error instanceof Error ? error.message : "待办加载失败"}</Text>
      <Pressable accessibilityRole="button" onPress={onRefresh}><Text style={styles.link}>重试</Text></Pressable>
    </View> : null}
    {isLoading ? <ActivityIndicator size="large" color="#16a06e" style={styles.loading} /> : <FlatList
      data={rows}
      keyExtractor={task => task.id}
      contentContainerStyle={styles.list}
      refreshControl={<RefreshControl refreshing={isRefreshing} onRefresh={onRefresh} tintColor="#16a06e" />}
      ListEmptyComponent={<Text style={styles.empty}>{query.trim() || status !== "all" || notebookId ? "没有符合条件的待办" : "还没有待办，在笔记中添加待办后会显示在这里"}</Text>}
      renderItem={({ item: task, index }) => {
        const memo = memoById.get(task.memoId);
        const previous = rows[index - 1];
        const foldKey = taskOverviewFoldKey("task", task.id);
        const hasChildren = Boolean(overview.children.get(task.id)?.length);
        return <View>
          {previous?.memoId !== task.memoId ? <Pressable accessibilityRole="button" onPress={() => onOpenMemo(task.memoId, task.text)} style={styles.memoHeading}>
            <Text style={styles.secondary}>{notebookOptions.find(option => option.id === memo?.notebookId)?.path ?? "未分类"}</Text>
            <Text numberOfLines={2} style={styles.memoTitle}>{memo?.title || "无标题笔记"}</Text>
          </Pressable> : null}
          <View style={[styles.task, { marginLeft: taskDepth(task) * 14 }, !overview.matchingIds.has(task.id) && styles.context]}>
            <Pressable accessibilityRole="button" accessibilityLabel={collapsed.has(foldKey) ? "展开子任务" : "收起子任务"} disabled={!hasChildren} onPress={() => toggle(foldKey)} style={styles.fold}>
              {hasChildren ? collapsed.has(foldKey) ? <ChevronRight size={17} color="#64748b" /> : <ChevronDown size={17} color="#64748b" /> : null}
            </Pressable>
            <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: task.checked, disabled: isSaving }} accessibilityLabel={task.text || "待办"} disabled={isSaving} onPress={() => onChangeTask(task, nextMemoTaskMark(task))} style={[styles.checkbox, task.checked && styles.checked, task.rejected && styles.rejected]}>
              {task.checked ? <Check size={16} color="#ffffff" /> : task.rejected ? <X size={16} color="#dc2626" /> : task.status === "doing" ? <View style={styles.doing} /> : null}
            </Pressable>
            <Pressable accessibilityRole="button" onPress={() => onOpenMemo(task.memoId, task.text)} style={styles.taskContent}>
              <Text style={[styles.text, task.checked && styles.settled, task.rejected && styles.rejectedText]}>{task.text || "空待办"}</Text>
              {task.heading ? <Text numberOfLines={1} style={styles.secondary}>{task.heading}</Text> : null}
            </Pressable>
          </View>
        </View>;
      }}
    />}
  </View>;
};

const baseStyles = StyleSheet.create({
  body: { flex: 1, backgroundColor: "#ffffff" },
  header: { paddingHorizontal: 20, paddingTop: 18, flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  title: { fontSize: 24, fontWeight: "700", color: "#0f172a" },
  iconButton: { padding: 12 },
  search: { marginHorizontal: 20, marginVertical: 12, padding: 12, borderRadius: 12, backgroundColor: "#f1f5f9", color: "#0f172a" },
  filterScroll: { flexGrow: 0, maxHeight: 48 },
  filters: { paddingHorizontal: 20, gap: 8, alignItems: "center" },
  chip: { borderWidth: 1, borderColor: "#e2e8f0", borderRadius: 18, paddingHorizontal: 12, paddingVertical: 8 },
  activeChip: { backgroundColor: "#ecfdf5", borderColor: "#a7f3d0" },
  chipText: { color: "#334155", fontSize: 13 },
  notebookButton: { paddingHorizontal: 20, paddingVertical: 12, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  notebookPicker: { maxHeight: 240, borderBottomWidth: 1, borderBottomColor: "#e2e8f0" },
  list: { paddingHorizontal: 16, paddingBottom: 32, flexGrow: 1 },
  empty: { textAlign: "center", color: "#64748b", padding: 32, lineHeight: 24 },
  loading: { marginTop: 40 },
  memoHeading: { paddingHorizontal: 8, paddingTop: 20, paddingBottom: 8, gap: 4 },
  memoTitle: { fontWeight: "600", fontSize: 16, color: "#0f172a" },
  secondary: { color: "#64748b", fontSize: 12 },
  text: { color: "#0f172a", fontSize: 15, lineHeight: 23 },
  task: { flexDirection: "row", alignItems: "flex-start", minHeight: 48, paddingVertical: 8, gap: 8 },
  fold: { width: 22, minHeight: 28, alignItems: "center", justifyContent: "center" },
  checkbox: { width: 24, height: 24, marginTop: 2, borderWidth: 1.5, borderColor: "#94a3b8", borderRadius: 5, alignItems: "center", justifyContent: "center" },
  checked: { backgroundColor: "#16a06e", borderColor: "#16a06e" },
  rejected: { backgroundColor: "#fef2f2", borderColor: "#dc2626" },
  doing: { width: 12, height: 4, borderRadius: 2, backgroundColor: "#16a06e" },
  taskContent: { flex: 1, paddingRight: 8, gap: 4 },
  settled: { textDecorationLine: "line-through", color: "#64748b" },
  rejectedText: { textDecorationLine: "line-through", color: "#dc2626" },
  context: { opacity: 0.65 },
  error: { margin: 16, padding: 12, borderRadius: 8, backgroundColor: "#fef2f2", gap: 8 },
  errorText: { color: "#dc2626" },
  link: { color: "#059669", fontWeight: "600" },
});
