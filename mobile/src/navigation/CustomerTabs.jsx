import { createBottomTabNavigator } from "@react-navigation/bottom-tabs";
import { BottomNav } from "../components/BottomNav";
import { useReduceMotion } from "../hooks/useReduceMotion";
import { HomeStack } from "./stacks/HomeStack";
import { LiveMapStack } from "./stacks/LiveMapStack";
import { OrdersStack } from "./stacks/OrdersStack";
import { ProfileStack } from "./stacks/ProfileStack";
import { tabSlideOptions } from "./tabSlideInterpolator";

const Tab = createBottomTabNavigator();

// 顧客有首頁、即時地圖、我的訂單和個人中心四個分頁，各有獨立的巢狀導覽堆疊。
// 造訪過的頁籤會維持掛載，但使用者點按底部按鈕切回顧客頁籤時，BottomNav 會將該頁籤的堆疊重設到第一個畫面。
// 程式呼叫導覽時可以直接指定巢狀畫面。目前堆疊無法返回時，`backBehavior` 會返回初始頁籤。
export function CustomerTabs() {
  const reduceMotion = useReduceMotion();

  return (
    <Tab.Navigator
      backBehavior="initialRoute"
      tabBar={(props) => <BottomNav {...props} />}
      screenOptions={{ headerShown: false, ...(reduceMotion ? null : tabSlideOptions) }}
    >
      <Tab.Screen name="HomeTab" component={HomeStack} />
      <Tab.Screen name="LiveMapTab" component={LiveMapStack} />
      <Tab.Screen name="OrdersTab" component={OrdersStack} />
      <Tab.Screen name="ProfileTab" component={ProfileStack} />
    </Tab.Navigator>
  );
}
