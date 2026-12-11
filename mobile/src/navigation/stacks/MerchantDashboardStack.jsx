import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { screens } from "../screens";
import { stackScreenOptions } from "../stackOptions";

const Stack = createNativeStackNavigator();

// 商家首頁與 OrdersStack 類似，查看歷史訂單詳情時會帶 orderId 再推入一次 merchantDashboard。
// 詳情有自己的堆疊項目，硬體返回鍵便能返回。標頭的「＋ 開團」捷徑會推入 merchantCreate，
// 與 MerchantCreateStack 內開團分頁的根畫面是分別掛載的實例。merchantMenu 與 merchantStatistics 已移至菜單和分析分頁。
export function MerchantDashboardStack() {
  return (
    <Stack.Navigator screenOptions={stackScreenOptions}>
      <Stack.Screen name="merchantDashboard" component={screens.merchantDashboard} />
      <Stack.Screen name="merchantCreate" component={screens.merchantCreate} />
      <Stack.Screen name="merchantProductionList" component={screens.merchantProductionList} />
      <Stack.Screen name="merchantRefundRequests" component={screens.merchantRefundRequests} />
    </Stack.Navigator>
  );
}
