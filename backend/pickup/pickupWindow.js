"use strict";

const PICKUP_WINDOW_MS = 3 * 60 * 60 * 1000;
const DEADLINE_CLOSING_BUFFER_MS = 60 * 60 * 1000;

// 將門市每日打烊時間（"HH:MM"，以伺服器本機時區解讀，專案其他地方也沒有明確處理時區）和 pickupStartAt 的日曆日期組合成代表當日打烊時刻的 Date。
// 已知限制是無法處理跨午夜的打烊時間，例如 "02:00" 表示隔天凌晨 2 點。目前的門市清單不需要支援這種情況。
function getClosingDateTimeForPickupDay(pickupStartAt, closingTime) {
  const pickupDate = new Date(pickupStartAt);
  const [closingHour, closingMinute] = closingTime.split(":").map(Number);
  const closingDateTime = new Date(pickupDate);
  closingDateTime.setHours(closingHour, closingMinute, 0, 0);
  return closingDateTime;
}

// 下方兩個檢查共用的條件是 referenceAt 不能晚於 (closing - bufferMs)。回傳允許的最晚時刻。如果未設定 closingTime（24 小時營業或尚未設定），
// 就沒有時間上限，回傳 null。
function computeLatestAllowedBeforeClosing(referenceAt, closingTime, bufferMs) {
  if (!closingTime) return null;
  const closingDateTime = getClosingDateTimeForPickupDay(referenceAt, closingTime);
  return new Date(closingDateTime.getTime() - bufferMs);
}

// 團購取餐時段固定為 3 小時（見 backend/server.js 的 computeActivityPickupEndAt）。若已知門市每日打烊時間，這 3 小時必須完整落在打烊前，
// 不能將 pickupStartAt 設得太晚而跨過打烊時刻。
function validatePickupWindowAgainstClosingTime(pickupStartAt, closingTime) {
  const latestPickupStartAt = computeLatestAllowedBeforeClosing(pickupStartAt, closingTime, PICKUP_WINDOW_MS);
  if (!latestPickupStartAt) return null;
  if (Date.parse(pickupStartAt) > latestPickupStartAt.getTime()) {
    return {
      error: "pickup_start_too_late_for_store_hours",
      closingTime,
      latestPickupStartAt: latestPickupStartAt.toISOString()
    };
  }
  return null;
}

// 團購招募截止時間不能落在打烊前的最後一小時。商家需要在招募結束後留出這一小時開始準備取餐。這項檢查與上方的取餐時段檢查各自獨立。
function validateDeadlineAgainstClosingTime(deadlineAt, closingTime) {
  const latestDeadlineAt = computeLatestAllowedBeforeClosing(deadlineAt, closingTime, DEADLINE_CLOSING_BUFFER_MS);
  if (!latestDeadlineAt) return null;
  if (Date.parse(deadlineAt) > latestDeadlineAt.getTime()) {
    return {
      error: "deadline_too_close_to_store_closing",
      closingTime,
      latestDeadlineAt: latestDeadlineAt.toISOString()
    };
  }
  return null;
}

function calculatePickupExpirationAt(pickupStartAt, pickupEndAt) {
  const pickupStartTime = Date.parse(pickupStartAt);
  if (Number.isNaN(pickupStartTime)) return null;

  const threeHoursAfterPickupStart = pickupStartTime + PICKUP_WINDOW_MS;
  const pickupEndTime = Date.parse(pickupEndAt);
  const expiresTime = Number.isNaN(pickupEndTime)
    ? threeHoursAfterPickupStart
    : Math.min(threeHoursAfterPickupStart, pickupEndTime);
  return new Date(expiresTime).toISOString();
}

module.exports = {
  validatePickupWindowAgainstClosingTime,
  validateDeadlineAgainstClosingTime,
  calculatePickupExpirationAt
};
