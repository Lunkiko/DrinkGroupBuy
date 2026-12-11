"use strict";

// 一次性驗證 backend/database/repositories/customerOrderReadRepository.js 的 listPostgresOrders() 活動狀態修正。已授權杯數達到第一階折扣門檻後，訂單內嵌的 activity.status 必須回報「confirmed」，與 listPostgresGroupBuyActivities 的計算一致，即使資料庫原始記錄仍是「recruiting」。此驗證不屬於常規測試套件，請用 with-temp-schema.js 手動執行。

const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { createRuntimeDatabaseAdapter } = require("../backend/database");
const {
  createCustomerOrderReadRepository,
} = require("../backend/database/repositories/customerOrderReadRepository");

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");

  const suffix = randomUUID();
  const now = new Date().toISOString();
  const merchantId = `merchant-${suffix}`;
  const storeId = `store-${suffix}`;
  const merchantUserId = `merchant-user-${suffix}`;
  const customerUserId = `customer-user-${suffix}`;
  const activityId = `activity-${suffix}`;
  const tierId = `tier-${suffix}`;
  const orderId = `order-${suffix}`;

  const database = createRuntimeDatabaseAdapter({ runtime: "postgres" });
  const readRepository = createCustomerOrderReadRepository({ database, runtime: "postgres" });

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
      [merchantUserId, now]
    );
    await database.query(
      `INSERT INTO users (id, display_name, status, created_at, updated_at) VALUES ($1, '測試顧客', 'active', $2, $2)`,
      [customerUserId, now]
    );

    const deadlineAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const pickupStartAt = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
    const pickupEndAt = new Date(Date.now() + 5 * 60 * 60 * 1000).toISOString();
    await database.query(
      `INSERT INTO group_buy_activities
         (id, store_id, created_by_user_id, title, status, start_at, deadline_at, pickup_start_at, pickup_end_at, maximum_cups, activity_seq, created_at, updated_at)
       VALUES ($1, $2, $3, '測試團購', 'recruiting', $4, $5, $6, $7, 50, 1, $4, $4)`,
      [activityId, storeId, merchantUserId, now, deadlineAt, pickupStartAt, pickupEndAt]
    );
    await database.query(
      `INSERT INTO promotion_tiers (id, activity_id, target_cups, discount_percent, sort_order)
       VALUES ($1, $2, 2, 10, 0)`,
      [tierId, activityId]
    );
    // 已授權杯數（2）達到該階的 target_cups（2），活動原始記錄仍是「recruiting」。這正是過去會讓訂單內嵌 activity 欄位收到未轉換狀態的情況。
    await database.query(
      `INSERT INTO orders
         (id, activity_id, customer_user_id, status, total_cups, original_amount, payment_status, authorization_status, order_seq, submitted_at, updated_at)
       VALUES ($1, $2, $3, 'submitted', 2, 100, 'authorized', 'authorized', 1, $4, $4)`,
      [orderId, activityId, customerUserId, now]
    );

    const result = await readRepository.listCustomerOrders(customerUserId, {});
    assert.equal(result.orders.length, 1, "expected exactly one order in the list");
    assert.equal(
      result.orders[0].activity.status,
      "confirmed",
      `expected embedded activity.status to be recomputed as "confirmed", got "${result.orders[0].activity.status}"`
    );

    console.log("通過 order-list-activity-status-smoke.js");
    console.log("listPostgresOrders() now reports activity.status=\"confirmed\" once authorized cups reach the first tier, matching listPostgresGroupBuyActivities().");
  } finally {
    await database.query("DELETE FROM orders WHERE id = $1", [orderId]);
    await database.query("DELETE FROM promotion_tiers WHERE id = $1", [tierId]);
    await database.query("DELETE FROM group_buy_activities WHERE id = $1", [activityId]);
    await database.query("DELETE FROM users WHERE id = ANY($1::text[])", [[merchantUserId, customerUserId]]);
    await database.query("DELETE FROM stores WHERE id = $1", [storeId]);
    await database.query("DELETE FROM merchants WHERE id = $1", [merchantId]);
    await database.close();
    await readRepository.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
