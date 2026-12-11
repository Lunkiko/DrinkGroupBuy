"use strict";

// 使用真實後端、實際 HTTP 請求與用完即丟的資料庫 schema（透過 scripts/with-temp-schema.js 執行，與 npm run test:db 相同）。
//  驗證攸關管理員登入與開發者後門能否被濫用的設定。
//  1. 即使每次嘗試都偽造不同的 X-Forwarded-For 第一個值，管理員登入鎖定機制也必須繼續累計。Azure 會把自己的值加在最後，第一個值可由呼叫端任意填寫。
//  2. 在 Azure 及設定 ADMIN_WEB_LOOPBACK_ONLY=true 的主機上，必須忽略 AUTH_DEV_MODE=true 並發出警告。
//  3. 所有回應類型（JSON、HTML、重新導向、404、OPTIONS）都要包含瀏覽器安全標頭，HSTS 僅在 Azure 上啟用。
//  單元測試涵蓋輔助函式，這裡驗證從請求進入到實際行為的串接。只會送出下方的拋棄式測試密碼。

const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const net = require("node:net");
const path = require("node:path");

const repoRoot = path.join(__dirname, "..");

// 讓作業系統挑一個空的埠號。用亂數挑會撞到已被占用的埠（EADDRINUSE），這個測試就時好時壞。
function findFreePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

