import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { screens } from "../screens";
import { stackScreenOptions } from "../stackOptions";

const Stack = createNativeStackNavigator();

// 分析分頁以門市統計畫面為根畫面。
export function MerchantStatisticsStack() {
  return (
    <Stack.Navigator screenOptions={stackScreenOptions}>
      <Stack.Screen name="merchantStatistics" component={screens.merchantStatistics} />
    </Stack.Navigator>
  );
}
