import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { useFocusEffect } from "@react-navigation/native";
import { Alert, Linking, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { Card } from "../components/Card";
import { DrinkAvatarArt } from "../components/DrinkAvatarArt";
import { EmptyPanel } from "../components/EmptyPanel";
import { LegalInfoModal } from "../components/LegalInfoModal";
import { MobileScreen, Section } from "../components/MobileScreen";
import { Notice } from "../components/Notice";
import { OrderDetailIcon } from "../components/OrderDetailIcon";
import { PrimaryButton } from "../components/PrimaryButton";
import { ProfileEditModal } from "../components/ProfileEditModal";
import { ThemeToggleButton } from "../components/ThemeToggleButton";
import { demoPickupRule } from "../mock/demoPickupRule";
import { useAppState } from "../state/AppStateContext";
import { maxFontSizeMultiplier, radii, sizes, spacing, typeScale } from "../theme/tokens";
import { useTheme, useThemedStyles } from "../theme/ThemeContext";
import {
  closeAccount,
  getCustomerSavings,
  getNotificationPreferences,
  getPickupOverdueRule,
  getProfile,
  updateNotificationPreferences,
  updateProfile,
} from "../utils/apiClient";
import { normalizeCustomerSavings } from "../utils/customerSavings";
import { isDemoMode } from "../utils/demoMode";
import {
  createOrderNotificationPreferenceState,
  loadOrderNotificationPreference,
  orderNotificationPreferenceReducer,
  saveOrderNotificationPreference,
} from "../utils/orderNotificationPreference";
import { registerForPushNotifications } from "../utils/pushNotifications";

function useCustomerSavings(enabled) {
  const [state, setState] = useState({ status: "loading", savings: null });
  const [reloadCount, setReloadCount] = useState(0);
  useFocusEffect(useCallback(() => {
    if (!enabled) return undefined;
    let active = true;
    setState((current) => (current.savings ? current : { status: "loading", savings: null }));
    getCustomerSavings()
      .then((payload) => {
        if (!active) return;
        const savings = normalizeCustomerSavings(payload);
        setState(savings ? { status: "ready", savings } : { status: "error", savings: null });
      })
      .catch(() => {
        if (active) setState({ status: "error", savings: null });
      });
    return () => { active = false; };
  }, [enabled, reloadCount]));
  return { ...state, retry: () => setReloadCount((count) => count + 1) };
}

function useProfileSettings(userId, fallbackDisplayName) {
  const [state, setState] = useState({ status: "loading", displayAlias: null, avatarKey: null, demoMode: false });
  const [reloadCount, setReloadCount] = useState(0);
  useFocusEffect(useCallback(() => {
    if (!userId) return undefined;
    let active = true;
    const demoMode = isDemoMode();
    if (demoMode) {
      setState((current) => (current.status === "loading"
        ? { status: "ready", displayAlias: fallbackDisplayName, avatarKey: null, demoMode: true }
        : current));
      return undefined;
    }
    setState((current) => (current.status === "ready" ? current : { ...current, status: "loading" }));
    getProfile()
      .then((payload) => {
        if (!active) return;
        setState({ status: "ready", displayAlias: payload.displayAlias, avatarKey: payload.avatarKey, demoMode: false });
      })
      .catch(() => {
        if (active) setState((current) => ({ ...current, status: "error" }));
      });
    return () => { active = false; };
  }, [userId, fallbackDisplayName, reloadCount]));

  const save = useCallback(async ({ displayAlias, avatarKey }) => {
    if (state.demoMode) {
      setState((current) => ({ ...current, displayAlias, avatarKey }));
      return;
    }
    setState((current) => ({ ...current, status: "saving" }));
    try {
      const payload = await updateProfile({ displayAlias, avatarKey });
      setState({ status: "ready", displayAlias: payload.displayAlias, avatarKey: payload.avatarKey, demoMode: false });
    } catch (error) {
      setState((current) => ({ ...current, status: "ready" }));
      throw error;
    }
  }, [state.demoMode]);

  return { ...state, retry: () => setReloadCount((count) => count + 1), save };
}

function ProfileHeading({ children }) {
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={styles.headingRow}>
      <View style={styles.headingBar} />
      <Text accessibilityRole="header" style={styles.headingText}>{children}</Text>
    </View>
  );
}

