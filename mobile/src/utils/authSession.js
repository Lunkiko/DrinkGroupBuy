import { Platform } from "react-native";
import * as SecureStore from "expo-secure-store";

const STORAGE_KEY = "drinkgroupbuy.authSession";

// expo-secure-store 在網頁上沒有真正的加密儲存。瀏覽器分頁的 JS 記憶體也不會在頁面重新載入後保留，所以在網頁儲存沒有實益。
// 此專案以 Android 優先（見 AGENTS.md），網頁維持每次重新載入都要求登入的既有行為。
const persistenceEnabled = Platform.OS !== "web";

export async function saveAuthSession({ token, user }) {
  if (!persistenceEnabled || !token || !user) return;
  try {
    await SecureStore.setItemAsync(STORAGE_KEY, JSON.stringify({ token, user }));
  } catch {
    // 盡力儲存。儲存失敗時，下次啟動 App 會要求重新登入，目前的工作階段仍可使用。
  }
}

export async function loadAuthSession() {
  if (!persistenceEnabled) return null;
  try {
    const raw = await SecureStore.getItemAsync(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed?.token || !parsed?.user?.id) return null;
    return parsed;
  } catch {
    return null;
  }
}

export async function clearAuthSession() {
  if (!persistenceEnabled) return;
  try {
    await SecureStore.deleteItemAsync(STORAGE_KEY);
  } catch {
    // 資料已移除或無法存取，到此結束。
  }
}