async function withBackend(extraEnv, work) {
  const port = await findFreePort();
  const env = {
    ...process.env,
    PORT: String(port),
    NODE_ENV: "",
    AUTH_DEV_MODE: "",
    ADMIN_WEB_LOOPBACK_ONLY: "",
    WEBSITE_SITE_NAME: "",
    ADMIN_WEB_PASSWORDS: "throwaway-correct-password-for-test",
    SETTLEMENT_SCHEDULER_ENABLED: "false",
    PICKUP_EXPIRATION_SCHEDULER_ENABLED: "false",
    ...extraEnv,
  };
  const child = spawn(process.execPath, ["backend/server.js"], { cwd: repoRoot, env, stdio: ["ignore", "pipe", "pipe"] });
  const exited = new Promise((resolve) => child.once("exit", resolve));
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  try {
    let healthy = false;
    for (let attempt = 0; attempt < 60 && !healthy; attempt += 1) {
      try {
        healthy = (await fetch(`http://127.0.0.1:${port}/health`)).ok;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    }
    assert.ok(healthy, `backend did not become healthy\n${output}`);
    return await work({ base: `http://127.0.0.1:${port}`, getOutput: () => output });
  } finally {
    child.kill();
    await exited;
  }
}

async function wrongPasswordAttempt(base, forwardedFor) {
  const response = await fetch(`${base}/admin/login`, {
    method: "POST",
    redirect: "manual",
    headers: { "Content-Type": "application/x-www-form-urlencoded", "X-Forwarded-For": forwardedFor },
    body: "password=wrong-password",
  });
  return response.status;
}

async function verifyLockout() {
  // 模擬 Azure。每次嘗試都偽造不同的第一個值，Azure 附加在最後的值維持相同。
  await withBackend({ WEBSITE_SITE_NAME: "app" }, async ({ base }) => {
    const statuses = [];
    for (let index = 1; index <= 7; index += 1) {
      statuses.push(await wrongPasswordAttempt(base, `10.0.0.${index}, 203.0.113.9:${5000 + index}`));
    }
    assert.deepEqual(statuses, [302, 302, 302, 302, 302, 429, 429], `Azure-style lockout: ${statuses}`);
    // 另一個真實用戶端不會因他人的登入失敗而被鎖定。
    assert.equal(await wrongPasswordAttempt(base, "10.9.9.9, 198.51.100.7:1"), 302);
  });

  // 在學校虛擬機或開發機器上，忽略標頭並以連線本身的位址計數。
  await withBackend({}, async ({ base }) => {
    const statuses = [];
    for (let index = 1; index <= 7; index += 1) statuses.push(await wrongPasswordAttempt(base, `10.0.0.${index}`));
    assert.deepEqual(statuses, [302, 302, 302, 302, 302, 429, 429], `non-Azure lockout: ${statuses}`);
  });
}

async function verifyDevModeSwitch() {
  const cases = [
    { env: { AUTH_DEV_MODE: "true", ADMIN_WEB_LOOPBACK_ONLY: "true" }, status: 404, warning: /ignored: ADMIN_WEB_LOOPBACK_ONLY/ },
    { env: { AUTH_DEV_MODE: "true", WEBSITE_SITE_NAME: "app" }, status: 404, warning: /ignored: this is Azure App Service/ },
    { env: { AUTH_DEV_MODE: "true" }, status: 200, warning: null },
    { env: {}, status: 404, warning: null },
  ];
  for (const { env, status, warning } of cases) {
    await withBackend(env, async ({ base, getOutput }) => {
      const response = await fetch(`${base}/api/auth/dev-users`);
      assert.equal(response.status, status, `dev-users with ${JSON.stringify(env)}`);
      if (warning) assert.match(getOutput(), warning);
      else assert.doesNotMatch(getOutput(), /\[dev-auth\]/);
    });
  }
}

async function verifySecurityHeaders() {
  const alwaysExpected = {
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "referrer-policy": "same-origin",
  };
  const requests = [
    { label: "JSON", path: "/health", init: {}, status: 200 },
    { label: "HTML page", path: "/admin/login", init: {}, status: 200 },
    { label: "302 redirect", path: "/admin", init: { redirect: "manual" }, status: 302 },
    { label: "404", path: "/api/does-not-exist", init: {}, status: 404 },
    { label: "OPTIONS 204", path: "/health", init: { method: "OPTIONS" }, status: 204 },
  ];

  for (const { env, hsts } of [{ env: { WEBSITE_SITE_NAME: "app" }, hsts: true }, { env: {}, hsts: false }]) {
    await withBackend(env, async ({ base }) => {
      for (const { label, path: requestPath, init, status } of requests) {
        const response = await fetch(`${base}${requestPath}`, init);
        const where = `${label} (${hsts ? "Azure-style" : "plain HTTP host"})`;
        assert.equal(response.status, status, where);
        for (const [name, value] of Object.entries(alwaysExpected)) assert.equal(response.headers.get(name), value, `${where}: ${name}`);
        assert.match(response.headers.get("content-security-policy") || "", /frame-ancestors 'none'/, `${where}: CSP`);
        assert.equal(Boolean(response.headers.get("strict-transport-security")), hsts, `${where}: HSTS`);
      }
      // CORS 白名單（backend/securityHeaders.js）：沒有 Origin 標頭（原生 App、這裡的裸 fetch）不送出 CORS 標頭；
      // 白名單內的來源會被反射並加上 Vary: Origin；不在白名單內的來源完全不給標頭，而不是回錯誤。
      const where = hsts ? "Azure-style" : "plain HTTP host";
      const noOrigin = await fetch(`${base}/health`);
      assert.equal(noOrigin.headers.get("access-control-allow-origin"), null, `${where}: no Origin header sent`);
      assert.match(noOrigin.headers.get("content-type") || "", /application\/json/);

      const allowedOrigin = await fetch(`${base}/health`, { headers: { Origin: "http://127.0.0.1:8083" } });
      assert.equal(allowedOrigin.headers.get("access-control-allow-origin"), "http://127.0.0.1:8083", `${where}: allowed origin reflected`);
      assert.equal(allowedOrigin.headers.get("vary"), "Origin", `${where}: Vary: Origin set for the allowed origin`);

      const disallowedOrigin = await fetch(`${base}/health`, { headers: { Origin: "https://not-on-the-list.example.com" } });
      assert.equal(disallowedOrigin.headers.get("access-control-allow-origin"), null, `${where}: disallowed origin gets no CORS header`);
    });
  }
}

async function main() {
  await verifyLockout();
  await verifyDevModeSwitch();
  await verifySecurityHeaders();
  console.log("Auth hardening HTTP proof passed: forged X-Forwarded-For cannot dodge the admin lockout, the dev login stays off on Azure and the school VM, and every kind of response carries the security headers.");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
