"use strict";

// 驗證手動重新付款解除原授權後，訂單仍可重新付款。若解除授權把 payment_status 改成 authorization_voided，
// 顧客在 LINE Pay 取消或建立付款失敗後，就會因 payment_not_failed 永遠無法重試。
// 其他原因的解除授權仍須把訂單改成 authorization_voided。請用 with-temp-schema.js 執行。

const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { createRuntimeDatabaseAdapter } = require("../backend/database");
const {
  voidPostgresAuthorization,
} = require("../backend/database/repositories/paymentAuthorizationCancelRepository");
const {
  getPostgresRepaymentContext,
} = require("../backend/database/repositories/manualLinePayRepaymentRepository");

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");

  const suffix = randomUUID();
  const now = new Date().toISOString();
  const merchantId = `merchant-${suffix}`;
  const storeId = `store-${suffix}`;
  const userId = `user-${suffix}`;
  const activityId = `activity-${suffix}`;
  const hoursFromNow = (hours) => new Date(Date.now() + hours * 60 * 60 * 1000).toISOString();
  const database = createRuntimeDatabaseAdapter({ runtime: "postgres" });

  // 建立「自動請款已確定失敗」的訂單：原授權仍是 authorized，訂單是 failed。
  async function createFailedCaptureOrder(label, orderSeq) {
    const orderId = `order-${label}-${suffix}`;
    const authorizationId = `authorization-${label}-${suffix}`;
    const transactionId = `tx-${label}-${suffix}`;
    // 同一團同一位顧客只能有一筆有效訂單，所以每筆測試訂單各用一位顧客。
    const customerUserId = `customer-${label}-${suffix}`;
    await database.query(
      `INSERT INTO users (id, display_name, status, created_at, updated_at) VALUES ($1, '測試顧客', 'active', $2, $2)`,
      [customerUserId, now]
    );
    await database.query(
      `INSERT INTO orders
         (id, activity_id, customer_user_id, status, total_cups, original_amount, final_amount, payment_status, authorization_status, order_seq, submitted_at, updated_at)
       VALUES ($1, $2, $3, 'submitted', 1, 100, 90, 'failed', 'authorized', $4, $5, $5)`,
      [orderId, activityId, customerUserId, orderSeq, now]
    );
    await database.query(
      `INSERT INTO payment_authorizations
         (id, order_id, provider, status, original_amount, authorized_amount, provider_authorization_id, created_at, updated_at)
       VALUES ($1, $2, 'line_pay', 'authorized', 100, 100, $3, $4, $4)`,
      [authorizationId, orderId, transactionId, now]
    );
    await database.query(
      `INSERT INTO payment_captures
         (id, payment_authorization_id, order_id, status, final_amount, capture_amount, released_amount, attempt_number, retryable, created_at, updated_at)
       VALUES ($1, $2, $3, 'failed', 90, 90, 0, 1, false, $4, $4)`,
      [`capture-${label}-${suffix}`, authorizationId, orderId, now]
    );
    return { orderId, transactionId };
  }

  async function readOrder(orderId) {
    const result = await database.query(
      "SELECT payment_status, authorization_status FROM orders WHERE id = $1",
      [orderId]
    );
    return result.rows[0];
  }

  try {
    await database.query(
      `INSERT INTO merchants (id, name, status, created_at, updated_at) VALUES ($1, '測試商家', 'active', $2, $2)`,
      [merchantId, now]
    );
    await database.query(
      `INSERT INTO stores (id, merchant_id, name, address, latitude, longitude, created_at, updated_at)
       VALUES ($1, $2, '測試店', '測試地址', 24.0, 120.0, $3, $3)`,
      [storeId, merchantId, now]
    );
    await database.query(
      `INSERT INTO users (id, display_name, status, created_at, updated_at) VALUES ($1, '測試商家帳號', 'active', $2, $2)`,
      [userId, now]
    );
    await database.query(
      `INSERT INTO group_buy_activities
         (id, store_id, created_by_user_id, title, status, start_at, deadline_at, pickup_start_at, pickup_end_at, maximum_cups, activity_seq, created_at, updated_at)
       VALUES ($1, $2, $3, '測試團購', 'failed', $4, $5, $6, $7, 50, 1, $4, $4)`,
      [activityId, storeId, userId, now, hoursFromNow(1), hoursFromNow(2), hoursFromNow(5)]
    );

    const repay = await createFailedCaptureOrder("repay", 1);
    assert.equal((await getPostgresRepaymentContext(database, repay.orderId)).eligible, true);
    await voidPostgresAuthorization(database, {
      orderId: repay.orderId,
      providerTransactionId: repay.transactionId,
      reason: "manual_repayment_release_original_authorization",
    });
    assert.deepEqual(await readOrder(repay.orderId), {
      payment_status: "failed", authorization_status: "authorization_voided",
    });
    const retry = await getPostgresRepaymentContext(database, repay.orderId);
    assert.equal(retry.eligible, true, `expected to stay eligible for repayment, got "${retry.reason}"`);

    const other = await createFailedCaptureOrder("other", 2);
    await voidPostgresAuthorization(database, {
      orderId: other.orderId,
      providerTransactionId: other.transactionId,
      reason: "line_pay_void_authorization",
    });
    assert.deepEqual(await readOrder(other.orderId), {
      payment_status: "authorization_voided", authorization_status: "authorization_voided",
    });

    console.log("通過 manual-repayment-release-postgres-smoke.js");
  } finally {
    // 稽核與事件記錄隨暫時 schema 一起刪除。
    await database.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