function useOrderNotificationPreference(userId) {
  const enabled = Boolean(userId);
  const demoMode = isDemoMode();
  const [state, dispatch] = useReducer(
    orderNotificationPreferenceReducer,
    { demoMode },
    createOrderNotificationPreferenceState
  );
  const [reloadCount, setReloadCount] = useState(0);
  const hasLoadedOnceRef = useRef(false);
  // 追蹤畫面是否仍有焦點。toggle() 是長時間的非同步流程，可能跨越取得焦點、失去焦點及重新取得焦點的週期。
  // react-native-screens 會維持畫面掛載，所以不會觸發卸載。畫面失去焦點後會略過狀態派送，
  // 避免過時的 toggle() 結果覆蓋重新取得焦點時載入的新狀態。
  const focusActiveRef = useRef(false);

  useFocusEffect(useCallback(() => {
    focusActiveRef.current = true;
    if (!enabled || demoMode) return () => { focusActiveRef.current = false; };
    let active = true;
    if (!hasLoadedOnceRef.current) dispatch({ type: "LOAD_START" });
    loadOrderNotificationPreference({ demoMode, getPreference: getNotificationPreferences })
      .then((result) => {
        if (active) {
          hasLoadedOnceRef.current = true;
          dispatch({ type: "LOAD_SUCCESS", ...result });
        }
      })
      .catch(() => {
        if (active) dispatch({ type: "LOAD_FAILURE" });
      });
    return () => {
      active = false;
      focusActiveRef.current = false;
    };
  }, [demoMode, enabled, reloadCount, userId]));

  const toggle = useCallback(async () => {
    if (!enabled || state.status !== "ready") return;
    const nextEnabled = !state.orderNotificationsEnabled;
    dispatch({ type: "SAVE_START" });
    let preferenceConfirmed = false;
    try {
      const result = await saveOrderNotificationPreference({
        demoMode,
        nextEnabled,
        updatePreference: updateNotificationPreferences,
        onPreferenceSaved: (preference) => {
          preferenceConfirmed = true;
          if (focusActiveRef.current) dispatch({ type: "SAVE_CONFIRMED", ...preference });
        },
        registerDevice: registerForPushNotifications,
      });
      if (!focusActiveRef.current) return;
      if (preferenceConfirmed) {
        dispatch({ type: "REGISTRATION_RESULT", registrationStatus: result.registrationStatus });
      } else {
        dispatch({ type: "SAVE_SUCCESS", ...result });
      }
    } catch {
      if (!focusActiveRef.current) return;
      dispatch(preferenceConfirmed
        ? { type: "REGISTRATION_RESULT", registrationStatus: "failed" }
        : { type: "SAVE_FAILURE" });
    }
  }, [demoMode, enabled, state.orderNotificationsEnabled, state.status]);

  return {
    state,
    retry: () => setReloadCount((count) => count + 1),
    toggle,
  };
}

