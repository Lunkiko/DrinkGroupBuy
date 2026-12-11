"use strict";

// 透過 Expo 推播服務發送顧客通知，例如團購成功、飲品可取餐。使用一般 HTTPS POST，不必設定 SDK 或憑證，沿用行動 App 現有的 EAS projectId。
//
// 刻意沿用 ../payments/alertNotifier.js 的做法。推播失敗或回應慢，都不能拖垮觸發它的結算或取餐流程，因此在此攔下錯誤，回傳 {sent, reason}。

const EXPO_PUSH_API_URL = "https://exp.host/--/api/v2/push/send";
const PUSH_TIMEOUT_MS = 5_000;

async function sendPushNotification({ expoPushTokens, title, body, data }, { logger = console } = {}) {
  const tokens = Array.isArray(expoPushTokens) ? expoPushTokens.filter(Boolean) : [];
  if (tokens.length === 0) return { sent: false, reason: "no_recipients" };

  const messages = tokens.map((to) => ({ to, title, body, data }));

  try {
    const response = await fetch(EXPO_PUSH_API_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(messages),
      signal: AbortSignal.timeout(PUSH_TIMEOUT_MS),
    });
    if (!response.ok) {
      logger.error?.("[push-notification] Expo push API responded with an error status", {
        status: response.status,
      });
      return { sent: false, reason: `http_${response.status}` };
    }
    return { sent: true, recipientCount: tokens.length };
  } catch (error) {
    logger.error?.("[push-notification] Expo push API call failed", { message: error.message });
    return { sent: false, reason: "request_failed" };
  }
}

// 結算與取餐服務使用的入口。查出這些使用者已登記的所有裝置，逐一發送推播。未登記裝置的使用者會略過，例如還沒重新安裝支援推播的 App，這是預期的常見情況。
// repository 查詢沿用 sendPushNotification 包裝 fetch 呼叫的做法。此函式絕不能拋出例外，讓呼叫端不必自行加上 try/catch。
//
// `pushTokenRepository` 必須是 server.js 接上的共用 PostgreSQL repository。
// 帳號層級的 order_notifications_enabled 退出設定由它的 getPushTokensForUsers 執行（見 pushTokenRepository.js）。
// 傳入其他權杖來源會繞過這項設定。
async function notifyUsers({ userIds, title, body, data }, { pushTokenRepository, logger = console } = {}) {
  if (!pushTokenRepository) return { sent: false, reason: "not_configured" };

  const uniqueUserIds = [...new Set((userIds || []).filter(Boolean))];
  if (uniqueUserIds.length === 0) return { sent: false, reason: "no_recipients" };

  let expoPushTokens;
  try {
    expoPushTokens = await pushTokenRepository.getPushTokensForUsers(uniqueUserIds);
  } catch (error) {
    logger.error?.("[push-notification] push token lookup failed", { message: error.message });
    return { sent: false, reason: "lookup_failed" };
  }
  return sendPushNotification({ expoPushTokens, title, body, data }, { logger });
}

module.exports = { sendPushNotification, notifyUsers };
