"use strict";

// 使用真實 PostgreSQL 驗證管理員的每週趨勢、尖峰時段、顧客留存與基本統計查詢，確認分組與淨額計算正確。
// 這些查詢會彙總所有 orders 和 customers（與商家／顧客統計的 repository 不同，沒有個別商家 ID 可限定測試資料範圍），因此無法在共用開發資料庫上斷言精確總數。
// 測試會在插入已知測試資料前後各執行一次查詢，驗證兩者的差值。
//
// 下方的基本統計營收差值只驗證 merchant_refund_marks 的聯結。payment_refunds 採用相同的聯結方式，
// merchantStatisticsRepository.js 的冒煙測試已使用真實 payment_refunds 記錄驗證過（要建立這些測試資料，
// 需備齊 payment_captures 和 payment_authorizations 的關聯記錄）。在這裡重測只會重複驗證同一個聯結。
// 詳見 docs/AI-security-review-log.md 2026-10-22。

const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { createRuntimeDatabaseAdapter } = require("../backend/database");
const { createAdminStatisticsRepository } = require("../backend/database/repositories/adminStatisticsRepository");

const proofId = randomUUID();
const merchantId = `merchant-admin-stats-proof-${proofId}`;
const storeId = `store-admin-stats-proof-${proofId}`;

// 取得台北當地的今日日期，全程不讓 Date 值經過這台機器的本機時區。先加 8 小時，再讀取 UTC 欄位。下方測試資料的時間戳記採用同樣做法，
// repository 中的 AT TIME ZONE 'Asia/Taipei' 也是出於同樣考量。
function taipeiTodayDateString() {
  const shifted = new Date(Date.now() + 8 * 60 * 60 * 1000);
  return formatUtcDateOnly(shifted);
}

// 下方只處理「YYYY-MM-DD」日期的輔助函式共用這段邏輯，各自只需指定天數偏移，無須重寫剖析與格式化。全程使用 Date.UTC 和 getUTC*，所以結果不受本機時區影響。
function parseUtcDateOnly(dateString) {
  const [year, month, day] = dateString.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day));
}
function formatUtcDateOnly(date) {
  return date.toISOString().slice(0, 10);
}

// 取得指定「YYYY-MM-DD」日期所在週的星期一（ISO 週起始日），與 PostgreSQL 的 date_trunc('week', ...) 一致。
function isoWeekStart(dateString) {
  const date = parseUtcDateOnly(dateString);
  const isoDayOfWeek = date.getUTCDay() === 0 ? 7 : date.getUTCDay(); // 1 代表週一，7 代表週日。
  date.setUTCDate(date.getUTCDate() - (isoDayOfWeek - 1));
  return formatUtcDateOnly(date);
}

function taipeiInstant(dateString, hour, minute) {
  return `${dateString}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:00+08:00`;
}

// 取得指定「YYYY-MM-DD」日期往前 N 週的日期。
function taipeiDateWeeksAgo(dateString, weeks) {
  const date = parseUtcDateOnly(dateString);
  date.setUTCDate(date.getUTCDate() - weeks * 7);
  return formatUtcDateOnly(date);
}

const todayTaipei = taipeiTodayDateString();
const targetWeekStart = isoWeekStart(todayTaipei);

// order-a 已請款，落在 9 時。order-b 同樣落在 9 時，只授權且從未請款，必須納入尖峰時段總數，且不得計入每週營收或 orderCount。order-c 已取消，
// 落在另一時段（22 時），仍須納入尖峰時段（原因見 getPeakHoursPostgres），且不得計入營收。
const orders = [
  { key: "captured", activitySuffix: "a", status: "completed", payment: "captured", pickup: "picked_up", cups: 2, original: 100, final: 70, hour: 9, minute: 15 },
  { key: "authorized-only", activitySuffix: "b", status: "locked", payment: "authorized", pickup: "not_ready", cups: 1, original: 50, final: null, hour: 9, minute: 45 },
  { key: "cancelled", activitySuffix: "c", status: "cancelled", payment: "pending", pickup: "cancelled", cups: 1, original: 40, final: null, hour: 22, minute: 30 },
].map((fixture) => ({
  ...fixture,
  orderId: `order-admin-stats-proof-${fixture.key}-${proofId}`,
  activityId: `activity-admin-stats-proof-${fixture.activitySuffix}-${proofId}`,
  submittedAt: taipeiInstant(todayTaipei, fixture.hour, fixture.minute),
}));

