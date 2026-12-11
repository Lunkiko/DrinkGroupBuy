"use strict";

// 在請求處理函式開頭統一設定所有後端回應的瀏覽器安全標頭。後續 writeHead() 會合併既有標頭：
// 只要 sendJson/sendHtml/sendText 傳給 writeHead() 的物件不包含同名鍵，這裡用 setHeader() 設的值就會保留。
//
// 管理頁與 LINE Pay 結果頁依賴內嵌的 <style>、<script> 和 onsubmit 處理程式。
// 直接限制 script-src 或 style-src 會使這些頁面失效，因此 Content-Security-Policy 只施加必要限制。
// 將內嵌內容移到獨立檔案或改用 nonce，可另外處理。現有規則限制框架嵌入、<base>、外掛與跨站表單送出，這些功能原本就用不到。

function buildSecurityHeaders(env = process.env) {
  const headers = {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "same-origin",
    "Content-Security-Policy": "frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'self'",
  };
  // HSTS 只在 HTTPS 有意義，瀏覽器也只在 HTTPS 回應中採用。Azure App Service 提供 HTTPS，學校 VM 和本機則使用純 HTTP。
  // azurewebsites.net 是其他 App 共用的網域，因此不加 includeSubDomains/preload。
  if (env.WEBSITE_SITE_NAME) headers["Strict-Transport-Security"] = "max-age=15552000";
  return headers;
}

// 預設只放目前唯一已知的瀏覽器端呼叫來源：本機 Expo Web 預覽（見 docs/local-development-launcher.md 的「網頁預覽」）。
// 原生 App 不受瀏覽器 CORS 限制，/admin/* 由同一個後端直接回應頁面也是同源，兩者都不需要列在這裡。
// 日後若有正式對外的 Web 版本，透過 CORS_ALLOWED_ORIGINS（逗號分隔）加進白名單，不要改這個預設值。
const DEFAULT_CORS_ALLOWED_ORIGINS = ["http://127.0.0.1:8083", "http://localhost:8083"];

function getCorsAllowedOrigins(env = process.env) {
  if (!env.CORS_ALLOWED_ORIGINS) return DEFAULT_CORS_ALLOWED_ORIGINS;
  return env.CORS_ALLOWED_ORIGINS.split(",").map((origin) => origin.trim()).filter(Boolean);
}

// 回傳這次請求該回的 Access-Control-Allow-Origin 值，不在白名單時回傳 null（代表這個標頭完全不送）。
// 用白名單比對、逐次原樣反射來源，取代原本不分來源一律 "*"：crossorigin 的瀏覽器 JS 不在白名單上就讀不到回應內容。
function resolveCorsAllowedOrigin(requestOrigin, env = process.env) {
  if (!requestOrigin) return null;
  return getCorsAllowedOrigins(env).includes(requestOrigin) ? requestOrigin : null;
}

function applySecurityHeaders(response, request, env = process.env) {
  for (const [name, value] of Object.entries(buildSecurityHeaders(env))) response.setHeader(name, value);

  const allowedOrigin = resolveCorsAllowedOrigin(request?.headers?.origin, env);
  if (allowedOrigin) {
    response.setHeader("Access-Control-Allow-Origin", allowedOrigin);
    // 告知快取/代理這個回應依來源而異，避免白名單內某個來源的回應被誤快取並回給白名單外的來源。
    response.setHeader("Vary", "Origin");
  }
}

module.exports = { buildSecurityHeaders, applySecurityHeaders, resolveCorsAllowedOrigin };
