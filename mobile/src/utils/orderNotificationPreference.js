// 在載入、儲存及錯誤狀態之間追蹤已確認的訂單通知偏好。

export function createOrderNotificationPreferenceState({ demoMode = false } = {}) {
  return {
    status: demoMode ? "ready" : "loading",
    orderNotificationsEnabled: true,
    error: null,
    registrationStatus: null,
    demoMode,
  };
}

export function orderNotificationPreferenceReducer(state, action) {
  switch (action.type) {
    case "LOAD_START":
      return { ...state, status: "loading", error: null, registrationStatus: null };
    case "LOAD_SUCCESS":
      return {
        ...state,
        status: "ready",
        orderNotificationsEnabled: action.orderNotificationsEnabled,
        error: null,
        registrationStatus: null,
        demoMode: action.demoMode,
      };
    case "LOAD_FAILURE":
      return { ...state, status: "error", error: "load_failed", registrationStatus: null };
    case "SAVE_START":
      return {
        ...state,
        status: "saving",
        error: null,
        registrationStatus: null,
      };
    case "SAVE_SUCCESS":
      return {
        ...state,
        status: "ready",
        orderNotificationsEnabled: action.orderNotificationsEnabled,
        error: null,
        registrationStatus: action.registrationStatus,
        demoMode: action.demoMode ?? state.demoMode,
      };
    case "SAVE_CONFIRMED":
      return {
        ...state,
        status: "registering",
        orderNotificationsEnabled: action.orderNotificationsEnabled,
        error: null,
        registrationStatus: null,
        demoMode: action.demoMode,
      };
    case "REGISTRATION_RESULT":
      return {
        ...state,
        status: "ready",
        registrationStatus: action.registrationStatus,
      };
    case "SAVE_FAILURE":
      return {
        ...state,
        status: "ready",
        error: "save_failed",
        registrationStatus: null,
      };
    default:
      return state;
  }
}

function normalizePreference(payload) {
  if (!payload || typeof payload.orderNotificationsEnabled !== "boolean") {
    throw new Error("invalid_order_notification_preference");
  }
  return payload.orderNotificationsEnabled;
}

export async function loadOrderNotificationPreference({ demoMode, getPreference }) {
  if (demoMode) return { orderNotificationsEnabled: true, demoMode: true };
  const payload = await getPreference();
  return {
    orderNotificationsEnabled: normalizePreference(payload),
    demoMode: false,
  };
}

export async function saveOrderNotificationPreference({
  demoMode,
  nextEnabled,
  updatePreference,
  onPreferenceSaved,
  registerDevice,
}) {
  if (typeof nextEnabled !== "boolean") throw new Error("invalid_order_notification_preference");
  if (demoMode) {
    return {
      orderNotificationsEnabled: nextEnabled,
      registrationStatus: "unsupported",
      demoMode: true,
    };
  }

  const payload = await updatePreference(nextEnabled);
  const orderNotificationsEnabled = normalizePreference(payload);
  if (orderNotificationsEnabled) {
    onPreferenceSaved?.({ orderNotificationsEnabled, demoMode: false });
  }
  const registrationResult = orderNotificationsEnabled ? await registerDevice() : null;
  return {
    orderNotificationsEnabled,
    registrationStatus: registrationResult?.status || (orderNotificationsEnabled ? "failed" : null),
    demoMode: false,
  };
}
