export function getGroupBuyActivityProgress(groupBuyActivity) {
  const currentCups = Number(groupBuyActivity?.currentCups ?? 0);
  const tierTargets = (groupBuyActivity?.tiers ?? [])
    .map((tier) => Number(tier.cups ?? tier.targetCups))
    .filter((cups) => Number.isFinite(cups) && cups > 0)
    .sort((left, right) => left - right);
  const maximumTarget = Number(groupBuyActivity?.maximumCups ?? tierTargets[tierTargets.length - 1] ?? groupBuyActivity?.targetCups ?? 0);
  const nextTarget = tierTargets.find((cups) => currentCups < cups)
    ?? maximumTarget
    ?? Number(groupBuyActivity?.targetCups ?? 0);
  const reachedTier = [...tierTargets].reverse().find((cups) => currentCups >= cups) ?? null;
  const remainingCups = Math.max(0, nextTarget - currentCups);
  const progressPercent = nextTarget > 0
    ? Math.min(100, Math.round((currentCups / nextTarget) * 100))
    : 0;

  return {
    currentCups,
    nextTarget,
    reachedTier,
    remainingCups,
    progressPercent
  };
}

export function getGroupBuyActivityCapacityInfo(groupBuyActivity) {
  const tierTargets = (groupBuyActivity?.tiers ?? [])
    .map((tier) => Number(tier.cups ?? tier.targetCups))
    .filter((cups) => Number.isFinite(cups) && cups > 0)
    .sort((left, right) => left - right);
  const maximumCups = Number(groupBuyActivity?.maximumCups ?? tierTargets[tierTargets.length - 1] ?? groupBuyActivity?.targetCups ?? 0);
  const currentCups = Number(groupBuyActivity?.currentCups ?? 0);
  const remainingCapacity = Math.max(0, maximumCups - currentCups);

  return {
    currentCups,
    maximumCups,
    remainingCapacity,
    isFull: maximumCups > 0 && currentCups >= maximumCups
  };
}

export function wouldExceedGroupBuyActivityCapacity(groupBuyActivity, additionalCups) {
  const { maximumCups, currentCups } = getGroupBuyActivityCapacityInfo(groupBuyActivity);
  if (!maximumCups) return false;
  return currentCups + Number(additionalCups ?? 0) > maximumCups;
}

// 只回報活動目前符合哪個折扣級距（若有）。各筆訂單的品項價格不同，百分比折扣不像舊版的固定金額模式，無法為整個活動估算單一金額。
// 要估算特定訂單的折扣金額，請使用下方的 getOrderDiscountEstimate。
export function getGroupBuyActivityDiscountInfo(groupBuyActivity) {
  const settlement = groupBuyActivity?.settlement;
  if (settlement) {
    const appliedTier = (groupBuyActivity?.tiers ?? [])
      .find((tier) => tier.id === settlement.appliedTierId) ?? null;
    return {
      currentCups: settlement.authorizedCups,
      currentTierId: settlement.appliedTierId,
      currentTierTargetCups: appliedTier ? Number(appliedTier.cups ?? appliedTier.targetCups) : null,
      currentTierDiscountPercent: settlement.discountPercent ?? 0,
      nextTierTargetCups: null,
      cupsToNextTier: 0,
      isQualified: settlement.outcome === "qualified",
      isEstimated: false
    };
  }

  const currentCups = Math.max(Number(groupBuyActivity?.currentCups ?? 0), 0);
  const tiers = normalizeDiscountTiers(groupBuyActivity?.tiers);
  const reachedTier = resolveReachedTier(tiers, currentCups);
  const nextTier = tiers.find((tier) => currentCups < tier.targetCups) ?? null;
  const hasCurrentBackendSummary = Number(groupBuyActivity?.discountSummaryAuthorizedCups) === currentCups;

  return {
    currentCups,
    currentTierId: hasCurrentBackendSummary
      ? groupBuyActivity?.currentTierId ?? reachedTier?.id ?? null
      : reachedTier?.id ?? null,
    currentTierTargetCups: hasCurrentBackendSummary
      ? normalizeNullablePositiveInteger(groupBuyActivity?.currentTierTargetCups)
      : reachedTier?.targetCups ?? null,
    currentTierDiscountPercent: hasCurrentBackendSummary
      ? normalizeNonNegativeInteger(groupBuyActivity?.currentTierDiscountPercent)
      : reachedTier?.discountPercent ?? 0,
    nextTierTargetCups: hasCurrentBackendSummary
      ? normalizeNullablePositiveInteger(groupBuyActivity?.nextTierTargetCups)
      : nextTier?.targetCups ?? null,
    cupsToNextTier: hasCurrentBackendSummary
      ? normalizeNonNegativeInteger(groupBuyActivity?.cupsToNextTier)
      : nextTier ? Math.max(nextTier.targetCups - currentCups, 0) : 0,
    isQualified: Boolean(reachedTier),
    isEstimated: ["recruiting", "confirmed"].includes(groupBuyActivity?.status)
  };
}

