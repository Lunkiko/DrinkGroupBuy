// 顯示顧客的取餐時段及門市資訊，有取餐憑證時一併顯示。

import { useEffect } from "react";
import { StyleSheet, Text, View } from "react-native";
import { MobileScreen } from "../components/MobileScreen";
import { PickupPass } from "../components/PickupPass";
import { PlaceholderBox } from "../components/PlaceholderBox";
import { StatusBadge } from "../components/StatusBadge";
import { radii, sizes, spacing, typeScale } from "../theme/tokens";
import { formatCurrency, getGroupBuyActivityById } from "../utils/calculations";
import { getGroupBuyActivityStore } from "../utils/groupBuyActivityStores";
import { useThemedStyles } from "../theme/ThemeContext";

export function PickupInfoScreen({ navigation, route, appState, actions, selectedCustomerId }) {
  const styles = useThemedStyles(makeStyles);
  const order = appState.orders.find((item) => item.id === route.params?.orderId && item.customerId === selectedCustomerId)
    ?? appState.orders.find((item) => item.customerId === selectedCustomerId);
  const groupBuyActivity = order ? getGroupBuyActivityById(appState.groupBuyActivities, route.params?.groupBuyActivityId ?? order.groupBuyActivityId) : null;
  const store = order?.backendStore ?? getGroupBuyActivityStore(groupBuyActivity);
  const pickupCode = order?.pickupCredential?.status === "active"
    ? order.pickupCredential.pickupCode
    : null;

  useEffect(() => {
    if (!order?.id) return;
    actions.syncOrderFromBackend(order.id).catch(() => {});
  }, [order?.id]);
  if (!order || !groupBuyActivity || !store) {
    return (
      <MobileScreen
        title="取貨資訊"
        onBack={() => navigation.goBack()}
      >
        <View style={styles.card}>
          <Text style={styles.cardTitle}>目前沒有取貨資料</Text>
          <Text style={styles.meta}>訂單完成付款並進入取貨流程後，才會顯示取貨資訊與取貨憑證。</Text>
        </View>
      </MobileScreen>
    );
  }

  return (
    <MobileScreen
      title="取貨資訊"
      onBack={() => navigation.goBack()}
      headerRight={<StatusBadge owner="pickup" value={order.pickupStatus} />}
    >
      {pickupCode ? (
        <PickupPass pickupCode={pickupCode} cupCount={order.quantity} />
      ) : (
        <View style={styles.pending}>
          <Text style={styles.meta}>
            {order.pickupStatus === "picked_up" ? "此訂單已完成取餐。" : "店家標記可取餐後，六位取餐碼會顯示在這裡。"}
          </Text>
        </View>
      )}

      <View style={styles.card}>
        <Text style={styles.cardTitle}>{store.name}</Text>
        <Text style={styles.meta}>地址：{store.address}</Text>
        <Text style={styles.meta}>時間：{groupBuyActivity.pickupTime}</Text>
        <Text style={styles.meta}>我的訂單：{order.itemName} x {order.quantity}，{formatCurrency(order.subtotal)}</Text>
        <PlaceholderBox title="地圖導航" />
      </View>
    </MobileScreen>
  );
}

const makeStyles = (colors) => StyleSheet.create({
  card: {
    gap: spacing.s8,
    padding: spacing.s20,
    borderRadius: radii.lg,
    borderWidth: sizes.stroke,
    borderColor: colors.lineDecor,
    backgroundColor: colors.page
  },
  cardTitle: {
    ...typeScale.sectionTitle,
    color: colors.text
  },
  meta: {
    ...typeScale.body,
    color: colors.textSecondary
  },
  pending: {
    padding: spacing.s20,
    borderRadius: radii.lg,
    backgroundColor: colors.recess
  }
});
