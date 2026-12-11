import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { screens } from "../screens";
import { stackScreenOptions } from "../stackOptions";

const Stack = createNativeStackNavigator();

// 即時地圖分頁顯示地圖。點選門市卡片可前往菜單、可加入團購清單，或在只有一團時直接前往該活動詳情。
// 與 HomeStack 一樣，顧客可在本分頁完成參團、付款與取餐流程。
export function LiveMapStack() {
  return (
    <Stack.Navigator screenOptions={stackScreenOptions}>
      <Stack.Screen name="liveMap" component={screens.liveMap} />
      <Stack.Screen name="storeMenu" component={screens.storeMenu} />
      <Stack.Screen name="storeGroupBuyActivities" component={screens.storeGroupBuyActivities} />
      <Stack.Screen name="groupBuyActivityDetail" component={screens.groupBuyActivityDetail} />
      <Stack.Screen name="groupProgress" component={screens.groupProgress} />
      <Stack.Screen name="drinkSelection" component={screens.drinkSelection} />
      <Stack.Screen name="cart" component={screens.cart} />
      <Stack.Screen name="paymentAuthorization" component={screens.paymentAuthorization} />
      <Stack.Screen name="pickupInfo" component={screens.pickupInfo} />
    </Stack.Navigator>
  );
}
