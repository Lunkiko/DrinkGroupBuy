"use strict";

// 用真實 PostgreSQL 驗證市場模擬器：商家自動開團、模擬顧客隨機加入（mock_line_pay 授權），
// 並且強制結算後這些假訂單走模擬請款（不呼叫 LINE Pay）。請用 with-temp-schema.js 執行，不會碰真實資料。
//
//   node scripts/with-temp-schema.js scripts/market-simulation-postgres-smoke.js

const assert = require("node:assert/strict");
const { createRuntimeDatabaseAdapter } = require("../backend/database");
const { createMarketSimulator, simulatedCupLimit } = require("../backend/simulation/marketSimulator");
const { createGroupBuyActivityWriteRepository } = require("../backend/database/repositories/groupBuyActivityWriteRepository");
const { createCustomerOrderWriteRepository } = require("../backend/database/repositories/customerOrderWriteRepository");
const { createPaymentAuthorizationRequestRepository } = require("../backend/database/repositories/paymentAuthorizationRequestRepository");
const { createPaymentAuthorizationConfirmRepository } = require("../backend/database/repositories/paymentAuthorizationConfirmRepository");
const { createPaymentAuthorizationCancelRepository } = require("../backend/database/repositories/paymentAuthorizationCancelRepository");
const { createGroupBuySettlementRepository } = require("../backend/database/repositories/groupBuySettlementRepository");
const { createPaymentCaptureRepository } = require("../backend/database/repositories/paymentCaptureRepository");
const { settleGroupBuyActivity } = require("../backend/payments/settlementService");

const db = createRuntimeDatabaseAdapter({ runtime: "postgres" });

