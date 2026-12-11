import { getBusinessNow } from "./businessTime";

export function createTodayDeadlineIso(timeText) {
  const [hoursText, minutesText] = String(timeText).split(":");
  const hours = Number(hoursText);
  const minutes = Number(minutesText);
  const deadline = getBusinessNow();
  deadline.setHours(Number.isFinite(hours) ? hours : 15);
  deadline.setMinutes(Number.isFinite(minutes) ? minutes : 30);
  deadline.setSeconds(0);
  deadline.setMilliseconds(0);

  if (deadline.getTime() <= getBusinessNow().getTime()) {
    deadline.setDate(deadline.getDate() + 1);
  }

  return deadline.toISOString();
}

export function createDeadlineIsoFromInput(inputText) {
  const text = String(inputText ?? "").trim();
  const match = text.match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})\s*(\u4e0a\u5348|\u4e0b\u5348|AM|PM)?\s*(\d{1,2}):(\d{2})(?::(\d{2}))?$/i);
  if (!match) {
    return createTodayDeadlineIso(text);
  }

  const [, yearText, monthText, dayText, meridiemText, hourText, minuteText, secondText] = match;
  let hours = Number(hourText);
  const meridiem = meridiemText?.toUpperCase();
  if ((meridiem === "\u4e0b\u5348" || meridiem === "PM") && hours < 12) hours += 12;
  if ((meridiem === "\u4e0a\u5348" || meridiem === "AM") && hours === 12) hours = 0;

  const deadline = new Date(
    Number(yearText),
    Number(monthText) - 1,
    Number(dayText),
    hours,
    Number(minuteText),
    Number(secondText ?? 0),
    0
  );

  if (Number.isNaN(deadline.getTime())) {
    return createTodayDeadlineIso(text);
  }

  return deadline.toISOString();
}

// 預設截止時間往後取到 5 分鐘整數，避免出現 13 分這類時間。
export function getDefaultDeadlineInput(minutesFromNow = 90) {
  const step = 5 * 60000;
  return formatDateTimeInput(new Date(Math.ceil((getBusinessNow().getTime() + minutesFromNow * 60000) / step) * step));
}

export function formatDeadlineLabel(deadlineAt) {
  const date = new Date(deadlineAt);
  if (Number.isNaN(date.getTime())) return String(deadlineAt ?? "");
  return formatDateTimeInput(date);
}

const WEEKDAY_LABELS = ["日", "一", "二", "三", "四", "五", "六"];

// 取餐開始和結束時間通常在同一日（取餐時段固定 3 小時，見 backend/pickup/pickupWindow.js），
// 因此日期通常只顯示一次，避免像 formatDeadlineLabel 那樣在兩端重複顯示。
// 未設定打烊時間的門市對 pickupStartAt 沒有最晚限制，3 小時的時段可能跨越午夜。此時顯示兩個日期，避免讓人誤以為結束時間在同一天。
export function formatPickupTimeRangeLabel(pickupStartAt, pickupEndAt) {
  const start = new Date(pickupStartAt);
  const end = new Date(pickupEndAt);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    return [pickupStartAt, pickupEndAt].filter(Boolean).join(" - ");
  }
  const startDatePart = `${pad(start.getMonth() + 1)}/${pad(start.getDate())}（${WEEKDAY_LABELS[start.getDay()]}）`;
  if (isSameCalendarDay(start, end)) {
    return `${startDatePart} ${formatTimeOfDay(start)}–${formatTimeOfDay(end)}`;
  }
  const endDatePart = `${pad(end.getMonth() + 1)}/${pad(end.getDate())}（${WEEKDAY_LABELS[end.getDay()]}）`;
  return `${startDatePart} ${formatTimeOfDay(start)}–${endDatePart} ${formatTimeOfDay(end)}`;
}

function isSameCalendarDay(left, right) {
  return left.getFullYear() === right.getFullYear()
    && left.getMonth() === right.getMonth()
    && left.getDate() === right.getDate();
}

function formatTimeOfDay(date) {
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function formatDateTimeInput(date) {
  return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${formatTimeOfDay(date)}:${pad(date.getSeconds())}`;
}

export function getMinutesUntilDeadline(groupBuyActivity, now = getBusinessNow()) {
  const deadlineAt = groupBuyActivity?.deadlineAt ?? groupBuyActivity?.endTime;
  const deadline = new Date(deadlineAt);
  if (Number.isNaN(deadline.getTime())) {
    return groupBuyActivity?.minutesUntilDeadline ?? null;
  }

  return Math.max(0, Math.ceil((deadline.getTime() - now.getTime()) / 60000));
}

export function isDeadlineReached(groupBuyActivity, now = getBusinessNow()) {
  const minutes = getMinutesUntilDeadline(groupBuyActivity, now);
  return minutes != null && minutes <= 0;
}

function pad(value) {
  return String(value).padStart(2, "0");
}
