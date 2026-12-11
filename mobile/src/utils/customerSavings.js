// GET /api/customers/me/savings 回傳 { savings: { totalSavedAmount, savedOrderCount, savedCupCount } }。
// 畫面會將這些值呈現為金額和數量，因此只接受非負整數。其他值一律視為載入失敗（null），以免顯示 "$NaN" 或負的節省金額。
const SAVINGS_FIELDS = ["totalSavedAmount", "savedOrderCount", "savedCupCount"];

export function normalizeCustomerSavings(savings) {
  if (!savings || typeof savings !== "object") return null;
  const normalized = {};
  for (const field of SAVINGS_FIELDS) {
    const value = savings[field];
    if (!Number.isInteger(value) || value < 0) return null;
    normalized[field] = value;
  }
  return normalized;
}
