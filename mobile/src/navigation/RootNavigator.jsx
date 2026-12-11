import { useEffect, useMemo, useRef } from "react";
import { DefaultTheme, NavigationContainer, useNavigationContainerRef } from "@react-navigation/native";
import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { ActivityIndicator, Alert, Linking, StyleSheet, View } from "react-native";
import { AppStateProvider } from "../state/AppStateProvider";
import { useAppState } from "../state/AppStateContext";
import { useTheme } from "../theme/ThemeContext";
import { CustomerTabs } from "./CustomerTabs";
import { MerchantTabs } from "./MerchantTabs";
import { parseActivityDeepLink, parseLinePayResultDeepLink } from "./linking";
import { screens } from "./screens";
import { stackScreenOptions } from "./stackOptions";

const Stack = createNativeStackNavigator();

// 取代舊版 AppNavigator.js。App 的共用狀態及操作都已移到 AppStateProvider。
// 此檔只負責導覽外層，決定要顯示哪個根層畫面（尚未選擇角色的堆疊、顧客頁籤或商家頁籤），並處理 LINE Pay 深層連結。
export function AppNavigator() {
  const navigationRef = useNavigationContainerRef();

  return (
    <AppStateProvider>
      <RootNavigatorInner navigationRef={navigationRef} />
    </AppStateProvider>
  );
}

function RootNavigatorInner({ navigationRef }) {
  const { sessionRestoreStatus, currentRole, showingRoleSelect, actions } = useAppState();
  const { colors, isDark } = useTheme();
  // react-navigation 會在畫面背後及堆疊／頁籤切換時繪製自己的淺灰底色。
  // 底色必須跟隨主題，以免深色模式下出現淺色縫隙。
  const navigationTheme = useMemo(() => ({
    ...DefaultTheme,
    dark: isDark,
    colors: {
      ...DefaultTheme.colors,
      primary: colors.accent,
      background: colors.page,
      card: colors.page,
      text: colors.text,
      border: colors.lineDecor,
      notification: colors.accent
    }
  }), [colors, isDark]);

  // LINE Pay 結果連結或團購活動分享連結可能比顧客導覽器更早抵達，例如冷啟動時工作階段仍在恢復，或使用者尚未選擇角色。
  // 因此先將連結暫存在 pendingDeepLinkRef，等 CustomerTabs 掛載後由 flushPendingDeepLink 套用。
  // 每個原始網址只處理一次。Android 的 getInitialURL() 會持續回傳啟動網址，缺少 handledDeepLinkRef 時，每次重新訂閱都會觸發導覽。
  const handledDeepLinkRef = useRef(null);
  const pendingDeepLinkRef = useRef(null);
  const actionsRef = useRef(actions);
  const flushPendingDeepLinkRef = useRef(() => {});

  useEffect(() => {
    actionsRef.current = actions;
  }, [actions]);

  function flushPendingDeepLink() {
    const deepLink = pendingDeepLinkRef.current;
    if (!deepLink) return;
    if (!navigationRef.isReady() || showingRoleSelect) return;
    // 團購活動分享連結只適用於顧客工作階段。若帳號只有商家角色，連結原本會一直留在 pendingDeepLinkRef，使用者完全收不到提示。
    if (deepLink.type === "activity" && currentRole === "merchant") {
      pendingDeepLinkRef.current = null;
      Alert.alert("無法開啟團購連結", "請切換為顧客身份後再點擊此連結。");
      return;
    }
    if (currentRole !== "customer") return;
    pendingDeepLinkRef.current = null;

    if (deepLink.type === "activity") {
      // GroupBuyActivityDetailScreen 遇到尚未辨識的 activityId，會顯示「目前沒有團購資料」並提供重試。
      // syncGroupBuyActivities 完成後會自動重新渲染，無須在此先等待同步。
      navigationRef.navigate("CustomerTabs", {
        screen: "HomeTab",
        params: {
          screen: "groupBuyActivityDetail",
          params: { groupBuyActivityId: deepLink.activityId }
        }
      });
      return;
    }

    const mode = deepLink.paymentFlow === "direct_repayment" ? "manualRepayment" : undefined;
    // 將畫面推入訂單頁籤自己的堆疊，讓顧客之後切換頁籤時仍能回到先前位置，符合這次遷移採用的「各頁籤保留自己的歷史」做法。
    // 舊行為會透過 `replace` 捨棄整個 App 的堆疊。
    navigationRef.navigate("CustomerTabs", {
      screen: "OrdersTab",
      params: {
        screen: "paymentAuthorization",
        params: {
          orderId: deepLink.orderId,
          mode,
          linePayResultStatus: deepLink.status,
          linePayPaymentFlow: deepLink.paymentFlow,
          linePayTransactionId: deepLink.transactionId,
          linePayError: deepLink.error,
          paymentResultSource: deepLink.source
        }
      }
    });
    actionsRef.current.syncOrderFromBackend(deepLink.orderId).catch(() => {
      // 驗證或工作階段狀態尚未就緒時，PaymentAuthorizationScreen 仍可手動重新整理。
    });
  }

  useEffect(() => {
    flushPendingDeepLinkRef.current = flushPendingDeepLink;
  });

  useEffect(() => {
    function handleIncomingUrl(rawUrl) {
      const paymentDeepLink = parseLinePayResultDeepLink(rawUrl);
      const activityDeepLink = paymentDeepLink ? null : parseActivityDeepLink(rawUrl);
      const deepLink = paymentDeepLink || (activityDeepLink && { type: "activity", ...activityDeepLink });
      if (!deepLink) return;
      if (handledDeepLinkRef.current === rawUrl) return;
      handledDeepLinkRef.current = rawUrl;

      pendingDeepLinkRef.current = deepLink;
      flushPendingDeepLinkRef.current();
    }

    Linking.getInitialURL()
      .then(handleIncomingUrl)
      .catch(() => {});

    const subscription = Linking.addEventListener("url", (event) => {
      handleIncomingUrl(event.url);
    });

    return () => subscription?.remove?.();
  }, []);

  useEffect(() => {
    flushPendingDeepLink();
  }, [sessionRestoreStatus, currentRole, showingRoleSelect]);

  if (sessionRestoreStatus === "checking") {
    return (
      <View style={[styles.container, styles.sessionCheckContainer, { backgroundColor: colors.page }]}>
        <ActivityIndicator size="large" color={colors.accent} />
      </View>
    );
  }

  return (
    <NavigationContainer ref={navigationRef} theme={navigationTheme} onReady={flushPendingDeepLink}>
      <Stack.Navigator screenOptions={stackScreenOptions}>
        {!currentRole || showingRoleSelect ? (
          <Stack.Group>
            <Stack.Screen name="roleSelect" component={screens.roleSelect} />
            <Stack.Screen name="merchantApply" component={screens.merchantApply} />
          </Stack.Group>
        ) : currentRole === "merchant" ? (
          <Stack.Screen name="MerchantTabs" component={MerchantTabs} />
        ) : (
          <Stack.Screen name="CustomerTabs" component={CustomerTabs} />
        )}
      </Stack.Navigator>
    </NavigationContainer>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1
  },
  sessionCheckContainer: {
    alignItems: "center",
    justifyContent: "center"
  }
});
