"use strict";

// 用真實 PostgreSQL 驗證 2026-11-29 金額審查修正的三個問題。請用 with-temp-schema.js 執行，不會呼叫真實 LINE Pay。
// 1. 已取消或已請款的訂單、已結算的團購，不能再建立或確認付款；確認時狀態已變的付款會被拒絕並解除圈存。
// 2. 結算重試時，前一輪請款徹底失敗的訂單仍算進杯數，折扣不會被重算掉。
// 3. 處理中的退款會算進已退金額，不能再退一次。
// 4. 請款失敗、已無法重新付款的訂單，排程會釋放 LINE Pay 上剩下的圈存，訂單仍顯示扣款失敗。

process.env.LINE_PAY_CAPTURE_SEPARATED = "true";
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { createRuntimeDatabaseAdapter } = require("../backend/database");
const { requestLinePayAuthorization, confirmLinePayAuthorization } = require("../backend/payments/linePayService");
const { settleGroupBuyActivity } = require("../backend/payments/settlementService");
const { createPaymentAuthorizationRequestRepository } = require("../backend/database/repositories/paymentAuthorizationRequestRepository");
const { createPaymentAuthorizationConfirmRepository } = require("../backend/database/repositories/paymentAuthorizationConfirmRepository");
const { createPaymentAuthorizationCancelRepository } = require("../backend/database/repositories/paymentAuthorizationCancelRepository");
const { createGroupBuySettlementRepository } = require("../backend/database/repositories/groupBuySettlementRepository");
const { createPaymentCaptureRepository } = require("../backend/database/repositories/paymentCaptureRepository");
const { createPaymentRefundRepository } = require("../backend/database/repositories/paymentRefundRepository");
const { getPostgresRepaymentContext } = require("../backend/database/repositories/manualLinePayRepaymentRepository");
const { createPickupCredentialRepository } = require("../backend/database/repositories/pickupCredentialRepository");
const { releaseLeftoverPaymentHolds } = require("../backend/pickup/expirationService");

const db = createRuntimeDatabaseAdapter({ runtime: "postgres" });
const repos = {
  authorizationRequestRepository: createPaymentAuthorizationRequestRepository({ runtime: "postgres", database: db }),
  authorizationConfirmRepository: createPaymentAuthorizationConfirmRepository({ runtime: "postgres", database: db }),
  authorizationCancelRepository: createPaymentAuthorizationCancelRepository({ runtime: "postgres", database: db }),
};
const hoursFromNow = (hours) => new Date(Date.now() + hours * 3600_000).toISOString();
const isoNow = () => new Date().toISOString();
const ruleConsent = { accepted: true, ruleType: "pickup_overdue", ruleVersion: "v1.0" };
let orderSeq = 0;

async function createActivity(tag, status) {
  const suffix = `${tag}-${randomUUID()}`;
  const now = isoNow();
  await db.query("INSERT INTO merchants (id, name, status, created_at, updated_at) VALUES ($1, '測試商家', 'active', $2, $2)", [`merchant-${suffix}`, now]);
  await db.query(`INSERT INTO stores (id, merchant_id, name, address, latitude, longitude, created_at, updated_at)
    VALUES ($1, $2, '測試店', '測試地址', 24, 120, $3, $3)`, [`store-${suffix}`, `merchant-${suffix}`, now]);
  await db.query("INSERT INTO users (id, display_name, status, created_at, updated_at) VALUES ($1, '商家帳號', 'active', $2, $2)", [`owner-${suffix}`, now]);
  await db.query(`INSERT INTO group_buy_activities
      (id, store_id, created_by_user_id, title, status, start_at, deadline_at, pickup_start_at, pickup_end_at, maximum_cups, activity_seq, created_at, updated_at)
    VALUES ($1, $2, $3, '測試團購', $4, $5, $6, $7, $8, 10, 1, $5, $5)`,
  [`activity-${suffix}`, `store-${suffix}`, `owner-${suffix}`, status, hoursFromNow(-1), hoursFromNow(1), hoursFromNow(2), hoursFromNow(5)]);
  // 2 杯打 9 折、10 杯打 7 折。
  await db.query(`INSERT INTO promotion_tiers (id, activity_id, target_cups, discount_percent, sort_order)
    VALUES ($1, $3, 2, 10, 0), ($2, $3, 10, 30, 1)`, [`tier1-${suffix}`, `tier2-${suffix}`, `activity-${suffix}`]);
  return `activity-${suffix}`;
}

