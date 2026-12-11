// 將 "482917" 轉為 "482 917"，把取餐碼分成兩組方便閱讀。格式並非正好六位數字時，原樣顯示。
export function formatPickupCode(pickupCode) {
  const code = String(pickupCode ?? "");
  return /^\d{6}$/.test(code) ? `${code.slice(0, 3)} ${code.slice(3)}` : code;
}
