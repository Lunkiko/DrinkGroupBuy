// 登入畫面（正式、開發、展示三種模式）共用的畫面元件、樣式與錯誤翻譯。
// 刻意不放任何 API 呼叫，避免被哪個模式專屬的程式碼帶著一起匯入。

import { Image, Pressable, StyleSheet, Text, View } from "react-native";
import { useTheme, useThemedStyles } from "../theme/ThemeContext";
import { brandColors, radii, sizes, typeScale } from "../theme/tokens";

// 淺色模式顯示已包含名稱的揪飲 JOIN 直式標誌。深色模式保留飲料線稿並改用淺藍色。
// 標誌的深藍描邊在深底上不清楚，2026-10-06 試過加底板或光暈，效果不佳，因此暫時只在淺色模式使用標誌。
const HERO_LIGHT = require("../../assets/login-logo-light.png");
const HERO_DARK = require("../../assets/login-hero-dark.png");
export const GOOGLE_ICON = require("../../assets/google-g.png");

export function LoginHeroIllustration() {
  const styles = useThemedStyles(makeStyles);
  const { isDark } = useTheme();
  return (
    <Image
      source={isDark ? HERO_DARK : HERO_LIGHT}
      style={isDark ? styles.illustration : styles.logo}
      resizeMode="contain"
      accessibilityLabel="揪飲 JOIN 插圖"
    />
  );
}

export function LoginOptionButton({ icon, label, onPress, disabled = false, compact = false }) {
  const styles = useThemedStyles(makeStyles);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.loginButton,
        compact && styles.compactLoginButton,
        disabled && styles.loginButtonDisabled,
        pressed && !disabled && styles.pressed
      ]}
    >
      {icon ? (
        <View style={styles.loginIconBackground}>
          <Image source={icon} style={styles.loginIcon} resizeMode="contain" accessibilityIgnoresInvertColors />
        </View>
      ) : null}
      <Text numberOfLines={1} adjustsFontSizeToFit style={[styles.loginButtonLabel, compact && styles.compactLoginButtonLabel]}>{label}</Text>
    </Pressable>
  );
}

// 與 backend/server.js 的 describeBackendError／describeFirebaseError（/admin/login 頁面的內嵌指令碼）保持一致。
// 兩處處理相同的 Firebase 和後端錯誤碼。此檔隨 React Native 套件發布，另一個指令碼位於伺服器渲染的 HTML 頁面，
// 兩種執行環境無法共用模組系統，因此各自翻譯。
export function getLoginErrorMessage(error) {
  if (error.payload?.error === "email_not_verified") {
    return "信箱尚未完成驗證，請先點擊驗證信裡的連結，再重新登入。";
  }
  if (error.payload?.error === "email_registration_disabled") {
    return "目前尚未開放信箱註冊，請改用 Google 登入／註冊。";
  }
  if (error.payload?.error === "Invalid Firebase ID token") {
    return "登入驗證失敗，請重新登入一次。";
  }
  if (error.payload?.error === "This account is disabled" || error.payload?.error === "This Google account is disabled") {
    return "這個帳號已被停用，如有疑問請聯絡管理員。";
  }
  if (error.payload?.error?.startsWith("This email is already linked to another account")) {
    return "這個 Email 已經連結到另一個帳號，請聯絡管理員處理。";
  }

  // Firebase 用戶端 SDK 錯誤只會來自電子郵件和密碼表單。Google 登入本身的失敗會先統一為 `.code === "cancelled"`，才會到這裡。
  const code = error.code;
  if (code === "auth/email-already-in-use") return "這個信箱已經註冊過，請改用登入。";
  if (code === "auth/weak-password") return "密碼至少需要 6 碼。";
  if (code === "auth/invalid-credential" || code === "auth/wrong-password" || code === "auth/user-not-found") {
    return "帳號或密碼不正確。";
  }
  if (code === "auth/user-disabled") return "這個帳號已被停用，如有疑問請聯絡管理員。";
  if (code === "auth/too-many-requests") return "嘗試次數過多，請稍後再試。";
  if (code === "auth/invalid-email") return "信箱格式不正確。";
  if (code === "auth/operation-not-allowed") return "信箱登入功能尚未開通，請聯絡系統管理員。";

  return error.message || "登入失敗";
}

