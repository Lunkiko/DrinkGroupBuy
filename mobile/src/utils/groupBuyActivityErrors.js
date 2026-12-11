// 驗證折扣級距草稿，並將建立失敗的錯誤對應為表單回饋。

import { lookupErrorMessage } from "./errorMessageLookup";
import { parseDealFactorToDiscountPercent } from "./discountPercentFormat";

const TIER_MESSAGES = {
  tier_target_cups_invalid: "杯數門檻必須是大於 0 的整數。",
  tier_discount_percent_invalid: "打幾折請輸入 0.1 到 9.9 之間的數字，最多一位小數（例如 7 或 7.9）。",
  tier_discount_percent_not_increasing: "杯數門檻越高，折扣必須越好（折數要更低），請調整。",
  tier_target_cups_duplicate: "杯數門檻不可重複。",
  maximum_cups_must_equal_highest_tier: "最高杯數必須等於最後一個優惠級距。",
  tier_reachable_range_invalid: "級距杯數必須由小到大排列，且不可重疊。"
};

export function validateGroupBuyActivityTierDrafts(tiers = []) {
  if (!Array.isArray(tiers) || tiers.length === 0) {
    return {
      valid: false,
      message: "請至少設定一個優惠級距。",
      tierErrors: {}
    };
  }

  const tierErrors = {};
  const targetOwners = new Map();

  for (const tier of tiers) {
    const targetCups = Number(tier.cups);
    const discountPercent = parseDealFactorToDiscountPercent(tier.dealFactor);

    if (!Number.isInteger(targetCups) || targetCups <= 0) {
      tierErrors[tier.id] = "杯數門檻必須是大於 0 的整數。";
      continue;
    }
    if (discountPercent == null) {
      tierErrors[tier.id] = TIER_MESSAGES.tier_discount_percent_invalid;
      continue;
    }

    if (targetOwners.has(targetCups)) {
      tierErrors[targetOwners.get(targetCups)] = "杯數門檻不可重複。";
      tierErrors[tier.id] = "杯數門檻不可重複。";
    } else {
      targetOwners.set(targetCups, tier.id);
    }
  }

  return {
    valid: Object.keys(tierErrors).length === 0,
    message: Object.keys(tierErrors).length === 0 ? "" : "請修正標示的優惠級距。",
    tierErrors
  };
}

export function mapGroupBuyActivityCreateError(error, tiers = []) {
  const payload = error?.payload ?? {};
  const tierByTarget = payload.targetCups == null
    ? null
    : tiers.find((candidate) => Number(candidate.cups) === Number(payload.targetCups));
  const tier = tierByTarget
    ?? (Number.isInteger(payload.tierIndex) ? tiers[payload.tierIndex] : null);
  const tierErrors = {};
  const setTierError = (message) => {
    if (tier?.id) tierErrors[tier.id] = message;
    return message;
  };

  if (payload.error === "startAt must not be in the past") {
    return { message: "開始時間不能是過去的時間，請重新整理後再試一次。", tierErrors };
  }

  if (payload.error === "deadlineAt must be at least 30 minutes after startAt") {
    return { message: "團購開放時間至少要有 30 分鐘，請延後截止時間。", tierErrors };
  }

  if (payload.error === "pickup_start_too_late_for_store_hours") {
    const latestTime = payload.latestPickupStartAt
      ? new Date(payload.latestPickupStartAt).toLocaleTimeString("zh-TW", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      : null;
    const message = latestTime
      ? `取餐開始時間太晚：店家 ${payload.closingTime} 打烊，取餐需要完整 3 小時，取餐開始最晚要設在 ${latestTime}。`
      : `取餐開始時間太晚，超過店家 ${payload.closingTime} 打烊前預留的 3 小時取餐時段。`;
    return { message, tierErrors };
  }

  if (payload.error === "deadline_too_close_to_store_closing") {
    const latestTime = payload.latestDeadlineAt
      ? new Date(payload.latestDeadlineAt).toLocaleTimeString("zh-TW", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      : null;
    const message = latestTime
      ? `開團截止時間太晚：店家 ${payload.closingTime} 打烊，截止時間最晚要設在 ${latestTime}（打烊前 1 小時）。`
      : `開團截止時間太晚，太接近店家 ${payload.closingTime} 打烊時間，請提早截止。`;
    return { message, tierErrors };
  }

  if (payload.error === "discount_menu_invalid") {
    if (payload.reason === "store_menu_empty") {
      return {
        message: "店家目前沒有可用菜單，請先上架至少一項飲品。",
        tierErrors
      };
    }
    return {
      message: "店家菜單缺少可計算的最低單杯價格，請先檢查飲品價格與必要客製化選項。",
      tierErrors
    };
  }

  if (payload.error === "discount_tier_invalid") {
    const tierMessage = lookupErrorMessage(payload.reason, TIER_MESSAGES, null);
    if (tierMessage) {
      return { message: setTierError(tierMessage), tierErrors };
    }
    if (payload.reason === "tiers_required") {
      return { message: "請至少設定一個優惠級距。", tierErrors };
    }
  }

  return {
    message: `建立失敗：${payload.reason || payload.error || error?.message || "請稍後再試"}`,
    tierErrors
  };
}
