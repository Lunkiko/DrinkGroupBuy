"use strict";

// 管理員登入累計失敗次數時，用來判定「請求來源」的位址。
//
// 在 Azure App Service 上，請求經過 Azure 前端後才會到 Node。Azure 會把它看到的位址加在 X-Forwarded-For 的最後。
// 最後一筆之前的值都可由用戶端任意填寫，因此絕不能採用第一筆，否則請求方每次換一個假值就能避開鎖定。應採用由自身基礎設施加上的最後一筆。
//
// 在其他環境（本機開發、學校 VM）中，Node 前方沒有代理，所以忽略完全由用戶端提供的標頭，直接使用連線本身的位址。

// IPv6 用戶通常掌握整段 /64。若依完整位址計數，請求方就可以任意更換主機部分來規避限制，因此只計前四組 16 位元。這也讓沒加方括號的 "address:port" 不影響計數，
// 即使無法分辨連接埠和最後一組，連接埠也只會出現在最後一組。
function ipv6Network(address) {
  const [head, tail = ""] = address.split("::");
  const headGroups = head ? head.split(":") : [];
  const tailGroups = address.includes("::") && tail ? tail.split(":") : [];
  const zeroGroups = address.includes("::") ? Math.max(0, 8 - headGroups.length - tailGroups.length) : 0;
  const groups = [...headGroups, ...Array(zeroGroups).fill("0"), ...tailGroups];
  return groups.slice(0, 4).map((group) => group.toLowerCase().replace(/^0+(?=.)/, "")).join(":");
}

function normalizeAddress(address) {
  const bracketed = address.match(/^\[([^\]]+)\](?::\d+)?$/);
  if (bracketed) return ipv6Network(bracketed[1]);
  const ipv4WithPort = address.match(/^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/);
  if (ipv4WithPort) return ipv4WithPort[1];
  const looksLikeIpv6 = (address.match(/:/g) || []).length >= 2 && !address.includes(".");
  return looksLikeIpv6 ? ipv6Network(address) : address;
}

function resolveClientAddress({ headers = {}, socketAddress, env = process.env } = {}) {
  const fallback = socketAddress || "unknown";
  if (!env.WEBSITE_SITE_NAME) return fallback;

  const forwardedFor = headers["x-forwarded-for"];
  if (typeof forwardedFor !== "string") return fallback;

  const entries = forwardedFor.split(",").map((entry) => entry.trim()).filter(Boolean);
  const appendedByAzure = entries[entries.length - 1];
  return appendedByAzure ? normalizeAddress(appendedByAzure) : fallback;
}

module.exports = { resolveClientAddress };
