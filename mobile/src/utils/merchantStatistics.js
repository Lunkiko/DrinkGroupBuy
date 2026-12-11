// GET /api/merchant/stores/:storeId/statistics 回傳 { statistics: { totalRevenue, orderCount, discountGivenTotal, settledActivityCount, qualifiedActivityCount, qualifiedRate, topDrinks, weeklyTrend } }。
// 畫面會顯示金額、數量及百分比，因此回應只要不完全符合此格式，就視為載入失敗（null），避免顯示 "$NaN" 或負的營收。
const COUNT_FIELDS = ["totalRevenue", "orderCount", "discountGivenTotal", "settledActivityCount", "qualifiedActivityCount"];
const WEEK_COUNT_FIELDS = ["orderCount", "revenue", "discountAmount"];
const ACTIVITY_AMOUNT_PAYMENT_STATUSES = new Set(["authorized", "captured"]);

const isCount = (value) => Number.isInteger(value) && value >= 0;

export function calculateMerchantActivityOrderAmount(orders) {
  return orders.reduce((sum, order) => {
    if (!ACTIVITY_AMOUNT_PAYMENT_STATUSES.has(order.paymentStatus)) return sum;
    return sum + Number(order.captureAmount ?? order.finalAmount ?? order.originalAmount ?? order.subtotal ?? 0);
  }, 0);
}

// 欄位完全缺少（回應內容沒有該欄位）時，視為「尚無趨勢資料」。行動端 OTA 更新獨立於後端發布，
// 如果更新先抵達裝置，或後端部署之後回復到舊版，這個欄位可能暫時不存在。
// `null` 也用相同方式處理：後端自己的 weeklyTrend 查詢失敗時，會有意回傳 `null`（server.js 的 `.catch(() => null)`）。
// 趨勢與其他門市統計分開查詢，避免趨勢查詢失敗讓已載入的營收和訂單數一併消失。
// SQL 查詢成功時一律以零填補每週資料，因此空的查詢結果只能代表失敗。把 `null` 當成一般空資料，會讓後端錯誤與門市確實還沒有訂單的情況無法區分。
// 欄位有值卻以其他方式違反格式時，和其他欄位一樣，整筆載入會失敗。
// 成功時回傳 { weeklyTrend, weeklyTrendUnavailable }。欄位存在但不符合上述格式時回傳 null，拒絕整個回應。
// 同時回傳無法取得的旗標和陣列，讓區分 undefined／null 的邏輯留在同一處，呼叫端不必再次檢查原始欄位。
function normalizeWeeklyTrend(weeklyTrend) {
  if (weeklyTrend === undefined) return { weeklyTrend: [], weeklyTrendUnavailable: false };
  if (weeklyTrend === null) return { weeklyTrend: [], weeklyTrendUnavailable: true };
  if (!Array.isArray(weeklyTrend)) return null;
  const normalized = [];
  for (const week of weeklyTrend) {
    if (!week || typeof week.weekStart !== "string" || week.weekStart.length === 0) return null;
    const entry = { weekStart: week.weekStart };
    for (const field of WEEK_COUNT_FIELDS) {
      if (!isCount(week[field])) return null;
      entry[field] = week[field];
    }
    normalized.push(entry);
  }
  return { weeklyTrend: normalized, weeklyTrendUnavailable: false };
}

export function normalizeMerchantStatistics(statistics) {
  if (!statistics || typeof statistics !== "object") return null;
  const normalized = {};
  for (const field of COUNT_FIELDS) {
    if (!isCount(statistics[field])) return null;
    normalized[field] = statistics[field];
  }
  if (normalized.qualifiedActivityCount > normalized.settledActivityCount) return null;

  const { qualifiedRate, topDrinks } = statistics;
  const rateIsValid = qualifiedRate === null || (typeof qualifiedRate === "number" && qualifiedRate >= 0 && qualifiedRate <= 1);
  if (!rateIsValid) return null;
  if (!Array.isArray(topDrinks)) return null;
  const drinksAreValid = topDrinks.every((drink) => (
    drink && typeof drink.name === "string" && drink.name.length > 0 && Number.isInteger(drink.cups) && drink.cups > 0
  ));
  if (!drinksAreValid) return null;

  const weeklyTrendResult = normalizeWeeklyTrend(statistics.weeklyTrend);
  if (weeklyTrendResult === null) return null;

  return {
    ...normalized,
    qualifiedRate,
    topDrinks: topDrinks.map((drink) => ({ name: drink.name, cups: drink.cups })),
    ...weeklyTrendResult,
  };
}

// 0.6667 顯示為「67%」。尚無已結算團購時，比率為 null，顯示「尚無資料」。
export function formatQualifiedRate(rate) {
  return rate === null ? "尚無資料" : `${Math.round(rate * 100)}%`;
}
