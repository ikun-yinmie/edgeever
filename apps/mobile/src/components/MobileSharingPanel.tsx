import { createMemoShareSelection, LinkedMemoShareSelectionError, type CollaborationGroup, type GroupShareSummary, type LinkedMemoShareCandidate } from "@edgeever/client";
import { parseDiagramDocument, resolveMemoContentDoc, type MemoDetail, type MemoEditSession, type TiptapDoc } from "@edgeever/shared";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { Keyboard, Modal, ScrollView, Switch, View } from "react-native";
import { Alert, Pressable, Text } from "./LocalizedText";
import LocalTiptapEditor, { type LocalTiptapEditorRef } from "./LocalTiptapEditor";
import { canAdministerMobileGroups, canManageMobileShare, createMobileFeedbackRequestId, mobileAccountError } from "../lib/mobile-account-sharing";
import { safeDomCall } from "../lib/safe-dom-call";
import { buildMobileSharedMemoSave, getMobileSharedMemoCapabilities, readMobileSharedEditorSnapshot } from "../lib/mobile-shared-editor";
import { useDebouncedValue } from "../hooks/useDebouncedValue";
import { useMobileLinkedShareCopy, useMobileLocale } from "../lib/mobile-locale";
import { useMobileLinkedShareSelection } from "../lib/mobile-linked-share-selection";
import { SAFE_DOM_WEBVIEW_PROPS } from "../lib/mobile-dom";
import { hasMobileVisualDiagram, resolveMobileMemoViewerContent } from "../lib/mobile-diagram";
import { useMobileTheme } from "../lib/mobile-theme";
import { loadProtectedResourceDataUrl } from "../lib/mobile-protected-resources";
import { useSession } from "../lib/session";
import { PanelButton, PanelField, PanelLoading, PanelModal, PanelNotice, useMobilePersonalContentChanged, usePanelStyles, useSettingsCopy } from "./MobileSettingsPanelKit";

type Route = { kind: "group"; group: CollaborationGroup } | { kind: "notebook"; id: string; title: string } | { kind: "memo"; id: string; title: string };
type Navigate = (route: Route) => void;
type ActionErrorHandler = (error: unknown) => void | Promise<unknown>;
type Action = (operation: () => Promise<unknown>, after?: () => void, onError?: ActionErrorHandler) => void;
const SHARING_KEY = ["native-sharing"] as const;

type LinkedSharePickerProps = {
  candidates: LinkedMemoShareCandidate[];
  truncated?: boolean;
  selectedIds: string[];
  onChange: (ids: string[]) => void;
  busy: boolean;
};

// Shared by public-link and group sharing; already-shared rows are informational,
// while every explicitly selected ID is still revalidated and created on submit.
const LinkedMemoSharePicker = ({ candidates, truncated, selectedIds, onChange, busy, hint }: LinkedSharePickerProps & { hint?: string }) => {
  const s = usePanelStyles();
  const t = useSettingsCopy();
  const copy = useMobileLinkedShareCopy();
  return <View style={s.stack}>
    <Text style={s.help}>{hint ?? copy.hint}</Text>
    {truncated ? <PanelNotice message={copy.truncated} /> : null}
    {candidates.map((candidate) => {
      const checked = selectedIds.includes(candidate.id);
      const disabled = busy || (candidate.alreadyShared && candidate.independent !== false);
      return <Pressable accessibilityRole="checkbox" accessibilityState={{ checked, disabled }} disabled={disabled} key={candidate.id} onPress={() => onChange(checked ? selectedIds.filter((id) => id !== candidate.id) : [...selectedIds, candidate.id])} style={s.item}>
        <Text style={s.label}>{`${checked ? "☑" : "□"} ${candidate.title || t("无标题")}`}</Text>
        {candidate.alreadyShared ? <Text style={s.help}>{copy.alreadyShared}</Text> : null}
      </Pressable>;
    })}
  </View>;
};

