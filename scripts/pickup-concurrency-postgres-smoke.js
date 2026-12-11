"use strict";

// 使用真實資料庫驗證兩項使用假資料庫的單元測試無法驗證的取餐行為。
//  1. 兩個同時標記可取餐的呼叫都能成功，且取得不同的取餐碼。強制 randomInt 前兩次呼叫回傳同一個數字，並用同步屏障讓兩次「此代碼是否已使用」的檢查都在任何一方插入前執行。
// 若 generateAvailablePostgresCode 沒有協調鎖，較晚的 INSERT 會違反唯一索引 idx_pickup_credentials_active_code，
// 導致整個標記可取餐的呼叫失敗。有了鎖後，第二次呼叫會等待，看到已提交的代碼後改選另一組。
//  2. listDueActivities 與 claimPickupReminders 的 SQL 預先篩選，
// 會精確回傳 JavaScript 到期規則（min(取餐開始 + 3 小時, 取餐結束)）所指定的活動。
//  只寫入採用自動產生 ID 的記錄，並在之後刪除。請透過 scripts/with-temp-schema.js（npm run test:db）執行，讓這些記錄完全不接觸有重要資料的資料庫。

const crypto = require("node:crypto");
const realRandomInt = crypto.randomInt;
let forcedCodeCalls = 0;
// 必須在載入 repository 前替換 randomInt，因為它會在 require 時解構取得 randomInt。
crypto.randomInt = (...args) => (forcedCodeCalls++ < 2 ? 123456 : realRandomInt(...args));

const assert = require("node:assert/strict");
const { createRuntimeDatabaseAdapter } = require("../backend/database");
const { createPickupCredentialRepository } = require("../backend/database/repositories/pickupCredentialRepository");
const { markGroupBuyActivityReadyForPickup } = require("../backend/pickup/credentialService");

const proofId = crypto.randomUUID();
const HOUR = 60 * 60_000;
const MINUTE = 60_000;

const activities = {
  codeA: { id: `activity-code-a-${proofId}`, orderId: `order-code-a-${proofId}`, status: "ordering", pickupStartOffset: -10 * MINUTE, pickupEndOffset: HOUR, orderPickupStatus: "not_ready" },
  codeB: { id: `activity-code-b-${proofId}`, orderId: `order-code-b-${proofId}`, status: "ordering", pickupStartOffset: -10 * MINUTE, pickupEndOffset: HOUR, orderPickupStatus: "not_ready" },
  // 到期時間等於取餐結束時間，已逾期。
  dueByEnd: { id: `activity-due-end-${proofId}`, orderId: `order-due-end-${proofId}`, status: "ready_for_pickup", pickupStartOffset: -2 * HOUR, pickupEndOffset: -10 * MINUTE, orderPickupStatus: "ready" },
  // 取餐結束時間尚未到，但取餐開始後 3 小時的期限已過。
  dueByStart: { id: `activity-due-start-${proofId}`, orderId: `order-due-start-${proofId}`, status: "ready_for_pickup", pickupStartOffset: -4 * HOUR, pickupEndOffset: 2 * HOUR, orderPickupStatus: "ready" },
  // 距到期還有兩小時，既未到期也不屬於即將結束。
  notDue: { id: `activity-not-due-${proofId}`, orderId: `order-not-due-${proofId}`, status: "ready_for_pickup", pickupStartOffset: -HOUR, pickupEndOffset: 2 * HOUR, orderPickupStatus: "ready" },
  // 到期時間為取餐開始後 3 小時，距現在還有 6 分鐘。
  soonByStart: { id: `activity-soon-start-${proofId}`, orderId: `order-soon-start-${proofId}`, status: "ready_for_pickup", pickupStartOffset: -3 * HOUR + 6 * MINUTE, pickupEndOffset: 3 * HOUR, orderPickupStatus: "ready" },
  // 到期時間等於取餐結束時間，距現在還有 10 分鐘。
  soonByEnd: { id: `activity-soon-end-${proofId}`, orderId: `order-soon-end-${proofId}`, status: "ready_for_pickup", pickupStartOffset: -HOUR, pickupEndOffset: 10 * MINUTE, orderPickupStatus: "ready" },
};
const activityIds = Object.values(activities).map((activity) => activity.id);
const orderIds = Object.values(activities).map((activity) => activity.orderId);

