"use strict";

// 後端僅供操作人員使用的介面包括伺服器端渲染的管理主控台、本機開發主控台和管理用 JSON API。啟用 ADMIN_WEB_LOOPBACK_ONLY=true 時，
// 這些介面只回應從主機本身送來的請求，例如透過遠端桌面在 VM 裡開瀏覽器。其他來源會收到「找不到」。
//
// 學校 VM 有公開 IP，沒有網域名稱時會以純 HTTP 提供服務，管理員密碼會以未加密的方式傳送，登入頁也會對整個網際網路開放。顧客 App 和 LINE Pay 重新導向路由不受此限制，必須保持可連線。
//
// 同一台主機上的反向代理或通道工具會讓每筆請求的來源都是 127.0.0.1。帶有轉送標頭的請求一律不視為本機請求。
// 這只擋得住會加上轉送標頭的代理；不加標頭的代理（例如沒設定 proxy_set_header 的 nginx）仍會讓防護失效，這種設定不可和此旗標一起使用。

const LOOPBACK_ADDRESSES = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
const FORWARDING_HEADERS = ["x-forwarded-for", "x-forwarded-host", "x-real-ip", "forwarded"];

// 標頭只用來「取消」本機身分，不會讓遠端請求變成本機，所以偽造標頭沒有好處。
function isDirectLoopbackRequest({ headers = {}, socket } = {}) {
  return LOOPBACK_ADDRESSES.has(socket?.remoteAddress)
    && !FORWARDING_HEADERS.some((name) => headers[name] !== undefined);
}

function isAdminSurfacePath(pathname) {
  return pathname === "/admin"
    || pathname.startsWith("/admin/")
    || pathname === "/dev-console"
    || pathname.startsWith("/dev-console/")
    || pathname.startsWith("/api/admin/");
}

function shouldBlockAdminSurface({ pathname, loopbackOnly, isLoopback }) {
  return Boolean(loopbackOnly) && isAdminSurfacePath(pathname) && !isLoopback;
}

module.exports = { isAdminSurfacePath, isDirectLoopbackRequest, shouldBlockAdminSurface };
