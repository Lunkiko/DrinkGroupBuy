import Constants from "expo-constants";
import { Platform } from "react-native";
import { saveAuthSession } from "./authSession";
import { fetchWithTimeout } from "./fetchWithTimeout";
import { getOrderWriteErrorMessage } from "./orderWriteErrors";
import { describeApiError } from "./apiErrorText";
import { isDemoMode } from "./demoMode";
import { demoCustomerSavings, demoMenu, demoMerchantStatistics } from "../mock/demoContent";
import {
  createDemoGroupBuyActivity,
  createDemoMenuItem,
  getDemoMerchantMenu,
  getDemoStoreSettings,
  updateDemoMenuItem,
  updateDemoStoreSettings
} from "../mock/demoBackend";

// 10.0.2.2 是 Android 模擬器用來指向主機 localhost 的別名，只在模擬器的虛擬網路內有效，因此網頁或瀏覽器必須使用實際主機名稱。
// 使用頁面本身的主機名稱，讓 API 呼叫維持和頁面實際開啟網址（例如 http://127.0.0.1:8083）的同源關係。
// 若寫死 "localhost"，瀏覽器會把 "localhost" 和 "127.0.0.1" 視為不同來源，即使它們是同一台機器，請求也可能因網路或 CORS 不符而失敗。
const defaultBackendUrl = Platform.OS === "web"
  ? `http://${typeof window !== "undefined" && window.location?.hostname ? window.location.hostname : "localhost"}:3001`
  : "http://10.0.2.2:3001";
// EXPO_PUBLIC_BACKEND_URL（以及 app.config.js 對應的 extra.backendBaseUrl）是一個跨平台共用的覆寫值。
// 如果它設為只適用於 Android 模擬器的別名 10.0.2.2（例如模擬器測試後忘了清除），因為它會先於 defaultBackendUrl 檢查，網頁版也會套用錯誤設定。
// 網頁無法使用 10.0.2.2，因此網頁版會忽略這種覆寫值，改用 defaultBackendUrl。
const isAndroidOnlyOverride = (url) => Platform.OS === "web" && typeof url === "string" && url.includes("10.0.2.2");
const backendBaseUrl = [
  process.env.EXPO_PUBLIC_BACKEND_URL,
  Constants.expoConfig?.extra?.backendBaseUrl,
  Constants.manifest2?.extra?.expoClient?.extra?.backendBaseUrl
].find((url) => url && !isAndroidOnlyOverride(url)) || defaultBackendUrl;
const authMode = process.env.EXPO_PUBLIC_AUTH_MODE
  || Constants.expoConfig?.extra?.authMode
  || Constants.manifest2?.extra?.expoClient?.extra?.authMode
  || "firebase";

const inflightRequests = new Map();
let authToken = null;

export function setAuthToken(token) {
  authToken = token || null;
}

export async function loginWithFirebaseIdToken(idToken) {
  const response = await fetch(`${backendBaseUrl}/api/auth/firebase-session`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ idToken })
  });

  const payload = await response.json();
  if (!response.ok) {
    const error = new Error(describeApiError(payload.error) ?? "Firebase login failed");
    error.payload = payload;
    throw error;
  }

  setAuthToken(payload.token);
  saveAuthSession({ token: payload.token, user: payload.user }).catch(() => {});
  return payload;
}

// 這個操作只用來證明申請人掌握真實 Google 帳號，因此刻意省略上方登入函式會呼叫的 setAuthToken／saveAuthSession。
export async function submitMerchantApplication(input) {
  const response = await fetch(`${backendBaseUrl}/api/merchant-applications`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      idToken: input.idToken,
      storeName: input.storeName,
      address: input.address,
      contactPhone: input.contactPhone
    })
  });
  const payload = await response.json();
  if (!response.ok) {
    const error = new Error(describeApiError(payload.error) ?? "Merchant application failed");
    error.status = response.status;
    error.payload = payload;
    throw error;
  }
  return payload;
}

export async function listDevAuthUsers() {
  const response = await fetch(`${backendBaseUrl}/api/auth/dev-users`);
  const payload = await response.json();
  if (!response.ok) {
    const error = new Error(describeApiError(payload.error) ?? "List dev users failed");
    error.payload = payload;
    throw error;
  }

  return payload.users;
}

