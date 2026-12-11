import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { screens } from "../screens";
import { stackScreenOptions } from "../stackOptions";

const Stack = createNativeStackNavigator();

// 個人中心的「查看我的訂單」會切換到訂單分頁（見 ProfileScreen.jsx），
// 所以此堆疊只保留自己的根畫面，無須另外推入 customerOrders。
export function ProfileStack() {
  return (
    <Stack.Navigator screenOptions={stackScreenOptions}>
      <Stack.Screen name="profile" component={screens.profile} />
    </Stack.Navigator>
  );
}