async function main() {
  if (!process.env.DATABASE_URL) {
    console.log("PostgreSQL pickup concurrency smoke skipped: DATABASE_URL is not set.");
    return;
  }
  const database = createRuntimeDatabaseAdapter({ runtime: "postgres" });
  const repository = createPickupCredentialRepository({ runtime: "postgres", database: withCodeCheckBarrier(database) });
  try {
    const { merchantUserId } = await createFixture(database);

    // 1. 兩個同時標記可取餐的呼叫不得共用同一組取餐碼。
    const results = await Promise.all([activities.codeA, activities.codeB].map((activity) =>
      markGroupBuyActivityReadyForPickup(activity.id, { actorUserId: merchantUserId, pickupCredentialRepository: repository })));
    for (const result of results) assert.equal(result.status, "ready_for_pickup", `mark-ready failed: ${JSON.stringify(result)}`);
    const codes = (await database.query(
      "SELECT pickup_code FROM pickup_credentials WHERE order_id = ANY($1::text[]) ORDER BY order_id", [[activities.codeA.orderId, activities.codeB.orderId]],
    )).rows.map((row) => row.pickup_code);
    assert.equal(codes.length, 2);
    console.log(`codes issued: ${codes.join(" and ")} (random number generator was called ${forcedCodeCalls} times)`);
    assert.notEqual(codes[0], codes[1], `both orders were given the same pickup code ${codes[0]}`);
    assert.ok(codes.every((code) => /^\d{6}$/.test(code)));
    assert.ok(forcedCodeCalls >= 3, "the forced collision never happened, so the test proved nothing");

    // 2a. listDueActivities 只回傳符合到期條件的活動（用本測試建立的活動驗證）。
    const now = new Date().toISOString();
    const due = (await repository.listDueActivities({ now, limit: 1000 })).map((activity) => activity.id);
    assert.ok(due.includes(activities.dueByEnd.id), "due by pickup end should be listed");
    assert.ok(due.includes(activities.dueByStart.id), "due by pickup start + 3 h should be listed");
    for (const key of ["notDue", "soonByStart", "soonByEnd", "codeA", "codeB"]) {
      assert.ok(!due.includes(activities[key].id), `${key} is not due and must not be listed`);
    }

    // 2b. claimPickupReminders 精確認領會在提前通知時段內結束的活動。
    const groups = await repository.claimPickupReminders({ now, leadMinutes: 30 });
    const remindedIds = groups.map((group) => group.activityId);
    assert.ok(remindedIds.includes(activities.soonByStart.id), "closing by start + 3 h should be reminded");
    assert.ok(remindedIds.includes(activities.soonByEnd.id), "closing by pickup end should be reminded");
    for (const key of ["notDue", "dueByEnd", "dueByStart"]) {
      assert.ok(!remindedIds.includes(activities[key].id), `${key} must not be reminded`);
    }
    const again = await repository.claimPickupReminders({ now, leadMinutes: 30 });
    assert.ok(!again.some((group) => [activities.soonByStart.id, activities.soonByEnd.id].includes(group.activityId)), "a second run must not remind the same orders again");

    console.log("PostgreSQL pickup concurrency proof passed: distinct codes under concurrency, scheduler pre-filters match the expiry rule.");
  } finally {
    try {
      await cleanup(database);
    } catch (cleanupError) {
      // 回報並計為失敗，但不得掩蓋測試原本的錯誤。
      console.error("cleanup failed:", cleanupError.message);
      process.exitCode = process.exitCode || 1;
    } finally {
      await database.close();
    }
  }
}