async function createOrder(activityId, { status, paymentStatus, authorizationStatus, finalAmount = null }) {
  orderSeq += 1;
  const suffix = `${orderSeq}-${randomUUID()}`;
  const now = isoNow();
  const order = { id: `order-${suffix}`, customerId: `customer-${suffix}`, transactionId: `tx-${suffix}` };
  await db.query("INSERT INTO users (id, display_name, status, created_at, updated_at) VALUES ($1, '測試顧客', 'active', $2, $2)", [order.customerId, now]);
  await db.query("INSERT INTO user_roles (id, user_id, role, status, granted_at) VALUES ($1, $2, 'customer', 'active', $3)", [`role-${suffix}`, order.customerId, now]);
  await db.query(`INSERT INTO orders
      (id, activity_id, customer_user_id, status, total_cups, original_amount, final_amount, payment_status, authorization_status, order_seq, submitted_at, updated_at)
    VALUES ($1, $2, $3, $4, 1, 100, $5, $6, $7, $8, $9, $9)`,
  [order.id, activityId, order.customerId, status, finalAmount, paymentStatus, authorizationStatus, orderSeq, now]);
  if (authorizationStatus !== "pending") {
    await db.query(`INSERT INTO payment_authorizations
        (id, order_id, provider, status, original_amount, authorized_amount, provider_authorization_id, authorized_at, created_at, updated_at)
      VALUES ($1, $2, 'mock_line_pay', $3, 100, 100, $4, $5, $5, $5)`,
    [`authorization-${suffix}`, order.id, authorizationStatus, order.transactionId, now]);
  }
  return order;
}

async function readOrder(orderId) {
  return (await db.query("SELECT status, payment_status FROM orders WHERE id = $1", [orderId])).rows[0];
}

async function requestPayment(order, providerTransactionId) {
  return requestLinePayAuthorization({
    authUser: { id: order.customerId, roles: ["customer"] },
    body: { orderId: order.id, amount: 100, ruleConsent },
    now: isoNow(),
    ...repos,
    requestPayment: async () => ({ returnCode: "0000", info: { transactionId: providerTransactionId, paymentUrl: { web: "x" } } }),
  });
}

async function verifyPaymentStateGuards() {
  // 已請款（提前結算後、尚未截止）與已取消的訂單，申請付款都要被拒絕。
  const settledActivity = await createActivity("settled", "ordering");
  const captured = await createOrder(settledActivity, { status: "locked", paymentStatus: "captured", authorizationStatus: "captured", finalAmount: 90 });
  await assert.rejects(requestPayment(captured, `tx-new-${randomUUID()}`), (error) => error.payload?.status === "activity_not_joinable");
  assert.deepEqual(await readOrder(captured.id), { status: "locked", payment_status: "captured" });

  const cancelledActivity = await createActivity("cancelled", "cancelled");
  const cancelled = await createOrder(cancelledActivity, { status: "cancelled", paymentStatus: "authorization_voided", authorizationStatus: "authorization_voided" });
  await assert.rejects(requestPayment(cancelled, `tx-new-${randomUUID()}`), (error) => error.payload?.status === "activity_not_joinable");

  const recruitingActivity = await createActivity("withdrawn", "recruiting");
  const withdrawn = await createOrder(recruitingActivity, { status: "cancelled", paymentStatus: "authorization_voided", authorizationStatus: "authorization_voided" });
  await assert.rejects(requestPayment(withdrawn, `tx-new-${randomUUID()}`), (error) => error.payload?.status === "order_not_payable");

  // 申請付款後、確認前，團購被取消：確認要被拒絕，訂單不能變成已授權，圈存要被解除。
  const racingActivity = await createActivity("race", "recruiting");
  const racing = await createOrder(racingActivity, { status: "submitted", paymentStatus: "pending", authorizationStatus: "pending" });
  const racingTransactionId = `tx-race-${randomUUID()}`;
  await requestPayment(racing, racingTransactionId);
  await db.query("UPDATE group_buy_activities SET status = 'cancelled' WHERE id = $1", [racingActivity]);
  await db.query("UPDATE orders SET status = 'cancelled' WHERE id = $1", [racing.id]);
  let voidedTransactionId = null;
  const confirmed = await confirmLinePayAuthorization({
    transactionId: racingTransactionId, orderId: racing.id, now: isoNow(), ...repos,
    providerConfirmer: async () => ({ returnCode: "0000", info: { transactionId: racingTransactionId, authorizationExpireDate: hoursFromNow(120) } }),
    providerVoider: async (transactionId) => { voidedTransactionId = transactionId; return { returnCode: "0000" }; },
  });
  assert.equal(confirmed.error, "activity_not_joinable");
  assert.equal(voidedTransactionId, racingTransactionId, "the LINE Pay hold must be released");
  assert.notEqual((await readOrder(racing.id)).payment_status, "authorized");

  // 已取消團購的訂單不能手動重新付款。
  const repayActivity = await createActivity("repay", "cancelled");
  const failedOrder = await createOrder(repayActivity, { status: "cancelled", paymentStatus: "failed", authorizationStatus: "authorized", finalAmount: 90 });
  assert.equal((await getPostgresRepaymentContext(db, failedOrder.id)).reason, "order_cancelled");
}

