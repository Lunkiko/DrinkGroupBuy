import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { screens } from "../screens";
import { stackScreenOptions } from "../stackOptions";

const Stack = createNativeStackNavigator();

// 首頁分頁的導覽順序為首頁、團購詳情或進度、選飲料、購物車、付款、取餐資訊。
// 點選目前未顯示的首頁分頁時，BottomNav 會把此堆疊重設到 "nearby"。
export function HomeStack() {
  return (
    <Stack.Navigator screenOptions={stackScreenOptions}>
      <Stack.Screen name="nearby" component={screens.nearby} />
      <Stack.Screen name="groupBuyActivityDetail" component={screens.groupBuyActivityDetail} />
      <Stack.Screen name="groupProgress" component={screens.groupProgress} />
      <Stack.Screen name="drinkSelection" component={screens.drinkSelection} />
      <Stack.Screen name="cart" component={screens.cart} />
      <Stack.Screen name="paymentAuthorization" component={screens.paymentAuthorization} />
      <Stack.Screen name="pickupInfo" component={screens.pickupInfo} />
    </Stack.Navigator>
  );
}