export async function loginWithDevUser(userId) {
  const response = await fetch(`${backendBaseUrl}/api/auth/dev-session`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ userId })
  });

  const payload = await response.json();
  if (!response.ok) {
    const error = new Error(describeApiError(payload.error) ?? "Dev login failed");
    error.payload = payload;
    throw error;
  }

  setAuthToken(payload.token);
  saveAuthSession({ token: payload.token, user: payload.user }).catch(() => {});
  return payload;
}

export async function verifyAuthSession() {
  // 逾時設定比此檔預設的 2.5 秒長。每次 App 啟動都會呼叫此操作，恢復已儲存的工作階段。
  // Azure App Service 免費方案閒置時可能休眠，冷啟動可能要幾秒才回應。
  // 如果在這裡直接呼叫無逾時設定的 fetch()，當請求遲遲沒有完成或失敗時，啟動畫面會一直顯示載入動畫（AppNavigator.js 的 sessionRestoreStatus === "checking"）。
  // 工作階段恢復副作用的 finally 區塊仰賴該 Promise 結束，沒有其他程式會讓它結束。
  const response = await fetchWithTimeout(`${backendBaseUrl}/api/auth/session`, {
    headers: withAuthHeaders(),
    timeoutMs: 10000,
    timeoutMessage: "登入狀態驗證逾時"
  });
  const payload = await response.json();
  if (!response.ok) {
    const error = new Error(describeApiError(payload.error) ?? "Session verification failed");
    error.status = response.status;
    error.payload = payload;
    throw error;
  }
  return payload;
}