export const MobileLinkedMemoShareModal = ({ candidates, truncated, error, busy, onCancel, onShare }: Omit<LinkedSharePickerProps, "selectedIds" | "onChange"> & {
  error?: string;
  onCancel: () => void;
  onShare: (ids: string[]) => void;
}) => {
  const { resolvedTheme } = useMobileTheme();
  const s = usePanelStyles();
  const copy = useMobileLinkedShareCopy();
  const linkedSelection = useMobileLinkedShareSelection({ scope: "public", enabled: true, status: "success", candidates });
  useEffect(() => linkedSelection.reset(), [candidates]);
  return <Modal animationType="slide" transparent visible onRequestClose={() => { if (!busy) onCancel(); }}>
    <View style={{ flex: 1, justifyContent: "center", padding: 20, backgroundColor: "#0008" }}>
      <View style={{ maxHeight: "82%", borderRadius: 18, padding: 18, gap: 14, backgroundColor: resolvedTheme === "dark" ? "#1f2937" : "#fff" }}>
        <Text style={s.title}>{copy.title}</Text>
        <ScrollView keyboardShouldPersistTaps="handled" style={{ flexShrink: 1 }}>
          {error ? <PanelNotice error message={error} /> : null}
          <LinkedMemoSharePicker candidates={candidates} truncated={truncated} selectedIds={linkedSelection.selectedIds} onChange={linkedSelection.setSelectedIds} busy={busy} />
        </ScrollView>
        <View style={[s.row, { justifyContent: "flex-end" }]}>
          <PanelButton disabled={busy} label="取消" onPress={onCancel} />
          <PanelButton disabled={busy} label={linkedSelection.selectedIds.length ? copy.submit : "只分享当前笔记"} onPress={() => onShare(linkedSelection.selectedIds)} />
        </View>
      </View>
    </View>
  </Modal>;
};

export const MobileSharingPanel = () => {
  const { client, session } = useSession();
  const s = usePanelStyles();
  const t = useSettingsCopy();
  const [tab, setTab] = useState<"received" | "groups" | "sent">("received");
  const [routes, setRoutes] = useState<Route[]>([]);
  const [newName, setNewName] = useState("");
  const cache = useQueryClient();
  const groups = useQuery({ queryKey: [...SHARING_KEY, "groups"], queryFn: () => client!.listGroups(), enabled: Boolean(client), refetchInterval: 30_000 });
  const shared = useQuery({ queryKey: [...SHARING_KEY, "overview"], queryFn: () => client!.getSharedWithMe(), enabled: Boolean(client), refetchInterval: 30_000 });
  const mutation = useMutation({
    mutationFn: async ({ operation }: { operation: () => Promise<unknown>; after?: () => void; onError?: ActionErrorHandler }) => operation(),
    onSuccess: async (_data, variables) => {
      // Permission and membership changes can affect every received list and
      // currently viewed document, not just the group being managed.
      await cache.invalidateQueries({ queryKey: SHARING_KEY });
      variables.after?.();
    },
    onError: async (error, variables) => {
      await variables.onError?.(error);
      await cache.invalidateQueries({ queryKey: SHARING_KEY });
    },
  });
  const act: Action = (operation, after, onError) => { mutation.mutate({ operation, after, onError }); };
  const navigate: Navigate = (route) => { mutation.reset(); setRoutes((old) => [...old, route]); };
  const closeGuard = useRef<(() => void) | null>(null);
  const back = () => {
    if (closeGuard.current) { closeGuard.current(); return; }
    mutation.reset(); setRoutes((old) => old.slice(0, -1));
  };
  const closeMemo = () => { mutation.reset(); setRoutes((old) => old.slice(0, -1)); };
  const route = routes.at(-1);
  const error = mutation.error && !mutation.variables?.onError ? <PanelNotice error message={mobileAccountError(mutation.error)} /> : null;
  const busy = mutation.isPending;
  const admin = canAdministerMobileGroups(session?.user);
  return <View style={s.stack}>
    <PanelNotice message="共享只在线读取，不保存到个人离线笔记。" />
    <View style={s.row}>
      {([ ["received", "与我共享"], ["groups", "群组"], ["sent", "我共享出去的"] ] as const).map(([value, label]) => <Pressable accessibilityRole="tab" accessibilityState={{ selected: tab === value }} key={value} onPress={() => setTab(value)} style={[s.button, tab !== value && s.disabled]}><Text style={s.buttonText}>{t(label)}</Text></Pressable>)}
      <PanelButton disabled={busy} label="刷新" onPress={() => void cache.invalidateQueries({ queryKey: SHARING_KEY })} />
    </View>
    {error}
    {tab === "groups" ? <>
      <SharingQueryState query={groups} />
      {!groups.isError ? groups.data?.groups.map((group) => <Pressable accessibilityRole="button" key={group.id} onPress={() => navigate({ kind: "group", group })} style={s.item}><Text style={s.title}>{group.name}</Text><Text style={s.help}>{group.description}</Text><Text style={s.help}>{`${t("成员")}: ${group.memberCount} · ${t("共享")}: ${group.shareCount}`}</Text></Pressable>) : null}
      {groups.data?.groups.length === 0 ? <PanelNotice message="暂无群组" /> : null}
      {admin ? <View style={s.panel}><PanelField label="群组名称" maxLength={80} onChangeText={setNewName} value={newName} /><PanelButton disabled={busy || !newName.trim()} label="创建群组" onPress={() => act(() => client!.createGroup({ name: newName.trim() }), () => setNewName(""))} /></View> : null}
    </> : <>
      <SharingQueryState query={shared} />
      {!shared.isError && tab === "received" ? <>
        {shared.data?.notebooks.map((notebook) => <Pressable accessibilityRole="button" key={`${notebook.groupId}-${notebook.id}`} onPress={() => navigate({ kind: "notebook", id: notebook.id, title: notebook.name })} style={s.item}><Text style={s.title}>{notebook.name}</Text><Text style={s.help}>{`${notebook.groupName} · ${t("笔记本")} · ${notebook.memoCount}`}</Text></Pressable>)}
        {shared.data?.memos.map((memo) => <Pressable accessibilityRole="button" key={`${memo.groupId}-${memo.id}`} onPress={() => navigate({ kind: "memo", id: memo.id, title: memo.title || t("无标题") })} style={s.item}><Text style={s.title}>{memo.title || t("无标题")}</Text><Text style={s.help}>{memo.groupName}</Text><Text numberOfLines={2} style={s.help}>{memo.excerpt}</Text></Pressable>)}
        {shared.data && !shared.data.notebooks.length && !shared.data.memos.length ? <PanelNotice message="暂无共享内容" /> : null}
      </> : null}
      {!shared.isError && tab === "sent" ? <>
        {shared.data?.sharedByMe.map((share) => <ShareItem act={act} busy={busy} canManage key={share.id} navigate={navigate} share={share} />)}
        {shared.data?.sharedByMe.length === 0 ? <PanelNotice message="暂无共享内容" /> : null}
      </> : null}
    </>}
    {route ? <PanelModal title={route.kind === "group" ? route.group.name : route.title} onBack={back}>
      {route.kind === "memo" ? <SharedMemoViewer closeGuard={closeGuard} key={route.id} memoId={route.id} onClose={closeMemo} /> : <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={s.scroll}>
        {error}
        {route.kind === "group" ? <GroupDetail act={act} busy={busy} group={groups.data?.groups.find((group) => group.id === route.group.id) ?? route.group} navigate={navigate} onDeleted={back} /> : <SharedNotebook id={route.id} navigate={navigate} />}
      </ScrollView>}
    </PanelModal> : null}
  </View>;
};

