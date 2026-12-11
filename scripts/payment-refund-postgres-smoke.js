"use strict";

const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { createRuntimeDatabaseAdapter } = require("../backend/database");
const {
  createPaymentRefundRepository,
} = require("../backend/database/repositories/paymentRefundRepository");
const { refundLinePayPayment } = require("../backend/payments/linePayService");
const {
  approveRefundRequest,
  createMerchantRefundRequest,
  rejectRefundRequest,
} = require("../backend/payments/refundRequestService");

// 方案 B 的 merchant_refund_marks（自行回報退款，不呼叫付款服務商）有獨立的冒煙測試，見 merchant-refund-mark-postgres-smoke.js。
// 這個檔案涵蓋仍在使用、會呼叫付款服務商的管理員退款路徑（管理員直接退款，以及商家申請後由管理員核准或駁回的流程）。
const proofId = randomUUID();
const activityId = `activity-refund-proof-${proofId}`;
const orderIdDirect = `order-refund-direct-${proofId}`;
const orderIdApprove = `order-refund-approve-${proofId}`;
const orderIdReject = `order-refund-reject-${proofId}`;
// 使用獨立活動，讓這筆訂單能沿用既有顧客，又不會違反 idx_orders_one_active_per_customer_activity（每位顧客在每場活動只能有一筆有效訂單）。
const activityIdCrossSource = `activity-refund-cross-source-proof-${proofId}`;
const orderIdCrossSource = `order-refund-cross-source-${proofId}`;