async function verifySettlementRetryKeepsCups() {
  const activityId = await createActivity("retry", "recruiting");
  const failed = await createOrder(activityId, { status: "submitted", paymentStatus: "authorized", authorizationStatus: "authorized" });
  const retried = await createOrder(activityId, { status: "submitted", paymentStatus: "authorized", authorizationStatus: "authorized" });
  const settlementRepository = createGroupBuySettlementRepository({ runtime: "postgres", database: db });
  const paymentCaptureRepository = createPaymentCaptureRepository({ runtime: "postgres", database: db });

  // 第一輪：達 2 杯打 9 折。一筆請款徹底失敗，一筆暫時失敗待重試。
  const firstPlan = await settlementRepository.createPlan({ activityId, force: true, now: isoNow() });
  assert.deepEqual([firstPlan.outcome, firstPlan.authorizedCups, firstPlan.discountPercent], ["qualified", 2, 10]);
  await paymentCaptureRepository.recordCaptureFailure({ orderId: failed.id, providerTransactionId: failed.transactionId, provider: "mock_line_pay", amount: 90, finalAmount: 90, retryable: false });
  await paymentCaptureRepository.recordCaptureFailure({ orderId: retried.id, providerTransactionId: retried.transactionId, provider: "mock_line_pay", amount: 90, finalAmount: 90, retryable: true, retryIntervalMs: 1 });
  await new Promise((resolve) => setTimeout(resolve, 20));

  // 第二輪：仍以 2 杯、9 折結算，待重試的訂單以 90 元請款，不能被解除授權。
  const secondRound = await settleGroupBuyActivity({
    activityId, force: true, now: isoNow(), settlementRepository, paymentCaptureRepository,
    authorizationCancelRepository: repos.authorizationCancelRepository,
  });
  assert.deepEqual([secondRound.plan.outcome, secondRound.plan.authorizedCups, secondRound.plan.discountPercent], ["qualified", 2, 10]);
  assert.equal(secondRound.failedOrderCount, 1);
  const retriedOrder = (await db.query("SELECT payment_status, final_amount FROM orders WHERE id = $1", [retried.id])).rows[0];
  assert.deepEqual(retriedOrder, { payment_status: "captured", final_amount: 90 });
  const settlement = (await db.query("SELECT outcome, authorized_cups, discount_percent FROM activity_settlements WHERE activity_id = $1", [activityId])).rows[0];
  assert.deepEqual(settlement, { outcome: "qualified", authorized_cups: 2, discount_percent: 10 });
}

