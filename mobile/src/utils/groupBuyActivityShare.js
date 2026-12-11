import { formatDealFactorLabel } from "./discountPercentFormat";

// 刻意維持純函式且無副作用，讓分享文案可以在不用模擬 react-native 的 Share 模組時進行單元測試。
// activityId 用來建立深層連結，讓本機尚未同步該活動的朋友也能開啟（見 navigation/linking.js 的 parseActivityDeepLink）。
// 有安裝 App 時會直接進入該活動，未安裝時目前無法開啟連結，尚無公開網頁備援。
export function buildGroupBuyActivityShareMessage({ store, groupBuyActivity, progress }) {
  const storeName = store?.name ?? "店家";
  const lines = [`${storeName}正在開團 🧋`];

  const nextTier = (groupBuyActivity?.tiers ?? []).find(
    (tier) => Number(tier.cups ?? tier.targetCups) === progress?.nextTarget
  );
  const nextDiscountLabel = formatDealFactorLabel(nextTier?.discountPercent);
  const shareDiscountLabel = nextDiscountLabel.replace(/折$/, " 折");
  const progressLine = `目前 ${progress?.currentCups ?? 0}/${progress?.nextTarget ?? 0} 杯`;
  lines.push(
    progress?.remainingCups > 0 && nextDiscountLabel
      ? `${progressLine}，再 ${progress.remainingCups} 杯享 ${shareDiscountLabel}`
      : progressLine
  );

  const deadlineDate = new Date(groupBuyActivity?.deadlineAt);
  if (!Number.isNaN(deadlineDate.getTime())) {
    const hours = String(deadlineDate.getHours()).padStart(2, "0");
    const minutes = String(deadlineDate.getMinutes()).padStart(2, "0");
    lines.push(`截止時間：${hours}:${minutes}`);
  }

  lines.push("", "一起加入團購：", `${process.env.EXPO_PUBLIC_APP_SCHEME || "drinkgroupbuy"}://activity/${groupBuyActivity?.id}`);

  return lines.join("\n");
}
