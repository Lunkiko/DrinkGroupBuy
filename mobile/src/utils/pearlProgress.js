// 在 `band` 杯目標中已累計 `filled` 杯時，決定 `count` 顆珍珠中要填滿幾顆。
// 計算會向下取整，但有訂單後至少填滿一顆，達標前也不會全滿，避免 99 / 100 杯看起來已完成。
// 珍珠旁一定會標示確切杯數。
export function getFilledPearls(filled, band, count) {
  const cups = Number(filled);
  const target = Number(band);
  if (!Number.isFinite(cups) || !Number.isFinite(target)) return 0;
  if (!Number.isInteger(count) || count < 1) return 0;
  if (cups <= 0 || target <= 0) return 0;
  if (cups >= target) return count;
  // 先乘後除。(cups / target) * count 可能略低於整數（29 / 100 * 100 = 28.999...），導致少填一顆應該填滿的珍珠。
  return Math.min(count - 1, Math.max(1, Math.floor((cups * count) / target)));
}

// 大型珍珠托盤。目標杯數較少時，每顆珍珠代表一杯。目標超過 `maxCount` 杯時，每顆代表整數杯，圖示不會表示一杯的零頭。
// 回傳要繪製幾顆珍珠、每顆代表幾杯，以及要填滿幾顆，沿用上方的規則：有訂單後至少填滿一顆，達標前不會全滿。
export function getPearlTray(filled, band, maxCount = 10) {
  const target = Number(band);
  if (!Number.isFinite(target) || target <= 0) return { count: 0, cupsPerPearl: 1, filled: 0 };
  if (!Number.isInteger(maxCount) || maxCount < 1) return { count: 0, cupsPerPearl: 1, filled: 0 };

  const cupsPerPearl = Math.max(1, Math.ceil(target / maxCount));
  const count = Math.ceil(target / cupsPerPearl);
  const cups = Number(filled);
  if (!Number.isFinite(cups) || cups <= 0) return { count, cupsPerPearl, filled: 0 };
  if (cups >= target) return { count, cupsPerPearl, filled: count };
  return { count, cupsPerPearl, filled: Math.min(count - 1, Math.max(1, Math.floor(cups / cupsPerPearl))) };
}