// 建立三位全新的臨時顧客，他們的完整訂單紀錄都由此測試建立。
//  「new」只在本週下過一單，本週不得計為回訪。
//  「returning-recent」在 3 週前下過單，位於 8 週趨勢區間內，本週再度下單。
//  「returning-old」在 20 週前下過單，位於區間外，本週再度下單。若 first_week 只根據區間內的訂單計算，沒有查完整訂單紀錄，
// 這個案例就會在沒有錯誤訊息的情況下算錯（見 getCustomerRetentionPostgres 的註解）。
//  兩位回訪顧客本週都必須計為回訪，只有「new」不算。
const retentionCustomers = ["new", "returning-recent", "returning-old"].map((key) => ({
  key,
  userId: `user-admin-stats-proof-${key}-${proofId}`,
}));
const retentionOrders = [
  { key: "retention-new-current", customerKey: "new", activitySuffix: "rn", weeksAgo: 0, hour: 10, minute: 0 },
  { key: "retention-returning-recent-past", customerKey: "returning-recent", activitySuffix: "rrp", weeksAgo: 3, hour: 10, minute: 0 },
  { key: "retention-returning-recent-current", customerKey: "returning-recent", activitySuffix: "rrc", weeksAgo: 0, hour: 11, minute: 0 },
  { key: "retention-returning-old-past", customerKey: "returning-old", activitySuffix: "rop", weeksAgo: 20, hour: 10, minute: 0 },
  { key: "retention-returning-old-current", customerKey: "returning-old", activitySuffix: "roc", weeksAgo: 0, hour: 12, minute: 0 },
].map((fixture) => ({
  ...fixture,
  orderId: `order-admin-stats-proof-${fixture.key}-${proofId}`,
  activityId: `activity-admin-stats-proof-${fixture.activitySuffix}-${proofId}`,
  submittedAt: taipeiInstant(taipeiDateWeeksAgo(todayTaipei, fixture.weeksAgo), fixture.hour, fixture.minute),
}));

