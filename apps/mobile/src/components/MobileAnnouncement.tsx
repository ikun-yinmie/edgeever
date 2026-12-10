import { useEffect, useRef, useState } from "react";
import { enUS, ja, zhCN } from "@edgeever/shared/i18n";
import { AppState, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useSession } from "../lib/session";
import { useMobileLocale } from "../lib/mobile-locale";
import { useMobileUpdate } from "../lib/mobile-update";
import { resolveMobileThemeStyles, useMobileTheme } from "../lib/mobile-theme";
import { createMobileAnnouncementController, isMobileClientUpdateNeeded, type MobileAnnouncementState } from "../lib/mobile-announcement";

const emptyState: MobileAnnouncementState = { announcement: null, visible: false, refreshing: false, error: false };

/** A dismissible native banner, not a modal and never an installer. */
export const MobileAnnouncement = () => {
  const { client, session } = useSession();
  const { resolvedLocale } = useMobileLocale();
  const { resolvedTheme } = useMobileTheme();
  const { installedVersion, checkForUpdate, status } = useMobileUpdate();
  const insets = useSafeAreaInsets();
  const [state, setState] = useState(emptyState);
  const controllerRef = useRef<ReturnType<typeof createMobileAnnouncementController> | null>(null);
  const scope = `${session?.baseUrl ?? ""}:${session?.user?.id ?? ""}`;

  useEffect(() => {
    setState(emptyState);
    if (!client || !session) return;
    const controller = createMobileAnnouncementController({
      fetchAnnouncement: () => client.getInstanceAnnouncement(),
      onChange: setState,
    });
    controllerRef.current = controller;
    void controller.refresh();
    const timer = setInterval(() => {
      if (AppState.currentState === "active") void controller.refresh();
    }, 60_000);
    const change = AppState.addEventListener("change", (next) => {
      if (next === "active") void controller.refresh();
    });
    // Android focus also fires when returning from the notification shade.
    const focus = AppState.addEventListener("focus", () => { void controller.refresh(); });
    return () => {
      clearInterval(timer);
      change.remove();
      focus.remove();
      controller.dispose();
      if (controllerRef.current === controller) controllerRef.current = null;
    };
  }, [client, scope]);

  const { announcement, visible } = state;
  if (!announcement || !visible) return null;
  const copy = ({ "en-US": enUS, "zh-CN": zhCN, ja } as const)[resolvedLocale].announcement;
  const styles = resolveMobileThemeStyles(baseStyles, resolvedTheme);
  const updateNeeded = isMobileClientUpdateNeeded(installedVersion, announcement.clientVersion);
  const busy = status === "checking" || status === "downloading";

  return (
    <View pointerEvents="box-none" style={[styles.overlay, { top: insets.top + 8 }]}>
      <View accessibilityLiveRegion="polite" style={styles.card} testID="mobile-announcement">
        <View style={styles.heading}>
          {/* Server-provided content stays literal text, not HTML/Markdown or translated UI copy. */}
          <Text style={styles.title}>{announcement.title || copy.title}</Text>
          <Pressable accessibilityRole="button" accessibilityLabel={copy.close} onPress={() => controllerRef.current?.dismiss()} style={styles.close}>
            <Text style={styles.closeText}>×</Text>
          </Pressable>
        </View>
        <ScrollView nestedScrollEnabled style={styles.content}>
          <Text selectable style={styles.body}>{announcement.content}</Text>
          {updateNeeded ? <Text style={styles.hint}>{copy.clientHint}</Text> : null}
        </ScrollView>
        <View style={styles.actions}>
          <Pressable accessibilityRole="button" onPress={() => controllerRef.current?.dismiss()} style={styles.button}>
            <Text style={styles.buttonText}>{copy.later}</Text>
          </Pressable>
          {updateNeeded ? (
            <Pressable accessibilityRole="button" accessibilityState={{ busy, disabled: busy }} disabled={busy}
              onPress={() => { void checkForUpdate(); }} style={[styles.button, busy && styles.disabled]}>
              <Text style={styles.buttonText}>{copy.updateClient}</Text>
            </Pressable>
          ) : null}
        </View>
      </View>
    </View>
  );
};

const baseStyles = StyleSheet.create({
  overlay: { position: "absolute", left: 12, right: 12, zIndex: 50, alignItems: "center" },
  card: { width: "100%", maxWidth: 600, borderColor: "#a7f3d0", borderWidth: 1, borderRadius: 12, backgroundColor: "#ffffff", padding: 12, gap: 8, elevation: 6 },
  heading: { flexDirection: "row", alignItems: "center", gap: 8 },
  title: { color: "#0f172a", fontSize: 15, fontWeight: "700", flex: 1 },
  close: { minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center" },
  closeText: { color: "#64748b", fontSize: 24 },
  content: { maxHeight: 160 },
  body: { color: "#0f172a", fontSize: 14, lineHeight: 21 },
  hint: { color: "#64748b", fontSize: 12, lineHeight: 18, marginTop: 8 },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8, justifyContent: "flex-end" },
  button: { backgroundColor: "#ecfdf5", borderRadius: 8, minHeight: 44, paddingHorizontal: 12, paddingVertical: 10, justifyContent: "center" },
  buttonText: { color: "#047857", fontSize: 13, fontWeight: "600", flexShrink: 1 },
  disabled: { opacity: 0.6 },
});