function NotificationPreferenceNotice({ state, onRetry }) {
  if (state.status === "error" || state.error === "load_failed") {
    return (
      <Notice accessibilityRole="alert" tone="danger" message="暫時無法載入通知設定，請稍後再試。">
        <PrimaryButton label="重新載入" variant="secondary" onPress={onRetry} />
      </Notice>
    );
  }
  if (state.error === "save_failed") {
    return <Notice accessibilityRole="alert" tone="danger" message="通知設定沒有儲存，請稍後再試。" />;
  }
  if (state.registrationStatus === "permission_denied") {
    return (
      <Notice tone="warning" message="帳號已開啟通知，但這支手機的系統通知權限仍被關閉。">
        {Platform.OS === "android" ? (
          <PrimaryButton label="前往系統設定" variant="secondary" onPress={() => Linking.openSettings().catch(() => {})} />
        ) : null}
      </Notice>
    );
  }
  if (["failed", "not_configured"].includes(state.registrationStatus)) {
    return <Notice tone="warning" message="帳號設定已儲存，但這支手機暫時無法完成推播註冊。" />;
  }
  return null;
}

export function ProfileScreen({ currentUserProfile, memberAction }) {
  const styles = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const { logout, actions } = useAppState();
  const savings = useCustomerSavings(Boolean(currentUserProfile));
  const [editVisible, setEditVisible] = useState(false);
  const profileSettings = useProfileSettings(currentUserProfile?.id, currentUserProfile?.displayName);
  // currentUserProfile 只在登入時設定一次（見 AppStateProvider 的 selectRole）。首頁的會員卡片會直接讀取它。
  // 如果不在這裡更新，即使 profileSettings 已取得儲存的暱稱或頭像，首頁仍會顯示登入時的 displayName／首字。
  useEffect(() => {
    if (profileSettings.status !== "ready") return;
    actions.updateCurrentUserProfileDisplay({
      displayAlias: profileSettings.displayAlias,
      avatarKey: profileSettings.avatarKey
    });
  }, [actions, profileSettings.status, profileSettings.displayAlias, profileSettings.avatarKey]);
  const [pickupRuleOpen, setPickupRuleOpen] = useState(false);
  const [pickupRule, setPickupRule] = useState({ status: "idle", content: "" });
  const [legalType, setLegalType] = useState(null);
  const notificationPreference = useOrderNotificationPreference(currentUserProfile?.id);
  const [closeAccountState, setCloseAccountState] = useState({ status: "idle", error: null });

  async function handleCloseAccount() {
    setCloseAccountState({ status: "closing", error: null });
    try {
      if (!isDemoMode()) await closeAccount();
      logout();
    } catch (error) {
      setCloseAccountState({
        status: "error",
        error: error?.payload?.error === "account_not_found"
          ? "找不到這個帳號，可能已經關閉過了。"
          : "關閉帳號失敗，請稍後再試。"
      });
    }
  }

  function confirmCloseAccount() {
    const message = "帳號關閉後會立即無法登入，暱稱、頭像與個人資料會被清除；已產生的訂單與付款紀錄會依法規保留。確定要關閉帳號嗎？";
    if (Platform.OS === "web") {
      if (window.confirm(message)) handleCloseAccount();
      return;
    }
    Alert.alert(
      "關閉帳號",
      message,
      [
        { text: "取消", style: "cancel" },
        { text: "確定關閉", style: "destructive", onPress: handleCloseAccount }
      ]
    );
  }

  if (!currentUserProfile) {
    return (
      <MobileScreen title="個人中心" headerRight={<ThemeToggleButton />}>
        <Section title="會員資料">
          <EmptyPanel>找不到目前登入的會員資料，請重新登入。</EmptyPanel>
          <PrimaryButton label="重新登入" onPress={memberAction} />
        </Section>
      </MobileScreen>
    );
  }

  const displayName = profileSettings.displayAlias || currentUserProfile.displayName || "會員";
  const notificationState = notificationPreference.state;
  const notificationBusy = ["loading", "saving", "registering"].includes(notificationState.status);
  const notificationDisabled = ["loading", "saving", "error"].includes(notificationState.status);
  const notificationChecked = !["loading", "error"].includes(notificationState.status)
    && notificationState.orderNotificationsEnabled;
  const notificationDescription = notificationState.status === "loading"
    ? "正在載入通知設定…"
    : notificationState.status === "saving"
      ? "正在儲存通知設定…"
      : notificationState.status === "registering"
        ? "通知已開啟，正在註冊此裝置…"
      : notificationState.demoMode
        ? "展示模式，不會儲存至帳號"
        : "成團、可取餐及取消通知";
  const showPickupRule = async () => {
    if (pickupRuleOpen) {
      setPickupRuleOpen(false);
      return;
    }
    setPickupRuleOpen(true);
    if (pickupRule.status === "ready") return;
    if (isDemoMode()) {
      setPickupRule({ status: "ready", content: `${demoPickupRule.title}\n${demoPickupRule.content}` });
      return;
    }
    setPickupRule({ status: "loading", content: "" });
    try {
      const rule = await getPickupOverdueRule();
      setPickupRule({ status: "ready", content: `${rule.title}\n${rule.content}` });
    } catch {
      setPickupRule({ status: "error", content: "取餐規則暫時無法載入，請稍後再試。" });
    }
  };

  return (
    <>
    <MobileScreen title="個人中心" headerRight={<ThemeToggleButton />}>
      <View style={styles.memberBlock}>
        <View style={styles.memberRow}>
          {profileSettings.avatarKey ? (
            <DrinkAvatarArt avatarKey={profileSettings.avatarKey} size={72} />
          ) : (
            <View style={styles.avatar}>
              <Text maxFontSizeMultiplier={maxFontSizeMultiplier} style={styles.avatarText}>{displayName.slice(0, 1)}</Text>
            </View>
          )}
          <View style={styles.memberInfo}>
            <Text numberOfLines={1} style={styles.memberName}>{displayName}</Text>
            {currentUserProfile.email ? <Text numberOfLines={1} style={styles.memberEmail}>{currentUserProfile.email}</Text> : null}
          </View>
          <Pressable accessibilityRole="button" accessibilityLabel="編輯會員資料" onPress={() => setEditVisible(true)} style={styles.editButton}>
            <Ionicons name="pencil" size={16} color={colors.accentInk} />
            <Text style={styles.editLabel}>編輯</Text>
          </Pressable>
        </View>
        {profileSettings.status === "error" ? (
          <Notice accessibilityRole="alert" tone="danger" message="暫時無法載入會員資料，請稍後再試。">
            <PrimaryButton label="重新載入" variant="secondary" onPress={profileSettings.retry} />
          </Notice>
        ) : null}
        {profileSettings.demoMode ? <Text style={styles.previewCaption}>展示模式，不會儲存至會員帳號。</Text> : null}
      </View>

      <View style={styles.sectionBlock}>
        <ProfileHeading>省錢統計</ProfileHeading>
        <SavingsSummary status={savings.status} savings={savings.savings} onRetry={savings.retry} />
      </View>

      <View style={styles.sectionBlock}>
        <ProfileHeading>設定</ProfileHeading>
        <Card style={styles.settingsCard}>
          <Pressable
            accessibilityRole="switch"
            accessibilityLabel="訂單通知"
            accessibilityState={{
              checked: notificationChecked,
              disabled: notificationDisabled,
              busy: notificationBusy,
            }}
            disabled={notificationDisabled}
            onPress={notificationPreference.toggle}
            style={[styles.settingsRow, notificationDisabled && styles.settingsRowDisabled]}
          >
            <Ionicons name="notifications-outline" size={24} color={colors.accent} />
            <View style={styles.settingsCopy}>
              <Text style={styles.settingsTitle}>訂單通知</Text>
              <Text style={styles.settingsDescription}>{notificationDescription}</Text>
            </View>
            <View style={[styles.switchTrack, notificationChecked && styles.switchTrackOn]}>
              <View style={[styles.switchThumb, notificationChecked && styles.switchThumbOn]} />
            </View>
          </Pressable>
          <View style={styles.divider} />
          <Pressable accessibilityRole="button" accessibilityLabel="查看取餐規則" onPress={showPickupRule} style={styles.settingsRow}>
            <OrderDetailIcon name="receipt" size={28} />
            <Text style={[styles.settingsTitle, styles.settingsCopy]}>取餐規則</Text>
            <Ionicons name={pickupRuleOpen ? "chevron-up" : "chevron-down"} size={18} color={colors.textSecondary} />
          </Pressable>
          {pickupRuleOpen ? <Text style={styles.ruleText}>{pickupRule.status === "loading" ? "正在載入取餐規則…" : pickupRule.content}</Text> : null}
        </Card>
        <NotificationPreferenceNotice state={notificationState} onRetry={notificationPreference.retry} />
      </View>

      <View style={styles.legalRow}>
        <Pressable accessibilityRole="link" onPress={() => setLegalType("terms")} style={styles.legalTarget}><Text style={styles.legalLink}>服務條款</Text></Pressable>
        <Text style={styles.legalSeparator}>·</Text>
        <Pressable accessibilityRole="link" onPress={() => setLegalType("privacy")} style={styles.legalTarget}><Text style={styles.legalLink}>隱私政策</Text></Pressable>
      </View>

      <Section title="帳號">
        <PrimaryButton label="登出" variant="secondary" onPress={logout} />
        <PrimaryButton
          disabled={closeAccountState.status === "closing"}
          label={closeAccountState.status === "closing" ? "關閉中…" : "關閉帳號"}
          onPress={confirmCloseAccount}
          variant="secondary"
        />
        {closeAccountState.status === "error" ? (
          <Notice accessibilityRole="alert" tone="danger" message={closeAccountState.error} />
        ) : null}
      </Section>
    </MobileScreen>
    <ProfileEditModal
      avatarKey={profileSettings.avatarKey}
      displayAlias={displayName}
      onClose={() => setEditVisible(false)}
      onSave={async (profile) => {
        await profileSettings.save(profile);
        setEditVisible(false);
      }}
      saving={profileSettings.status === "saving"}
      visible={editVisible}
    />
    <LegalInfoModal type={legalType} onClose={() => setLegalType(null)} />
    </>
  );
}