export const makeStyles = (colors, tones) => StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: colors.page
  },
  content: {
    flexGrow: 1,
    paddingHorizontal: 28,
    paddingTop: 68,
    paddingBottom: 28
  },
  hero: {
    flexGrow: 1,
    minHeight: 370,
    alignItems: "center",
    justifyContent: "center"
  },
  illustration: {
    width: 260,
    height: 225
  },
  logo: {
    width: 260,
    height: 330
  },
  actionStack: {
    gap: 10
  },
  loginButton: {
    minHeight: 62,
    width: "100%",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 12,
    borderRadius: radii.sm,
    borderWidth: sizes.stroke,
    borderColor: colors.accent,
    backgroundColor: colors.page,
    paddingHorizontal: 14
  },
  compactLoginButton: {
    minHeight: sizes.tap,
    paddingHorizontal: 14
  },
  loginButtonDisabled: {
    opacity: 0.62
  },
  loginIconBackground: {
    width: 32,
    height: 32,
    borderRadius: radii.pill,
    backgroundColor: brandColors.googleLogoBackground,
    alignItems: "center",
    justifyContent: "center"
  },
  loginIcon: {
    width: 28,
    height: 28
  },
  loginButtonLabel: {
    color: colors.text,
    ...typeScale.loginAction,
    textAlign: "center"
  },
  compactLoginButtonLabel: {
    fontSize: typeScale.body.fontSize
  },
  userCard: {
    minHeight: 72,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: colors.lineDecor,
    backgroundColor: colors.recess,
    paddingHorizontal: 14,
    paddingVertical: 10
  },
  userAvatar: {
    width: 42,
    height: 42,
    borderRadius: 21,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.accent
  },
  userAvatarText: {
    color: colors.onAccent,
    fontSize: 18,
    fontWeight: "700"
  },
  userInfo: {
    flex: 1,
    gap: 3
  },
  userLabel: {
    color: colors.textSecondary,
    fontSize: 12,
    fontWeight: "700"
  },
  userName: {
    color: colors.text,
    fontSize: 16,
    fontWeight: "700"
  },
  userMeta: {
    color: colors.textSecondary,
    fontSize: 12,
    fontWeight: "700"
  },
  textButton: {
    minHeight: sizes.tap,
    alignItems: "center",
    justifyContent: "center"
  },
  textButtonLabel: {
    color: colors.accentInk,
    fontSize: 14,
    fontWeight: "700"
  },
  merchantApply: {
    minHeight: sizes.tap,
    marginTop: 28,
    alignItems: "center",
    justifyContent: "center"
  },
  merchantApplyLabel: {
    color: colors.accentInk,
    ...typeScale.price
  },
  demoEntry: {
    minHeight: sizes.tap,
    marginTop: 48,
    alignItems: "center",
    justifyContent: "center"
  },
  errorText: {
    color: tones.danger.fg,
    fontSize: 13,
    fontWeight: "700",
    lineHeight: 19,
    borderRadius: 6,
    backgroundColor: tones.danger.bg,
    paddingHorizontal: 12,
    paddingVertical: 10
  },
  devPanel: {
    gap: 8,
    marginTop: 2,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: colors.lineDecor,
    backgroundColor: colors.page,
    padding: 10
  },
  devHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10
  },
  devTitle: {
    color: colors.text,
    fontSize: 16,
    fontWeight: "700"
  },
  devBadge: {
    overflow: "hidden",
    borderRadius: 999,
    backgroundColor: tones.info.bg,
    color: tones.info.fg,
    fontSize: 11,
    fontWeight: "700",
    paddingHorizontal: 8,
    paddingVertical: 4
  },
  dropdown: {
    gap: 7
  },
  dropdownButton: {
    minHeight: 42,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderRadius: 5,
    borderWidth: 1.3,
    borderColor: colors.lineInput,
    backgroundColor: colors.page,
    paddingHorizontal: 12,
    paddingVertical: 6
  },
  dropdownTextGroup: {
    flex: 1,
    gap: 2,
    paddingRight: 10
  },
  dropdownLabel: {
    color: colors.textSecondary,
    fontSize: 11,
    fontWeight: "700"
  },
  dropdownValue: {
    color: colors.text,
    fontSize: 14,
    fontWeight: "700"
  },
  optionList: {
    overflow: "hidden",
    borderRadius: 5,
    borderWidth: 1,
    borderColor: colors.lineDecor,
    backgroundColor: colors.page
  },
  option: {
    gap: 4,
    minHeight: 52,
    justifyContent: "center",
    borderBottomWidth: 1,
    borderBottomColor: colors.lineRow,
    paddingHorizontal: 12,
    paddingVertical: 9
  },
  selectedOption: {
    backgroundColor: colors.recess
  },
  optionText: {
    color: colors.text,
    fontSize: 14,
    fontWeight: "700"
  },
  optionMeta: {
    color: colors.textSecondary,
    fontSize: 11,
    fontWeight: "700"
  },
  terms: {
    marginTop: 24,
    color: colors.textSecondary,
    ...typeScale.body,
    textAlign: "center"
  },
  termsLink: {
    color: colors.accentInk,
    fontWeight: "700",
    textDecorationLine: "underline"
  },
  version: {
    marginTop: 52,
    color: colors.textSecondary,
    ...typeScale.button,
    textAlign: "center"
  },
  pressed: {
    opacity: 0.72
  }
});
