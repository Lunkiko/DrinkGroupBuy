// 供 orderWriteErrors.js 和 groupBuyActivityErrors.js 共用。兩者都以平面對照表將後端錯誤碼轉為固定的繁體中文訊息，遇到未知代碼時使用預設訊息。
// 需要插入變動值（如金額或日期）的情況留在各自檔案，放在這個呼叫前後的防衛條件中。這裡只共用代碼到字串的直接對照。
export function lookupErrorMessage(code, table, fallback) {
  return table[code] ?? fallback;
}