function SavingsSummary({ status, savings, onRetry }) {
  const styles = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const [explanationOpen, setExplanationOpen] = useState(false);
  if (status === "loading") return <EmptyPanel>正在計算你省下的金額…</EmptyPanel>;
  if (status === "error") {
    return (
      <Notice accessibilityRole="alert" tone="danger" message="暫時無法載入省錢統計，請稍後再試。">
        <PrimaryButton label="重新載入" variant="secondary" onPress={onRetry} />
      </Notice>
    );
  }
  if (savings.savedOrderCount === 0) {
    return <EmptyPanel title="還沒有省錢紀錄">參加的團購成團並完成請款後，折扣省下的金額會累計在這裡。</EmptyPanel>;
  }
  return (
    <Card style={styles.savingsCard}>
      <Text maxFontSizeMultiplier={maxFontSizeMultiplier} style={styles.savingsLabel}>累計省下</Text>
      <Text maxFontSizeMultiplier={maxFontSizeMultiplier} style={styles.savingsAmount}>
        {new Intl.NumberFormat("zh-TW").format(savings.totalSavedAmount)} 元
      </Text>
      <View style={styles.divider} />
      <Text style={styles.savingsDetail}>•  {savings.savedOrderCount} 筆訂單</Text>
      <Text style={styles.savingsDetail}>•  {savings.savedCupCount} 杯飲品</Text>
      <Pressable accessibilityRole="button" accessibilityLabel="統計說明" onPress={() => setExplanationOpen((open) => !open)} style={styles.explanationRow}>
        <Ionicons name="information-circle-outline" size={20} color={colors.accentInk} />
        <Text style={styles.explanationLabel}>統計說明</Text>
        <Ionicons name={explanationOpen ? "chevron-up" : "chevron-down"} size={18} color={colors.textSecondary} />
      </Pressable>
      {explanationOpen ? <Text style={styles.savingsNote}>累計省下＝符合條件的訂單原價減最終請款金額；訂單數與飲品杯數也只計入有實際折扣的訂單。已全額退款、逾期未取或團購被取消的不列入；部分退款不會改變原本的團購折扣金額。</Text> : null}
    </Card>
  );
}

