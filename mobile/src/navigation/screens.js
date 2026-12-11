import { RoleSelectScreen } from "../screens/RoleSelectScreen";
import { MerchantApplyScreen } from "../screens/MerchantApplyScreen";
import { NearbyGroupBuyActivitiesScreen } from "../screens/NearbyGroupBuyActivitiesScreen";
import { LiveMapScreen } from "../screens/LiveMapScreen";
import { StoreMenuScreen } from "../screens/StoreMenuScreen";
import { StoreGroupBuyActivitiesScreen } from "../screens/StoreGroupBuyActivitiesScreen";
import { GroupBuyActivityDetailScreen } from "../screens/GroupBuyActivityDetailScreen";
import { DrinkSelectionScreen } from "../screens/DrinkSelectionScreen";
import { CartScreen } from "../screens/CartScreen";
import { GroupProgressScreen } from "../screens/GroupProgressScreen";
import { PaymentAuthorizationScreen } from "../screens/PaymentAuthorizationScreen";
import { PickupInfoScreen } from "../screens/PickupInfoScreen";
import { CustomerOrdersScreen } from "../screens/CustomerOrdersScreen";
import { ProfileScreen } from "../screens/ProfileScreen";
import { MerchantDashboardScreen } from "../screens/MerchantDashboardScreen";
import { MerchantGroupBuyActivityCreateScreen } from "../screens/MerchantGroupBuyActivityCreateScreen";
import { MerchantMenuManagementScreen } from "../screens/MerchantMenuManagementScreen";
import { MerchantProductionListScreen } from "../screens/MerchantProductionListScreen";
import { MerchantRefundRequestsScreen } from "../screens/MerchantRefundRequestsScreen";
import { MerchantStatisticsScreen } from "../screens/MerchantStatisticsScreen";
import { withAppState } from "./withAppState";

// 每條路由各有一個由 withAppState() 包裝的元件，供需要該路由的堆疊共用。
// 數條路由（groupBuyActivityDetail、drinkSelection、cart、groupProgress、paymentAuthorization、pickupInfo）可從多個底部頁籤推入，
// 因此下方的各堆疊都引用同一個項目，省去重複接線。
export const screens = {
  roleSelect: RoleSelectScreen, // 不需要 appState 或 actions，直接接到導覽器即可（見 RootNavigator）。
  merchantApply: MerchantApplyScreen, // 同上。
  nearby: withAppState(NearbyGroupBuyActivitiesScreen),
  liveMap: withAppState(LiveMapScreen),
  storeMenu: withAppState(StoreMenuScreen),
  storeGroupBuyActivities: withAppState(StoreGroupBuyActivitiesScreen),
  groupBuyActivityDetail: withAppState(GroupBuyActivityDetailScreen),
  drinkSelection: withAppState(DrinkSelectionScreen),
  cart: withAppState(CartScreen),
  groupProgress: withAppState(GroupProgressScreen),
  paymentAuthorization: withAppState(PaymentAuthorizationScreen),
  pickupInfo: withAppState(PickupInfoScreen),
  customerOrders: withAppState(CustomerOrdersScreen),
  profile: withAppState(ProfileScreen),
  merchantDashboard: withAppState(MerchantDashboardScreen),
  merchantCreate: withAppState(MerchantGroupBuyActivityCreateScreen),
  merchantMenu: withAppState(MerchantMenuManagementScreen),
  merchantProductionList: withAppState(MerchantProductionListScreen),
  merchantRefundRequests: withAppState(MerchantRefundRequestsScreen),
  merchantStatistics: withAppState(MerchantStatisticsScreen)
};