const SharingQueryState = ({ query }: { query: { isPending: boolean; isError: boolean; error: unknown; refetch: () => Promise<unknown> } }) => query.isPending ? <PanelLoading /> : query.isError ? <><PanelNotice error message={mobileAccountError(query.error)} /><PanelButton label="重试" onPress={() => void query.refetch()} /></> : null;

const SharedNotebook = ({ id, navigate }: { id: string; navigate: Navigate }) => {
  const { client } = useSession();
  const s = usePanelStyles();
  const t = useSettingsCopy();
  const query = useQuery({ queryKey: [...SHARING_KEY, "notebook", id], queryFn: () => client!.listSharedNotebookMemos(id), refetchInterval: 30_000 });
  return <><SharingQueryState query={query} />{!query.isError ? query.data?.memos.map((memo) => <Pressable accessibilityRole="button" key={memo.id} onPress={() => navigate({ kind: "memo", id: memo.id, title: memo.title || t("无标题") })} style={s.item}><Text style={s.title}>{memo.title || t("无标题")}</Text><Text numberOfLines={2} style={s.help}>{memo.excerpt}</Text></Pressable>) : null}{query.data?.memos.length === 0 ? <PanelNotice message="这个笔记本里还没有笔记。" /> : null}</>;
};

const SharedMemoViewer = ({ memoId, onClose, closeGuard }: { memoId: string; onClose: () => void; closeGuard: { current: (() => void) | null } }) => {
  const { client, session } = useSession();
  const { resolvedLocale } = useMobileLocale();
  const { resolvedTheme } = useMobileTheme();
  const s = usePanelStyles();
  const t = useSettingsCopy();
  const cache = useQueryClient();
  const personalChanged = useMobilePersonalContentChanged();
  const ref = useRef<LocalTiptapEditorRef>(null);
  const snapshot = useRef<TiptapDoc | null>(null);
  const flushResult = useRef<((doc: TiptapDoc) => void) | null>(null);
  const [resourceError, setResourceError] = useState(false);
  const [edit, setEdit] = useState<{ memo: MemoDetail; session: MemoEditSession } | null>(null);
  const [title, setTitle] = useState("");
  const [copying, setCopying] = useState(false);
  const [notice, setNotice] = useState("");
  const [localError, setLocalError] = useState("");
  const copyIds = useRef(new Map<string, string>());
  const query = useQuery({ queryKey: [...SHARING_KEY, "memo", memoId], queryFn: () => client!.getMemo(memoId), refetchInterval: edit ? false : 15_000, enabled: !edit, refetchOnWindowFocus: !edit });
  const notebooks = useQuery({ queryKey: [...SHARING_KEY, "copy-notebooks"], queryFn: () => client!.listNotebooks(), enabled: copying });
  const liveMemo = !query.isError ? query.data?.memo : undefined;
  const memo = edit?.memo ?? liveMemo;
  const restricted = Boolean(query.data?.displayPolicy);
  const capabilities = getMobileSharedMemoCapabilities(!query.isError ? query.data : undefined);
  const canEdit = Boolean(liveMemo && !hasMobileVisualDiagram(liveMemo.contentMarkdown) && capabilities.canEdit);
  const canCopy = Boolean(liveMemo && capabilities.canCopy);
  const diagram = memo ? parseDiagramDocument(memo.contentMarkdown) : null;
  const viewerContent = useMemo(() => memo ? resolveMobileMemoViewerContent(memo.contentJson, memo.contentMarkdown) : { type: "doc", content: [{ type: "paragraph" }] } satisfies TiptapDoc, [memo]);
  const action = useMutation({
    mutationFn: async (operation: () => Promise<void>) => operation(),
    onError: (error) => { setLocalError(mobileAccountError(error)); },
  });
  const run = (operation: () => Promise<void>) => { setLocalError(""); setNotice(""); action.mutate(operation); };
  const confirmDiscard = (after: () => void) => Alert.alert(t("放弃未保存的共享编辑？"), t("尚未保存的内容仅保留在当前页面，退出后将丢失。"), [{ text: t("取消"), style: "cancel" }, { text: t("丢弃本地变更"), style: "destructive", onPress: after }]);
  useEffect(() => {
    closeGuard.current = () => {
      if (action.isPending) return;
      if (edit) confirmDiscard(onClose); else onClose();
    };
    return () => { closeGuard.current = null; };
  }, [action.isPending, edit, onClose]);
  useEffect(() => () => { flushResult.current = null; }, []);
  const beginEdit = () => run(async () => {
    const latest = await client!.getMemo(memoId);
    if (latest.displayPolicy || hasMobileVisualDiagram(latest.memo.contentMarkdown) || latest.access?.canEdit === false) { setLocalError("内容显示受限，当前只允许阅读。"); return; }
    const result = await client!.createMemoEditSession(memoId);
    if (result.editSession.baseRevision !== latest.memo.revision || result.editSession.baseContentHash !== latest.memo.contentHash) { setLocalError("编辑内容已变化，请重新打开笔记后编辑。"); await query.refetch(); return; }
    await cache.cancelQueries({ queryKey: [...SHARING_KEY, "memo", memoId] });
    const doc = resolveMemoContentDoc(latest.memo.contentJson, latest.memo.contentMarkdown);
    snapshot.current = doc;
    setTitle(latest.memo.title ?? "");
    setCopying(false);
    setEdit({ memo: latest.memo, session: result.editSession });
    safeDomCall(() => ref.current?.setContent(JSON.stringify(doc)));
  });
  const save = () => run(async () => {
    if (!edit || !ref.current) return;
    // Saving requires an acknowledged full DOM snapshot. A timeout must not
    // silently save an older debounced document and lose the final keystrokes.
    Keyboard.dismiss();
    const doc = await readMobileSharedEditorSnapshot(flushResult, () => safeDomCall(() => ref.current?.flush()));
    if (!doc) { setLocalError("编辑器尚未返回完整内容，请稍后重试保存。"); return; }
    const result = await client!.updateMemo(memoId, buildMobileSharedMemoSave(edit.session, doc, title));
    cache.setQueryData([...SHARING_KEY, "memo", memoId], result);
    setEdit(null);
    snapshot.current = null;
    setNotice("操作成功");
    await cache.invalidateQueries({ queryKey: SHARING_KEY });
    safeDomCall(() => ref.current?.setContent(JSON.stringify(resolveMobileMemoViewerContent(result.memo.contentJson, result.memo.contentMarkdown))));
  });
  const discard = () => confirmDiscard(() => {
    setEdit(null); snapshot.current = null; action.reset(); setLocalError("");
    safeDomCall(() => ref.current?.setContent(JSON.stringify(viewerContent)));
    void query.refetch();
  });
  const saveCopy = (notebookId: string) => run(async () => {
    // Recheck on every explicit copy; policies may have changed since viewing.
    const latest = await client!.getMemo(memoId);
    if (latest.access?.allowCopy === false || latest.displayPolicy) { setLocalError("当前共享不允许保存副本。"); await query.refetch(); return; }
    let creationId = copyIds.current.get(notebookId);
    if (!creationId) { creationId = createMobileFeedbackRequestId(); copyIds.current.set(notebookId, creationId); }
    await client!.createMemo({ creationId, notebookId, title: (latest.memo.title || t("无标题")).slice(0, 160), contentJson: latest.memo.contentJson, contentMarkdown: latest.memo.contentMarkdown, tags: latest.memo.tags, status: latest.memo.status ?? null });
    setCopying(false); setNotice("副本已保存，可返回个人笔记查看。");
    await personalChanged();
  });
  return <View style={s.flex}>
    <View style={{ padding: 12, gap: 8 }}>
      {edit ? <><PanelNotice message="共享笔记在线保存，退出编辑前请保存更改。" /><PanelField editable={!action.isPending} label="标题" maxLength={160} onChangeText={setTitle} value={title} /><View style={s.row}><PanelButton disabled={action.isPending} label="保存" onPress={save} /><PanelButton disabled={action.isPending} label="取消" onPress={discard} /></View></> : <>
        <SharingQueryState query={query} />
        <View style={s.row}><PanelButton disabled={action.isPending} label="刷新" onPress={() => { setResourceError(false); void query.refetch(); }} />{canEdit ? <PanelButton disabled={action.isPending} label="编辑" onPress={beginEdit} /> : null}{canCopy ? <PanelButton disabled={action.isPending} label="保存为个人副本" onPress={() => setCopying((value) => !value)} /> : null}</View>
        {restricted ? <PanelNotice message="内容显示受限，当前只允许阅读。" /> : null}
      </>}
      {resourceError ? <PanelNotice error message="请检查网络连接后重试" /> : null}
      {localError ? <PanelNotice error message={localError} /> : null}
      {notice ? <PanelNotice message={notice} /> : null}
      {action.isPending ? <PanelLoading /> : null}
      {copying && !edit ? <View style={{ maxHeight: 220 }}><Text style={s.label}>{t("选择副本目标笔记本")}</Text><SharingQueryState query={notebooks} /><ScrollView keyboardShouldPersistTaps="handled">{!notebooks.isError ? notebooks.data?.notebooks.map((notebook) => <PanelButton disabled={action.isPending} key={notebook.id} label={notebook.name} onPress={() => saveCopy(notebook.id)} />) : null}</ScrollView></View> : null}
    </View>
    {memo && session ? <LocalTiptapEditor
      key={memo.id} baseUrl={session.baseUrl} content={viewerContent}
      dom={{ ...SAFE_DOM_WEBVIEW_PROPS, style: { flex: 1 }, scrollEnabled: true }} locale={resolvedLocale} mode={edit ? "editor" : "viewer"}
      onChange={edit ? async (doc) => { snapshot.current = doc; flushResult.current?.(doc); } : undefined}
      visualDiagramJson={!edit && diagram ? JSON.stringify(diagram) : undefined} visualDiagramNote={!edit && hasMobileVisualDiagram(memo.contentMarkdown)}
      onLoadResource={(source) => loadProtectedResourceDataUrl(source, { baseUrl: session.baseUrl, token: session.token, getResourceBlob: client!.getResourceBlob, onFailure: () => setResourceError(true) })}
      ref={ref} theme={resolvedTheme}
    /> : null}
  </View>;
};

