import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { ActivitySyncNotice } from "../components/ActivitySyncNotice";
import { Card } from "../components/Card";
import { EmptyPanel } from "../components/EmptyPanel";
import { MobileScreen, Section } from "../components/MobileScreen";
import { Notice } from "../components/Notice";
import { OrderDetailIcon } from "../components/OrderDetailIcon";
import { PrimaryButton } from "../components/PrimaryButton";
import { StatusBadge } from "../components/StatusBadge";
import { RecruitingBadge } from "../components/RecruitingBadge";
import { maxFontSizeMultiplier, radii, sizes, spacing, typeScale } from "../theme/tokens";
import { getGroupBuyActivityById, isWithdrawalLocked } from "../utils/calculations";
import { formatDealFactorLabel } from "../utils/discountPercentFormat";
import { formatPickupTimeRangeLabel } from "../utils/deadlineTime";
import { getGroupBuyActivityStore } from "../utils/groupBuyActivityStores";
import { getGroupBuyActivityJoinAction } from "../utils/groupBuyActivityJoinState";
import { getGroupBuyActivityProgress } from "../utils/groupBuyActivityProgress";
import { goToCustomerHome } from "../navigation/goToCustomerHome";
import { useTheme, useThemedStyles } from "../theme/ThemeContext";

