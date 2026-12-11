// 定義各狀態標籤使用的色調（見 tokens.js 的 `tones`）。鍵值為 "<owner>.<value>"，其中 owner 為狀態所屬的標籤對照表，
// 定義在 src/types/prototypeTypes.js。
export const statusToneByKey = {
  "groupBuyActivity.recruiting": "info",
  "groupBuyActivity.confirmed": "success",
  "groupBuyActivity.formed": "success",
  "groupBuyActivity.ordering": "info",
  "groupBuyActivity.ready_for_pickup": "success",
  "groupBuyActivity.completed": "neutral",
  "groupBuyActivity.failed": "danger",
  "groupBuyActivity.cancelled": "neutral",
  "groupBuyActivity.full": "warning",

  // "authorized"（已下單但尚未請款）的外觀必須與 "captured"（已付款）有所區別。
  "payment.pending": "warning",
  "payment.submitted": "info",
  "payment.confirmed": "success",
  "payment.not_required": "neutral",
  "payment.authorized": "info",
  "payment.captured": "success",
  "payment.authorization_voided": "neutral",
  "payment.released": "neutral",
  "payment.failed": "danger",
  "payment.refunded": "neutral",

  // 商家端會將 authorized 顯示為「已付款」，將 failed 顯示為「待付款」（見 prototypeTypes.js）。
  "merchantPayment.authorized": "success",
  "merchantPayment.failed": "neutral",

  "pickup.not_ready": "neutral",
  "pickup.preparing": "info",
  "pickup.ready": "success",
  "pickup.picked_up": "neutral",
  "pickup.cancelled": "neutral",
  "pickup.expired": "danger",

  "refundRequest.pending": "warning",
  "refundRequest.approved": "success",
  "refundRequest.rejected": "danger",

  "refundMark.active": "success",
  "refundMark.revoked": "neutral",

  "discount.not_yet_qualified": "estimate",
  "discount.qualified": "success",
  "discount.failed": "danger"
};

// 回傳 tokens.js 的色調名稱。沒有對應色調的狀態回傳 null，由呼叫端決定外觀（目前 StatusBadge 會用中性灰色呈現未知值）。
// merchantPaymentStatusLabels 展開 paymentStatusLabels，且只覆寫 authorized／failed，因此其他 merchantPayment 值共用付款色調。
export function getStatusTone(owner, value) {
  const direct = statusToneByKey[`${owner}.${value}`];
  if (direct) return direct;
  if (owner !== "merchantPayment") return null;
  return statusToneByKey[`payment.${value}`] ?? null;
}
