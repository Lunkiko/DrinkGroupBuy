import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { screens } from "../screens";
import { stackScreenOptions } from "../stackOptions";

const Stack = createNativeStackNavigator();

// 開團分頁以建立團購活動表單為根畫面。
export function MerchantCreateStack() {
  return (
    <Stack.Navigator screenOptions={stackScreenOptions}>
      <Stack.Screen name="merchantCreate" component={screens.merchantCreate} />
    </Stack.Navigator>
  );
}