export function GroupBuyActivityDetailScreen({ navigation, route, appState, actions, selectedCustomerId }) {
  const styles = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const [notesExpanded, setNotesExpanded] = useState(false);
  const groupBuyActivity = getGroupBuyActivityById(appState.groupBuyActivities, route.params?.groupBuyActivityId);
  const existingOrder = groupBuyActivity
    ? appState.orders.find((order) => (
      order.groupBuyActivityId === groupBuyActivity.id
        && order.customerId === selectedCustomerId
        && order.status !== "cancelled"
    ))
    : null;
  const activitySyncStatus = appState.groupBuyActivitySyncStatus ?? "idle";
  const retryActivitySync = () => actions.syncGroupBuyActivities().catch(() => {});
  if (!groupBuyActivity) {
    return (
      <MobileScreen
        title="團購詳情"
        onBack={() => navigation.goBack()}
      >
        <ActivitySyncNotice status={activitySyncStatus} onRetry={retryActivitySync} />
        <Section title="目前沒有團購資料">
          <EmptyPanel>團購已清空，或目前尚未有商家建立活動。</EmptyPanel>
          {/* 此畫面可從首頁、即時地圖或訂單三個頁籤進入。
             依根層路由名稱導覽，讓 react-navigation 在任何來源都能找到首頁頁籤。 */}
          <PrimaryButton label="返回首頁" variant="secondary" onPress={() => goToCustomerHome(navigation)} />
        </Section>
      </MobileScreen>
    );
  }

  const store = getGroupBuyActivityStore(groupBuyActivity);
  const withdrawalLocked = isWithdrawalLocked(groupBuyActivity);
  const joinAction = getGroupBuyActivityJoinAction(groupBuyActivity, Boolean(existingOrder));
  // groupBuyActivity.targetCups 一律是第一個折扣級距的門檻（見 groupBuyActivityReadRepository.js）。
  // currentCups 超過這個值後，顯示「目前杯數 / targetCups」會讓進度看起來超出上限。
  // getGroupBuyActivityProgress 會改用下一個尚未達到的級距，全部達標時採用最高級距，與附近活動清單的做法相同。
  const progress = getGroupBuyActivityProgress(groupBuyActivity);
  const nextTier = groupBuyActivity.tiers.find((tier) => Number(tier.cups) === progress.nextTarget);
  const nextDiscount = formatDealFactorLabel(nextTier?.discountPercent);
  const progressLabel = progress.remainingCups > 0 && nextDiscount
    ? `再 ${progress.remainingCups} 杯享 ${nextDiscount}`
    : "已達最高優惠級距";
  const remainingTimeLabel = String(groupBuyActivity.remainingTimeText ?? "").replace(/^剩\s*/, "");
  const countdownLabel = remainingTimeLabel === "已截止" || !remainingTimeLabel
    ? remainingTimeLabel
    : `剩 ${remainingTimeLabel}`;
  const pickupTimeLabel = groupBuyActivity.pickupStartAt && groupBuyActivity.pickupEndAt
    ? formatPickupTimeRangeLabel(groupBuyActivity.pickupStartAt, groupBuyActivity.pickupEndAt)
    : groupBuyActivity.pickupTime;
  const showNotes = notesExpanded || withdrawalLocked || Boolean(groupBuyActivity.cancellationReason);

  return (
    <MobileScreen
      title="團購詳情"
      onBack={() => navigation.goBack()}
    >
      <ActivitySyncNotice status={activitySyncStatus} onRetry={retryActivitySync} />
      <Card style={styles.storeCard}>
        <View style={styles.storeGlyph} accessibilityLabel="店家圖示">
          <View style={styles.shopRoof} />
          <View style={styles.shopBody}><View style={styles.shopDoor} /></View>
        </View>
        <View style={styles.storeDetails}>
          <View style={styles.storeHeading}>
            <Text style={styles.storeName}>{store?.name ?? "店家資料未提供"}</Text>
            {groupBuyActivity.status === "recruiting" ? (
              <RecruitingBadge />
            ) : <StatusBadge value={groupBuyActivity.status} />}
          </View>
          <View style={styles.storeInfoRow}><Text style={styles.infoIcon}>●</Text><Text style={styles.storeMeta}>{store?.address || "地址未提供"}</Text></View>
          {store?.phone ? <View style={styles.storeInfoRow}><Text style={styles.infoIcon}>☎</Text><Text style={styles.storeMeta}>{store.phone}</Text></View> : null}
        </View>
      </Card>

      <Section title={groupBuyActivity.title} titleStyle={styles.activityTitle}>
        <Card style={styles.progressCard}>
          <View style={styles.progressTop}>
            <Text style={styles.cardHeading}>目前進度</Text>
            <View style={styles.timeRow}><OrderDetailIcon name="clock" size={19} color={colors.warmInk} /><Text style={styles.timeText}>{countdownLabel}</Text></View>
          </View>
          <View style={styles.countRow}><Text style={styles.countNumber}>{progress.currentCups} / {progress.nextTarget}</Text><Text style={styles.countUnit}>杯</Text></View>
          <Text style={styles.participants}>{groupBuyActivity.participantCount} 人參與</Text>
          <View style={styles.progressRow}>
            <View style={styles.progressTrack}><View style={[styles.progressFill, { width: `${progress.progressPercent}%` }]} /></View>
            <Text style={styles.progressPercent}>{progress.progressPercent}%</Text>
          </View>
          <Text style={styles.nextTier}>{progressLabel}</Text>
          <View style={styles.schedule}>
            <View style={styles.scheduleItem}><Text style={styles.scheduleIcon}>▦</Text><Text style={styles.scheduleText}>截止：{groupBuyActivity.endTime}</Text></View>
            <View style={styles.scheduleItem}>
              <Text style={styles.scheduleIcon}>▢</Text>
              <Text
                style={styles.scheduleText}
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.7}
                maxFontSizeMultiplier={maxFontSizeMultiplier}
              >取餐：{pickupTimeLabel}</Text>
            </View>
          </View>
        </Card>
      </Section>

      <Section title="杯數優惠" titleStyle={styles.tierHeading}>
        <Card style={styles.tiersCard}>
          {groupBuyActivity.tiers.map((tier, index) => (
            <View key={tier.cups} style={[styles.tierRow, index > 0 && styles.tierDivider]}>
              <Text style={styles.tagIcon}>◇</Text>
              <Text style={styles.tierText}>滿 {tier.cups} 杯</Text>
              <Text style={styles.tierValue}>打 {formatDealFactorLabel(tier.discountPercent) || "—"}</Text>
            </View>
          ))}
        </Card>
      </Section>

      <Card style={styles.notesCard}>
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: showNotes }} onPress={() => setNotesExpanded((value) => !value)} style={styles.notesToggle}>
          <Text style={[styles.cardHeading, styles.notesHeading]}>注意事項</Text><Ionicons name={showNotes ? "chevron-up" : "chevron-down"} size={18} color={colors.textSecondary} />
        </Pressable>
        {showNotes ? <View style={styles.notes}>
          <Text style={styles.noteText}>· 團購杯數與優惠會持續變動，最終折扣及請款金額以截止結算結果為準。</Text>
          <Text style={styles.noteText}>· 請依訂單明細顯示的取餐時段到店；付款前請閱讀取餐與逾期未取規則。</Text>
          {withdrawalLocked ? <Notice tone="warning" message="目前距截止時間 30 分鐘內：仍可加入，既有訂單只能增加飲料，不能減少或退出。" /> : null}
          {groupBuyActivity.cancellationReason ? <Notice tone="danger" message={`取消原因：${groupBuyActivity.cancellationReason}`} /> : null}
          {groupBuyActivity.notices.map((notice) => <Text key={notice} style={styles.noteText}>· {notice}</Text>)}
        </View> : null}
      </Card>

      <View style={styles.actions}>
        <PrimaryButton
          label={joinAction.label}
          disabled={!joinAction.target}
          onPress={() => {
            if (joinAction.target === "customerOrders") {
              navigation.navigate("OrdersTab", { screen: "customerOrders", params: { orderId: existingOrder.id, historical: false } });
            } else if (joinAction.target === "drinkSelection") {
              navigation.push("drinkSelection", { groupBuyActivityId: groupBuyActivity.id });
            }
          }}
        />
      </View>
    </MobileScreen>
  );
}