async function main() {
  if (!process.env.DATABASE_URL) {
    console.log("PostgreSQL admin statistics smoke skipped: DATABASE_URL is not set.");
    return;
  }
  const database = createRuntimeDatabaseAdapter({ runtime: "postgres" });
  const repository = createAdminStatisticsRepository({ database });
  try {
    const before = await readRelevantBuckets(repository);
    const sharedCustomer = await getSharedCustomerPriorState(database);
    await createFixture(database);
    const after = await readRelevantBuckets(repository);

    // 這組測試資料中，每筆已請款訂單都會增加全平台的營收。orders[0]（「captured」，
    // final_amount 為 70）加上 5 筆 retentionOrders（每筆 final_amount 為 50，狀態皆為 'captured'），總額為 320。
    // orders[0] 另有一筆有效的 20 元 merchant_refund_mark，因此淨額差值必須是 320 - 20 = 300。
    assert.equal(
      after.totalRevenue - before.totalRevenue, 300,
      "total revenue must net out the active merchant_refund_marks row against the captured order",
    );

    // 本週也包含留存測試中本週送出的 3 筆訂單（見下方 retentionOrders）。每筆都已請款，original=final=50（無折扣）。因此，除了尖峰時段測試本身的已請款訂單，
    // 還要再加 3 筆訂單、150 元營收，折扣增加 0 元。
    assert.deepEqual(
      { orderCount: after.week.orderCount - before.week.orderCount, revenue: after.week.revenue - before.week.revenue, discountAmount: after.week.discountAmount - before.week.discountAmount },
      { orderCount: 4, revenue: 220, discountAmount: 30 },
      "only captured orders should move the week bucket, by their own original-minus-final discount",
    );
    assert.equal(after.hour9 - before.hour9, 2, "both hour-9 orders should count toward peak hours regardless of payment status");
    assert.equal(after.hour22 - before.hour22, 1, "the cancelled hour-22 order should still count toward peak hours");

    // createFixture 也會為原有的共用顧客新增一筆本週訂單（檔案前段的「captured」測試訂單，沿用於尖峰時段和每週趨勢測試）。下方各差值除了計入 3 位全新的留存測試顧客，
    // 也會納入這位共用顧客事先算出的精確貢獻值（見 getSharedCustomerPriorState 的註解），避免固定數值受到該顧客在這個資料庫的既有紀錄影響。
    assert.equal(
      after.retention.totalCustomers - before.retention.totalCustomers,
      3 + (sharedCustomer.priorOrderCount === 0 ? 1 : 0),
      "the 3 brand-new retention customers, plus the shared customer only if this is their first-ever order",
    );
    assert.equal(
      after.retention.repeatCustomers - before.retention.repeatCustomers,
      2 + (sharedCustomer.priorOrderCount === 1 ? 1 : 0),
      "the 2 retention customers with 2+ orders, plus the shared customer only if this order is their 2nd ever",
    );
    assert.equal(
      after.retention.week.activeCustomerCount - before.retention.week.activeCustomerCount,
      3 + (sharedCustomer.alreadyActiveThisWeek ? 0 : 1),
      "the 3 retention customers, plus the shared customer only if they weren't already active this week",
    );
    assert.equal(
      after.retention.week.returningCustomerCount - before.retention.week.returningCustomerCount,
      // 與上方的 activeCustomerCount 分支相同，只有當本次測試才讓共用顧客成為本週活躍顧客（alreadyActiveThisWeek 為 false）時，
      // 這位顧客才會增加本週的回訪人數。若測試執行前就有本週訂單，他已在插入前的快照裡算過（他當週既有回訪也有活動），所以新增這一單的貢獻是 0。單看 alreadyReturning 無法判定。
      2 + (sharedCustomer.alreadyReturning && !sharedCustomer.alreadyActiveThisWeek ? 1 : 0),
      "the recent-returning and old-returning customers must count as returning this week -- " +
      "the old-returning case in particular proves first_week looked past the 8-week trend window",
    );

    console.log(`PostgreSQL admin statistics proof passed (week ${targetWeekStart}, hours 9 & 22).`);
  } finally {
    await cleanup(database);
    await database.close();
  }
}

async function readRelevantBuckets(repository) {
  const [weeklyTrend, peakHours, retention, basicStatistics] = await Promise.all([
    repository.getWeeklyTrend(), repository.getPeakHours(), repository.getCustomerRetention(),
    repository.getBasicStatistics(),
  ]);
  const week = weeklyTrend.find((row) => row.weekStart === targetWeekStart) ?? { orderCount: 0, revenue: 0, discountAmount: 0 };
  const retentionWeek = retention.weeklyReturning.find((row) => row.weekStart === targetWeekStart)
    ?? { activeCustomerCount: 0, returningCustomerCount: 0 };
  return {
    week,
    hour9: peakHours[9].orderCount,
    hour22: peakHours[22].orderCount,
    retention: {
      totalCustomers: retention.totalCustomers,
      repeatCustomers: retention.repeatCustomers,
      week: retentionWeek,
    },
    totalRevenue: basicStatistics.orders.totalRevenue,
  };
}

// 沿用 createFixture 為 customerId 挑選一位活躍顧客時使用的確定性查詢，
// 讓 wasSharedCustomerAlreadyReturning 與 createFixture 指向同一位顧客。
async function selectSharedCustomerId(database) {
  const result = await database.query(`
    SELECT user_account.id
    FROM users user_account
    JOIN user_roles user_role ON user_role.user_id = user_account.id
    WHERE user_role.role = 'customer' AND user_role.status = 'active' AND user_account.status = 'active'
    ORDER BY user_account.id
    LIMIT 1
  `);
  assert.ok(result.rows[0]?.id, "An active PostgreSQL customer is required");
  return result.rows[0].id;
}