// 依單筆訂單的原始金額和目前達標級距的折扣百分比，估算該筆訂單的折扣。
// 比照 backend/pricing/groupBuyDiscount.js 的 calculatePercentageDiscount，將顧客應付金額無條件進位至整元，
// 讓結算前預估與實際結算請款金額一致。若訂單沒有已知的原始金額，回傳 null。
//
// additionalCups 用於尚未送出的購物車。getGroupBuyActivityDiscountInfo 只計入已授權或已請款的杯數，
// 因此如果不提供這個值，即使購物車在授權後可達到折扣級距，尚未送出時也會顯示折扣 $0。
// 傳入大於 0 的值時，先用 currentCups + additionalCups 試算級距。活動已結算時則優先使用鎖定的結算快照，
// 避免尚未清除的購物車草稿顯示與實際結算不同的折扣。
export function getOrderDiscountEstimate(groupBuyActivity, order, additionalCups = 0) {
  const originalAmount = normalizeNullableNonNegativeInteger(order?.originalAmount ?? order?.subtotal);
  if (originalAmount == null) return null;

  let discountPercent;
  if (additionalCups > 0 && !groupBuyActivity?.settlement) {
    const currentCups = Math.max(Number(groupBuyActivity?.currentCups ?? 0), 0);
    const reachedTier = resolveReachedTier(normalizeDiscountTiers(groupBuyActivity?.tiers), currentCups + additionalCups);
    discountPercent = reachedTier?.discountPercent ?? 0;
  } else {
    const discountInfo = getGroupBuyActivityDiscountInfo(groupBuyActivity);
    discountPercent = discountInfo.isQualified ? discountInfo.currentTierDiscountPercent : 0;
  }
  if (!discountPercent) {
    return { originalAmount, finalAmount: originalAmount, discountAmount: 0 };
  }

  const finalAmount = Math.ceil((originalAmount * (100 - discountPercent)) / 100);
  return { originalAmount, finalAmount, discountAmount: originalAmount - finalAmount };
}

export function getFinalSettlementSnapshot(groupBuyActivity, order) {
  const settlement = groupBuyActivity?.settlement;
  if (!settlement) return null;

  const originalAmount = normalizeNullableNonNegativeInteger(
    order?.originalAmount ?? order?.subtotal
  );
  const finalAmount = normalizeNullableNonNegativeInteger(order?.finalAmount);
  const orderDiscountAmount = originalAmount == null || finalAmount == null
    ? null
    : Math.max(originalAmount - finalAmount, 0);

  return {
    hasOrder: Boolean(order),
    outcome: settlement.outcome,
    outcomeLabel: getSettlementOutcomeLabel(settlement.outcome),
    authorizedCups: normalizeNonNegativeInteger(settlement.authorizedCups),
    discountPercent: settlement.discountPercent ?? null,
    originalAmount,
    finalAmount,
    orderDiscountAmount,
    settledAt: settlement.settledAt ?? null
  };
}

function getSettlementOutcomeLabel(outcome) {
  if (outcome === "qualified") return "已達優惠門檻";
  if (outcome === "failed") return "未達優惠門檻";
  if (outcome === "cancelled") return "團購已取消";
  return "已完成結算";
}

function normalizeDiscountTiers(tiers) {
  return (tiers ?? [])
    .map((tier) => ({
      id: tier.id ?? null,
      targetCups: Number(tier.cups ?? tier.targetCups),
      discountPercent: Number(tier.discountPercent)
    }))
    .filter((tier) => Number.isInteger(tier.targetCups)
      && tier.targetCups > 0
      && Number.isInteger(tier.discountPercent)
      && tier.discountPercent >= 1
      && tier.discountPercent <= 99)
    .sort((left, right) => left.targetCups - right.targetCups);
}

function resolveReachedTier(normalizedTiers, cups) {
  const reachedTiers = normalizedTiers.filter((tier) => cups >= tier.targetCups);
  return reachedTiers[reachedTiers.length - 1] ?? null;
}

function normalizeNonNegativeInteger(value) {
  const normalized = Number(value);
  return Number.isInteger(normalized) && normalized >= 0 ? normalized : 0;
}

function normalizeNullablePositiveInteger(value) {
  const normalized = Number(value);
  return Number.isInteger(normalized) && normalized > 0 ? normalized : null;
}

function normalizeNullableNonNegativeInteger(value) {
  if (value == null || value === "") return null;
  const normalized = Number(value);
  return Number.isInteger(normalized) && normalized >= 0 ? normalized : null;
}
