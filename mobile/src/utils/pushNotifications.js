import Constants from "expo-constants";
import * as Location from "expo-location";
import * as Notifications from "expo-notifications";
import { Platform } from "react-native";
import { registerPushToken } from "./apiClient";

// 這個功能只針對 Android（見 app.config.js 的 `platforms`）。網頁不適合在此串接 Expo 推播，iOS 也一直不在此 App 的目標平台內。
const pushSupported = Platform.OS === "android";

// 沒有處理函式時，Android 會忽略 App 在前景收到的通知，最需要看到的通知反而會消失，例如顧客查看訂單時收到的「您的飲料已備妥」。
// 此函式會顯示橫幅並將通知加入通知清單。shouldPlaySound 必須為 true，因為在 Android 上設為 false 會阻擋下拉提示，
// 不受優先順序影響（見 expo-notifications 文件）。
if (pushSupported) {
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: true,
      shouldSetBadge: false
    })
  });
}

// 盡力註冊，比照 selectRole() 呼叫的 authSession.js／Location.requestForegroundPermissionsAsync。
// 權限遭拒，或權杖取得、網路請求失敗時，這台裝置暫時收不到推播，登入仍可繼續。此流程不會拋出錯誤。
export async function registerForPushNotifications() {
  if (!pushSupported) return { status: "unsupported" };

  try {
    const projectId = Constants.expoConfig?.extra?.eas?.projectId;
    if (!projectId) return { status: "not_configured" };

    const { status: existingStatus } = await Notifications.getPermissionsAsync();
    const finalStatus = existingStatus === "granted"
      ? existingStatus
      : (await Notifications.requestPermissionsAsync()).status;
    if (finalStatus !== "granted") return { status: "permission_denied" };

    // Android 8 以上必須有這個通知管道才能顯示通知。已存在時不執行任何動作。
    await Notifications.setNotificationChannelAsync("default", {
      name: "default",
      importance: Notifications.AndroidImportance.DEFAULT
    });

    const { data: expoPushToken } = await Notifications.getExpoPushTokenAsync({ projectId });
    const location = await getCurrentPositionBestEffort();
    await registerPushToken(expoPushToken, Platform.OS, location);
    return { status: "registered" };
  } catch {
    // 盡力執行，見模組註解。
    return { status: "failed" };
  }
}

// 只用於商家的「通知附近顧客」活動選項，以尋找附近顧客（見 pushTokenRepository.findNearbyCustomerUserIds）。
// 此操作不會拋出錯誤。定位權限遭拒或尚未授予時，只會略過取得位置，與 registerForPushNotifications 的其他盡力執行步驟相同。
// AppStateProvider 的 selectRole 不等待定位權限請求完成，因此首次安裝時請求可能還在等待回覆。
async function getCurrentPositionBestEffort() {
  try {
    const { status } = await Location.getForegroundPermissionsAsync();
    if (status !== "granted") return undefined;
    const position = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
    return { latitude: position.coords.latitude, longitude: position.coords.longitude };
  } catch {
    return undefined;
  }
}