async function main() {
  const runtime = { runtime: "postgres", database: db };
  const simulator = createMarketSimulator({
    database: db,
    activityRepository: createGroupBuyActivityWriteRepository(runtime),
    orderRepository: createCustomerOrderWriteRepository(runtime),
    authorizationRequestRepository: createPaymentAuthorizationRequestRepository(runtime),
    authorizationConfirmRepository: createPaymentAuthorizationConfirmRepository(runtime),
    env: {},
    // 固定亂數，讓每位模擬顧客都接受原價。否則沒成團時，不接受原價的人授權會被取消，下面的請款檢查時好時壞。
    random: () => 0.5,
    config: {
      enabled: true, intervalMs: 60_000, maxOpenActivities: 1, customerPoolSize: 6,
      openProbability: 1, joinProbability: 1, joinScope: "simulated",
      minDeadlineMinutes: 45, maxDeadlineMinutes: 60
    },
    logger: { error: (...args) => console.error(...args) }
  });

  // 第一輪：開團，加入者在還沒有團時不會有人。
  const first = await simulator.tick();
  assert.equal(first.error, undefined, `tick 出錯：${first.error}`);
  assert.equal(first.opened.opened, true, `沒開成團：${JSON.stringify(first.opened)}`);
  const activityId = first.opened.activityId;

  // 之後幾輪：已達開團上限，不會再開；每輪每個團加入一位顧客。
  // 模擬顧客停在各團的停止杯數，因此多跑幾輪，只要求有人加入且不超過上限。
  for (let round = 0; round < 20; round += 1) {
    const summary = await simulator.tick();
    assert.equal(summary.opened.reason, "open_activity_cap_reached");
  }
  const orders = (await db.query(`
    SELECT order_record.id, order_record.customer_user_id, order_record.payment_status, order_record.total_cups,
           payment_auth.provider, payment_auth.status AS authorization_status
    FROM orders order_record
    JOIN payment_authorizations payment_auth ON payment_auth.order_id = order_record.id
    WHERE order_record.activity_id = $1
  `, [activityId])).rows;
  assert.ok(orders.length >= 1, `應有模擬顧客加入，實際 ${orders.length}`);
  const tiers = (await db.query(
    "SELECT MIN(target_cups)::integer AS first_cups, MAX(target_cups)::integer AS max_cups FROM promotion_tiers WHERE activity_id = $1",
    [activityId]
  )).rows[0];
  const joinedCups = orders.reduce((sum, order) => sum + order.total_cups, 0);
  assert.ok(joinedCups <= simulatedCupLimit(activityId, tiers.first_cups, tiers.max_cups), `超過停止杯數：${joinedCups}`);
  assert.equal(new Set(orders.map((order) => order.customer_user_id)).size, orders.length, "同一顧客不可重複下單");
  for (const order of orders) {
    assert.match(order.customer_user_id, /^sim-customer-/);
    assert.equal(order.provider, "mock_line_pay");
    assert.equal(order.authorization_status, "authorized");
    assert.equal(order.payment_status, "authorized");
  }

  // 強制結算：假訂單要走模擬請款完成，不呼叫 LINE Pay。
  const result = await settleGroupBuyActivity({
    activityId,
    force: true,
    now: new Date().toISOString(),
    settlementRepository: createGroupBuySettlementRepository(runtime),
    paymentCaptureRepository: createPaymentCaptureRepository(runtime),
    authorizationCancelRepository: createPaymentAuthorizationCancelRepository(runtime)
  });
  assert.ok(result.plan, `結算沒有產生計畫：${JSON.stringify(result)}`);
  const after = (await db.query(`
    SELECT order_record.payment_status, capture.status AS capture_status
    FROM orders order_record
    LEFT JOIN payment_captures capture ON capture.order_id = order_record.id
    WHERE order_record.activity_id = $1 AND order_record.status != 'cancelled'
  `, [activityId])).rows;
  assert.ok(after.every((row) => row.payment_status === "captured" && row.capture_status === "captured"),
    `假訂單應全部模擬請款成功：${JSON.stringify(after)}`);

  // 模擬顧客與活動可被辨識，方便日後清理。
  const simulatedCustomers = (await db.query("SELECT COUNT(*)::integer AS count FROM users WHERE id LIKE 'sim-customer-%'")).rows[0].count;
  assert.equal(simulatedCustomers, 6);
  // 定時開團：同一時段跑兩輪只開一團，模擬顧客最多補到上限前 1 杯。
  const focusStoreId = (await db.query("SELECT store_id FROM group_buy_activities WHERE id = $1", [activityId])).rows[0].store_id;
  const deadlineMs = Math.ceil((Date.now() + 45 * 60_000) / 300_000) * 300_000;
  const focusSimulator = createMarketSimulator({
    database: db,
    activityRepository: createGroupBuyActivityWriteRepository(runtime),
    orderRepository: createCustomerOrderWriteRepository(runtime),
    authorizationRequestRepository: createPaymentAuthorizationRequestRepository(runtime),
    authorizationConfirmRepository: createPaymentAuthorizationConfirmRepository(runtime),
    config: {
      ...simulator.config, customerPoolSize: 30, openProbability: 0, joinProbability: 0,
      focus: { storeId: focusStoreId, firstMs: deadlineMs, lastMs: deadlineMs }
    },
    logger: { error: (...args) => console.error(...args) }
  });
  const focusFirst = await focusSimulator.tick();
  assert.equal(focusFirst.focus[0]?.opened, true, `定時團沒開成：${JSON.stringify(focusFirst)}`);
  const focusActivityId = focusFirst.focus[0].activityId;
  for (let round = 0; round < 40; round += 1) {
    assert.deepEqual((await focusSimulator.tick()).focus, []);
  }
  const focusCups = (await db.query(
    "SELECT COALESCE(SUM(total_cups), 0)::integer AS cups FROM orders WHERE activity_id = $1 AND payment_status = 'authorized'",
    [focusActivityId]
  )).rows[0].cups;
  assert.ok(focusCups >= 10 && focusCups <= 15, `定時團杯數應接近滿且不滿：${focusCups}`);
  console.log(`定時開團通過：${focusCups}/16 杯。`);

  console.log(`市場模擬冒煙測試通過：${orders.length} 筆模擬訂單加入並模擬請款成功。`);
}

main()
  .then(() => db.close())
  .catch(async (error) => {
    console.error(error);
    await db.close().catch(() => {});
    process.exit(1);
  });