const makeStyles = (colors) => StyleSheet.create({
  memberBlock: { gap: spacing.s12 },
  memberRow: { flexDirection: "row", alignItems: "center", gap: spacing.s12, minHeight: 76 },
  avatar: { width: 72, height: 72, borderRadius: radii.pill, alignItems: "center", justifyContent: "center", backgroundColor: colors.recess },
  avatarText: { ...typeScale.screenTitle, color: colors.text },
  memberInfo: { flex: 1, minWidth: 0, gap: spacing.s4 },
  memberName: { ...typeScale.loginAction, color: colors.text },
  memberEmail: { ...typeScale.body, color: colors.textSecondary },
  previewCaption: { ...typeScale.caption, color: colors.textSecondary },
  editButton: { minHeight: sizes.tap, flexDirection: "row", alignItems: "center", gap: spacing.s4 },
  editLabel: { ...typeScale.sectionTitle, color: colors.accentInk },
  sectionBlock: { gap: spacing.s12 },
  headingRow: { flexDirection: "row", alignItems: "center", gap: spacing.s8 },
  headingBar: { width: 6, height: 24, borderRadius: radii.xs, backgroundColor: colors.warmInk },
  headingText: { ...typeScale.loginAction, color: colors.text },
  savingsCard: { gap: spacing.s4, paddingVertical: spacing.s16, backgroundColor: colors.recess },
  savingsLabel: { ...typeScale.body, color: colors.textSecondary },
  savingsAmount: { ...typeScale.pearlNumber, color: colors.text },
  savingsDetail: { ...typeScale.body, color: colors.text },
  savingsNote: { ...typeScale.caption, color: colors.textSecondary },
  divider: { height: 1, backgroundColor: colors.lineRow, marginVertical: spacing.s4 },
  explanationRow: { minHeight: sizes.tap, flexDirection: "row", alignItems: "center", gap: spacing.s8 },
  explanationLabel: { ...typeScale.body, color: colors.accentInk, flex: 1 },
  settingsCard: { gap: 0, paddingVertical: spacing.s12 },
  settingsRow: { minHeight: 52, flexDirection: "row", alignItems: "center", gap: spacing.s12 },
  settingsRowDisabled: { opacity: 0.6 },
  settingsCopy: { flex: 1, minWidth: 0 },
  settingsTitle: { ...typeScale.sectionTitle, color: colors.text },
  settingsDescription: { ...typeScale.bodyDense, color: colors.textSecondary },
  switchTrack: { width: 46, height: 28, borderRadius: radii.pill, backgroundColor: colors.recess, borderWidth: sizes.stroke, borderColor: colors.lineInput, justifyContent: "center", padding: 2 },
  switchThumb: { width: 20, height: 20, borderRadius: radii.pill, backgroundColor: colors.lineInput },
  switchTrackOn: { backgroundColor: colors.accent, borderColor: colors.accent },
  switchThumbOn: { backgroundColor: colors.page, transform: [{ translateX: 18 }] },
  ruleText: { ...typeScale.bodyDense, color: colors.textSecondary, paddingTop: spacing.s8 },
  legalRow: { flexDirection: "row", justifyContent: "center", alignItems: "center", gap: spacing.s12, marginVertical: -spacing.s12 },
  legalTarget: { minHeight: sizes.tap, justifyContent: "center" },
  legalLink: { ...typeScale.body, color: colors.accentInk, textDecorationLine: "underline" },
  legalSeparator: { ...typeScale.body, color: colors.textSecondary }
});
