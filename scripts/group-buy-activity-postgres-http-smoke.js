"use strict";

const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { spawn } = require("node:child_process");
const path = require("node:path");
const { createRuntimeDatabaseAdapter } = require("../backend/database");

const repoRoot = path.join(__dirname, "..");
const port = 39200 + (process.pid % 200);
const baseUrl = `http://127.0.0.1:${port}`;
const proofId = `pg-activity-proof-${randomUUID()}`;
const tierId = `pg-tier-proof-${randomUUID()}`;
let backend;
let backendOutput = "";

async function waitForBackend() {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) return;
    } catch {
      // 後端可能還在啟動。
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Backend did not become healthy.\n${backendOutput}`);
}

async function main() {
  if (!process.env.DATABASE_URL) {
    console.log("PostgreSQL activity HTTP smoke skipped: DATABASE_URL is not set.");
    return;
  }

  const database = createRuntimeDatabaseAdapter({ runtime: "postgres" });
  try {
    await database.query(
      `INSERT INTO group_buy_activities (
        id, store_id, created_by_user_id, title, status,
        start_at, deadline_at, pickup_start_at, pickup_end_at,
        maximum_cups, withdrawal_lock_minutes, activity_seq, created_at, updated_at
      ) VALUES (
        $1, 'store-001', 'user-merchant-001', $2, 'recruiting',
        NOW(), NOW() + INTERVAL '1 day', NOW() + INTERVAL '2 days', NOW() + INTERVAL '3 days',
        20, 30, 1, NOW(), NOW()
      )`,
      [proofId, "PostgreSQL Activity Runtime Proof"]
    );
    await database.query(
      `INSERT INTO promotion_tiers (
        id, activity_id, target_cups, discount_percent, sort_order
      ) VALUES ($1, $2, 10, 30, 0)`,
      [tierId, proofId]
    );

    // 2026-09-18 的舊測試曾混用 STORE_MENU_READ_RUNTIME=sqlite 和 GROUP_BUY_ACTIVITY_READ_RUNTIME=postgres，
    // 證明遷移期間仍可從 PostgreSQL 讀取團購活動。專案此後永久切換至 PostgreSQL（見 AGENTS.md），server.js 已拒絕用混合設定啟動。
    // 現在全部設為 postgres，以符合真實執行方式，只保留驗證 GET /api/group-buy-activities 確實透過 HTTP 回傳 PostgreSQL 資料的部分。
    backend = spawn(process.execPath, [path.join(repoRoot, "backend", "server.js")], {
      cwd: repoRoot,
      env: {
        ...process.env,
        PORT: String(port),
        AUTH_PROFILE_READ_RUNTIME: "postgres",
        STORE_MENU_READ_RUNTIME: "postgres",
        GROUP_BUY_ACTIVITY_READ_RUNTIME: "postgres",
        GROUP_BUY_ACTIVITY_WRITE_RUNTIME: "postgres",
        MERCHANT_MENU_RUNTIME: "postgres",
        CUSTOMER_ORDER_WRITE_RUNTIME: "postgres",
        CUSTOMER_ORDER_READ_RUNTIME: "postgres",
        PAYMENT_AUTHORIZATION_REQUEST_RUNTIME: "postgres",
        PAYMENT_AUTHORIZATION_CONFIRM_RUNTIME: "postgres",
        PAYMENT_AUTHORIZATION_CANCEL_RUNTIME: "postgres",
        CUSTOMER_ORDER_CANCEL_RUNTIME: "postgres",
        MERCHANT_ACTIVITY_CANCEL_RUNTIME: "postgres",
        AUTH_SESSION_SECRET: "activity-postgres-http-smoke-secret",
        PAYMENT_RECONCILIATION_ENABLED: "false",
        SETTLEMENT_SCHEDULER_ENABLED: "false",
        PICKUP_EXPIRATION_SCHEDULER_ENABLED: "false",
      },
      windowsHide: true,
    });
    backend.stdout.on("data", (chunk) => { backendOutput += chunk; });
    backend.stderr.on("data", (chunk) => { backendOutput += chunk; });

    await waitForBackend();
    const response = await fetch(`${baseUrl}/api/group-buy-activities`);
    assert.equal(response.ok, true);
    const payload = await response.json();
    const proof = payload.activities.find((activity) => activity.id === proofId);
    assert.ok(proof, "HTTP response did not include the PostgreSQL-only proof activity");
    assert.equal(proof.title, "PostgreSQL Activity Runtime Proof");
    assert.equal(proof.storeId, "store-001");
    assert.equal(proof.status, "recruiting");
    assert.equal(proof.targetCups, 10);
    assert.equal(proof.currentCups, 0);
    assert.equal(proof.tiers.length, 1);
    console.log("PostgreSQL activity HTTP source proof passed.");
  } finally {
    if (backend && backend.exitCode == null) {
      backend.kill();
    }
    await database.query("DELETE FROM group_buy_activities WHERE id = $1", [proofId]);
    const cleanup = await database.query(
      "SELECT COUNT(*)::integer AS count FROM group_buy_activities WHERE id = $1",
      [proofId]
    );
    assert.equal(cleanup.rows[0].count, 0);
    await database.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
