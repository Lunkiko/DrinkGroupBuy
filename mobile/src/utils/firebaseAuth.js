import { useEffect } from "react";
import Constants from "expo-constants";
import { GoogleSignin, isSuccessResponse } from "@react-native-google-signin/google-signin";
import { initializeApp, getApps } from "firebase/app";
import {
  getAuth,
  GoogleAuthProvider,
  signInWithCredential,
  signInWithPopup,
  signOut,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  sendEmailVerification,
  sendPasswordResetEmail
} from "firebase/auth";
import { Platform } from "react-native";

export function useFirebaseGoogleLogin() {
  const config = getAuthConfig();

  // Android 使用官方原生 Google Sign-In SDK（Google Play 服務）。
  // Google 已不接受 "Android" 類型 OAuth 用戶端以自訂網址配置重新導向，因為以前任何 App 都可以宣告同一配置並攔截回呼。
  // 因此無論採用哪個重新導向 URI，通用的瀏覽器重新導向流程（本專案以前透過 expo-auth-session 使用的做法）都無法在此運作。
  // Firebase 需要 webClientId 作為 ID 權杖的接收者（audience）。
  // 在 Google Cloud Console 註冊的 Android OAuth 用戶端只由 Play 服務隱含使用，
  // 並依 App 自身的套件名稱及簽署憑證驗證，本檔不會讀取該用戶端 ID 字串。
  useEffect(() => {
    if (Platform.OS !== "android" || !config.googleWebClientId) return;
    GoogleSignin.configure({ webClientId: config.googleWebClientId });
  }, [config.googleWebClientId]);

  async function signInWithGoogle() {
    assertFirebaseConfigured(config);
    const firebaseApp = getFirebaseApp(config.firebase);
    const auth = getAuth(firebaseApp);

    if (Platform.OS === "web") {
      const provider = new GoogleAuthProvider();
      // 缺少此設定時，Google 會沿用瀏覽器中已有有效工作階段的帳號，自動重新登入並略過帳號選擇器。
      // 有了此設定，即使使用者已有一個有效的 Google 工作階段，也會每次顯示選擇器。
      provider.setCustomParameters({ prompt: "select_account" });
      try {
        const credentialResult = await signInWithPopup(auth, provider);
        return toFirebaseLoginResult(credentialResult);
      } catch (error) {
        // 關閉帳號選擇彈出視窗是使用者正常且有意的選擇。將它正規化為下方 Android 分支使用的相同 `.code`，
        // 讓呼叫端（見 RoleSelectScreen.jsx）能一致處理使用者改變主意的情況，無需辨識各平台的服務商錯誤格式。
        if (error?.code === "auth/popup-closed-by-user" || error?.code === "auth/cancelled-popup-request") {
          throw Object.assign(new Error("Google sign-in was cancelled"), { code: "cancelled" });
        }
        throw error;
      }
    }

    // 此專案只支援 Android 和網頁（見 AGENTS.md，以及 app.config.js 的 `platforms`），因此下方只實作 Android 的原生流程。
    if (Platform.OS !== "android") {
      throw new Error(`Google sign-in is not supported on this platform: ${Platform.OS}`);
    }

    await GoogleSignin.hasPlayServices({ showPlayServicesUpdateDialog: true });
    // Play 服務會快取上次使用的 Google 帳號，並在下次呼叫 signIn() 時自動選取，略過帳號選擇器。
    // 先登出原生 Google 工作階段即可清除該快取，讓選擇器一律顯示。Firebase 的 signOut 則使用另一套快取。
    try {
      await GoogleSignin.signOut();
    } catch {
      // 沒有快取（例如此裝置第一次登入）也可繼續呼叫 signIn()。
    }
    const response = await GoogleSignin.signIn();
    if (!isSuccessResponse(response)) {
      // 使用者離開帳號選擇器是正常且有意的選擇。`.code` 讓呼叫端在此情況下略過錯誤提示。
      throw Object.assign(new Error("Google sign-in was cancelled"), { code: "cancelled" });
    }
    const idToken = response.data.idToken;
    if (!idToken) {
      throw new Error("Google sign-in did not return an ID token");
    }
    const credential = GoogleAuthProvider.credential(idToken);
    const credentialResult = await signInWithCredential(auth, credential);
    return toFirebaseLoginResult(credentialResult);
  }

  return { signInWithGoogle };
}