async function verifyPendingRefundCounts() {
  const activityId = await createActivity("refund", "ordering");
  const order = await createOrder(activityId, { status: "locked", paymentStatus: "captured", authorizationStatus: "captured", finalAmount: 90 });
  await db.query(`INSERT INTO payment_captures (id, payment_authorization_id, order_id, status, final_amount, capture_amount, released_amount, captured_at, created_at, updated_at)
    SELECT $1, id, order_id, 'captured', 90, 90, 10, now(), now(), now() FROM payment_authorizations WHERE order_id = $2`, [`capture-${randomUUID()}`, order.id]);
  const refundRepository = createPaymentRefundRepository({ runtime: "postgres", database: db });
  const first = await refundRepository.createPendingRefund({ orderId: order.id, provider: "mock_line_pay", refundAmount: 90, idempotencyKey: `first-${randomUUID()}` });
  assert.equal(first.refund?.status, "pending");
  const second = await refundRepository.createPendingRefund({ orderId: order.id, provider: "mock_line_pay", refundAmount: 90, idempotencyKey: `second-${randomUUID()}` });
  assert.equal(second.error, "already_fully_refunded", "a pending refund must count toward the refunded total");
}

async function verifyLeftoverHoldRelease() {
  const authorizationStatus = async (order) => (
    await db.query("SELECT status FROM payment_authorizations WHERE order_id = $1", [order.id])
  ).rows[0].status;
  const leftover = { status: "locked", paymentStatus: "failed", authorizationStatus: "authorized", finalAmount: 90 };

  // 取餐時間已結束的團購。
  const endedActivity = await createActivity("ended", "completed");
  await db.query(`UPDATE group_buy_activities
    SET start_at = $2, deadline_at = $3, pickup_start_at = $4, pickup_end_at = $5 WHERE id = $1`,
  [endedActivity, hoursFromNow(-8), hoursFromNow(-7), hoursFromNow(-6), hoursFromNow(-3)]);
  const released = await createOrder(endedActivity, leftover);
  const neverConfirmed = await createOrder(endedActivity, { ...leftover, status: "submitted", authorizationStatus: "failed" });
  const expiredHold = await createOrder(endedActivity, leftover);
  await db.query("UPDATE payment_authorizations SET expires_at = $2 WHERE order_id = $1", [expiredHold.id, hoursFromNow(-1)]);

  // 取餐尚未開始的團購：還在重新付款期限內，不可釋放；但已取消的訂單要釋放。
  const upcomingActivity = await createActivity("upcoming", "ordering");
  const stillRepayable = await createOrder(upcomingActivity, leftover);
  const cancelledOrder = await createOrder(upcomingActivity, { ...leftover, status: "cancelled" });

  const summary = await releaseLeftoverPaymentHolds({
    now: isoNow(),
    pickupCredentialRepository: createPickupCredentialRepository({ runtime: "postgres", database: db }),
    authorizationCancelRepository: repos.authorizationCancelRepository,
  });
  // 同一個暫時 schema 前面的測試也留有應釋放的訂單（已取消團購的請款失敗訂單），所以只檢查全部成功、沒有失敗。
  assert.ok(summary.checkedCount >= 2 && summary.releasedCount === summary.checkedCount && summary.failedCount === 0, JSON.stringify(summary));
  assert.equal(await authorizationStatus(released), "authorization_voided");
  assert.equal(await authorizationStatus(cancelledOrder), "authorization_voided");
  assert.equal((await readOrder(released.id)).payment_status, "failed", "the order must still show the capture failure");
  assert.equal(await authorizationStatus(neverConfirmed), "failed");
  assert.equal(await authorizationStatus(expiredHold), "authorized");
  assert.equal(await authorizationStatus(stillRepayable), "authorized");

  const secondRun = await releaseLeftoverPaymentHolds({
    now: isoNow(),
    pickupCredentialRepository: createPickupCredentialRepository({ runtime: "postgres", database: db }),
    authorizationCancelRepository: repos.authorizationCancelRepository,
  });
  assert.equal(secondRun.checkedCount, 0, "released holds must not be picked again");
}

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
  try {
    await verifyPaymentStateGuards();
    await verifySettlementRetryKeepsCups();
    await verifyPendingRefundCounts();
    await verifyLeftoverHoldRelease();
    console.log("通過 payment-state-guard-postgres-smoke.js");
  } finally {
    await db.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
