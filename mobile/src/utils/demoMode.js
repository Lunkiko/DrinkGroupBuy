// 完全離線展示模式會跳過所有真實後端呼叫（菜單、團購同步、登入、送出訂單、付款），改用 mobile/src/mock/demoContent.js 的模擬資料。
// 即使裝置或網路完全連不到後端，也可以操作 App。預設關閉。EXPO_PUBLIC_AUTH_MODE=dev 則仍需實際的後端（AUTH_DEV_MODE=true），
// 才能列出開發帳號及登入。
export function isDemoMode() {
  return process.env.EXPO_PUBLIC_DEMO_MODE === "true";
}