export async function getDevBusinessTime() {
  const response = await fetchWithTimeout(`${backendBaseUrl}/api/dev/business-time`, {
    timeoutMs: 2500,
    timeoutMessage: "開發業務時間同步逾時"
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(payload.message ?? describeApiError(payload.error) ?? "Get dev business time failed");
    error.payload = payload;
    throw error;
  }
  return payload.businessTime;
}

export async function createGroupBuyActivity(input) {
  if (isDemoMode()) return createDemoGroupBuyActivity(input);
  const requestKey = `createGroupBuyActivity:${stableStringify(input)}`;
  return dedupeRequest(requestKey, async () => {
    const idempotencyKey = input.idempotencyKey ?? requestKey;
    const response = await fetch(`${backendBaseUrl}/api/merchant/group-buy-activities`, {
      method: "POST",
      headers: withAuthHeaders({
        "Content-Type": "application/json"
      }),
      body: JSON.stringify({
        ...input,
        idempotencyKey
      })
    });

    const payload = await response.json();
    if (!response.ok) {
      const error = new Error(describeApiError(payload.error) ?? "Create group-buy activity failed");
      error.status = response.status;
      error.payload = payload;
      throw error;
    }

    return payload.activity;
  });
}

export async function listGroupBuyActivities() {
  const requestKey = "listGroupBuyActivities";
  return dedupeRequest(requestKey, async () => {
    const response = await fetch(`${backendBaseUrl}/api/group-buy-activities`);
    const payload = await response.json();
    if (!response.ok) {
      throw new Error(describeApiError(payload.error) ?? "List group-buy activities failed");
    }

    return payload.activities;
  });
}

export async function listStores() {
  const requestKey = "listStores";
  return dedupeRequest(requestKey, async () => {
    const response = await fetch(`${backendBaseUrl}/api/stores`);
    const payload = await response.json();
    if (!response.ok) {
      throw new Error(describeApiError(payload.error) ?? "List stores failed");
    }

    return payload.stores;
  });
}

export async function getStoreMenu(storeId) {
  if (isDemoMode()) return demoMenu;
  return getMenuRequest(`/api/stores/${encodeURIComponent(storeId)}/menu`, false);
}

export async function listCustomerOrders(input = {}) {
  return getOrderListRequest("/api/customers/me/orders", input);
}

export async function getCustomerSavings() {
  if (isDemoMode()) return demoCustomerSavings;
  const response = await fetch(`${backendBaseUrl}/api/customers/me/savings`, {
    headers: withAuthHeaders()
  });
  const payload = await response.json();
  if (!response.ok) {
    const error = new Error(describeApiError(payload.error) ?? "Get customer savings failed");
    error.status = response.status;
    error.payload = payload;
    throw error;
  }
  return payload.savings;
}

export async function getNotificationPreferences() {
  const response = await fetch(`${backendBaseUrl}/api/notification-preferences`, {
    headers: withAuthHeaders()
  });
  const payload = await response.json();
  if (!response.ok) {
    const error = new Error(describeApiError(payload.error) ?? "Get notification preferences failed");
    error.status = response.status;
    error.payload = payload;
    throw error;
  }
  return payload;
}

export async function updateNotificationPreferences(orderNotificationsEnabled) {
  const response = await fetch(`${backendBaseUrl}/api/notification-preferences`, {
    method: "PATCH",
    headers: withAuthHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({ orderNotificationsEnabled })
  });
  const payload = await response.json();
  if (!response.ok) {
    const error = new Error(describeApiError(payload.error) ?? "Update notification preferences failed");
    error.status = response.status;
    error.payload = payload;
    throw error;
  }
  return payload;
}

export async function getProfile() {
  const response = await fetch(`${backendBaseUrl}/api/profile`, {
    headers: withAuthHeaders()
  });
  const payload = await response.json();
  if (!response.ok) {
    const error = new Error(describeApiError(payload.error) ?? "Get profile failed");
    error.status = response.status;
    error.payload = payload;
    throw error;
  }
  return payload;
}

export async function updateProfile({ displayAlias, avatarKey }) {
  const response = await fetch(`${backendBaseUrl}/api/profile`, {
    method: "PATCH",
    headers: withAuthHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({ displayAlias, avatarKey })
  });
  const payload = await response.json();
  if (!response.ok) {
    const error = new Error(describeApiError(payload.error) ?? "Update profile failed");
    error.status = response.status;
    error.payload = payload;
    throw error;
  }
  return payload;
}

export async function closeAccount() {
  const response = await fetch(`${backendBaseUrl}/api/profile`, {
    method: "DELETE",
    headers: withAuthHeaders()
  });
  const payload = await response.json();
  if (!response.ok) {
    const error = new Error(describeApiError(payload.error) ?? "Close account failed");
    error.status = response.status;
    error.payload = payload;
    throw error;
  }
  return payload;
}

// 註冊此裝置的 Expo 推播權杖，或把它重新指向目前登入的帳號。工作階段恢復成功後立即呼叫一次（見 AppStateProvider），省去在各畫面重複呼叫。
// 權杖很少變更，且後端會以權杖為鍵新增或更新，因此再次呼叫也無妨。
// location 為選填（{latitude, longitude}，盡可能取得，見 getCurrentPositionBestEffort），只供商家使用「通知附近顧客」功能時尋找附近顧客。
export async function registerPushToken(expoPushToken, platform, location) {
  const response = await fetch(`${backendBaseUrl}/api/push-tokens`, {
    method: "POST",
    headers: withAuthHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({
      expoPushToken,
      platform,
      latitude: location?.latitude,
      longitude: location?.longitude
    })
  });
  const payload = await response.json();
  if (!response.ok) {
    const error = new Error(describeApiError(payload.error) ?? "Register push token failed");
    error.status = response.status;
    error.payload = payload;
    throw error;
  }
  return payload;
}

export async function listMerchantStoreOrders(storeId, input = {}) {
  return getOrderListRequest(`/api/merchant/stores/${encodeURIComponent(storeId)}/orders`, input);
}

async function getOrderListRequest(path, input) {
  const query = new URLSearchParams();
  query.set("scope", input.scope === "history" ? "history" : "active");
  if (input.activityId) query.set("activityId", input.activityId);
  if (input.cursor) query.set("cursor", input.cursor);
  query.set("limit", String(input.limit || 20));
  const response = await fetch(`${backendBaseUrl}${path}?${query}`, { headers: withAuthHeaders() });
  const payload = await response.json();
  if (!response.ok) {
    const error = new Error(describeApiError(payload.error) ?? "Get order list failed");
    error.status = response.status;
    error.payload = payload;
    throw error;
  }
  return payload;
}

export async function getMerchantStoreStatistics(storeId) {
  if (isDemoMode()) return demoMerchantStatistics;
  const response = await fetch(`${backendBaseUrl}/api/merchant/stores/${encodeURIComponent(storeId)}/statistics`, {
    headers: withAuthHeaders()
  });
  const payload = await response.json();
  if (!response.ok) {
    const error = new Error(describeApiError(payload.error) ?? "Get merchant statistics failed");
    error.status = response.status;
    error.payload = payload;
    throw error;
  }
  return payload.statistics;
}

export async function getMerchantStoreMenu(storeId) {
  if (isDemoMode()) return getDemoMerchantMenu();
  return getMenuRequest(`/api/merchant/stores/${encodeURIComponent(storeId)}/menu`, true);
}

export async function createMerchantMenuItem(storeId, input) {
  if (isDemoMode()) return createDemoMenuItem(input);
  return writeMenuItemRequest(
    `/api/merchant/stores/${encodeURIComponent(storeId)}/menu-items`,
    "POST",
    input
  );
}

export async function updateMerchantMenuItem(storeId, menuItemId, input) {
  if (isDemoMode()) return updateDemoMenuItem(menuItemId, input);
  return writeMenuItemRequest(
    `/api/merchant/stores/${encodeURIComponent(storeId)}/menu-items/${encodeURIComponent(menuItemId)}`,
    "PATCH",
    input
  );
}

export async function getMerchantStoreSettings(storeId) {
  if (isDemoMode()) return getDemoStoreSettings();
  const response = await fetch(`${backendBaseUrl}/api/merchant/stores/${encodeURIComponent(storeId)}/settings`, {
    headers: withAuthHeaders()
  });
  const payload = await response.json();
  if (!response.ok) {
    const error = new Error(describeApiError(payload.error) ?? "Get store settings failed");
    error.status = response.status;
    error.payload = payload;
    throw error;
  }
  return payload;
}

export async function updateMerchantStoreSettings(storeId, input) {
  if (isDemoMode()) return updateDemoStoreSettings(input);
  const response = await fetch(`${backendBaseUrl}/api/merchant/stores/${encodeURIComponent(storeId)}/settings`, {
    method: "PATCH",
    headers: withAuthHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify(input)
  });
  const payload = await response.json();
  if (!response.ok) {
    const error = new Error(describeApiError(payload.error) ?? "Update store settings failed");
    error.status = response.status;
    error.payload = payload;
    throw error;
  }
  return payload;
}

async function getMenuRequest(path, authenticated) {
  const response = await fetch(`${backendBaseUrl}${path}`, {
    headers: authenticated ? withAuthHeaders() : undefined
  });
  const payload = await response.json();
  if (!response.ok) {
    const error = new Error(describeApiError(payload.error) ?? "Get store menu failed");
    error.status = response.status;
    error.payload = payload;
    throw error;
  }
  return payload;
}

async function writeMenuItemRequest(path, method, body) {
  const response = await fetch(`${backendBaseUrl}${path}`, {
    method,
    headers: withAuthHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify(body)
  });
  const payload = await response.json();
  if (!response.ok) {
    const error = new Error(describeApiError(payload.error) ?? "Save menu item failed");
    error.status = response.status;
    error.payload = payload;
    throw error;
  }
  return payload.menuItem;
}

export async function createOrder(input) {
  const requestKey = `createOrder:${stableStringify(input)}`;
  return dedupeRequest(requestKey, async () => {
    const response = await fetch(`${backendBaseUrl}/api/orders`, {
      method: "POST",
      headers: withAuthHeaders({
        "Content-Type": "application/json"
      }),
      body: JSON.stringify(input)
    });

    const payload = await response.json();
    if (!response.ok) {
      const error = new Error(getOrderWriteErrorMessage(payload, "Create order failed"));
      error.payload = payload;
      throw error;
    }

    return payload.order;
  });
}

export async function getOrder(orderId) {
  const requestKey = `getOrder:${orderId}`;
  return dedupeRequest(requestKey, async () => {
    const response = await fetch(`${backendBaseUrl}/api/orders/${encodeURIComponent(orderId)}`, {
      headers: withAuthHeaders()
    });
    const payload = await response.json();
    if (!response.ok) {
      throw new Error(describeApiError(payload.error) ?? "Get order failed");
    }

    return payload.order;
  });
}

export async function updateOrder(orderId, input) {
  const requestKey = `updateOrder:${orderId}:${stableStringify(input)}`;
  return dedupeRequest(requestKey, async () => {
    const response = await fetch(`${backendBaseUrl}/api/orders/${encodeURIComponent(orderId)}`, {
      method: "PATCH",
      headers: withAuthHeaders({
        "Content-Type": "application/json"
      }),
      body: JSON.stringify(input)
    });

    const payload = await response.json();
    if (!response.ok) {
      const error = new Error(getOrderWriteErrorMessage(payload, "Update order failed"));
      error.payload = payload;
      throw error;
    }

    return payload.order;
  });
}

export async function createOrderRevision(orderId, input) {
  const requestKey = `createOrderRevision:${orderId}:${stableStringify(input)}`;
  return dedupeRequest(requestKey, async () => {
    const response = await fetch(`${backendBaseUrl}/api/orders/${encodeURIComponent(orderId)}/revisions`, {
      method: "POST",
      headers: withAuthHeaders({
        "Content-Type": "application/json"
      }),
      body: JSON.stringify(input)
    });

    const payload = await response.json();
    if (!response.ok) {
      const error = new Error(getOrderWriteErrorMessage(payload, "Create order revision failed"));
      error.payload = payload;
      throw error;
    }

    return payload.revision;
  });
}

export async function cancelOrder(orderId, input) {
  const response = await fetch(`${backendBaseUrl}/api/orders/${encodeURIComponent(orderId)}/cancel`, {
    method: "POST",
    headers: withAuthHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify(input)
  });
  const payload = await response.json();
  if (!response.ok) {
    const error = new Error(describeApiError(payload.error) ?? "Cancel order failed");
    error.status = response.status;
    error.payload = payload;
    throw error;
  }
  return payload.order;
}

export async function cancelMerchantGroupBuyActivity(activityId, input) {
  const response = await fetch(
    `${backendBaseUrl}/api/merchant/group-buy-activities/${encodeURIComponent(activityId)}/cancel`,
    {
      method: "POST",
      headers: withAuthHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify(input)
    }
  );
  const payload = await response.json();
  if (!response.ok) {
    const error = new Error(describeApiError(payload.error) ?? "Cancel group-buy activity failed");
    error.status = response.status;
    error.payload = payload;
    throw error;
  }
  return payload;
}

export async function settleGroupBuyActivityEarly(activityId) {
  const response = await fetch(
    `${backendBaseUrl}/api/merchant/group-buy-activities/${encodeURIComponent(activityId)}/settle-early`,
    {
      method: "POST",
      headers: withAuthHeaders({ "Content-Type": "application/json" })
    }
  );
  const payload = await response.json();
  if (!response.ok) {
    const error = new Error(describeApiError(payload.error) ?? "Settle group-buy activity early failed");
    error.status = response.status;
    error.payload = payload;
    throw error;
  }
  return payload;
}

export async function getPickupOverdueRule() {
  const response = await fetch(`${backendBaseUrl}/api/payment-rules/pickup-overdue`, {
    headers: withAuthHeaders()
  });
  const payload = await response.json();
  if (!response.ok) {
    const error = new Error(describeApiError(payload.error) ?? "Pickup overdue rule load failed");
    error.status = response.status;
    error.payload = payload;
    throw error;
  }
  return payload.rule;
}

export async function requestLinePayAuthorization(input) {
  const requestKey = `requestLinePayAuthorization:${stableStringify(input)}`;
  return dedupeRequest(requestKey, async () => {
    const response = await fetch(`${backendBaseUrl}/api/payments/line-pay/request`, {
      method: "POST",
      headers: withAuthHeaders({
        "Content-Type": "application/json"
      }),
      body: JSON.stringify(input)
    });

    const payload = await response.json();
    if (!response.ok) {
      const error = new Error(describeApiError(payload.error) ?? "LINE Pay authorization request failed");
      error.payload = payload;
      throw error;
    }

    return payload;
  });
}

export async function requestLinePayRepayment(input) {
  const requestKey = `requestLinePayRepayment:${stableStringify(input)}`;
  return dedupeRequest(requestKey, async () => {
    const response = await fetch(`${backendBaseUrl}/api/payments/line-pay/repay`, {
      method: "POST",
      headers: withAuthHeaders({
        "Content-Type": "application/json"
      }),
      body: JSON.stringify(input)
    });

    const payload = await response.json();
    if (!response.ok) {
      const error = new Error(describeApiError(payload.error) ?? "LINE Pay repayment request failed");
      error.payload = payload;
      throw error;
    }

    return payload;
  });
}

export async function markGroupBuyActivityReadyForPickup(activityId, orderId) {
  if (orderId !== undefined && (typeof orderId !== "string" || !orderId.trim())) {
    throw new Error("invalid_order_id");
  }
  const orderPath = orderId === undefined ? "" : `/orders/${encodeURIComponent(orderId)}`;
  return postPickupRequest(
    `/api/merchant/group-buy-activities/${encodeURIComponent(activityId)}${orderPath}/ready-for-pickup`
  );
}

export async function lookupPickupCredential(pickupCode) {
  return postPickupRequest("/api/merchant/pickup-credentials/lookup", { pickupCode });
}

export async function redeemPickupCredential(pickupCode) {
  return postPickupRequest("/api/merchant/pickup-credentials/redeem", { pickupCode });
}

export async function getPickupCredential(orderId) {
  const response = await fetch(
    `${backendBaseUrl}/api/orders/${encodeURIComponent(orderId)}/pickup-credential`,
    { headers: withAuthHeaders() }
  );
  const payload = await response.json();
  if (!response.ok) {
    const error = new Error(describeApiError(payload.error) ?? "Get pickup credential failed");
    error.status = response.status;
    error.payload = payload;
    throw error;
  }
  return payload.credential;
}

// 方案 B 的自行回報退款，用來記錄商家已自行把錢退給顧客（LINE Pay、現金或轉帳），後端不會呼叫付款服務商。
// 伺服器會限制金額不得超過訂單的剩餘可退款金額。同一筆已確認的標記每次重試都必須沿用相同的 `input.idempotencyKey`，以免重複標記。
export async function markOrderRefunded(orderId, input) {
  const response = await fetch(
    `${backendBaseUrl}/api/merchant/orders/${encodeURIComponent(orderId)}/refund-marks`,
    {
      method: "POST",
      headers: withAuthHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify(input)
    }
  );
  const payload = await response.json();
  if (!response.ok) {
    const error = new Error(describeApiError(payload.error) ?? "Marking this refund failed");
    error.status = response.status;
    error.payload = payload;
    throw error;
  }
  return payload;
}

// 在 24 小時期限內撤銷退款標記。只有建立該標記的商家可撤銷。
export async function revokeRefundMark(orderId, markId) {
  const response = await fetch(
    `${backendBaseUrl}/api/merchant/orders/${encodeURIComponent(orderId)}/refund-marks/${encodeURIComponent(markId)}/revoke`,
    {
      method: "POST",
      headers: withAuthHeaders({ "Content-Type": "application/json" })
    }
  );
  const payload = await response.json();
  if (!response.ok) {
    const error = new Error(describeApiError(payload.error) ?? "Revoking this refund mark failed");
    error.status = response.status;
    error.payload = payload;
    throw error;
  }
  return payload;
}

export async function listMerchantRefundMarks(storeId, input = {}) {
  const query = input.status ? `?status=${encodeURIComponent(input.status)}` : "";
  const response = await fetch(
    `${backendBaseUrl}/api/merchant/stores/${encodeURIComponent(storeId)}/refund-marks${query}`,
    { headers: withAuthHeaders() }
  );
  const payload = await response.json();
  if (!response.ok) {
    const error = new Error(describeApiError(payload.error) ?? "List refund marks failed");
    error.status = response.status;
    error.payload = payload;
    throw error;
  }
  return payload.refundMarks;
}

async function postPickupRequest(path, body) {
  const response = await fetch(`${backendBaseUrl}${path}`, {
    method: "POST",
    headers: withAuthHeaders(body ? { "Content-Type": "application/json" } : {}),
    body: body ? JSON.stringify(body) : undefined
  });
  const payload = await response.json();
  if (!response.ok) {
    const error = new Error(describeApiError(payload.error) ?? "Pickup request failed");
    error.status = response.status;
    error.payload = payload;
    throw error;
  }
  return payload;
}

async function dedupeRequest(key, requestFn) {
  if (inflightRequests.has(key)) {
    return inflightRequests.get(key);
  }

  const requestPromise = requestFn().finally(() => {
    inflightRequests.delete(key);
  });
  inflightRequests.set(key, requestPromise);
  return requestPromise;
}

function stableStringify(value) {
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(",")}]`;
  }
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((key) => `${key}:${stableStringify(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function withAuthHeaders(headers = {}) {
  return authToken
    ? {
        ...headers,
        Authorization: `Bearer ${authToken}`
      }
    : headers;
}

export function getBackendBaseUrl() {
  return backendBaseUrl;
}

export function getAuthMode() {
  return authMode;
}