const GroupDetail = ({ group, act, busy, navigate, onDeleted }: { group: CollaborationGroup; act: Action; busy: boolean; navigate: Navigate; onDeleted: () => void }) => {
  const { client, session } = useSession();
  const s = usePanelStyles();
  const t = useSettingsCopy();
  const [name, setName] = useState(group.name);
  const [description, setDescription] = useState(group.description ?? "");
  const [search, setSearch] = useState("");
  const [creatingShare, setCreatingShare] = useState(false);
  const admin = canAdministerMobileGroups(session?.user);
  const members = useQuery({ queryKey: [...SHARING_KEY, "members", group.id], queryFn: () => client!.listGroupMembers(group.id), refetchInterval: 30_000 });
  const isMember = Boolean(!members.isError && members.data?.members.some((member) => member.userId === session?.user?.id));
  const shares = useQuery({ queryKey: [...SHARING_KEY, "group-shares", group.id], queryFn: () => client!.listGroupShares(group.id), enabled: isMember, refetchInterval: 30_000 });
  const users = useQuery({ queryKey: [...SHARING_KEY, "users"], queryFn: () => client!.listUsers(), enabled: admin });
  const availableUsers = users.data?.users.filter((user) => !user.isDisabled && !user.isDeleted && !members.data?.members.some((member) => member.userId === user.id) && `${user.username} ${user.displayName ?? ""}`.toLowerCase().includes(search.trim().toLowerCase()));
  return <View style={s.stack}>
    {admin ? <View style={s.panel}>
      <PanelField label="群组名称" maxLength={80} onChangeText={setName} value={name} />
      <PanelField label="群组说明" maxLength={500} multiline onChangeText={setDescription} value={description} />
      <PanelButton disabled={busy || !name.trim()} label="保存群组" onPress={() => act(() => client!.updateGroup(group.id, { name: name.trim(), description: description.trim() || null }))} />
      <PanelButton disabled={busy} danger label="删除群组" onPress={() => Alert.alert(t("删除群组"), t("删除群组会撤销组内全部共享，个人笔记仍保留。"), [{ text: t("取消"), style: "cancel" }, { text: t("删除群组"), style: "destructive", onPress: () => act(() => client!.deleteGroup(group.id), onDeleted) }])} />
    </View> : group.description ? <Text style={s.help}>{group.description}</Text> : null}
    <Text style={s.title}>{t("成员")}</Text>
    <SharingQueryState query={members} />
    {!members.isError ? members.data?.members.map((member) => <View key={member.userId} style={s.item}>
      <Text style={s.label}>{member.displayName || member.username || member.userId}</Text>
      <Text style={s.help}>{member.role === "manager" ? t("管理员") : t("成员")}</Text>
      {admin ? <PanelButton disabled={busy} danger label="移除成员" onPress={() => Alert.alert(t("移除成员"), t("移除后，该成员将失去此群组授予的访问权限。"), [{ text: t("取消"), style: "cancel" }, { text: t("移除成员"), style: "destructive", onPress: () => act(() => client!.removeGroupMember(group.id, member.userId)) }])} /> : null}
    </View>) : null}
    {admin ? <View style={s.stack}>
      <PanelField label="搜索成员" onChangeText={setSearch} value={search} />
      <SharingQueryState query={users} />
      {!users.isError && !members.isError && members.data ? availableUsers?.slice(0, search.trim() ? 100 : 20).map((user) => <View key={user.id} style={s.item}><Text style={s.label}>{user.displayName || user.username}</Text><Text style={s.help}>@{user.username}</Text><PanelButton disabled={busy} label="添加成员" onPress={() => act(() => client!.addGroupMembers(group.id, [user.id]))} /></View>) : null}
    </View> : null}
    {!members.isPending && !members.isError && !isMember ? <PanelNotice message="加入群组后可查看共享或分享个人内容。" /> : null}
    {isMember ? <>
      <Text style={s.title}>{t("组内共享")}</Text>
      <SharingQueryState query={shares} />
      {!shares.isError ? shares.data?.shares.map((share) => <ShareItem act={act} busy={busy} canManage={canManageMobileShare(session?.user, group, share)} key={share.id} navigate={navigate} share={share} />) : null}
      {shares.data?.shares.length === 0 ? <PanelNotice message="暂无共享内容" /> : null}
      <PanelButton disabled={busy} label={creatingShare ? "取消" : "共享个人内容"} onPress={() => setCreatingShare((value) => !value)} />
      {creatingShare ? <CreateShare act={act} busy={busy} groupId={group.id} onCreated={() => setCreatingShare(false)} /> : null}
    </> : null}
  </View>;
};

