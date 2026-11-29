import { QueryClientProvider, useQuery, useQueryClient } from "@tanstack/react-query";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { ActivityIndicator, AppState, Modal, StyleSheet, View, type TextInputProps } from "react-native";
import { Pressable, Text, TextInput } from "./LocalizedText";
import { useMobileLocale } from "../lib/mobile-locale";
import { resolveMobileThemeStyles, useMobileTheme } from "../lib/mobile-theme";
import { useSession } from "../lib/session";
import { clearMobileSettingsQueryClient, createMobileSettingsQueryClient } from "../lib/mobile-settings-cache";

// Panel queries intentionally have their own ephemeral cache. Shared notes never
// use the workspace memo keys or SQLite mirror. Replacing the session remounts
// this provider, including forms and any pending result observers.
const PersonalChangeContext = createContext<() => Promise<void>>(async () => undefined);
export const useMobilePersonalContentChanged = () => useContext(PersonalChangeContext);
export const MobileSettingsScope = ({ children }: { children: ReactNode }) => {
  const { session } = useSession();
  const workspaceCache = useQueryClient();
  const personalChanged = async () => {
    await Promise.all(["notebooks", "memos", "search", "task-memos"].map((kind) => workspaceCache.invalidateQueries({ queryKey: ["mobile", kind] })));
  };
  return <PersonalChangeContext.Provider value={personalChanged}><SettingsCache key={`${session?.baseUrl}\n${session?.user?.id}\n${session?.token}`}>{children}</SettingsCache></PersonalChangeContext.Provider>;
};
const SettingsCache = ({ children }: { children: ReactNode }) => {
  const [cache] = useState(createMobileSettingsQueryClient);
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") void cache.invalidateQueries();
    });
    return () => { subscription.remove(); clearMobileSettingsQueryClient(cache); };
  }, [cache]);
  return <QueryClientProvider client={cache}>{children}</QueryClientProvider>;
};
export const useMobileAccountEmail = () => {
  const { client, session } = useSession();
  return useQuery({ queryKey: ["account-email", session?.baseUrl, session?.user?.id], queryFn: () => client!.getAccountEmail(), enabled: Boolean(client), refetchOnMount: "always" });
};

