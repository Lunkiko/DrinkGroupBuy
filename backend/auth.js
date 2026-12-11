// 簽署和驗證應用程式的工作階段權杖，並從請求擷取 Bearer 權杖。

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

loadLocalEnv(path.resolve(__dirname, "..", ".env"));
loadLocalEnv(path.resolve(__dirname, ".env"));

const TOKEN_TTL_SECONDS = 60 * 60 * 12;

function createAuthToken(user) {
  const secret = getAuthSecret();
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    sub: user.id,
    roles: user.roles,
    iat: now,
    exp: now + TOKEN_TTL_SECONDS
  };
  const payloadText = base64UrlEncode(JSON.stringify(payload));
  const signature = sign(payloadText, secret);
  return `${payloadText}.${signature}`;
}

function verifyAuthToken(token) {
  if (!token || typeof token !== "string" || !token.includes(".")) {
    return null;
  }

  const [payloadText, signature] = token.split(".");
  const expectedSignature = sign(payloadText, getAuthSecret());
  if (!safeEqual(signature, expectedSignature)) {
    return null;
  }

  const payload = JSON.parse(base64UrlDecode(payloadText));
  const now = Math.floor(Date.now() / 1000);
  if (!payload.sub || !payload.exp || payload.exp <= now) {
    return null;
  }

  return payload;
}

function getBearerToken(request) {
  const header = request.headers.authorization || "";
  const [scheme, token] = header.split(" ");
  return scheme?.toLowerCase() === "bearer" ? token : null;
}

const AUTH_SESSION_SECRET_MIN_LENGTH = 32;
// 擋掉 .env.example／README.md 範例值本身（含任何改寫過的版本），避免有人複製範例檔卻忘記換成真正的隨機值——
// 這個字串已經公開在這份開源風格的 repo 裡，知道它的人就能偽造任何使用者的 session／admin token。
const AUTH_SESSION_SECRET_PLACEHOLDER_PATTERN = /replace[_-]with/i;

function getAuthSecret() {
  const secret = process.env.AUTH_SESSION_SECRET;
  if (!secret || secret.length < AUTH_SESSION_SECRET_MIN_LENGTH) {
    throw new Error(`AUTH_SESSION_SECRET must be set in backend/.env with at least ${AUTH_SESSION_SECRET_MIN_LENGTH} random characters`);
  }
  if (AUTH_SESSION_SECRET_PLACEHOLDER_PATTERN.test(secret)) {
    throw new Error("AUTH_SESSION_SECRET is still the example placeholder value; replace it with a real random secret in backend/.env");
  }
  return secret;
}

function sign(payloadText, secret) {
  return crypto
    .createHmac("sha256", secret)
    .update(payloadText)
    .digest("base64url");
}

function safeEqual(left, right) {
  const leftBuffer = Buffer.from(String(left));
  const rightBuffer = Buffer.from(String(right));
  return leftBuffer.length === rightBuffer.length && crypto.timingSafeEqual(leftBuffer, rightBuffer);
}

function base64UrlEncode(value) {
  return Buffer.from(value, "utf8").toString("base64url");
}

function base64UrlDecode(value) {
  return Buffer.from(value, "base64url").toString("utf8");
}

function loadLocalEnv(filePath) {
  if (!fs.existsSync(filePath)) return;

  const content = fs.readFileSync(filePath, "utf8");
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    const separatorIndex = trimmed.indexOf("=");
    if (separatorIndex === -1) continue;

    const key = trimmed.slice(0, separatorIndex).trim();
    const rawValue = trimmed.slice(separatorIndex + 1).trim();
    if (!key || process.env[key] != null) continue;

    process.env[key] = stripEnvQuotes(rawValue);
  }
}

function stripEnvQuotes(value) {
  if (
    (value.startsWith('"') && value.endsWith('"'))
    || (value.startsWith("'") && value.endsWith("'"))
  ) {
    return value.slice(1, -1);
  }
  return value;
}

module.exports = {
  createAuthToken,
  getBearerToken,
  safeEqual,
  verifyAuthToken
};
