import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { screens } from "../screens";
import { stackScreenOptions } from "../stackOptions";

const Stack = createNativeStackNavigator();

// 「我的訂單」分頁只註冊一次 customerOrders，查看單筆詳情時帶 orderId 再推入同一路由。
// CustomerOrdersScreen.jsx 依 route.params?.orderId 決定顯示哪個畫面。詳情有獨立的堆疊項目，硬體返回鍵便可正確退回清單，
// 解決舊版只切換本機狀態時無法用返回鍵離開詳情的問題。
export function OrdersStack() {
  return (
    <Stack.Navigator screenOptions={stackScreenOptions}>
      <Stack.Screen name="customerOrders" component={screens.customerOrders} />
      <Stack.Screen name="groupBuyActivityDetail" component={screens.groupBuyActivityDetail} />
      <Stack.Screen name="groupProgress" component={screens.groupProgress} />
      <Stack.Screen name="drinkSelection" component={screens.drinkSelection} />
      <Stack.Screen name="cart" component={screens.cart} />
      <Stack.Screen name="paymentAuthorization" component={screens.paymentAuthorization} />
      <Stack.Screen name="pickupInfo" component={screens.pickupInfo} />
    </Stack.Navigator>
  );
}
