import { Pressable, StyleSheet, Text, View } from "react-native";
import { StackActions } from "@react-navigation/native";
import { maxFontSizeMultiplier, sizes, spacing, typeScale } from "../theme/tokens";
import { useThemedStyles } from "../theme/ThemeContext";

// 為底部頁籤導覽器可顯示的每個頁籤提供標籤，以頁籤自己的路由名稱為鍵，例如 "HomeTab"。
// 巢狀堆疊中的畫面名稱（如 "nearby"）刻意維持不同，讓 react-navigation 能判斷 `navigate("nearby")` 是將畫面推入目前堆疊，
// 避免與切換頁籤混淆。CustomerTabs 和 MerchantTabs 各自只註冊自己的頁籤，所以下方的 `state.routes` 不會混入另一種角色的項目，
// 這裡可以省略角色篩選。
const TAB_INFO = {
  HomeTab: { label: "首頁" },
  LiveMapTab: { label: "即時地圖" },
  OrdersTab: { label: "我的訂單" },
  ProfileTab: { label: "個人中心" },
  MerchantDashboardTab: { label: "首頁" },
  MerchantCreateTab: { label: "開團" },
  MerchantMenuTab: { label: "菜單" },
  MerchantStatisticsTab: { label: "分析" }
};

// 使用 React Navigation 的 tabBar 參數結構（{ state, descriptors, navigation }）。
// CustomerTabs 與 MerchantTabs 的 Tab.Navigator 以 tabBar={(props) => <BottomNav {...props} />} 傳入。
// 每個頁籤都由圓點和標籤組成（見 docs/ui-style-guide.md）。
export function BottomNav({ state, navigation }) {
  const styles = useThemedStyles(makeStyles);

  // 再次進入顧客頁籤時會顯示第一個畫面，即使離開時巢狀堆疊停在詳情頁。
  // 點按目前頁籤時，仍由 React Navigation 內建的 tabPress 行為返回堆疊的起始畫面。
  const handleTabPress = (route, active) => {
    const event = navigation.emit({ type: "tabPress", target: route.key, canPreventDefault: true });
    if (!active && !event.defaultPrevented) {
      if (["HomeTab", "LiveMapTab", "OrdersTab", "ProfileTab"].includes(route.name) && route.state?.index > 0) {
        navigation.dispatch({ ...StackActions.popToTop(), target: route.state.key });
      }
      navigation.navigate(route.name);
    }
  };

  return (
    <View style={styles.nav}>
      {state.routes.map((route, index) => {
        const info = TAB_INFO[route.name];
        const active = state.index === index;
        return (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
            key={route.key}
            onPress={() => handleTabPress(route, active)}
            style={styles.item}
          >
            <View style={[styles.dot, active && styles.dotActive]} />
            <Text maxFontSizeMultiplier={maxFontSizeMultiplier} style={[styles.label, active && styles.labelActive]}>
              {info.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const makeStyles = (colors) => StyleSheet.create({
  nav: {
    flexDirection: "row",
    minHeight: 64,
    borderTopWidth: sizes.stroke,
    borderTopColor: colors.lineDecor,
    backgroundColor: colors.page
  },
  item: {
    flex: 1,
    minHeight: sizes.tap,
    alignItems: "center",
    justifyContent: "center",
    gap: spacing.s4
  },
  dot: {
    width: 12,
    height: 12,
    borderRadius: 6,
    borderWidth: sizes.stroke,
    borderColor: colors.textSecondary
  },
  dotActive: {
    backgroundColor: colors.accent,
    borderColor: colors.accent
  },
  label: {
    ...typeScale.caption,
    color: colors.textSecondary
  },
  labelActive: {
    color: colors.accentInk,
    fontWeight: typeScale.label.fontWeight
  }
});
