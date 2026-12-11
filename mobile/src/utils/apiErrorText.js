// 後端遇到非預期的伺服器錯誤時會回傳 {"error":"internal_error"}，apiClient 會把錯誤碼放進 error.message，多個畫面會直接顯示這個訊息。
// 這裡把已知錯誤碼轉成句子，其餘錯誤碼原樣回傳（未知錯誤碼仍由呼叫端使用預設文案）。
// error.payload.error 保留原始錯誤碼，供需要依錯誤碼分流的程式使用。
const ERROR_TEXT_BY_CODE = {
  internal_error: "伺服器發生錯誤，請稍後再試。",
  too_many_attempts: "嘗試次數過多，請稍後再試。",
  request_body_too_large: "送出的資料太大，請縮減內容後再試。",
  line_pay_request_failed: "LINE Pay 暫時無法建立付款，請稍後再試。",
  invalid_display_alias: "暱稱格式不正確，請輸入 1 到 20 個字。",
  invalid_avatar_key: "選擇的頭像無法使用，請重新選擇。",
};

export function describeApiError(code) {
  return ERROR_TEXT_BY_CODE[code] ?? code;
}
