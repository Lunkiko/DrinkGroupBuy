"use strict";

// 開發者登入（POST /api/auth/dev-session）不需密碼，就能為任何使用者 ID 發出有效權杖，包括管理員。它只能存在於開發者自己的機器上，
// 因此還要檢查 AUTH_DEV_MODE 以外的條件。
// - NODE_ENV=production 一律停用。
// - Azure App Service 也會停用，由平台設定的 WEBSITE_SITE_NAME 判定，因為無法保證該環境一定設定了 NODE_ENV。
// - ADMIN_WEB_LOOPBACK_ONLY=true 也會停用，這是具公開 IP 的學校 VM 所用的旗標。
// 因此，在這些主機上誤改旗標也無法開啟登入後門。

function readBoolean(value) {
  return ["1", "true", "yes", "on"].includes(String(value ?? "").trim().toLowerCase());
}

// 回傳此環境無法啟用開發模式的原因，不受 AUTH_DEV_MODE 設定影響。沒有阻擋條件則回傳 null。將判定分開，讓伺服器可以告知開發者旗標為何被忽略，避免只收到 404。
function devAuthModeBlockedReason(env = process.env) {
  if (env.NODE_ENV === "production") return "NODE_ENV=production";
  if (env.WEBSITE_SITE_NAME) return "this is Azure App Service";
  if (readBoolean(env.ADMIN_WEB_LOOPBACK_ONLY)) return "ADMIN_WEB_LOOPBACK_ONLY=true marks a host with a public IP";
  return null;
}

function isDevAuthModeEnabled(env = process.env) {
  if (devAuthModeBlockedReason(env)) return false;
  return readBoolean(env.AUTH_DEV_MODE);
}

module.exports = { isDevAuthModeEnabled, devAuthModeBlockedReason };