// 電子郵件／密碼是 Google 登入以外的另一種 Firebase 登入方式。兩者使用同一個專案、相同的 ID 權杖格式及相同的後端驗證路徑。
// POST /api/auth/firebase-session 信任任何有效的 Firebase ID 權杖，與發出權杖的服務商無關。
// 此流程沒有 Google 登入，因此不需要 googleWebClientId。
export function useFirebaseEmailLogin() {
  const config = getAuthConfig();

  async function signUpWithEmail(email, password) {
    assertFirebaseConfigured(config, { requireGoogleClientId: false });
    const auth = getAuth(getFirebaseApp(config.firebase));
    const credentialResult = await createUserWithEmailAndPassword(auth, email, password);
    await sendEmailVerification(credentialResult.user);
    return toFirebaseLoginResult(credentialResult);
  }

  async function signInWithEmail(email, password) {
    assertFirebaseConfigured(config, { requireGoogleClientId: false });
    const auth = getAuth(getFirebaseApp(config.firebase));
    const credentialResult = await signInWithEmailAndPassword(auth, email, password);
    return toFirebaseLoginResult(credentialResult);
  }

  async function resetPassword(email) {
    assertFirebaseConfigured(config, { requireGoogleClientId: false });
    const auth = getAuth(getFirebaseApp(config.firebase));
    await sendPasswordResetEmail(auth, email);
  }

  return { signUpWithEmail, signInWithEmail, resetPassword };
}

export async function signOutFirebaseUser() {
  const config = getAuthConfig();
  if (!hasFirebaseConfig(config.firebase) || getApps().length === 0) return;
  await signOut(getAuth(getFirebaseApp(config.firebase)));
}

function getFirebaseApp(firebaseConfig) {
  return getApps().length > 0 ? getApps()[0] : initializeApp(firebaseConfig);
}

async function toFirebaseLoginResult(credentialResult) {
  const firebaseIdToken = await credentialResult.user.getIdToken(true);

  return {
    firebaseIdToken,
    firebaseUser: {
      uid: credentialResult.user.uid,
      email: credentialResult.user.email,
      displayName: credentialResult.user.displayName
    }
  };
}

function getAuthConfig() {
  const extra = Constants.expoConfig?.extra
    || Constants.manifest2?.extra?.expoClient?.extra
    || {};

  return {
    firebase: {
      apiKey: process.env.EXPO_PUBLIC_FIREBASE_API_KEY || extra.firebaseApiKey,
      authDomain: process.env.EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN || extra.firebaseAuthDomain,
      projectId: process.env.EXPO_PUBLIC_FIREBASE_PROJECT_ID || extra.firebaseProjectId,
      appId: process.env.EXPO_PUBLIC_FIREBASE_APP_ID || extra.firebaseAppId
    },
    googleWebClientId: process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID || extra.googleWebClientId
  };
}

function assertFirebaseConfigured(config, { requireGoogleClientId = true } = {}) {
  if (!hasFirebaseConfig(config.firebase)) {
    throw new Error("Firebase mobile config is missing");
  }
  if (requireGoogleClientId && !config.googleWebClientId) {
    throw new Error("Google OAuth client ID is missing");
  }
}

function hasFirebaseConfig(firebaseConfig) {
  return Boolean(
    firebaseConfig.apiKey
    && firebaseConfig.authDomain
    && firebaseConfig.projectId
    && firebaseConfig.appId
  );
}