// 先查出共用顧客在執行 createFixture 前符合條件的訂單狀態，讓下方每個斷言都能精確比對，無須假設這是沒有歷史的新顧客。
// createFixture 也會以同一位顧客建立既有測試中的「captured」訂單（本週送出），因此這筆新增訂單對留存各項差值的貢獻取決於原先的狀態。
//  - priorOrderCount 0 → 新單讓他首次納入 totalCustomers（+1），但總共只有 1 筆訂單，還不算回購顧客。
//  - priorOrderCount 1 → 原本就納入 totalCustomers（+0），新單是第 2 筆訂單，因此首次成為回購顧客（repeatCustomers +1）。
//  - priorOrderCount >= 2 → 原本就已計入兩項指標（兩者皆 +0）。
//  - alreadyActiveThisWeek → 執行前在目標週是否已有符合條件的訂單，用來判斷新單是否影響本週的 activeCustomerCount（已活躍 +0，否則 +1）。
//  - alreadyReturning → 在目標週之前是否已有符合條件的訂單，用來判斷新單是否也讓他計為本週回訪顧客。
async function getSharedCustomerPriorState(database) {
  const customerId = await selectSharedCustomerId(database);
  const result = await database.query(`
    SELECT
      COUNT(*)::int AS prior_order_count,
      COUNT(*) FILTER (
        WHERE date_trunc('week', submitted_at AT TIME ZONE 'Asia/Taipei') = $2::date
      ) > 0 AS already_active_this_week,
      COUNT(*) FILTER (
        WHERE date_trunc('week', submitted_at AT TIME ZONE 'Asia/Taipei') < $2::date
      ) > 0 AS already_returning
    FROM orders
    WHERE customer_user_id = $1 AND payment_status = 'captured' AND status <> 'cancelled'
  `, [customerId, targetWeekStart]);
  const row = result.rows[0];
  return {
    priorOrderCount: row.prior_order_count,
    alreadyActiveThisWeek: row.already_active_this_week,
    alreadyReturning: row.already_returning,
  };
}

async function createFixture(database) {
  const [customerId, creator] = await Promise.all([
    selectSharedCustomerId(database),
    database.query("SELECT user_id FROM merchant_users WHERE status = 'active' LIMIT 1"),
  ]);
  assert.ok(creator.rows[0]?.user_id, "An active merchant user is required");
  const creatorId = creator.rows[0].user_id;
  const now = new Date();
  const iso = (offsetMinutes) => new Date(now.getTime() + offsetMinutes * 60_000).toISOString();

  await database.transaction(async (transaction) => {
    await transaction.query(
      "INSERT INTO merchants (id, name, status, created_at, updated_at) VALUES ($1, $2, 'active', $3, $3)",
      [merchantId, `Admin stats proof merchant ${proofId}`, iso(0)],
    );
    // 設為 'closed'，讓這間商家在短暫存在的幾秒內都不會出現在 App 的任何畫面。
    await transaction.query(`
      INSERT INTO stores (id, merchant_id, name, address, phone, business_status, latitude, longitude, created_at, updated_at)
      VALUES ($1, $2, $3, 'test address', NULL, 'closed', 24.0, 120.0, $4, $4)
    `, [storeId, merchantId, `Admin stats proof store`, iso(0)]);

    for (const fixture of orders) {
      // 把截止時間設在很久以後，避免執行中的後端排程在測試途中處理這些資料。
      await transaction.query(`
        INSERT INTO group_buy_activities (
          id, store_id, created_by_user_id, title, status,
          start_at, deadline_at, pickup_start_at, pickup_end_at,
          maximum_cups, withdrawal_lock_minutes, activity_seq, created_at, updated_at
        ) VALUES ($1, $2, $3, $4, 'completed', $5, $6, $7, $8, 100, 30, 1, $5, $5)
      `, [fixture.activityId, storeId, creatorId, `Admin stats proof ${fixture.key}`,
        iso(-120), iso(43200), iso(43260), iso(43320)]);
      await transaction.query(`
        INSERT INTO orders (
          id, activity_id, customer_user_id, status, fallback_purchase_preference,
          total_cups, original_amount, final_amount, payment_status,
          authorization_status, merchant_acceptance_status, pickup_status,
          order_seq, submitted_at, updated_at
        ) VALUES ($1, $2, $3, $4, 'decline_original_price', $5, $6, $7, $8,
                  'authorized', 'accepted', $9, 1, $10, $10)
      `, [fixture.orderId, fixture.activityId, customerId, fixture.status, fixture.cups,
        fixture.original, fixture.final, fixture.payment, fixture.pickup, fixture.submittedAt]);
    }

    // 將「captured」訂單（final_amount 為 70）中的 20 元標記為已退款，確認 getBasicStatistics 會在營收中扣除這筆退款，計入訂單的淨額。
    await transaction.query(`
      INSERT INTO merchant_refund_marks (
        id, order_id, store_id, marked_by_user_id, amount, reason, status, idempotency_key, created_at, updated_at
      ) VALUES ($1, $2, $3, $4, 20, 'admin stats proof refund', 'active', $5, $6, $6)
    `, [`refund-mark-admin-stats-proof-${proofId}`, orders[0].orderId, storeId, creatorId, `admin-stats-proof-${proofId}`, iso(0)]);

    for (const customer of retentionCustomers) {
      await transaction.query(
        "INSERT INTO users (id, display_name, status, created_at, updated_at) VALUES ($1, $2, 'active', $3, $3)",
        [customer.userId, `Admin stats proof customer ${customer.key}`, iso(0)],
      );
    }
    const retentionCustomerByKey = new Map(retentionCustomers.map((customer) => [customer.key, customer.userId]));
    for (const fixture of retentionOrders) {
      await transaction.query(`
        INSERT INTO group_buy_activities (
          id, store_id, created_by_user_id, title, status,
          start_at, deadline_at, pickup_start_at, pickup_end_at,
          maximum_cups, withdrawal_lock_minutes, activity_seq, created_at, updated_at
        ) VALUES ($1, $2, $3, $4, 'completed', $5, $6, $7, $8, 100, 30, 1, $5, $5)
      `, [fixture.activityId, storeId, creatorId, `Admin stats proof ${fixture.key}`,
        iso(-120), iso(43200), iso(43260), iso(43320)]);
      await transaction.query(`
        INSERT INTO orders (
          id, activity_id, customer_user_id, status, fallback_purchase_preference,
          total_cups, original_amount, final_amount, payment_status,
          authorization_status, merchant_acceptance_status, pickup_status,
          order_seq, submitted_at, updated_at
        ) VALUES ($1, $2, $3, 'completed', 'decline_original_price', 1, 50, 50, 'captured',
                  'authorized', 'accepted', 'picked_up', 1, $4, $4)
      `, [fixture.orderId, fixture.activityId, retentionCustomerByKey.get(fixture.customerKey), fixture.submittedAt]);
    }
  });
}

