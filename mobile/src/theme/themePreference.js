import { Platform } from "react-native";
import * as SecureStore from "expo-secure-store";

// 在不同啟動之間保留淺色或深色選擇。這是顯示偏好。App 已使用 expo-secure-store 作為原生鍵值儲存（authSession.js），可直接沿用，
// 網頁預覽則使用 localStorage。
const STORAGE_KEY = "drinkgroupbuy.themeMode";

function isMode(value) {
  return value === "light" || value === "dark";
}

export async function loadThemeMode() {
  try {
    const value = Platform.OS === "web"
      ? globalThis?.localStorage?.getItem(STORAGE_KEY)
      : await SecureStore.getItemAsync(STORAGE_KEY);
    return isMode(value) ? value : null;
  } catch {
    // 讀取失敗時視為「沒有儲存選擇」，主題採用手機自身的設定。
    // 這對顯示偏好是安全的預設做法，因為沒有其他功能依賴此值。
    return null;
  }
}

export async function saveThemeMode(mode) {
  if (!isMode(mode)) return;
  try {
    if (Platform.OS === "web") {
      globalThis?.localStorage?.setItem(STORAGE_KEY, mode);
      return;
    }
    await SecureStore.setItemAsync(STORAGE_KEY, mode);
  } catch {
    // 盡力儲存。若儲存失敗，下次啟動時會再次使用系統設定。
  }
}
