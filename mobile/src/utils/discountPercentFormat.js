// 集中轉換商家輸入的「打幾折」（例如 "7" 或 "7.9"）與後端 discountPercent（折抵百分比 1 至 99）。
// 7 折表示付 70%，7.9 折表示付 79%。dealFactor 最多一位小數時，discountPercent = 100 - dealFactor*10 一定是整數。
export function parseDealFactorToDiscountPercent(rawInput) {
  const text = String(rawInput ?? "").trim();
  if (text === "") return null;
  if (!/^\d+(\.\d)?$/.test(text)) return null;

  const dealFactor = Number(text);
  const discountPercent = Math.round(100 - dealFactor * 10);
  if (!Number.isInteger(discountPercent) || discountPercent < 1 || discountPercent > 99) {
    return null;
  }
  return discountPercent;
}

export function formatDiscountPercentAsDealFactor(discountPercent) {
  const percent = Number(discountPercent);
  if (!Number.isInteger(percent) || percent < 1 || percent > 99) return null;

  const dealFactor = (100 - percent) / 10;
  return Number.isInteger(dealFactor) ? String(dealFactor) : dealFactor.toFixed(1);
}

export function formatDealFactorLabel(discountPercent) {
  const dealFactor = formatDiscountPercentAsDealFactor(discountPercent);
  return dealFactor == null ? "" : `${dealFactor}折`;
}