async function main() {
  if (!process.env.DATABASE_URL) {
    console.log("PostgreSQL payment refund smoke skipped: DATABASE_URL is not set.");
    return;
  }
  const database = createRuntimeDatabaseAdapter({ runtime: "postgres" });
  const paymentRefundRepository = createPaymentRefundRepository({ runtime: "postgres", database });
  // audit_logs.actor_user_id 有實際指向 users(id) 的外鍵，因此必須使用種子資料中的使用者，不能像下方訂單或活動測試資料一樣使用為此次驗證臨時建立的 ID。
  const adminUserResult = await database.query(`
    SELECT user_account.id
    FROM users user_account
    JOIN user_roles user_role ON user_role.user_id = user_account.id
    WHERE user_role.role = 'admin' AND user_role.status = 'active' AND user_account.status = 'active'
    LIMIT 1
  `);
  assert.ok(adminUserResult.rows[0], "An active PostgreSQL admin user is required");
  const adminUser = { id: adminUserResult.rows[0].id, roles: ["admin"] };
  try {
    const fixture = await createFixture(database);

    // 1. 管理員直接退款（相當於 POST /api/payments/line-pay/refund）：全額退款。
    const directResult = await refundLinePayPayment({
      authUser: adminUser,
      body: { orderId: orderIdDirect, provider: "mock_line_pay", reason: "postgres_proof_full_refund" },
      paymentRefundRepository,
    });
    assert.equal(directResult.status, "refunded");
    assert.equal(directResult.refund.refundAmount, 80);
    assert.equal(directResult.fullyRefunded, true);
    assert.equal(directResult.remainingRefundableAmount, 0);
    assert.equal(directResult.order.id, orderIdDirect, "buildRefundResult's simplified order projection should still resolve");

    const orderDirectAfter = await database.query("SELECT payment_status FROM orders WHERE id = $1", [orderIdDirect]);
    assert.equal(orderDirectAfter.rows[0].payment_status, "refunded");

    // 2. 冪等性：重試完全相同的退款操作時，不得重複退款。
    const directRetry = await refundLinePayPayment({
      authUser: adminUser,
      body: {
        orderId: orderIdDirect,
        provider: "mock_line_pay",
        reason: "postgres_proof_full_refund",
        idempotencyKey: directResult.refund.idempotencyKey,
      },
      paymentRefundRepository,
    });
    assert.equal(directRetry.idempotent, true);
    assert.equal(directRetry.refund.id, directResult.refund.id);

    // 3. 超額退款防護：同一筆請款已全額退款時，另一個獨立的退款嘗試必須遭拒絕，避免悄悄受理。
    let overRefundError = null;
    try {
      await refundLinePayPayment({
        authUser: adminUser,
        body: { orderId: orderIdDirect, provider: "mock_line_pay", refundAmount: 1 },
        paymentRefundRepository,
      });
    } catch (error) {
      overRefundError = error;
    }
    assert.ok(overRefundError, "refunding an already-fully-refunded capture should throw");
    assert.equal(overRefundError.payload?.status, "already_fully_refunded");

    // 4. 操作鎖：先持有訂單的付款生命週期鎖，再確認退款會立即失敗，避免與持鎖操作競爭（使用請款與取消已共用的鎖命名空間）。
    const lockKey = `order:${orderIdApprove}:payment-lifecycle`;
    const lockOwner = `test-lock-holder-${proofId}`;
    const farFuture = new Date(Date.now() + 60_000).toISOString();
    const lockNow = new Date().toISOString();
    await database.query(`
      INSERT INTO operation_locks (lock_key, owner_id, locked_until, created_at, updated_at)
      VALUES ($1, $2, $3, $4, $4)
    `, [lockKey, lockOwner, farFuture, lockNow]);
    let lockedError = null;
    try {
      await refundLinePayPayment({
        authUser: adminUser,
        body: { orderId: orderIdApprove, provider: "mock_line_pay" },
        paymentRefundRepository,
      });
    } catch (error) {
      lockedError = error;
    }
    assert.ok(lockedError, "refund should fail fast while the order's payment lock is held");
    assert.equal(lockedError.payload?.status, "retry_later");
    await database.query(
      "DELETE FROM operation_locks WHERE lock_key = $1 AND owner_id = $2", [lockKey, lockOwner]
    );

    // 5. 商家退款申請流程：建立 → 核准。最後走上方直接退款所用的同一條退款執行路徑，這次是部分退款。
    const merchantUser = {
      id: fixture.merchantUserId,
      roles: ["merchant"],
      merchantStores: [{ id: "store-001" }],
    };
    const createdRequest = await createMerchantRefundRequest({
      authUser: merchantUser,
      orderId: orderIdApprove,
      body: { requestedAmount: 30, reason: "postgres_proof_partial_refund" },
      paymentRefundRepository,
    });
    assert.equal(createdRequest.refundRequest.status, "pending");
    assert.equal(createdRequest.refundRequest.requestedAmount, 30);

    const approved = await approveRefundRequest({
      authUser: adminUser,
      requestId: createdRequest.refundRequest.id,
      paymentRefundRepository,
    });
    assert.equal(approved.refundRequest.status, "approved");
    assert.equal(approved.refund.status, "refunded");
    assert.equal(approved.refund.refund.refundAmount, 30);
    assert.equal(approved.refund.fullyRefunded, false, "60-cap capture with a 30 refund still has 30 remaining");
    assert.equal(approved.refundRequest.resultingPaymentRefundId, approved.refund.refund.id);

    const orderApproveAfter = await database.query("SELECT payment_status FROM orders WHERE id = $1", [orderIdApprove]);
    assert.equal(orderApproveAfter.rows[0].payment_status, "captured", "partial refund must not flip payment_status to refunded");

    // 6. 商家退款申請流程：建立 → 駁回。這個流程不會執行退款。
    const rejectableRequest = await createMerchantRefundRequest({
      authUser: merchantUser,
      orderId: orderIdReject,
      body: { requestedAmount: 20, reason: "postgres_proof_reject_me" },
      paymentRefundRepository,
    });
    const rejected = await rejectRefundRequest({
      authUser: adminUser,
      requestId: rejectableRequest.refundRequest.id,
      body: { reason: "postgres_proof_not_eligible" },
      paymentRefundRepository,
    });
    assert.equal(rejected.refundRequest.status, "rejected");
    assert.equal(rejected.refundRequest.rejectionReason, "postgres_proof_not_eligible");
    const refundsForRejectedOrder = await database.query(
      "SELECT COUNT(*)::integer AS count FROM payment_refunds WHERE order_id = $1", [orderIdReject]
    );
    assert.equal(refundsForRejectedOrder.rows[0].count, 0, "rejecting a request must not create a payment_refunds row");

    // 7. 清單查詢：以商家範圍與管理員範圍查詢退款申請，兩者都能看到測試記錄。
    const storeList = await paymentRefundRepository.listRefundRequestsForStore({ storeId: "store-001" });
    const storeListIds = storeList.map((item) => item.id);
    assert.ok(storeListIds.includes(createdRequest.refundRequest.id));
    assert.ok(storeListIds.includes(rejectableRequest.refundRequest.id));

    const adminApprovedList = await paymentRefundRepository.listRefundRequestsForAdmin({ status: "approved" });
    assert.ok(adminApprovedList.some((item) => item.id === createdRequest.refundRequest.id));

    // 8. 跨來源退款上限：訂單的 final_amount／capture_amount 為 100，
    // 已有 merchant_refund_mark 透過方案 B 的自行回報流程將其中 40 元標記為有效退款（此流程不會變更 payment_status 或 payment_refunds）。
    // 正確扣減後只剩 60 元，因此直接向付款服務商退款 70 元必須被拒絕，剛好退 60 元則必須成功。這證明 createPendingRefundPostgres 計算上限時，
    // 除了其他 payment_refunds 記錄，也會扣除 merchant_refund_marks 的金額。
    // 此缺口最初於 2026-10-22 審查 adminStatisticsRepository.js 時發現。
    let crossSourceOverCapError = null;
    try {
      await refundLinePayPayment({
        authUser: adminUser,
        body: { orderId: orderIdCrossSource, provider: "mock_line_pay", refundAmount: 70 },
        paymentRefundRepository,
      });
    } catch (error) {
      crossSourceOverCapError = error;
    }
    assert.equal(crossSourceOverCapError?.payload?.status, "refund_amount_exceeds_remaining_amount");
    assert.equal(crossSourceOverCapError?.payload?.remainingRefundableAmount, 60,
      "the cap must subtract the existing active merchant_refund_marks row, not just other payment_refunds rows");

    const crossSourceRefund = await refundLinePayPayment({
      authUser: adminUser,
      body: { orderId: orderIdCrossSource, provider: "mock_line_pay", refundAmount: 60 },
      paymentRefundRepository,
    });
    assert.equal(crossSourceRefund.status, "refunded");
    assert.equal(crossSourceRefund.refund.refundAmount, 60);

    console.log("PostgreSQL payment refund direct/idempotency/lock/request-workflow/cross-source proof passed.");
  } finally {
    await cleanup(database);
    await database.close();
  }
}