const ShareItem = ({ share, canManage, act, busy, navigate }: { share: GroupShareSummary; canManage: boolean; act: Action; busy: boolean; navigate: Navigate }) => {
  const { client } = useSession();
  const s = usePanelStyles();
  const t = useSettingsCopy();
  const confirm = (title: string, message: string, operation: () => Promise<unknown>) => Alert.alert(t(title), t(message), [{ text: t("取消"), style: "cancel" }, { text: t("确认"), onPress: () => act(operation) }]);
  return <View style={s.item}>
    <Pressable accessibilityRole="button" onPress={() => navigate({ kind: share.targetType, id: share.targetId, title: share.title || t("无标题") })}><Text style={s.title}>{share.title || t("无标题")}</Text><Text style={s.help}>{share.groupName}</Text></Pressable>
    <Text style={s.help}>{t(share.editMode === "author" ? "仅我本人可编辑" : share.editorUserIds.length ? "指定成员可编辑" : "组内全员可编辑")}</Text>
    {canManage ? <View style={s.stack}>
      <PanelButton disabled={busy} label={share.editMode === "author" || share.editorUserIds.length > 0 ? "允许全组编辑" : "更改为只读"} onPress={() => {
        if (share.editMode === "author" || share.editorUserIds.length > 0) confirm("允许全组编辑", "全组成员都将能够修改这项共享内容。", () => client!.updateGroupShare(share.groupId, share.id, { editMode: "group", editorUserIds: [] }));
        else act(() => client!.updateGroupShare(share.groupId, share.id, { editMode: "author", editorUserIds: [] }));
      }} />
      <PanelButton disabled={busy} label={share.allowCopy ? "停止允许副本" : "允许保存副本"} onPress={() => {
        if (!share.allowCopy) confirm("允许保存副本", "允许成员将内容保存到个人笔记。", () => client!.updateGroupShare(share.groupId, share.id, { allowCopy: true }));
        else act(() => client!.updateGroupShare(share.groupId, share.id, { allowCopy: false }));
      }} />
      <PanelButton disabled={busy} danger label="撤销共享" onPress={() => confirm("撤销共享", "撤销后，成员将失去此项共享授予的访问权限。", () => client!.revokeGroupShare(share.groupId, share.id))} />
    </View> : null}
  </View>;
};

