// 提供顧客畫面共用的資料查詢、金額格式及撤單規則。

import { getMinutesUntilDeadline } from "./deadlineTime";

export function getStoreById(stores, storeId) {
  return stores.find((store) => store.id === storeId);
}

export function getGroupBuyActivityById(groupBuyActivities, groupBuyActivityId) {
  return groupBuyActivities.find((groupBuyActivity) => groupBuyActivity.id === groupBuyActivityId) ?? groupBuyActivities[0];
}

export function formatCurrency(amount) {
  return `$${amount}`;
}

export function isWithdrawalLocked(groupBuyActivity) {
  const minutesUntilDeadline = getMinutesUntilDeadline(groupBuyActivity);
  return Boolean(groupBuyActivity)
    && groupBuyActivity.status === "recruiting"
    && minutesUntilDeadline != null
    && minutesUntilDeadline <= (groupBuyActivity.withdrawalLockMinutes ?? 30);
}
