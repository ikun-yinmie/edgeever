import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { View } from "react-native";
import { Text } from "./LocalizedText";
import { mobileAccountError, mobileSettingsRetrySeconds } from "../lib/mobile-account-sharing";
import { useSession } from "../lib/session";
import { PanelButton, PanelField, PanelLoading, PanelNotice, useMobileAccountEmail, usePanelStyles, useSettingsCopy } from "./MobileSettingsPanelKit";

export const usePanelCountdown = (deadline: number) => {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    setNow(Date.now());
    if (deadline <= Date.now()) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [deadline]);
  return Math.max(0, Math.ceil((deadline - now) / 1000));
};

export const MobileAccountEmailPanel = () => {
  const { client } = useSession();
  const queryClient = useQueryClient();
  const query = useMobileAccountEmail();
  const s = usePanelStyles();
  const t = useSettingsCopy();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [requestedEmail, setRequestedEmail] = useState<string | null>(null);
  const [deadline, setDeadline] = useState(0);
  const seconds = usePanelCountdown(deadline);
  const [notice, setNotice] = useState("");
  const [validationError, setValidationError] = useState("");
  const onError = (error: unknown) => {
    setNotice("");
    const retry = mobileSettingsRetrySeconds(error);
    if (retry) setDeadline(Date.now() + retry * 1000);
  };
  const request = useMutation({
    mutationFn: () => client!.requestAccountEmailCode({ email: email.trim(), currentPassword: password }),
    onSuccess: (result) => {
      setRequestedEmail(email.trim());
      setCode("");
      setDeadline(Date.now() + result.cooldownSeconds * 1000);
      setNotice("验证码已发送，请查收邮件。");
    },
    onError,
  });
  const verify = useMutation({
    mutationFn: () => client!.verifyAccountEmail({ email: email.trim(), currentPassword: password, code: code.trim() }),
    onSuccess: async () => {
      setPassword("");
      setEmail("");
      setCode("");
      setRequestedEmail(null);
      setNotice("邮箱已验证");
      await queryClient.invalidateQueries({ queryKey: ["account-email"] });
    },
    onError,
  });
  const account = query.data?.accountEmail;
  const busy = request.isPending || verify.isPending;
  const available = Boolean(client && account?.canManage && account.emailDeliveryConfigured);
  const error = validationError || (verify.error ? mobileAccountError(verify.error) : request.error ? mobileAccountError(request.error) : "");
  return <View style={s.panel}>
    <Text style={s.title}>{t("绑定邮箱")}</Text>
    {query.isPending ? <PanelLoading /> : query.isError ? <><PanelNotice error message={mobileAccountError(query.error)} /><PanelButton label="重试" onPress={() => void query.refetch()} /></> : <>
      <Text style={s.label}>{t(account?.emailVerifiedAt ? "邮箱已验证" : account?.email ? "邮箱尚未验证" : "尚未绑定邮箱")}</Text>
      {account?.email ? <Text selectable>{account.email}</Text> : null}
      {account?.emailVerifiedAt ? <PanelNotice message="验证新邮箱前，原绑定邮箱仍然有效。" /> : null}
      {!account?.canManage ? <PanelNotice message="此账户不支持管理绑定邮箱。" /> : !account.emailDeliveryConfigured ? <PanelNotice error message="本站尚未配置 SMTP 邮件服务，请联系管理员。" /> : null}
      <PanelField editable={available && !busy} keyboardType="email-address" label="新邮箱" onChangeText={(value) => { setEmail(value); setRequestedEmail(null); setCode(""); setNotice(""); setValidationError(""); request.reset(); verify.reset(); }} value={email} />
      <PanelField autoComplete="current-password" editable={available && !busy} label="当前密码" onChangeText={setPassword} secureTextEntry value={password} />
      <PanelButton disabled={!available || busy || seconds > 0} label="发送验证码" onPress={() => {
        verify.reset(); request.reset(); setValidationError(""); setNotice("");
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) || !password) { setValidationError("请填写有效邮箱及当前密码。"); return; }
        request.mutate();
      }} />
      {seconds > 0 ? <Text style={s.help}>{`${t("剩余秒数")}: ${seconds}`}</Text> : null}
      <PanelField autoComplete="one-time-code" editable={available && !busy && requestedEmail === email.trim()} keyboardType="number-pad" label="验证码" maxLength={6} onChangeText={setCode} value={code} />
      <PanelButton disabled={!available || busy || requestedEmail !== email.trim() || !/^\d{6}$/.test(code.trim()) || !password} label="确认绑定" onPress={() => { request.reset(); setValidationError(""); setNotice(""); verify.mutate(); }} />
    </>}
    {busy ? <PanelLoading /> : null}
    {error ? <PanelNotice error message={error} /> : null}
    {notice ? <PanelNotice message={notice} /> : null}
  </View>;
};
