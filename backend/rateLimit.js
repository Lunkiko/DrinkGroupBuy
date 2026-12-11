"use strict";

// 通用的記憶體內請求節流器，語意與 server.js 既有的 admin 登入鎖定（ADMIN_LOGIN_MAX_ATTEMPTS 等）相同：
// 同一個 key 在 windowMs 內達到 maxAttempts 次就鎖 lockoutMs。記憶體內儲存，程序重新啟動會重設，
// 符合目前規模（一個 App Service 執行個體），沒有引入資料表或外部儲存的必要。

function createIpRateLimiter({ maxAttempts, windowMs, lockoutMs }) {
  const attemptsByKey = new Map();

  function getLockoutRemainingMs(key) {
    const record = attemptsByKey.get(key);
    if (!record?.lockedUntil) return 0;
    const remaining = record.lockedUntil - Date.now();
    if (remaining <= 0) {
      attemptsByKey.delete(key);
      return 0;
    }
    return remaining;
  }

  function recordAttempt(key) {
    const now = Date.now();
    const existing = attemptsByKey.get(key);
    const withinWindow = existing && now - existing.firstAttemptAt < windowMs;
    const record = withinWindow
      ? { ...existing, count: existing.count + 1 }
      : { count: 1, firstAttemptAt: now, lockedUntil: null };
    if (record.count >= maxAttempts) {
      record.lockedUntil = now + lockoutMs;
    }
    attemptsByKey.set(key, record);
  }

  function clear(key) {
    attemptsByKey.delete(key);
  }

  return { getLockoutRemainingMs, recordAttempt, clear };
}

function formatLockoutMinutes(remainingMs) {
  return Math.max(1, Math.ceil(remainingMs / 60000));
}

module.exports = { createIpRateLimiter, formatLockoutMinutes };
