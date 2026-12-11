import { createBottomTabNavigator } from "@react-navigation/bottom-tabs";
import { BottomNav } from "../components/BottomNav";
import { useReduceMotion } from "../hooks/useReduceMotion";
import { MerchantCreateStack } from "./stacks/MerchantCreateStack";
import { MerchantDashboardStack } from "./stacks/MerchantDashboardStack";
import { MerchantMenuStack } from "./stacks/MerchantMenuStack";
import { MerchantStatisticsStack } from "./stacks/MerchantStatisticsStack";
import { tabSlideOptions } from "./tabSlideInterpolator";

const Tab = createBottomTabNavigator();

// 商家有首頁、開團、菜單和分析四個分頁，維持與 CustomerTabs 相同的分頁掛載和返回鍵行為。
// 菜單與分析原先從商家首頁標頭開啟，移到自己的分頁後，可直接從底部分頁列進入。
export function MerchantTabs() {
  const reduceMotion = useReduceMotion();

  return (
    <Tab.Navigator
      backBehavior="initialRoute"
      tabBar={(props) => <BottomNav {...props} />}
      screenOptions={{ headerShown: false, ...(reduceMotion ? null : tabSlideOptions) }}
    >
      <Tab.Screen name="MerchantDashboardTab" component={MerchantDashboardStack} />
      <Tab.Screen name="MerchantCreateTab" component={MerchantCreateStack} />
      <Tab.Screen name="MerchantMenuTab" component={MerchantMenuStack} />
      <Tab.Screen name="MerchantStatisticsTab" component={MerchantStatisticsStack} />
    </Tab.Navigator>
  );
}