async function createFixture(database) {
  const merchantResult = await database.query(`
    SELECT user_id FROM merchant_users
    WHERE store_id = 'store-001' AND status = 'active'
    LIMIT 1
  `);
  const customersResult = await database.query(`
    SELECT user_account.id
    FROM users user_account
    JOIN user_roles user_role ON user_role.user_id = user_account.id
    WHERE user_role.role = 'customer'
      AND user_role.status = 'active'
      AND user_account.status = 'active'
    ORDER BY user_account.id
    LIMIT 3
  `);
  assert.equal(customersResult.rows.length, 3, "Three active PostgreSQL customers are required");
  const merchantUserId = merchantResult.rows[0].user_id;

  const now = new Date();
  const start = new Date(now.getTime() - 90 * 60_000);
  const deadline = new Date(now.getTime() - 60 * 60_000);
  const pickupStart = new Date(now.getTime() - 30 * 60_000);
  const pickupEnd = new Date(now.getTime() + 60 * 60_000);

  await database.transaction(async (transaction) => {
    await transaction.query(`
      INSERT INTO group_buy_activities (
        id, store_id, created_by_user_id, title, status,
        start_at, deadline_at, pickup_start_at, pickup_end_at,
        maximum_cups, withdrawal_lock_minutes, activity_seq, created_at, updated_at
      ) VALUES ($1, 'store-001', $2, 'PostgreSQL Refund Proof', 'ready_for_pickup',
                $3, $4, $5, $6, 3, 30, 1, $4, $4)
    `, [activityId, merchantUserId, start.toISOString(), deadline.toISOString(),
      pickupStart.toISOString(), pickupEnd.toISOString()]);

    const orders = [
      { id: orderIdDirect, activityId, customerId: customersResult.rows[0].id, amount: 80, seq: 1 },
      { id: orderIdApprove, activityId, customerId: customersResult.rows[1].id, amount: 60, seq: 2 },
      { id: orderIdReject, activityId, customerId: customersResult.rows[2].id, amount: 50, seq: 3 },
    ];
    for (const order of orders) {
      await transaction.query(`
        INSERT INTO orders (
          id, activity_id, customer_user_id, status, fallback_purchase_preference,
          total_cups, original_amount, final_amount, payment_status,
          authorization_status, merchant_acceptance_status, pickup_status,
          order_seq, submitted_at, updated_at
        ) VALUES ($1, $2, $3, 'submitted', 'decline_original_price',
                  1, $4, $4, 'captured', 'captured', 'accepted', 'not_ready', $5, $6, $6)
      `, [order.id, order.activityId, order.customerId, order.amount, order.seq, now.toISOString()]);

      const authorizationId = `payment-authorization-refund-proof-${order.id}`;
      await transaction.query(`
        INSERT INTO payment_authorizations (
          id, order_id, provider, payment_flow, status,
          original_amount, authorized_amount, provider_authorization_id,
          authorized_at, created_at, updated_at
        ) VALUES ($1, $2, 'mock_line_pay', 'authorization', 'captured',
                  $3, $3, $4, $5, $5, $5)
      `, [authorizationId, order.id, order.amount, `mock-txn-${order.id}`, now.toISOString()]);

      const captureId = `payment-capture-refund-proof-${order.id}`;
      await transaction.query(`
        INSERT INTO payment_captures (
          id, payment_authorization_id, order_id, status,
          final_amount, capture_amount, released_amount,
          captured_at, created_at, updated_at
        ) VALUES ($1, $2, $3, 'captured', $4, $4, 0, $5, $5, $5)
      `, [captureId, authorizationId, order.id, order.amount, now.toISOString()]);
    }

    // 這組跨來源測試資料使用獨立活動，以便沿用既有顧客（見上方常數的註解）。
    await transaction.query(`
      INSERT INTO group_buy_activities (
        id, store_id, created_by_user_id, title, status,
        start_at, deadline_at, pickup_start_at, pickup_end_at,
        maximum_cups, withdrawal_lock_minutes, activity_seq, created_at, updated_at
      ) VALUES ($1, 'store-001', $2, 'PostgreSQL Refund Cross-Source Proof', 'ready_for_pickup',
                $3, $4, $5, $6, 3, 30, 1, $4, $4)
    `, [activityIdCrossSource, merchantUserId, start.toISOString(), deadline.toISOString(),
      pickupStart.toISOString(), pickupEnd.toISOString()]);
    await transaction.query(`
      INSERT INTO orders (
        id, activity_id, customer_user_id, status, fallback_purchase_preference,
        total_cups, original_amount, final_amount, payment_status,
        authorization_status, merchant_acceptance_status, pickup_status,
        order_seq, submitted_at, updated_at
      ) VALUES ($1, $2, $3, 'submitted', 'decline_original_price',
                1, 100, 100, 'captured', 'captured', 'accepted', 'not_ready', 1, $4, $4)
    `, [orderIdCrossSource, activityIdCrossSource, customersResult.rows[0].id, now.toISOString()]);
    const crossSourceAuthorizationId = `payment-authorization-refund-cross-source-proof-${proofId}`;
    await transaction.query(`
      INSERT INTO payment_authorizations (
        id, order_id, provider, payment_flow, status,
        original_amount, authorized_amount, provider_authorization_id,
        authorized_at, created_at, updated_at
      ) VALUES ($1, $2, 'mock_line_pay', 'authorization', 'captured',
                100, 100, $3, $4, $4, $4)
    `, [crossSourceAuthorizationId, orderIdCrossSource, `mock-txn-cross-source-${proofId}`, now.toISOString()]);
    const crossSourceCaptureId = `payment-capture-refund-cross-source-proof-${proofId}`;
    await transaction.query(`
      INSERT INTO payment_captures (
        id, payment_authorization_id, order_id, status,
        final_amount, capture_amount, released_amount,
        captured_at, created_at, updated_at
      ) VALUES ($1, $2, $3, 'captured', 100, 100, 0, $4, $4, $4)
    `, [crossSourceCaptureId, crossSourceAuthorizationId, orderIdCrossSource, now.toISOString()]);
    // 商家透過方案 B 的自行回報流程，已將此訂單的 40 元標記為有效退款。此路徑不會變更 payment_status 和 payment_refunds，與實際商家標記退款後的狀態一致。
    await transaction.query(`
      INSERT INTO merchant_refund_marks (
        id, order_id, store_id, marked_by_user_id, amount, reason, status, idempotency_key, created_at, updated_at
      ) VALUES ($1, $2, 'store-001', $3, 40, 'postgres_proof_cross_source_mark', 'active', $4, $5, $5)
    `, [`merchant-refund-mark-cross-source-proof-${proofId}`, orderIdCrossSource, merchantUserId,
      `cross-source-mark-${proofId}`, now.toISOString()]);
  });

  return { merchantUserId };
}

