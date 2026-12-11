import { useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import {
  getProfile,
  getAuthMode,
  loginWithFirebaseIdToken
} from "../utils/apiClient";
import { signOutFirebaseUser, useFirebaseGoogleLogin } from "../utils/firebaseAuth";
import { LegalInfoModal } from "../components/LegalInfoModal";
import { getRouteForUser } from "../utils/authRouting";
import { isDemoMode } from "../utils/demoMode";
import { demoCustomerUserId, demoMerchantStoreId, demoMerchantUserProfile, demoUserProfile } from "../mock/demoContent";
import { useAppState } from "../state/AppStateContext";
import { useThemedStyles } from "../theme/ThemeContext";
import { loadCurrentUserProfile } from "../utils/userProfileHydration";
import { DevRoleSelectContent } from "./DevRoleSelectContent";
import { GOOGLE_ICON, LoginHeroIllustration, LoginOptionButton, getLoginErrorMessage, makeStyles } from "./roleSelectShared";

export function RoleSelectScreen(props) {
  // 在開發驗證分支之前檢查。EXPO_PUBLIC_AUTH_MODE=dev 仍會呼叫真實後端列出開發帳號或登入，
  // 展示模式則完全不得發出網路請求。
  if (isDemoMode()) {
    return <DemoRoleSelectContent {...props} />;
  }

  // 開發模式的畫面與 API 呼叫都獨立在 DevRoleSelectContent.jsx；這支檔案的其餘部分不會匯入任何 dev-only 邏輯。
  if (getAuthMode() === "dev") {
    return <DevRoleSelectContent {...props} />;
  }

  return <FirebaseRoleSelectScreen {...props} />;
}

// 這個分支沒有 apiClient 呼叫。selectRole 只更新本機的 AppStateProvider 狀態，因此完全連不到後端時也能使用（見 ../utils/demoMode.js）。
// 刻意比照下方真實 FirebaseRoleSelectScreen 的版型，沿用主視覺、主要按鈕和頁尾連結。只有按鈕執行的操作不同。
function DemoRoleSelectContent({ navigation }) {
  const styles = useThemedStyles(makeStyles);
  const { selectRole } = useAppState();
  const [legalType, setLegalType] = useState(null);

  return (
    <>
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <View style={styles.hero}>
        <LoginHeroIllustration />
      </View>

      <View style={styles.actionStack}>
        <LoginOptionButton
          icon={GOOGLE_ICON}
          label="使用 Google 登入／註冊"
          onPress={() => selectRole("customer", { userId: demoCustomerUserId }, demoUserProfile)}
        />
      </View>

      <Pressable
        accessibilityRole="button"
        onPress={() => navigation.navigate("merchantApply")}
        style={({ pressed }) => [styles.merchantApply, pressed && styles.pressed]}
      >
        <Text style={styles.merchantApplyLabel}>申請成為商家</Text>
      </Pressable>

      <Text style={styles.terms}>
        登入前請閱讀<Text accessibilityRole="link" onPress={() => setLegalType("terms")} style={styles.termsLink}>服務條款</Text>與<Text accessibilityRole="link" onPress={() => setLegalType("privacy")} style={styles.termsLink}>隱私政策</Text>
      </Text>
      <Text style={styles.version}>揪飲 JOIN!</Text>
      <Pressable
        accessibilityRole="button"
        onPress={() => selectRole("merchant", { storeId: demoMerchantStoreId }, demoMerchantUserProfile)}
        style={({ pressed }) => [styles.demoEntry, pressed && styles.pressed]}
      >
        <Text style={styles.textButtonLabel}>店家示範登入</Text>
      </Pressable>
    </ScrollView>
    <LegalInfoModal type={legalType} onClose={() => setLegalType(null)} />
    </>
  );
}

function FirebaseRoleSelectScreen(props) {
  const googleLogin = useFirebaseGoogleLogin();
  return <RoleSelectContent {...props} googleLogin={googleLogin} />;
}

function RoleSelectContent({ navigation, googleLogin }) {
  const styles = useThemedStyles(makeStyles);
  const [legalType, setLegalType] = useState(null);
  const { selectRole } = useAppState();
  const { signInWithGoogle } = googleLogin || {};
  const [loginError, setLoginError] = useState("");
  const [isLoggingIn, setIsLoggingIn] = useState(false);
  const [signedInUser, setSignedInUser] = useState(null);

  // Google 登入流程接收 Firebase 結果。
  const completeFirebaseLogin = async (firebaseResult) => {
    const backendResult = await loginWithFirebaseIdToken(firebaseResult.firebaseIdToken);
    const userProfile = await loadCurrentUserProfile(backendResult.user, getProfile);
    setSignedInUser({
      ...firebaseResult.firebaseUser,
      backendUser: userProfile
    });

    const route = getRouteForUser(userProfile);
    selectRole(route.role, route.params, userProfile);
  };

  const login = async () => {
    try {
      setIsLoggingIn(true);
      setLoginError("");

      const firebaseResult = await signInWithGoogle();
      await completeFirebaseLogin(firebaseResult);
    } catch (error) {
      // 離開帳號選擇器是使用者正常且有意的操作，若顯示紅色錯誤橫幅，會讓使用者誤以為 App 出了問題。
      if (error.code !== "cancelled") {
        setLoginError(getLoginErrorMessage(error));
      }
    } finally {
      setIsLoggingIn(false);
    }
  };

  const clearFirebaseSession = async () => {
    await signOutFirebaseUser();
    setSignedInUser(null);
    setLoginError("");
  };

  return (
    <>
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <View style={styles.hero}>
        <LoginHeroIllustration />
      </View>

      <View style={styles.actionStack}>
        {loginError ? <Text style={styles.errorText}>{loginError}</Text> : null}

        <LoginOptionButton
          icon={GOOGLE_ICON}
          label={isLoggingIn ? "登入中..." : "使用 Google 登入／註冊"}
          disabled={isLoggingIn}
          onPress={() => !isLoggingIn && login()}
        />

        {signedInUser ? (
          <View style={styles.userCard}>
            <View style={styles.userAvatar}>
              <Text style={styles.userAvatarText}>
                {(signedInUser.backendUser?.displayName || signedInUser.displayName || signedInUser.email || "會").slice(0, 1)}
              </Text>
            </View>
            <View style={styles.userInfo}>
              <Text style={styles.userLabel}>目前登入</Text>
              <Text numberOfLines={1} style={styles.userName}>
                {signedInUser.backendUser?.displayName || signedInUser.displayName || signedInUser.email}
              </Text>
              <Text numberOfLines={1} style={styles.userMeta}>
                {signedInUser.email || signedInUser.uid}
              </Text>
            </View>
          </View>
        ) : null}

        {signedInUser ? (
          <Pressable
            accessibilityRole="button"
            onPress={clearFirebaseSession}
            style={({ pressed }) => [styles.textButton, pressed && styles.pressed]}
          >
            <Text style={styles.textButtonLabel}>登出 Google 登入狀態</Text>
          </Pressable>
        ) : null}
      </View>

      <Pressable
        accessibilityRole="button"
        onPress={() => navigation.navigate("merchantApply")}
        style={({ pressed }) => [styles.merchantApply, pressed && styles.pressed]}
      >
        <Text style={styles.merchantApplyLabel}>申請成為商家</Text>
      </Pressable>

      <Text style={styles.terms}>
        登入前請閱讀<Text accessibilityRole="link" onPress={() => setLegalType("terms")} style={styles.termsLink}>服務條款</Text>與<Text accessibilityRole="link" onPress={() => setLegalType("privacy")} style={styles.termsLink}>隱私政策</Text>
      </Text>
      <Text style={styles.version}>揪飲 JOIN!</Text>
    </ScrollView>
    <LegalInfoModal type={legalType} onClose={() => setLegalType(null)} />
    </>
  );
}
