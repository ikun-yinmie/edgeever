import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Constants from "expo-constants";
import { useRef, useState } from "react";
import { Platform, Switch, View } from "react-native";
import { Text } from "./LocalizedText";
import { mobileAccountError, mobileSettingsRetrySeconds, resolveMobileFeedbackOperation, type MobileFeedbackOperation } from "../lib/mobile-account-sharing";
import { useSession } from "../lib/session";
import { MobileAccountEmailPanel, usePanelCountdown } from "./MobileAccountEmailPanel";
import { PanelButton, PanelField, PanelLoading, PanelNotice, useMobileAccountEmail, usePanelStyles, useSettingsCopy } from "./MobileSettingsPanelKit";

export const MobileFeedbackPanel = () => {
  const { client } = useSession();
  const cache = useQueryClient();
  const s = usePanelStyles();
  const t = useSettingsCopy();
  const email = useMobileAccountEmail();
  const config = useQuery({ queryKey: ["feedback-config"], queryFn: () => client!.getFeedbackConfig(), enabled: Boolean(client) });
  const [content, setContent] = useState("");
  const [includeSystemInfo, setIncludeSystemInfo] = useState(false);
  const [deadline, setDeadline] = useState(0);
  const seconds = usePanelCountdown(deadline);
  const operation = useRef<MobileFeedbackOperation | null>(null);
  const verifiedEmail = email.data?.accountEmail.emailVerifiedAt ? email.data.accountEmail.email : null;
  const submit = useMutation({
    mutationFn: () => {
      const payload = {
        content: content.trim(),
        replyTo: verifiedEmail,
        systemInfo: includeSystemInfo ? `EdgeEver Android ${Constants.expoConfig?.version ?? "unknown"}; ${Platform.OS} ${Platform.Version}` : null,
      };
      operation.current = resolveMobileFeedbackOperation(operation.current, payload);
      return client!.submitFeedback({ ...payload, requestId: operation.current.requestId });
    },
    onSuccess: () => { setContent(""); operation.current = null; },
    onError: async (error) => {
      const retry = mobileSettingsRetrySeconds(error);
      if (retry) setDeadline(Date.now() + retry * 1000);
      await cache.invalidateQueries({ queryKey: ["account-email"] });
      await cache.invalidateQueries({ queryKey: ["feedback-config"] });
    },
  });
  const canSubmit = Boolean(client && verifiedEmail && config.data?.feedback.enabled && !email.isError && !config.isError && !submit.isPending && !seconds && content.trim().length > 0 && content.trim().length <= 5000);
  return <View style={s.stack}>
    <View style={s.panel}>
      <Text style={s.title}>{t("意见反馈")}</Text>
      <PanelNotice message="向本站管理员报告问题或提出建议。" />
      {config.isPending || email.isPending ? <PanelLoading /> : null}
      {config.isError || email.isError ? <><PanelNotice error message="无法加载反馈配置，请检查网络后重试。" /><PanelButton label="重试" onPress={() => { void config.refetch(); void email.refetch(); }} /></> : null}
      {config.data && !config.data.feedback.enabled ? <PanelNotice error message="本站未开启反馈或尚未配置 SMTP 邮件服务，请联系管理员。" /> : null}
      {config.data?.feedback.contactEmail ? <><PanelNotice message="也可以直接联系本站管理员：" /><Text selectable style={s.label}>{config.data.feedback.contactEmail}</Text></> : null}
      {verifiedEmail ? <Text selectable style={s.help}>{verifiedEmail}</Text> : !email.isPending && !email.isError ? <PanelNotice message="请先绑定并验证账户邮箱，再提交反馈。" /> : null}
      <PanelField editable={!submit.isPending} label="反馈内容" maxLength={5000} multiline onChangeText={(value) => { setContent(value); if (submit.isSuccess) submit.reset(); }} style={[s.input, { minHeight: 160, textAlignVertical: "top" }]} value={content} />
      <Text style={s.help}>{`${content.length} / 5000`}</Text>
      <View style={s.row}><Switch accessibilityLabel={t("附带系统信息（可选）")} disabled={submit.isPending} onValueChange={setIncludeSystemInfo} value={includeSystemInfo} /><Text style={s.help}>{t("附带系统信息（可选）")}</Text></View>
      <PanelNotice message="仅发送经过隐私过滤的系统信息；不包含实例地址或本地路径。请勿在反馈中填写密码、Token 或私人笔记内容。" />
      <PanelNotice message="每个账号在滚动 5 小时内最多成功提交 3 次，发送失败不占用额度。" />
      {seconds > 0 ? <Text style={s.help}>{`${t("剩余秒数")}: ${seconds}`}</Text> : null}
      {submit.error ? <PanelNotice error message={mobileAccountError(submit.error)} /> : null}
      {submit.isSuccess ? <PanelNotice message="反馈已发送，感谢你的反馈！" /> : null}
      <PanelButton disabled={!canSubmit} label={submit.isPending ? "正在提交…" : "提交反馈"} onPress={() => submit.mutate()} />
    </View>
    {!verifiedEmail && !email.isPending && !email.isError ? <MobileAccountEmailPanel /> : null}
  </View>;
};