async function cleanup(database) {
  const activityIds = [activityId, activityIdCrossSource];
  const orderIds = [orderIdDirect, orderIdApprove, orderIdReject, orderIdCrossSource];
  await database.transaction(async (transaction) => {
    // audit_logs.metadata_json 並非在每種動作類型中都有 orderId（核准與駁回沒有，與原本的 SQLite 格式相同）。先找出實際的退款與申請 ID，再篩選稽核記錄。
    const refundIdsResult = await transaction.query(
      "SELECT id FROM payment_refunds WHERE order_id = ANY($1::text[])", [orderIds]
    );
    const refundRequestIdsResult = await transaction.query(
      "SELECT id FROM refund_requests WHERE order_id = ANY($1::text[])", [orderIds]
    );
    const auditResourceIds = [
      ...refundIdsResult.rows.map((row) => row.id),
      ...refundRequestIdsResult.rows.map((row) => row.id),
    ];
    if (auditResourceIds.length > 0) {
      await transaction.query(
        "DELETE FROM audit_logs WHERE resource_type IN ('payment_refund', 'refund_request') "
        + "AND resource_id = ANY($1::text[])",
        [auditResourceIds]
      );
    }
    await transaction.query("DELETE FROM refund_requests WHERE order_id = ANY($1::text[])", [orderIds]);
    await transaction.query("DELETE FROM merchant_refund_marks WHERE order_id = ANY($1::text[])", [orderIds]);
    await transaction.query("DELETE FROM payment_refunds WHERE order_id = ANY($1::text[])", [orderIds]);
    await transaction.query("DELETE FROM payment_captures WHERE order_id = ANY($1::text[])", [orderIds]);
    await transaction.query("DELETE FROM payment_authorizations WHERE order_id = ANY($1::text[])", [orderIds]);
    await transaction.query(
      "DELETE FROM status_history WHERE resource_type = 'order' AND resource_id = ANY($1::text[])", [orderIds]
    );
    await transaction.query("DELETE FROM orders WHERE id = ANY($1::text[])", [orderIds]);
    await transaction.query("DELETE FROM group_buy_activities WHERE id = ANY($1::text[])", [activityIds]);
    await transaction.query(
      "DELETE FROM operation_locks WHERE lock_key LIKE '%' || $1 || '%'", [proofId]
    );
  });
  const residue = await database.query(`
    SELECT
      (SELECT COUNT(*)::integer FROM group_buy_activities WHERE id = ANY($1::text[])) AS activity_count,
      (SELECT COUNT(*)::integer FROM orders WHERE id = ANY($2::text[])) AS order_count,
      (SELECT COUNT(*)::integer FROM payment_refunds WHERE order_id = ANY($2::text[])) AS refund_count,
      (SELECT COUNT(*)::integer FROM refund_requests WHERE order_id = ANY($2::text[])) AS refund_request_count,
      (SELECT COUNT(*)::integer FROM merchant_refund_marks WHERE order_id = ANY($2::text[])) AS refund_mark_count,
      (SELECT COUNT(*)::integer FROM operation_locks WHERE lock_key LIKE '%' || $3 || '%') AS lock_count
  `, [activityIds, orderIds, proofId]);
  assert.deepEqual(residue.rows[0], {
    activity_count: 0,
    order_count: 0,
    refund_count: 0,
    refund_request_count: 0,
    refund_mark_count: 0,
    lock_count: 0,
  });
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