const makeStyles = (colors) => StyleSheet.create({
  storeCard: { flexDirection: "row", alignItems: "center", gap: spacing.s16, padding: spacing.s12, borderRadius: radii.md },
  storeGlyph: { width: 68, height: 68, borderRadius: radii.sm, backgroundColor: colors.recess, alignItems: "center", justifyContent: "center" },
  shopRoof: { width: 34, height: 13, borderWidth: sizes.stroke, borderColor: colors.accent, borderTopLeftRadius: 8, borderTopRightRadius: 8, transform: [{ skewX: "-12deg" }] },
  shopBody: { width: 30, height: 24, borderWidth: sizes.stroke, borderColor: colors.accent, borderTopWidth: 0, borderBottomLeftRadius: 5, borderBottomRightRadius: 5, alignItems: "center", justifyContent: "flex-end" },
  shopDoor: { width: 9, height: 14, borderWidth: sizes.stroke, borderBottomWidth: 0, borderColor: colors.accent, borderTopLeftRadius: 5, borderTopRightRadius: 5 },
  storeDetails: { flex: 1, gap: spacing.s4 },
  storeHeading: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: spacing.s4, flexWrap: "wrap" },
  storeName: { ...typeScale.price, color: colors.text, flexShrink: 1 },
  storeInfoRow: { flexDirection: "row", alignItems: "flex-start", gap: spacing.s8 },
  infoIcon: { ...typeScale.body, color: colors.textSecondary, width: 14, textAlign: "center" },
  storeMeta: { ...typeScale.bodyDense, color: colors.textSecondary, flex: 1 },
  activityTitle: { ...typeScale.price },
  progressCard: { gap: spacing.s8, borderRadius: radii.md, padding: spacing.s12 },
  progressTop: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: spacing.s8 },
  cardHeading: { ...typeScale.sectionTitle, color: colors.text },
  timeRow: { flexDirection: "row", alignItems: "center", gap: spacing.s8 },
  timeText: { ...typeScale.bodyDense, color: colors.textSecondary },
  countRow: { flexDirection: "row", alignItems: "baseline", gap: spacing.s8 },
  countNumber: { ...typeScale.pearlNumber, color: colors.text },
  countUnit: { ...typeScale.body, color: colors.textSecondary },
  participants: { ...typeScale.body, color: colors.textSecondary },
  progressRow: { flexDirection: "row", alignItems: "center", gap: spacing.s8 },
  progressTrack: { flex: 1, height: 14, borderRadius: radii.pill, overflow: "hidden", backgroundColor: colors.progressTrack },
  progressFill: { height: "100%", borderRadius: radii.pill, backgroundColor: colors.progress },
  progressPercent: { ...typeScale.bodyDense, color: colors.textSecondary },
  nextTier: { ...typeScale.body, color: colors.text },
  schedule: { borderTopWidth: 1, borderColor: colors.lineRow, paddingTop: spacing.s8, gap: spacing.s4 },
  scheduleItem: { flexDirection: "row", gap: spacing.s8, alignItems: "center" },
  scheduleIcon: { ...typeScale.price, lineHeight: typeScale.bodyDense.lineHeight, width: 22, color: colors.textSecondary },
  scheduleText: { ...typeScale.bodyDense, color: colors.text, flex: 1 },
  tierHeading: { ...typeScale.price, borderLeftWidth: 4, borderColor: colors.warmInk, paddingLeft: spacing.s12 },
  tiersCard: { gap: 0, paddingVertical: 0, paddingHorizontal: spacing.s12, borderRadius: radii.md },
  tierRow: { minHeight: sizes.tap, flexDirection: "row", alignItems: "center", gap: spacing.s12 },
  tierDivider: { borderTopWidth: 1, borderColor: colors.lineRow },
  tagIcon: { ...typeScale.price, color: colors.accentInk },
  tierText: { ...typeScale.body, color: colors.text, flex: 1 },
  tierValue: { ...typeScale.price, color: colors.accentInk },
  notesCard: { padding: spacing.s12, borderRadius: radii.md },
  notesToggle: { minHeight: sizes.tap, flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  // 在 Android，粗體中文字若太靠近卡片圓角，最後一字可能被裁切，因為實際字寬可能大於 Yoga 的量測值。
  // 多留幾個像素可避免「注意事項」被截成「注意事」。
  notesHeading: { paddingRight: spacing.s4 },
  notes: { gap: spacing.s8 },
  noteText: { ...typeScale.bodyDense, color: colors.textSecondary },
  actions: { gap: spacing.s8 }
});
