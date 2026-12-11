"use strict";

const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { createRuntimeDatabaseAdapter } = require("../backend/database");
const {
  createMerchantRefundMarkRepository,
} = require("../backend/database/repositories/merchantRefundMarkRepository");
const {
  markOrderRefundedByMerchant,
  revokeMerchantRefundMark,
} = require("../backend/payments/merchantRefundMarkService");

const proofId = randomUUID();
const activityId = `activity-refund-mark-proof-${proofId}`;
const orderIdMain = `order-refund-mark-main-${proofId}`;
const orderIdRace = `order-refund-mark-race-${proofId}`;
const orderIdWindow = `order-refund-mark-window-${proofId}`;
// 使用另一場獨立活動，讓這筆訂單能沿用既有顧客，又不會違反 idx_orders_one_active_per_customer_activity（每位顧客在每場活動只能有一筆有效訂單）。
const activityIdCrossSource = `activity-refund-mark-cross-source-proof-${proofId}`;
const orderIdCrossSource = `order-refund-mark-cross-source-${proofId}`;

async function main() {
  if (!process.env.DATABASE_URL) {
    console.log("PostgreSQL merchant refund mark smoke skipped: DATABASE_URL is not set.");
    return;
  }
  const database = createRuntimeDatabaseAdapter({ runtime: "postgres" });
  const merchantRefundMarkRepository = createMerchantRefundMarkRepository({ runtime: "postgres", database });
  try {
    const { merchantUserId } = await createFixture(database);
    const merchantUser = { id: merchantUserId, roles: ["merchant"], merchantStores: [{ id: "store-001" }] };

    // 1. 商家將自家訂單標記為已退款，現在可查到有效退款標記的總額。
    const firstKey = `refund-mark-key-${proofId}-1`;
    const marked = await markOrderRefundedByMerchant({
      authUser: merchantUser,
      orderId: orderIdMain,
      body: { amount: 40, reason: "postgres_proof_partial", idempotencyKey: firstKey },
      merchantRefundMarkRepository,
    });
    assert.equal(marked.refundMark.status, "active");
    assert.equal(marked.idempotent, false);
    const activeAfterFirst = await merchantRefundMarkRepository.getActiveRefundTotalForOrder({ orderId: orderIdMain });
    assert.equal(activeAfterFirst, 40);

    // 2. 再次使用相同的鍵會回傳第一次建立的標記，不會新增第二筆。
    const repeat = await markOrderRefundedByMerchant({
      authUser: merchantUser,
      orderId: orderIdMain,
      body: { amount: 40, reason: "postgres_proof_partial", idempotencyKey: firstKey },
      merchantRefundMarkRepository,
    });
    assert.equal(repeat.idempotent, true);
    assert.equal(repeat.refundMark.id, marked.refundMark.id);
    const markCountAfterRepeat = await database.query(
      "SELECT COUNT(*)::integer AS count FROM merchant_refund_marks WHERE order_id = $1", [orderIdMain]
    );
    assert.equal(markCountAfterRepeat.rows[0].count, 1, "a repeated key must not create a second mark");

    // 2b. 使用相同的鍵處理另一筆訂單時必須拒絕，即使商家也確實有權管理該筆訂單。不得悄悄回傳 orderIdMain 的標記，讓人誤以為本次操作已成功。
    // 此檢查防止的錯誤類型見 docs/AI-security-review-log.md。
    let keyConflictError = null;
    try {
      await markOrderRefundedByMerchant({
        authUser: merchantUser,
        orderId: orderIdWindow,
        body: { amount: 5, reason: "postgres_proof_key_reuse_other_order", idempotencyKey: firstKey },
        merchantRefundMarkRepository,
      });
    } catch (error) {
      keyConflictError = error;
    }
    assert.equal(keyConflictError?.statusCode, 409);
    assert.equal(keyConflictError?.payload?.status, "idempotency_key_conflict");
    const markCountForOtherOrder = await database.query(
      "SELECT COUNT(*)::integer AS count FROM merchant_refund_marks WHERE order_id = $1", [orderIdWindow]
    );
    assert.equal(markCountForOtherOrder.rows[0].count, 0, "the reused key must not create a mark under the wrong order");

    // 2c. 使用相同的鍵、訂單及金額，但改用不同理由時也必須拒絕，避免悄悄回傳理由已不合用的原標記。
    let reasonConflictError = null;
    try {
      await markOrderRefundedByMerchant({
        authUser: merchantUser,
        orderId: orderIdMain,
        body: { amount: 40, reason: "postgres_proof_different_reason", idempotencyKey: firstKey },
        merchantRefundMarkRepository,
      });
    } catch (error) {
      reasonConflictError = error;
    }
    assert.equal(reasonConflictError?.statusCode, 409);
    assert.equal(reasonConflictError?.payload?.status, "idempotency_key_conflict");

    // 3. 金額上限：訂單的 final_amount 為 90，已有 40 元的有效退款標記，因此拒絕再標記 51 元。
    let overCapError = null;
    try {
      await markOrderRefundedByMerchant({
        authUser: merchantUser,
        orderId: orderIdMain,
        body: { amount: 51, reason: "postgres_proof_over_cap", idempotencyKey: `${proofId}-over-cap` },
        merchantRefundMarkRepository,
      });
    } catch (error) {
      overCapError = error;
    }
    assert.ok(overCapError, "marking above the remaining refundable amount should throw");
    assert.equal(overCapError.payload?.status, "refund_amount_exceeds_remaining_amount");
    assert.equal(overCapError.payload?.remainingRefundableAmount, 50);
    assert.equal(overCapError.payload?.error, "amount exceeds the order's remaining refundable amount",
      "the human message must not be clobbered by the raw status code");

    // 4. 其他商家的操作人員無法標記這家商家的訂單。
    let otherStoreError = null;
    try {
      await markOrderRefundedByMerchant({
        authUser: { ...merchantUser, merchantStores: [{ id: "store-not-this-one" }] },
        orderId: orderIdMain,
        body: { amount: 10, reason: "postgres_proof_wrong_store", idempotencyKey: `${proofId}-wrong-store` },
        merchantRefundMarkRepository,
      });
    } catch (error) {
      otherStoreError = error;
    }
    assert.equal(otherStoreError?.statusCode, 403);

    // 5. 將剩餘金額全部標記為退款，再撤銷該標記，有效標記總額會回到 40 元。
    const secondMark = await markOrderRefundedByMerchant({
      authUser: merchantUser,
      orderId: orderIdMain,
      body: { amount: 50, reason: "postgres_proof_rest", idempotencyKey: `${proofId}-rest` },
      merchantRefundMarkRepository,
    });
    assert.equal(await merchantRefundMarkRepository.getActiveRefundTotalForOrder({ orderId: orderIdMain }), 90);

    const revoked = await revokeMerchantRefundMark({
      authUser: merchantUser,
      orderId: orderIdMain,
      markId: secondMark.refundMark.id,
      merchantRefundMarkRepository,
    });
    assert.equal(revoked.refundMark.status, "revoked");
    assert.equal(revoked.alreadyRevoked, false);
    assert.equal(await merchantRefundMarkRepository.getActiveRefundTotalForOrder({ orderId: orderIdMain }), 40);

    // 6. 只有新增該標記的商家可以撤銷它。
    const thirdKey = `${proofId}-third`;
    const thirdMark = await markOrderRefundedByMerchant({
      authUser: merchantUser,
      orderId: orderIdMain,
      body: { amount: 5, reason: "postgres_proof_owner_check", idempotencyKey: thirdKey },
      merchantRefundMarkRepository,
    });
    let notOwnerError = null;
    try {
      await revokeMerchantRefundMark({
        authUser: { id: "user-not-the-marker", roles: ["merchant"], merchantStores: [{ id: "store-001" }] },
        orderId: orderIdMain,
        markId: thirdMark.refundMark.id,
        merchantRefundMarkRepository,
      });
    } catch (error) {
      notOwnerError = error;
    }
    assert.equal(notOwnerError?.statusCode, 403);
    assert.equal(notOwnerError?.payload?.status, "not_mark_owner");

    // 7. 建立超過 24 小時的標記無法再撤銷。
    const past = new Date(Date.now() - 25 * 3600 * 1000).toISOString();
    const windowKey = `${proofId}-window`;
    const windowMarkResult = await merchantRefundMarkRepository.createRefundMark({
      orderId: orderIdWindow, storeId: "store-001", amount: 10, reason: "postgres_proof_window",
      idempotencyKey: windowKey, actorUserId: merchantUserId, now: past
    });
    assert.ok(windowMarkResult.refundMark, "window-test mark should be created");
    let windowExpiredError = null;
    try {
      await revokeMerchantRefundMark({
        authUser: merchantUser,
        orderId: orderIdWindow,
        markId: windowMarkResult.refundMark.id,
        merchantRefundMarkRepository,
      });
    } catch (error) {
      windowExpiredError = error;
    }
    assert.equal(windowExpiredError?.statusCode, 409);
    assert.equal(windowExpiredError?.payload?.status, "revoke_window_expired");

    // 8. 併發情況：兩個同時新增的標記，若合計超過 final_amount（70），就不得同時成功。
    // 這能實際驗證 createRefundMarkPostgres 對 orders 記錄使用 FOR UPDATE 鎖，確實會讓併發寫入依序執行。
    const raceDatabaseA = createRuntimeDatabaseAdapter({ runtime: "postgres" });
    const raceDatabaseB = createRuntimeDatabaseAdapter({ runtime: "postgres" });
    const raceRepoA = createMerchantRefundMarkRepository({ runtime: "postgres", database: raceDatabaseA });
    const raceRepoB = createMerchantRefundMarkRepository({ runtime: "postgres", database: raceDatabaseB });
    try {
      const [resultA, resultB] = await Promise.all([
        raceRepoA.createRefundMark({
          orderId: orderIdRace, storeId: "store-001", amount: 40, reason: "race-a",
          idempotencyKey: `${proofId}-race-a`, actorUserId: merchantUserId
        }),
        raceRepoB.createRefundMark({
          orderId: orderIdRace, storeId: "store-001", amount: 40, reason: "race-b",
          idempotencyKey: `${proofId}-race-b`, actorUserId: merchantUserId
        }),
      ]);
      const succeeded = [resultA, resultB].filter((r) => !r.error);
      const failed = [resultA, resultB].filter((r) => r.error);
      assert.equal(succeeded.length, 1, "exactly one of the two concurrent 40+40-over-70 marks must succeed");
      assert.equal(failed.length, 1);
      assert.equal(failed[0].error, "refund_amount_exceeds_remaining_amount");
      const raceActiveTotal = await merchantRefundMarkRepository.getActiveRefundTotalForOrder({ orderId: orderIdRace });
      assert.equal(raceActiveTotal, 40, "the order's active total must reflect only the one mark that actually won");
    } finally {
      await raceDatabaseA.close();
      await raceDatabaseB.close();
    }

    // 9. 跨來源退款上限：訂單 final_amount 為 100，已有一筆 payment_refunds 記錄，透過管理員核准流程退了 50 元（依方案 B，
    // payment_status 仍為 'captured'）。正確扣減後只剩 50 元，所以商家標記 60 元必須被拒絕，標記剛好 50 元則必須成功。
    // 這證明 createRefundMarkPostgres 計算上限時，除了其他 merchant_refund_marks 記錄，也會扣除 payment_refunds 的金額。
    // 此缺口最初於 2026-10-22 審查 adminStatisticsRepository.js 時發現。
    let crossSourceOverCapError = null;
    try {
      await markOrderRefundedByMerchant({
        authUser: merchantUser,
        orderId: orderIdCrossSource,
        body: { amount: 60, reason: "postgres_proof_cross_source_over_cap", idempotencyKey: `${proofId}-cross-source-over-cap` },
        merchantRefundMarkRepository,
      });
    } catch (error) {
      crossSourceOverCapError = error;
    }
    assert.equal(crossSourceOverCapError?.payload?.status, "refund_amount_exceeds_remaining_amount");
    assert.equal(crossSourceOverCapError?.payload?.remainingRefundableAmount, 50,
      "the cap must subtract the existing payment_refunds row, not just other merchant_refund_marks");

    const crossSourceMark = await markOrderRefundedByMerchant({
      authUser: merchantUser,
      orderId: orderIdCrossSource,
      body: { amount: 50, reason: "postgres_proof_cross_source_exact", idempotencyKey: `${proofId}-cross-source-exact` },
      merchantRefundMarkRepository,
    });
    assert.equal(crossSourceMark.refundMark.status, "active");

    console.log("PostgreSQL merchant refund mark create/idempotency/cap/ownership/window/concurrency/cross-source proof passed.");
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
  // 使用三位不同的顧客。idx_orders_one_active_per_customer_activity 規定每組（活動、顧客）只能有一筆有效訂單，而這三筆測試訂單都屬於同一場活動。
  const customersResult = await database.query(`
    SELECT user_account.id
    FROM users user_account
    JOIN user_roles user_role ON user_role.user_id = user_account.id
    WHERE user_role.role = 'customer' AND user_role.status = 'active' AND user_account.status = 'active'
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
      ) VALUES ($1, 'store-001', $2, 'PostgreSQL Refund Mark Proof', 'ready_for_pickup',
                $3, $4, $5, $6, 3, 30, 1, $4, $4)
    `, [activityId, merchantUserId, start.toISOString(), deadline.toISOString(),
      pickupStart.toISOString(), pickupEnd.toISOString()]);

    const orders = [
      { id: orderIdMain, amount: 90, customerId: customersResult.rows[0].id, seq: 1 },
      { id: orderIdRace, amount: 70, customerId: customersResult.rows[1].id, seq: 2 },
      { id: orderIdWindow, amount: 20, customerId: customersResult.rows[2].id, seq: 3 },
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
      `, [order.id, activityId, order.customerId, order.amount, order.seq, now.toISOString()]);

      const authorizationId = `payment-authorization-refund-mark-proof-${order.id}`;
      await transaction.query(`
        INSERT INTO payment_authorizations (
          id, order_id, provider, payment_flow, status,
          original_amount, authorized_amount, provider_authorization_id,
          authorized_at, created_at, updated_at
        ) VALUES ($1, $2, 'mock_line_pay', 'authorization', 'captured',
                  $3, $3, $4, $5, $5, $5)
      `, [authorizationId, order.id, order.amount, `mock-txn-${order.id}`, now.toISOString()]);

      const captureId = `payment-capture-refund-mark-proof-${order.id}`;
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
      ) VALUES ($1, 'store-001', $2, 'PostgreSQL Refund Mark Cross-Source Proof', 'ready_for_pickup',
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
    const crossSourceAuthorizationId = `payment-authorization-refund-mark-cross-source-proof-${proofId}`;
    await transaction.query(`
      INSERT INTO payment_authorizations (
        id, order_id, provider, payment_flow, status,
        original_amount, authorized_amount, provider_authorization_id,
        authorized_at, created_at, updated_at
      ) VALUES ($1, $2, 'mock_line_pay', 'authorization', 'captured',
                100, 100, $3, $4, $4, $4)
    `, [crossSourceAuthorizationId, orderIdCrossSource, `mock-txn-cross-source-${proofId}`, now.toISOString()]);
    const crossSourceCaptureId = `payment-capture-refund-mark-cross-source-proof-${proofId}`;
    await transaction.query(`
      INSERT INTO payment_captures (
        id, payment_authorization_id, order_id, status,
        final_amount, capture_amount, released_amount,
        captured_at, created_at, updated_at
      ) VALUES ($1, $2, $3, 'captured', 100, 100, 0, $4, $4, $4)
    `, [crossSourceCaptureId, crossSourceAuthorizationId, orderIdCrossSource, now.toISOString()]);
    // 管理員核准退款流程已從這筆 100 元的訂單退了 50 元。因為是部分退款，payment_status 仍為 'captured'，與實際管理員核准部分退款後的狀態一致。
    await transaction.query(`
      INSERT INTO payment_refunds (
        id, payment_capture_id, payment_authorization_id, order_id, provider,
        status, refund_amount, refunded_at, created_at, updated_at
      ) VALUES ($1, $2, $3, $4, 'mock_line_pay', 'refunded', 50, $5, $5, $5)
    `, [`payment-refund-cross-source-proof-${proofId}`, crossSourceCaptureId, crossSourceAuthorizationId,
      orderIdCrossSource, now.toISOString()]);
  });

  return { merchantUserId };
}

async function cleanup(database) {
  const orderIds = [orderIdMain, orderIdRace, orderIdWindow, orderIdCrossSource];
  await database.transaction(async (transaction) => {
    await transaction.query(
      "DELETE FROM audit_logs WHERE resource_type = 'merchant_refund_mark' AND resource_id IN "
      + "(SELECT id FROM merchant_refund_marks WHERE order_id = ANY($1::text[]))", [orderIds]
    );
    await transaction.query("DELETE FROM merchant_refund_marks WHERE order_id = ANY($1::text[])", [orderIds]);
    await transaction.query("DELETE FROM payment_refunds WHERE order_id = ANY($1::text[])", [orderIds]);
    await transaction.query("DELETE FROM payment_captures WHERE order_id = ANY($1::text[])", [orderIds]);
    await transaction.query("DELETE FROM payment_authorizations WHERE order_id = ANY($1::text[])", [orderIds]);
    await transaction.query("DELETE FROM orders WHERE id = ANY($1::text[])", [orderIds]);
    await transaction.query("DELETE FROM group_buy_activities WHERE id = ANY($1::text[])", [[activityId, activityIdCrossSource]]);
  });
}

main().catch((error) => {
  console.error("Merchant refund mark PostgreSQL smoke failed:", error);
  process.exitCode = 1;
});
