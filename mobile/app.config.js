const fs = require("node:fs");
const path = require("node:path");

// 推播通知（FCM）需要 Firebase 的 Android 設定。缺少設定時，Android 上的 getExpoPushTokenAsync 會失敗，裝置也無法註冊推播。
// 設定檔由 .gitignore 排除，有檔案時才套用。未取得設定檔的工作副本仍可建置，但沒有推播功能。
const googleServicesFile = path.join(__dirname, "google-services.json");
const hasGoogleServicesFile = fs.existsSync(googleServicesFile);

const googleMapsApiKey = process.env.GOOGLE_MAPS_API_KEY;
const googleMapsWebApiKey = process.env.EXPO_PUBLIC_GOOGLE_MAPS_API_KEY || googleMapsApiKey;
const backendBaseUrl = process.env.EXPO_PUBLIC_BACKEND_URL;
const devConsoleBaseUrl = process.env.EXPO_PUBLIC_DEV_CONSOLE_URL;
const firebaseApiKey = process.env.EXPO_PUBLIC_FIREBASE_API_KEY;
const firebaseAuthDomain = process.env.EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN;
const firebaseProjectId = process.env.EXPO_PUBLIC_FIREBASE_PROJECT_ID;
const firebaseAppId = process.env.EXPO_PUBLIC_FIREBASE_APP_ID;
const googleAndroidClientId = process.env.EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID;
const googleIosClientId = process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID;
const googleWebClientId = process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID;
const appScheme = process.env.EXPO_PUBLIC_APP_SCHEME || "drinkgroupbuy";
const authMode = process.env.EXPO_PUBLIC_AUTH_MODE || "firebase";

// 這些 APK 建置選項供連接自架後端（學校的虛擬機器）或執行離線展示使用，只由 scripts/build-android-apk.js 設定（--backend-url / --demo）。
// - ALLOW_CLEARTEXT_HTTP：讓 App 存取 http:// 後端，因為正式版預設會拒絕未加密的 HTTP。
//   只適用於封閉且短期的展覽環境，啟用後密碼和權杖會以未加密的方式在網路上傳送。
// - FREEZE_UPDATES：為此 APK 關閉 EAS Update。更新會帶入發布者使用的後端網址或展示旗標。
//   如果自架後端版或離線展示版繼續接收更新，下次執行 `eas update` 就會把 App 切回 Azure 或退出展示模式。
const allowCleartextHttp = process.env.ALLOW_CLEARTEXT_HTTP === "true";
const freezeUpdates = process.env.FREEZE_UPDATES === "true";

// 虛擬機版用不同的套件名稱，才能和 Azure 版裝在同一支手機。只由 scripts/build-android-apk.js 的 --backend-url 設定。
// 套件名稱必須先登記在 Firebase（google-services.json 要含它），否則建置失敗、Google 登入也不能用。
const isVmVariant = process.env.APP_VARIANT === "vm";

module.exports = {
  name: isVmVariant ? "VM" : "揪飲 JOIN!",
  slug: "drink-group-buy-mobile-prototype",
  owner: "royor",
  version: "0.2.0",
  icon: "./assets/icon.png",
  updates: {
    enabled: !freezeUpdates,
    url: "https://u.expo.dev/834894ac-fe79-4a32-872f-6cee5edf2214",
    // `eas build` 會依建置設定檔的 `channel` 自動加入這個標頭。
    // 單純執行 `expo run:android` 在本機建置會完全略過這個步驟，因此 App 不知道要檢查哪個分支的更新。
    // 即使發布成功，checkForUpdateAsync() 也找不到可套用的更新。
    requestHeaders: {
      // 本機打正式版時用 EXPO_UPDATES_CHANNEL=production 指定，否則正式版使用者會收到 preview 頻道的測試更新。
      "expo-channel-name": process.env.EXPO_UPDATES_CHANNEL || "preview"
    }
  },
  runtimeVersion: {
    policy: "appVersion"
  },
  newArchEnabled: true,
  scheme: appScheme,
  orientation: "portrait",
  // 設為 "automatic" 可讓 App 讀取手機的深色模式設定（Appearance／首次啟動的主題選擇）。
  // 這項設定屬於原生層，要等到下次原生建置才會生效。
  userInterfaceStyle: "automatic",
  splash: {
    backgroundColor: "#FFFFFF"
  },
  androidStatusBar: {
    backgroundColor: "#FFFFFF",
    barStyle: "dark-content",
    translucent: false
  },
  platforms: ["android", "web"],
  android: {
    package: isVmVariant ? "com.drinkgroupbuy.prototype.vm" : "com.drinkgroupbuy.prototype",
    ...(hasGoogleServicesFile ? { googleServicesFile: "./google-services.json" } : {}),
    config: {
      googleMaps: {
        apiKey: googleMapsApiKey
      }
    }
  },
  plugins: [
    [
      "expo-build-properties",
      {
        // Android 9 以上預設封鎖明文 HTTP。開發後端未設定本機 TLS 憑證，實機與模擬器都需要這項設定才能連線。
        // 目前沒有獨立的正式版建置設定，因此依 NODE_ENV 開關，避免 NODE_ENV=production 的建置全面放行明文 HTTP。
        android: {
          usesCleartextTraffic: process.env.NODE_ENV !== "production" || allowCleartextHttp
        }
      }
    ],
    // 這裡省略 iosUrlScheme，因為專案只支援 Android 和網頁（見上方的 `platforms`），而這個選項僅供 iOS 使用。
    "@react-native-google-signin/google-signin",
    "expo-secure-store",
    "expo-notifications"
  ],
  extra: {
    prototypeOnly: true,
    googleMapsConfigured: Boolean(googleMapsApiKey),
    googleMapsWebApiKey,
    googleMapsWebConfigured: Boolean(googleMapsWebApiKey),
    backendBaseUrl,
    devConsoleBaseUrl,
    firebaseApiKey,
    firebaseAuthDomain,
    firebaseProjectId,
    firebaseAppId,
    googleAndroidClientId,
    googleIosClientId,
    googleWebClientId,
    appScheme,
    authMode,
    eas: {
      projectId: "834894ac-fe79-4a32-872f-6cee5edf2214"
    }
  }
};