// 若沒有同步屏障，兩筆交易經常碰巧一前一後執行，因而無法重現碰撞。屏障會讓每筆交易停在「此代碼是否已使用」的檢查，直到另一筆也抵達（或經過 600 毫秒）。這樣兩次檢查都會在任何一方插入前完成，
// 重現舊分配方式可能碰撞的區間。加上協調鎖後，第二筆交易在第一筆提交前甚至無法執行到該敘述，所以第一筆只會等到屏障逾時。
function withCodeCheckBarrier(database, timeoutMs = 600) {
  let waiting = null;
  const arrive = () => new Promise((resolve) => {
    if (waiting) {
      const partner = waiting;
      waiting = null;
      partner.release();
      resolve();
      return;
    }
    const entry = { release: resolve };
    waiting = entry;
    setTimeout(() => {
      if (waiting === entry) waiting = null;
      resolve();
    }, timeoutMs);
  });
  return {
    ...database,
    transaction: (operation) => database.transaction((transaction) => operation({
      ...transaction,
      query: async (sql, parameters) => {
        if (/FROM pickup_credentials\s+WHERE pickup_code = \$1/.test(sql)) await arrive();
        return transaction.query(sql, parameters);
      },
    })),
  };
}

async function createFixture(database) {
  const merchant = (await database.query(
    "SELECT user_id FROM merchant_users WHERE store_id = 'store-001' AND status = 'active' LIMIT 1",
  )).rows[0];
  const customer = (await database.query(`
    SELECT user_account.id FROM users user_account
    JOIN user_roles user_role ON user_role.user_id = user_account.id
    WHERE user_role.role = 'customer' AND user_role.status = 'active' AND user_account.status = 'active'
    ORDER BY user_account.id LIMIT 1
  `)).rows[0];
  assert.ok(merchant && customer, "a store-001 merchant and an active customer are required");

  const nowMs = Date.now();
  await database.transaction(async (transaction) => {
    for (const activity of Object.values(activities)) {
      const pickupStart = new Date(nowMs + activity.pickupStartOffset).toISOString();
      const pickupEnd = new Date(nowMs + activity.pickupEndOffset).toISOString();
      const startAt = new Date(nowMs - 7 * HOUR).toISOString();
      const deadlineAt = new Date(nowMs - 6 * HOUR).toISOString();
      await transaction.query(`
        INSERT INTO group_buy_activities (
          id, store_id, created_by_user_id, title, status, start_at, deadline_at, pickup_start_at, pickup_end_at,
          maximum_cups, withdrawal_lock_minutes, activity_seq, created_at, updated_at
        ) VALUES ($1, 'store-001', $2, 'Pickup concurrency proof', $3, $4, $5, $6, $7, 2, 30, 1, $4, $4)
      `, [activity.id, merchant.user_id, activity.status, startAt, deadlineAt, pickupStart, pickupEnd]);
      await transaction.query(`
        INSERT INTO orders (
          id, activity_id, customer_user_id, status, fallback_purchase_preference, total_cups, original_amount, final_amount,
          payment_status, authorization_status, merchant_acceptance_status, pickup_status, order_seq, submitted_at, updated_at
        ) VALUES ($1, $2, $3, 'submitted', 'decline_original_price', 1, 60, 60, 'captured', 'captured', 'accepted', $4, 1, $5, $5)
      `, [activity.orderId, activity.id, customer.id, activity.orderPickupStatus, new Date(nowMs).toISOString()]);
    }
  });
  return { merchantUserId: merchant.user_id };
}

async function cleanup(database) {
  await database.transaction(async (transaction) => {
    await transaction.query("DELETE FROM pickup_credentials WHERE order_id = ANY($1::text[])", [orderIds]);
    await transaction.query(
      "DELETE FROM status_history WHERE resource_type IN ('activity', 'pickup', 'order') AND resource_id = ANY($1::text[])",
      [[...activityIds, ...orderIds]],
    );
    await transaction.query(
      "DELETE FROM audit_logs WHERE resource_type IN ('activity', 'order') AND resource_id = ANY($1::text[])",
      [[...activityIds, ...orderIds]],
    );
    await transaction.query("DELETE FROM orders WHERE id = ANY($1::text[])", [orderIds]);
    await transaction.query("DELETE FROM group_buy_activities WHERE id = ANY($1::text[])", [activityIds]);
    await transaction.query("DELETE FROM operation_locks WHERE lock_key LIKE '%' || $1 || '%'", [proofId]);
  });
  const residue = (await database.query(
    "SELECT (SELECT COUNT(*)::integer FROM group_buy_activities WHERE id = ANY($1::text[])) AS n", [activityIds],
  )).rows[0].n;
  assert.equal(residue, 0, "cleanup left activities behind");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