const CreateShare = ({ groupId, act, busy, onCreated }: { groupId: string; act: Action; busy: boolean; onCreated: () => void }) => {
  const { client } = useSession();
  const s = usePanelStyles();
  const t = useSettingsCopy();
  const [kind, setKind] = useState<"memo" | "notebook">("memo");
  const [search, setSearch] = useState("");
  const debouncedSearch = useDebouncedValue(search, 250);
  const [selected, setSelected] = useState<{ id: string; title: string } | null>(null);
  const [canEdit, setCanEdit] = useState(false);
  const [allowCopy, setAllowCopy] = useState(false);
  const [shareError, setShareError] = useState("");
  const linkedCopy = useMobileLinkedShareCopy();
  const notes = useInfiniteQuery({ queryKey: [...SHARING_KEY, "own-memos", debouncedSearch], queryFn: ({ pageParam }) => client!.listMemos({ q: debouncedSearch, limit: 30, cursor: pageParam }), initialPageParam: null as string | null, getNextPageParam: (last) => last.nextCursor ?? undefined, enabled: kind === "memo" });
  const notebooks = useQuery({ queryKey: [...SHARING_KEY, "own-notebooks"], queryFn: () => client!.listNotebooks(), enabled: kind === "notebook" });
  const linkedCandidatesQuery = useQuery({
    queryKey: [...SHARING_KEY, "linked-memo-candidates", groupId, selected?.id ?? null],
    queryFn: () => client!.listLinkedMemoShareCandidates(selected!.id, groupId),
    enabled: kind === "memo" && Boolean(selected?.id),
    retry: false,
  });
  const linkedSelection = useMobileLinkedShareSelection({
    scope: JSON.stringify([groupId, kind, selected?.id ?? null]),
    enabled: kind === "memo" && Boolean(selected?.id),
    status: linkedCandidatesQuery.status,
    candidates: linkedCandidatesQuery.data?.candidates,
  });
  const latestLinkedSelection = useRef(linkedSelection);
  latestLinkedSelection.current = linkedSelection;
  useEffect(() => { setShareError(""); }, [kind, selected?.id, groupId]);
  const items = kind === "memo" ? notes.data?.pages.flatMap((page) => page.memos.map((memo) => ({ id: memo.id, title: memo.title || t("无标题") }))) : notebooks.data?.notebooks.filter((notebook) => notebook.name.toLowerCase().includes(search.trim().toLowerCase())).map((notebook) => ({ id: notebook.id, title: notebook.name }));
  return <View style={s.panel}>
    <Text style={s.title}>{t("选择共享内容")}</Text>
    <View style={s.row}><PanelButton disabled={busy} label="笔记" onPress={() => { setKind("memo"); setSelected(null); }} /><PanelButton disabled={busy} label="笔记本" onPress={() => { setKind("notebook"); setSelected(null); }} /></View>
    <PanelField editable={!busy} label="搜索个人笔记" onChangeText={setSearch} value={search} />
    <SharingQueryState query={kind === "memo" ? notes : notebooks} />
    {!(kind === "memo" ? notes.isError : notebooks.isError) ? items?.map((item) => <Pressable accessibilityRole="radio" accessibilityState={{ checked: selected?.id === item.id }} disabled={busy} key={item.id} onPress={() => setSelected(item)} style={s.item}><Text style={s.label}>{`${selected?.id === item.id ? "✓ " : ""}${item.title}`}</Text></Pressable>) : null}
    {kind === "memo" && notes.hasNextPage ? <PanelButton disabled={notes.isFetchingNextPage} label="更多结果" onPress={() => void notes.fetchNextPage()} /> : null}
    <View style={s.row}><Switch accessibilityLabel={t("成员可编辑")} disabled={busy} onValueChange={setCanEdit} value={canEdit} /><Text style={s.help}>{t("成员可编辑")}</Text></View>
    <View style={s.row}><Switch accessibilityLabel={t("允许保存副本")} disabled={busy} onValueChange={setAllowCopy} value={allowCopy} /><Text style={s.help}>{t("允许保存副本")}</Text></View>
    {selected ? <Text style={s.label}>{selected.title}</Text> : null}
    {shareError ? <PanelNotice error message={shareError} /> : null}
    {selected && kind === "memo" ? <View style={s.stack}>
      {linkedCandidatesQuery.isPending ? <PanelNotice message={linkedCopy.loading} /> : linkedCandidatesQuery.isError ? <>
        <PanelNotice error message={linkedCopy.loadError} />
        <PanelButton disabled={busy} label={linkedCopy.retry} onPress={() => void linkedCandidatesQuery.refetch()} />
      </> : <LinkedMemoSharePicker candidates={linkedCandidatesQuery.data.candidates} truncated={linkedCandidatesQuery.data.truncated} selectedIds={linkedSelection.selectedIds} onChange={linkedSelection.setSelectedIds} busy={busy} hint={linkedCopy.groupHint} />}
    </View> : null}
    <PanelButton disabled={busy || !selected || (kind === "memo" && linkedCandidatesQuery.isPending)} label={kind === "memo" && linkedCandidatesQuery.isError ? "只分享当前笔记" : "确认共享"} onPress={() => {
      if (!selected) return;
      const submitLabel = t(kind === "memo" && linkedCandidatesQuery.isError ? "只分享当前笔记" : "确认共享");
      let writeAttempted = false;
      Alert.alert(submitLabel, `${selected.title}\n${t(canEdit ? "组内全员可编辑" : "其他人只能查看，无法修改。")}`, [{ text: t("取消"), style: "cancel" }, { text: submitLabel, onPress: () => {
        // Native confirmation can outlive a candidate refresh or a group switch.
        if (latestLinkedSelection.current.scope !== linkedSelection.scope) return;
        const selectedIds = latestLinkedSelection.current.selectedIds;
        setShareError("");
        act(() => kind === "memo"
          ? createMemoShareSelection({
              memoId: selected.id,
              selectedMemoIds: selectedIds,
              loadCandidates: () => client!.listLinkedMemoShareCandidates(selected.id, groupId),
              shareMemo: (id) => {
                writeAttempted = true;
                return client!.createGroupShare(groupId, { targetType: "memo", targetId: id, editMode: canEdit ? "group" : "author", editorUserIds: [], allowCopy });
              },
            })
          : client!.createGroupShare(groupId, { targetType: kind, targetId: selected.id, editMode: canEdit ? "group" : "author", editorUserIds: [], allowCopy }), onCreated, (error) => {
            setShareError(error instanceof LinkedMemoShareSelectionError
              ? linkedCopy.selectionChanged
              : kind === "memo" && selectedIds.length
                ? writeAttempted ? linkedCopy.shareError : linkedCopy.loadError
                : t(mobileAccountError(error)));
            linkedSelection.reset();
            // The parent invalidates SHARING_KEY after this handler, refetching
            // the active candidate query as well as the actual group grants.
          });
      } }]);
    }} />
  </View>;
};
