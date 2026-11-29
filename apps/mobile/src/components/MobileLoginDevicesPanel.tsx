import type { ListLoginDeviceSessionsResponse } from "@edgeever/client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Alert, View } from "react-native";
import {
  describeMobileLoginDevice,
  formatMobileLoginDeviceTime,
  mobileLoginDeviceActionError,
  mobileLoginDeviceRevokePrompt,
  performMobileLoginDeviceAction,
  type MobileLoginDeviceAction,
  type MobileLoginDeviceRevokeTarget,
} from "../lib/mobile-login-devices";
import { useMobileLocale } from "../lib/mobile-locale";
import { useSession } from "../lib/session";
import { Text } from "./LocalizedText";
import { MonitorSmartphone } from "./icons";
import { PanelButton, PanelField, PanelNotice, usePanelStyles } from "./MobileSettingsPanelKit";

const sessionsKey = ["login-device-sessions"];

/** Mount inside MobileSettingsScope so device metadata never enters the persisted notes cache. */
export const MobileLoginDevicesPanel = () => {
  const { client, signOut } = useSession();
  const { translate: t, resolvedLocale } = useMobileLocale();
  const s = usePanelStyles();
  const queryClient = useQueryClient();
  const mounted = useRef(true);
  const actionPending = useRef(false);
  const confirmationOpen = useRef(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [labelDraft, setLabelDraft] = useState("");
  const [notice, setNotice] = useState<{ message: string; error: boolean } | null>(null);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const query = useQuery({
    queryKey: sessionsKey,
    queryFn: () => client!.listLoginDeviceSessions(),
    enabled: Boolean(client),
    refetchOnMount: "always",
  });
  const mutation = useMutation({
    mutationFn: (action: MobileLoginDeviceAction) => performMobileLoginDeviceAction(client!, signOut, action),
    onSuccess: async (message, action) => {
      if (!mounted.current) return;
      if (action.type === "session" && action.session.isCurrent) return;
      setNotice(message ? { message, error: false } : null);
      if (action.type === "label") setEditingId(null);
      // Reflect a confirmed change even if the following refresh fails.
      queryClient.setQueryData<ListLoginDeviceSessionsResponse>(sessionsKey, (previous) => previous ? {
        ...previous,
        sessions: action.type === "label"
          ? previous.sessions.map((device) => device.id === action.sessionId ? { ...device, label: action.label.trim() || null } : device)
          : previous.sessions.filter((device) => action.type === "others" ? device.isCurrent : device.id !== action.session.id),
      } : previous);
      await queryClient.invalidateQueries({ queryKey: sessionsKey });
    },
    onError: (_error, action) => {
      if (mounted.current) setNotice({ message: mobileLoginDeviceActionError(action), error: true });
    },
    onSettled: () => { actionPending.current = false; },
  });
  const performAction = (action: MobileLoginDeviceAction) => {
    if (!mounted.current || !client || actionPending.current) return;
    actionPending.current = true;
    setNotice(null);
    mutation.mutate(action);
  };
  const confirmRevoke = (target: MobileLoginDeviceRevokeTarget, deviceName?: string) => {
    if (actionPending.current || confirmationOpen.current) return;
    confirmationOpen.current = true;
    const prompt = mobileLoginDeviceRevokePrompt(target);
    Alert.alert(t(prompt.title), [deviceName, t(prompt.description)].filter(Boolean).join("\n\n"), [
      { text: t("取消"), style: "cancel", onPress: () => { confirmationOpen.current = false; } },
      { text: t("确认退出"), style: "destructive", onPress: () => { confirmationOpen.current = false; performAction(target); } },
    ], { cancelable: true, onDismiss: () => { confirmationOpen.current = false; } });
  };
  if (!client) return null;
  const busy = mutation.isPending;
  const devices = [...(query.data?.sessions ?? [])].sort((a, b) => Number(b.isCurrent) - Number(a.isCurrent));
  return <View style={s.panel}>
    <View style={s.row}><MonitorSmartphone color="#16a06e" size={18} /><Text style={s.title}>{t("登录设备")}</Text></View>
    <PanelNotice message="查看当前账号仍保持登录的设备及最近访问时间。个人账号按系统分别限制网页和原生应用各一台设备，共享账号不受此限制；升级前的会话会保留。" />
    {query.isPending ? <View style={s.row}>
      <ActivityIndicator accessibilityLabel={t("正在加载登录设备...")} color="#16a06e" />
      <Text style={s.help}>{t("正在加载登录设备...")}</Text>
    </View> : null}
    {query.isError ? <PanelNotice error message="登录设备加载失败，请稍后重试。" /> : null}
    <View style={s.row}>
      <PanelButton disabled={busy || query.isFetching} label={query.isError ? "重试" : "刷新"} onPress={() => void query.refetch()} />
      <PanelButton danger disabled={busy || !devices.some((device) => !device.isCurrent)} label="退出其他所有设备" onPress={() => confirmRevoke({ type: "others" })} />
    </View>
    {query.data && !devices.length ? <PanelNotice message="暂无有效的登录设备。" /> : null}
    {devices.map((device) => {
      const details = describeMobileLoginDevice(device);
      const name = device.label || t(details.deviceName);
      const editing = editingId === device.id;
      const location = [device.ipAddress, device.ipCountry, device.ipRegion].filter(Boolean).join(" · ");
      return <View key={device.id} style={s.item}>
        <View style={s.row}>
          <Text style={s.label}>{name}</Text>
          {device.isCurrent ? <Text style={s.label}>{t("当前设备")}</Text> : null}
        </View>
        <Text style={s.help}>{`${t(details.platform)} · ${t(details.clientKind)}`}</Text>
        {location ? <Text selectable style={s.help}>{t(`位置：${location}`)}</Text> : null}
        <Text style={s.help}>{t(`上次访问：${formatMobileLoginDeviceTime(device.lastSeenAt, resolvedLocale)}`)}</Text>
        <Text style={s.help}>{t(`登录时间：${formatMobileLoginDeviceTime(device.createdAt, resolvedLocale)}`)}</Text>
        {editing ? <>
          <PanelField autoFocus editable={!busy} label="编辑设备备注" maxLength={80} onChangeText={setLabelDraft} placeholder={t("例如：办公室电脑")} value={labelDraft} />
          <View style={s.row}>
            <PanelButton disabled={busy} label="保存设备备注" onPress={() => performAction({ type: "label", sessionId: device.id, label: labelDraft })} />
            <PanelButton disabled={busy} label="取消编辑设备备注" onPress={() => { setEditingId(null); setLabelDraft(""); setNotice(null); }} />
          </View>
        </> : <View style={s.row}>
          <PanelButton disabled={busy} label="编辑设备备注" onPress={() => { setEditingId(device.id); setLabelDraft(device.label ?? ""); setNotice(null); }} />
          <PanelButton danger disabled={busy} label="退出此设备" onPress={() => confirmRevoke({ type: "session", session: device }, name)} />
        </View>}
      </View>;
    })}
    {busy ? <View style={s.row}>
      <ActivityIndicator accessibilityLabel={t(mutation.variables?.type === "label" ? "正在保存设备备注..." : "正在退出...")} color="#16a06e" />
      <Text style={s.help}>{t(mutation.variables?.type === "label" ? "正在保存设备备注..." : "正在退出...")}</Text>
    </View> : null}
    {notice ? <PanelNotice error={notice.error} message={notice.message} /> : null}
  </View>;
};