const copy: Record<string, [string, string]> = {
  "账户与邮箱": ["Account and email", "アカウントとメール"],
  "群组与共享": ["Groups and sharing", "グループと共有"],
  "绑定邮箱": ["Account email", "メールアドレスの連携"],
  "当前密码不正确": ["Your current password is incorrect.", "現在のパスワードが正しくありません。"],
  "验证码": ["Verification code", "確認コード"],
  "无标题": ["Untitled", "無題"],
  "加入群组后可查看共享或分享个人内容。": ["Join the group to view shares or share your content.", "グループに参加すると共有を閲覧したり、個人コンテンツを共有できます。"],
  "邮箱已验证": ["Email verified", "メール確認済み"],
  "邮箱尚未验证": ["Email not verified", "メール未確認"],
  "尚未绑定邮箱": ["No email bound", "メール未連携"],
  "验证新邮箱前，原绑定邮箱仍然有效。": ["Your current email remains valid until the new address is verified.", "新しいアドレスの確認が完了するまで、現在のメールは有効です。"],
  "新邮箱": ["New email", "新しいメールアドレス"],
  "发送验证码": ["Send verification code", "確認コードを送信"],
  "验证码已发送，请查收邮件。": ["Verification code sent. Check your inbox.", "確認コードを送信しました。受信箱をご確認ください。"],
  "验证码不正确，请重新输入。": ["The verification code is incorrect. Try again.", "確認コードが正しくありません。再入力してください。"],
  "验证码已过期，请重新获取。": ["The code expired. Request a new one.", "コードの有効期限が切れました。再送信してください。"],
  "验证码发送过于频繁，请稍后再试。": ["Too many code requests. Please try again later.", "コードの送信回数が多すぎます。しばらくしてから再試行してください。"],
  "请填写有效邮箱及当前密码。": ["Enter a valid email and your current password.", "有効なメールアドレスと現在のパスワードを入力してください。"],
  "确认绑定": ["Verify and bind", "確認して連携"],
  "此邮箱已被其他账户绑定。": ["This email is bound to another account.", "このメールは別のアカウントに連携されています。"],
  "此账户不支持管理绑定邮箱。": ["Email management is unavailable for this account.", "このアカウントではメールを管理できません。"],
  "本站尚未配置 SMTP 邮件服务，请联系管理员。": ["SMTP email delivery is not configured. Contact the administrator.", "SMTP メール送信が設定されていません。管理者にお問い合わせください。"],
  "请先绑定并验证账户邮箱，再提交反馈。": ["Bind and verify your account email before submitting feedback.", "フィードバックを送る前に、メールを連携して確認してください。"],
  "本站未开启反馈或尚未配置 SMTP 邮件服务，请联系管理员。": ["Feedback is disabled or SMTP delivery is not configured. Contact the administrator.", "フィードバックが無効か SMTP が未設定です。管理者にお問い合わせください。"],
  "反馈已达到限额，请在倒计时结束后重试。草稿已保留。": ["Feedback limit reached. Retry after the countdown. Your draft is retained.", "送信上限に達しました。カウントダウン後に再試行してください。下書きは保持されています。"],
  "反馈服务繁忙，请稍后重试。草稿已保留。": ["Feedback is busy. Try again later. Your draft is retained.", "現在混雑しています。後で再試行してください。下書きは保持されています。"],
  "邮件发送失败，请稍后重试。": ["Email delivery failed. Try again later.", "メールの送信に失敗しました。後で再試行してください。"],
  "操作失败，请检查网络后重试。": ["Operation failed. Check your connection and retry.", "操作に失敗しました。接続を確認して再試行してください。"],
  "内容不存在或访问权限已变更，请刷新后重试。": ["Content is unavailable or access has changed. Refresh and retry.", "コンテンツが存在しないか、権限が変更されました。更新して再試行してください。"],
  "内容已发生变化，请刷新后重试。": ["Content has changed. Refresh and retry.", "コンテンツが変更されました。更新して再試行してください。"],
  "请求过于频繁，请稍后再试。": ["Too many requests. Please try again later.", "リクエストが多すぎます。後で再試行してください。"],
  "此内容已经共享到该群组。": ["This item is already shared with this group.", "この項目は既にこのグループに共有されています。"],
  "剩余秒数": ["Seconds remaining", "残り秒数"],
  "共享只在线读取，不保存到个人离线笔记。": ["Shared content is read online and is not saved to your personal offline notes.", "共有コンテンツはオンラインで読み込み、個人のオフラインノートには保存しません。"],
  "暂无共享内容": ["No shared content yet", "共有コンテンツはありません"],
  "暂无群组": ["No groups yet", "グループはありません"],
  "我共享出去的": ["Shared by me", "自分が共有したもの"],
  "与我共享": ["Shared with me", "自分への共有"],
  "群组": ["Groups", "グループ"],
  "刷新": ["Refresh", "更新"],
  "群组名称": ["Group name", "グループ名"],
  "群组说明": ["Group description", "グループの説明"],
  "创建群组": ["Create group", "グループを作成"],
  "保存群组": ["Save group", "グループを保存"],
  "删除群组": ["Delete group", "グループを削除"],
  "删除群组会撤销组内全部共享，个人笔记仍保留。": ["Deleting the group revokes all its shares. Personal notes are retained.", "グループを削除すると全ての共有が解除されます。個人のノートは保持されます。"],
  "移除成员": ["Remove member", "メンバーを削除"],
  "移除后，该成员将失去此群组授予的访问权限。": ["This member will lose access granted by this group.", "このメンバーはこのグループによるアクセス権を失います。"],
  "添加成员": ["Add member", "メンバーを追加"],
  "组内共享": ["Group shares", "グループ内の共有"],
  "搜索个人笔记": ["Search your notes", "個人ノートを検索"],
  "搜索成员": ["Search members", "メンバーを検索"],
  "共享个人内容": ["Share your content", "個人コンテンツを共有"],
  "选择共享内容": ["Select content to share", "共有する項目を選択"],
  "确认共享": ["Confirm share", "共有を確認"],
  "成员可编辑": ["Members can edit", "メンバーが編集可能"],
  "撤销后，成员将失去此项共享授予的访问权限。": ["Revoking removes access granted by this share.", "解除すると、この共有によるアクセス権が削除されます。"],
  "更改为只读": ["Make read-only", "読み取り専用に変更"],
  "允许全组编辑": ["Allow all members to edit", "全メンバーの編集を許可"],
  "停止允许副本": ["Disallow copies", "コピーを禁止"],
  "允许保存副本": ["Allow copies", "コピーの保存を許可"],
  "全组成员都将能够修改这项共享内容。": ["Every group member will be able to modify this shared content.", "グループの全メンバーがこの共有コンテンツを編集できるようになります。"],
  "当前仅支持在线查看共享笔记。": ["Shared notes are currently available for online viewing.", "共有ノートは現在オンライン閲覧に対応しています。"],
  "共享笔记在线保存，退出编辑前请保存更改。": ["Shared notes save online. Save changes before leaving the editor.", "共有ノートはオンラインで保存します。編集を終了する前に変更を保存してください。"],
  "放弃未保存的共享编辑？": ["Discard unsaved shared-note edits?", "未保存の共有ノートの編集を破棄しますか？"],
  "尚未保存的内容仅保留在当前页面，退出后将丢失。": ["Unsaved content exists only on this screen and will be lost when you leave.", "未保存の内容はこの画面にのみ保持されています。終了すると失われます。"],
  "编辑内容已变化，请重新打开笔记后编辑。": ["Content changed. Reopen the note before editing.", "コンテンツが変更されました。ノートを開き直して編集してください。"],
  "编辑器尚未返回完整内容，请稍后重试保存。": ["The editor has not returned the complete content. Retry saving shortly.", "エディターから全内容を取得できませんでした。少し待ってから保存を再試行してください。"],
  "保存为个人副本": ["Save a personal copy", "個人用コピーを保存"],
  "选择副本目标笔记本": ["Choose a notebook for your copy", "コピーの保存先を選択"],
  "当前共享不允许保存副本。": ["This share does not allow personal copies.", "この共有では個人用コピーが許可されていません。"],
  "内容显示受限，当前只允许阅读。": ["The display policy restricts this content to viewing.", "表示ポリシーの制限により、現在は閲覧のみ可能です。"],
  "副本已保存，可返回个人笔记查看。": ["Copy saved. Return to your personal notes to view it.", "コピーを保存しました。個人ノートに戻って確認できます。"],
  "操作成功": ["Operation completed", "操作が完了しました"],
  "允许成员将内容保存到个人笔记。": ["Allow members to save content to their personal notes.", "メンバーが個人ノートにコンテンツを保存できるようにします。"],
  "已完成": ["Done", "完了"],
  "更多结果": ["More results", "さらに表示"],
};
export const useSettingsCopy = () => {
  const { resolvedLocale, translate } = useMobileLocale();
  return (source: string) => resolvedLocale === "zh-CN" ? source : copy[source]?.[resolvedLocale === "ja" ? 1 : 0] ?? translate(source);
};
export const usePanelStyles = () => resolveMobileThemeStyles(baseStyles, useMobileTheme().resolvedTheme);
export const PanelButton = ({ label, onPress, disabled = false, danger = false }: { label: string; onPress: () => void; disabled?: boolean; danger?: boolean }) => {
  const s = usePanelStyles();
  const t = useSettingsCopy();
  return <Pressable accessibilityRole="button" accessibilityState={{ disabled }} disabled={disabled} onPress={onPress} style={[s.button, danger && s.dangerButton, disabled && s.disabled]}><Text style={s.buttonText}>{t(label)}</Text></Pressable>;
};
export const PanelField = ({ label, ...props }: TextInputProps & { label: string }) => {
  const s = usePanelStyles();
  const t = useSettingsCopy();
  return <View style={s.field}><Text style={s.label}>{t(label)}</Text><TextInput accessibilityLabel={t(label)} autoCapitalize="none" autoCorrect={false} style={s.input} {...props} /></View>;
};
export const PanelNotice = ({ message, error = false }: { message: string; error?: boolean }) => {
  const s = usePanelStyles();
  const t = useSettingsCopy();
  return <Text accessibilityLiveRegion="polite" style={error ? s.error : s.help}>{t(message)}</Text>;
};
export const PanelLoading = () => <ActivityIndicator accessibilityLabel="Loading" color="#16a06e" />;
export const PanelModal = ({ title, onBack, children }: { title: string; onBack: () => void; children: ReactNode }) => {
  const s = usePanelStyles();
  return <Modal animationType="slide" onRequestClose={onBack} visible><View style={s.modal}><View style={s.header}><PanelButton label="返回" onPress={onBack} /><Text numberOfLines={2} style={s.title}>{title}</Text></View>{children}</View></Modal>;
};
const baseStyles = StyleSheet.create({
  panel: { backgroundColor: "#ffffff", borderRadius: 14, padding: 16, gap: 14 },
  stack: { gap: 12 },
  row: { flexDirection: "row", flexWrap: "wrap", gap: 8, alignItems: "center" },
  title: { color: "#17211a", fontSize: 17, fontWeight: "700", flexShrink: 1 },
  label: { color: "#334155", fontSize: 14, fontWeight: "600" },
  help: { color: "#64748b", fontSize: 13, lineHeight: 20 },
  error: { color: "#be123c", fontSize: 13, lineHeight: 20 },
  field: { gap: 6 },
  input: { color: "#17211a", backgroundColor: "#ffffff", borderColor: "#cad8cc", borderWidth: 1, borderRadius: 10, minHeight: 48, padding: 12 },
  button: { minHeight: 44, backgroundColor: "#15803d", borderRadius: 9, paddingHorizontal: 13, paddingVertical: 11, alignItems: "center", justifyContent: "center" },
  dangerButton: { backgroundColor: "#be123c" },
  buttonText: { color: "#ffffff", fontSize: 14, fontWeight: "600" },
  disabled: { opacity: 0.45 },
  item: { borderColor: "#cad8cc", borderWidth: 1, borderRadius: 10, padding: 12, gap: 8 },
  modal: { flex: 1, backgroundColor: "#ffffff" },
  header: { flexDirection: "row", alignItems: "center", gap: 12, padding: 12, paddingTop: 24 },
  scroll: { padding: 16, gap: 14, paddingBottom: 40 },
  flex: { flex: 1 },
});
