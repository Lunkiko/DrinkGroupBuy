"use strict";

// 用真實後端與實際 HTTP 請求驗證兩個限制：請求內容大小上限，以及取餐碼連續猜錯的限流。
// 請用 with-temp-schema.js 執行。

const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { spawn } = require("node:child_process");
const path = require("node:path");
const { createRuntimeDatabaseAdapter } = require("../backend/database");

const repoRoot = path.join(__dirname, "..");
const port = 39960 + (process.pid % 30);
const baseUrl = `http://127.0.0.1:${port}`;
const userId = `limits-merchant-${randomUUID()}`;
const burstUserId = `limits-burst-${randomUUID()}`;
let backend;
let backendOutput = "";

async function waitForBackend() {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      if ((await fetch(`${baseUrl}/health`)).ok) return;
    } catch {
      // 後端可能還在啟動。
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Backend did not become healthy.\n${backendOutput}`);
}

async function post(requestPath, body, token, contentType = "application/json") {
  const response = await fetch(`${baseUrl}${requestPath}`, {
    method: "POST",
    redirect: "manual",
    headers: { "Content-Type": contentType, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body,
  });
  const text = await response.text();
  let payload = null;
  try {
    payload = JSON.parse(text);
  } catch {
    // 管理後台回 HTML 或重新導向。
  }
  return { status: response.status, payload };
}

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");

  const database = createRuntimeDatabaseAdapter({ runtime: "postgres" });
  try {
    for (const id of [userId, burstUserId]) {
      await database.query(
        `INSERT INTO users (id, login_name, display_name, status, created_at, updated_at)
         VALUES ($1, $1, '限流測試商家', 'active', now(), now())`,
        [id]
      );
      await database.query(
        `INSERT INTO user_roles (id, user_id, role, status, granted_at)
         VALUES ($1, $2, 'merchant', 'active', now())`,
        [`role-${id}`, id]
      );
    }

    backend = spawn(process.execPath, [path.join(repoRoot, "backend", "server.js")], {
      cwd: repoRoot,
      env: {
        ...process.env,
        PORT: String(port),
        AUTH_DEV_MODE: "true",
        AUTH_PROFILE_READ_RUNTIME: "postgres",
        PAYMENT_RELIABILITY_JOB_RUNTIME: "postgres",
        MANUAL_LINE_PAY_REPAYMENT_RUNTIME: "postgres",
        STORE_MENU_READ_RUNTIME: "postgres",
        GROUP_BUY_ACTIVITY_READ_RUNTIME: "postgres",
        GROUP_BUY_ACTIVITY_WRITE_RUNTIME: "postgres",
        MERCHANT_MENU_RUNTIME: "postgres",
        CUSTOMER_ORDER_READ_RUNTIME: "postgres",
        CUSTOMER_ORDER_CANCEL_RUNTIME: "postgres",
        MERCHANT_ACTIVITY_CANCEL_RUNTIME: "postgres",
        CUSTOMER_ORDER_WRITE_RUNTIME: "postgres",
        PAYMENT_AUTHORIZATION_REQUEST_RUNTIME: "postgres",
        PAYMENT_AUTHORIZATION_CONFIRM_RUNTIME: "postgres",
        PAYMENT_AUTHORIZATION_CANCEL_RUNTIME: "postgres",
        PICKUP_CREDENTIAL_RUNTIME: "postgres",
        AUTH_SESSION_SECRET: "request-limits-http-smoke-throwaway-secret",
        PAYMENT_RECONCILIATION_ENABLED: "false",
        SETTLEMENT_SCHEDULER_ENABLED: "false",
        PICKUP_EXPIRATION_SCHEDULER_ENABLED: "false",
      },
      windowsHide: true,
    });
    backend.stdout.on("data", (chunk) => { backendOutput += chunk; });
    backend.stderr.on("data", (chunk) => { backendOutput += chunk; });
    await waitForBackend();

    // 未登入的請求送超大內容，JSON 與管理後台表單都要回 413。
    const hugeJson = JSON.stringify({ idToken: "x".repeat(1024 * 1024 + 1) });
    const oversizedJson = await post("/api/auth/firebase-session", hugeJson);
    assert.equal(oversizedJson.status, 413, backendOutput);
    assert.deepEqual(oversizedJson.payload, { error: "request_body_too_large" });
    const oversizedForm = await post(
      "/admin/login", `password=${"x".repeat(2 * 1024 * 1024 + 1)}`, null, "application/x-www-form-urlencoded"
    );
    assert.equal(oversizedForm.status, 413, backendOutput);
    assert.equal((await fetch(`${baseUrl}/health`)).status, 200);

    const session = await post("/api/auth/dev-session", JSON.stringify({ userId }));
    assert.equal(session.status, 200, JSON.stringify(session.payload));
    const token = session.payload.token;

    // 查詢與核銷共用同一個失敗次數：猜錯 10 次後兩個入口都鎖住。
    const lookup = "/api/merchant/pickup-credentials/lookup";
    const redeem = "/api/merchant/pickup-credentials/redeem";
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const result = await post(attempt % 2 ? redeem : lookup, JSON.stringify({ pickupCode: `00000${attempt}` }), token);
      assert.notEqual(result.status, 429, `attempt ${attempt + 1}: ${JSON.stringify(result.payload)}`);
      assert.equal(result.payload.error, "credential_not_found", `attempt ${attempt + 1}: ${backendOutput}`);
    }
    for (const requestPath of [lookup, redeem]) {
      const locked = await post(requestPath, JSON.stringify({ pickupCode: "000010" }), token);
      assert.equal(locked.status, 429, `${requestPath}: ${JSON.stringify(locked.payload)}`);
      assert.equal(locked.payload.error, "too_many_attempts");
    }

    // 一次併發送出大量猜測：真正查到資料庫的次數不得超過鎖定上限加上同時處理數。
    const burstSession = await post("/api/auth/dev-session", JSON.stringify({ userId: burstUserId }));
    const burst = await Promise.all(Array.from({ length: 50 }, (_, index) => (
      post(lookup, JSON.stringify({ pickupCode: String(100000 + index) }), burstSession.payload.token)
    )));
    const processed = burst.filter((result) => result.status !== 429).length;
    assert.ok(processed >= 1 && processed <= 12, `processed ${processed} of 50 concurrent guesses`);

    // 商家申請：同一來源每小時最多 10 次，無效內容也計次。
    for (let attempt = 0; attempt < 10; attempt += 1) {
      assert.notEqual((await post("/api/merchant-applications", "{}")).status, 429, `application ${attempt + 1}`);
    }
    assert.equal((await post("/api/merchant-applications", "{}")).status, 429);

    console.log("通過 request-limits-http-smoke.js");
  } finally {
    backend?.kill();
    await database.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
