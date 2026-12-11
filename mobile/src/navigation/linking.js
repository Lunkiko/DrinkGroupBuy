// 辨識 LINE Pay 的回傳深層連結 drinkgroupbuy://payment/result?orderId=...。付款服務商送出的格式不一致，
// 因此同時接受 scheme://host/path 和 scheme:path。
// 必須有 orderId。其他網址或未帶 orderId 的付款結果連結會回傳 null，由呼叫端忽略。
// 原樣取自舊版 AppNavigator.js。只有呼叫端換成 RootNavigator.jsx，沿用原本的解析方式。
// 虛擬機版打包時會換成 drinkgroupbuy-vm（見 scripts/build-android-apk.js），避免和 Azure 版搶同一個連結。
const APP_SCHEME = process.env.EXPO_PUBLIC_APP_SCHEME || "drinkgroupbuy";

export function parseLinePayResultDeepLink(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string") return null;

  let parsedUrl;
  try {
    parsedUrl = new URL(rawUrl);
  } catch {
    return null;
  }

  const scheme = parsedUrl.protocol.replace(":", "");
  const host = parsedUrl.hostname;
  const path = parsedUrl.pathname.replace(/^\/+/, "");
  const isPaymentResult = scheme === APP_SCHEME
    && (
      (host === "payment" && path === "result")
      || path === "payment/result"
    );
  if (!isPaymentResult) return null;

  const orderId = parsedUrl.searchParams.get("orderId");
  if (!orderId) return null;

  return {
    orderId,
    status: parsedUrl.searchParams.get("status"),
    paymentFlow: parsedUrl.searchParams.get("paymentFlow"),
    transactionId: parsedUrl.searchParams.get("transactionId"),
    error: parsedUrl.searchParams.get("error"),
    source: parsedUrl.searchParams.get("source")
  };
}

// 辨識團購活動分享連結 drinkgroupbuy://activity/{activityId}。和 parseLinePayResultDeepLink 一樣，
// 同時接受 scheme://host/path 和 scheme:path。
// 必須有非空的 activityId。其他網址會回傳 null，由呼叫端忽略。
export function parseActivityDeepLink(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string") return null;

  let parsedUrl;
  try {
    parsedUrl = new URL(rawUrl);
  } catch {
    return null;
  }

  const scheme = parsedUrl.protocol.replace(":", "");
  if (scheme !== APP_SCHEME) return null;
  const host = parsedUrl.hostname;
  const path = parsedUrl.pathname.replace(/^\/+/, "");
  const activityId = host === "activity" ? path : (path.startsWith("activity/") ? path.slice("activity/".length) : null);
  if (!activityId) return null;

  return { activityId };
}
