import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { screens } from "../screens";
import { stackScreenOptions } from "../stackOptions";

const Stack = createNativeStackNavigator();

// 菜單分頁以菜單管理畫面為根畫面。
export function MerchantMenuStack() {
  return (
    <Stack.Navigator screenOptions={stackScreenOptions}>
      <Stack.Screen name="merchantMenu" component={screens.merchantMenu} />
    </Stack.Navigator>
  );
}