async function cleanup(database) {
  const orderIds = [...orders, ...retentionOrders].map((fixture) => fixture.orderId);
  const activityIds = [...orders, ...retentionOrders].map((fixture) => fixture.activityId);
  const customerIds = retentionCustomers.map((customer) => customer.userId);
  const refundMarkId = `refund-mark-admin-stats-proof-${proofId}`;
  await database.transaction(async (transaction) => {
    await transaction.query("DELETE FROM merchant_refund_marks WHERE id = $1", [refundMarkId]);
    await transaction.query("DELETE FROM orders WHERE id = ANY($1::text[])", [orderIds]);
    await transaction.query("DELETE FROM group_buy_activities WHERE id = ANY($1::text[])", [activityIds]);
    await transaction.query("DELETE FROM stores WHERE id = $1", [storeId]);
    await transaction.query("DELETE FROM merchants WHERE id = $1", [merchantId]);
    await transaction.query("DELETE FROM users WHERE id = ANY($1::text[])", [customerIds]);
  });
  const residue = await database.query(`
    SELECT
      (SELECT COUNT(*)::integer FROM merchant_refund_marks WHERE id = $6) AS refund_mark_count,
      (SELECT COUNT(*)::integer FROM orders WHERE id = ANY($1::text[])) AS order_count,
      (SELECT COUNT(*)::integer FROM group_buy_activities WHERE id = ANY($2::text[])) AS activity_count,
      (SELECT COUNT(*)::integer FROM stores WHERE id = $3) AS store_count,
      (SELECT COUNT(*)::integer FROM merchants WHERE id = $4) AS merchant_count,
      (SELECT COUNT(*)::integer FROM users WHERE id = ANY($5::text[])) AS customer_count
  `, [orderIds, activityIds, storeId, merchantId, customerIds, refundMarkId]);
  assert.deepEqual(residue.rows[0], { refund_mark_count: 0, order_count: 0, activity_count: 0, store_count: 0, merchant_count: 0, customer_count: 0 });
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
