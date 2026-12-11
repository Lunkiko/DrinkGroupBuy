// 本機測試身份登入畫面。只有 RoleSelectScreen 判斷 EXPO_PUBLIC_AUTH_MODE=dev 時才會載入並 render 這支元件。
// 呼叫的 /api/auth/dev-users、/api/auth/dev-session 在後端另外受 backend/devAuthMode.js 的 AUTH_DEV_MODE
// （Azure、loopback-only 主機上會強制忽略）把關，不是只靠這支畫面存不存在。

import { useEffect, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { getProfile, listDevAuthUsers, loginWithDevUser } from "../utils/apiClient";
import { LegalInfoModal } from "../components/LegalInfoModal";
import { getRouteForUser } from "../utils/authRouting";
import { useAppState } from "../state/AppStateContext";
import { useTheme, useThemedStyles } from "../theme/ThemeContext";
import { loadCurrentUserProfile } from "../utils/userProfileHydration";
import { LoginHeroIllustration, LoginOptionButton, getLoginErrorMessage, makeStyles } from "./roleSelectShared";

export function DevRoleSelectContent({ navigation }) {
  const styles = useThemedStyles(makeStyles);
  const [legalType, setLegalType] = useState(null);
  const { selectRole } = useAppState();
  const [loginError, setLoginError] = useState("");
  const [isLoggingIn, setIsLoggingIn] = useState(false);
  const [signedInUser, setSignedInUser] = useState(null);
  const [devUsers, setDevUsers] = useState([]);
  const [selectedDevUserId, setSelectedDevUserId] = useState("");
  const [isDevDropdownOpen, setIsDevDropdownOpen] = useState(false);
  const [isLoadingDevUsers, setIsLoadingDevUsers] = useState(false);
  const [devUsersRetryToken, setDevUsersRetryToken] = useState(0);

  useEffect(() => {
    let isMounted = true;
    setIsLoadingDevUsers(true);
    setLoginError("");

    listDevAuthUsers()
      .then((users) => {
        if (!isMounted) return;
        // 管理員入口已移到 /admin 網頁主控台（見 backend/server.js），行動 App 沒有入口，因此開發用身分切換也不應提供管理員選項。
        // 直接檢查 roles，避免使用依優先順序推導的 primaryRole，確保同時擁有 "admin" 和其他角色的使用者仍會被排除。
        const selectableUsers = users.filter((user) => !user.roles.includes("admin"));
        setDevUsers(selectableUsers);
        setSelectedDevUserId((currentUserId) => currentUserId || selectableUsers[0]?.id || "");
      })
      .catch((error) => {
        if (!isMounted) return;
        setLoginError(getDevLoginErrorMessage(error));
      })
      .finally(() => {
        if (isMounted) {
          setIsLoadingDevUsers(false);
        }
      });

    return () => {
      isMounted = false;
    };
  }, [devUsersRetryToken]);

  const devLogin = async () => {
    try {
      setIsLoggingIn(true);
      setLoginError("");

      const backendResult = await loginWithDevUser(selectedDevUserId);
      const userProfile = await loadCurrentUserProfile(backendResult.user, getProfile);
      setSignedInUser({
        uid: userProfile.id,
        email: userProfile.email,
        displayName: userProfile.displayName,
        backendUser: userProfile
      });

      const route = getRouteForUser(userProfile);
      selectRole(route.role, route.params, userProfile);
    } catch (error) {
      setLoginError(getDevLoginErrorMessage(error));
    } finally {
      setIsLoggingIn(false);
    }
  };

  return (
    <>
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <View style={styles.hero}>
        <LoginHeroIllustration />
      </View>

      <View style={styles.actionStack}>
        {loginError ? <Text style={styles.errorText}>{loginError}</Text> : null}

        {loginError && !isLoadingDevUsers && devUsers.length === 0 ? (
          <Pressable
            accessibilityRole="button"
            onPress={() => setDevUsersRetryToken((value) => value + 1)}
            style={({ pressed }) => [styles.textButton, pressed && styles.pressed]}
          >
            <Text style={styles.textButtonLabel}>重試</Text>
          </Pressable>
        ) : null}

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

        <View style={styles.devPanel}>
          <View style={styles.devHeader}>
            <Text style={styles.devTitle}>本機測試身份</Text>
            <Text style={styles.devBadge}>開發模式</Text>
          </View>
          <DevIdentityDropdown
            users={devUsers}
            selectedUserId={selectedDevUserId}
            isOpen={isDevDropdownOpen}
            onToggle={() => setIsDevDropdownOpen((value) => !value)}
            onSelect={(userId) => {
              setSelectedDevUserId(userId);
              setIsDevDropdownOpen(false);
            }}
          />
          <LoginOptionButton
            compact
            label={isLoadingDevUsers
              ? "讀取測試身份中..."
              : isLoggingIn
                ? "切換身份中..."
                : "登入"}
            disabled={isLoadingDevUsers || !selectedDevUserId || isLoggingIn}
            onPress={() => {
              if (!isLoggingIn && selectedDevUserId) {
                devLogin();
              }
            }}
          />
        </View>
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

function getDevLoginErrorMessage(error) {
  if (error.payload?.error === "Not found") {
    return "後端尚未開啟 AUTH_DEV_MODE=true，無法使用本機測試身份。";
  }
  return getLoginErrorMessage(error);
}

function DevIdentityDropdown({ users, selectedUserId, isOpen, onToggle, onSelect }) {
  const styles = useThemedStyles(makeStyles);
  const { colors } = useTheme();
  const selectedUser = users.find((user) => user.id === selectedUserId);

  return (
    <View style={styles.dropdown}>
      <Pressable
        accessibilityRole="button"
        onPress={onToggle}
        style={({ pressed }) => [styles.dropdownButton, pressed && styles.pressed]}
      >
        <View style={styles.dropdownTextGroup}>
          <Text style={styles.dropdownLabel}>測試身份</Text>
          <Text numberOfLines={1} style={styles.dropdownValue}>
            {selectedUser ? selectedUser.label : "沒有可用身份"}
          </Text>
        </View>
        <Ionicons name={isOpen ? "chevron-up" : "chevron-down"} size={16} color={colors.accentInk} />
      </Pressable>

      {isOpen ? (
        <View style={styles.optionList}>
          {users.map((user) => (
            <Pressable
              key={user.id}
              accessibilityRole="button"
              onPress={() => onSelect(user.id)}
              style={({ pressed }) => [
                styles.option,
                user.id === selectedUserId && styles.selectedOption,
                pressed && styles.pressed
              ]}
            >
              <Text numberOfLines={1} style={styles.optionText}>{user.label}</Text>
              <Text numberOfLines={1} style={styles.optionMeta}>
                {getDevUserMeta(user)}
              </Text>
            </Pressable>
          ))}
        </View>
      ) : null}
    </View>
  );
}

function getDevUserMeta(user) {
  if (user.primaryRole === "merchant") {
    const store = user.merchantStores?.[0];
    return store ? `${user.id} / ${store.id}` : user.id;
  }
  return `${user.id} / ${user.roles.join(", ")}`;
}
