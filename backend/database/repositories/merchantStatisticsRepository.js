"use strict";

const { createRuntimeDatabaseAdapter } = require("..");

const TOP_DRINKS_LIMIT = 3;
// 約 2 個日曆月。刻意使用獨立常數，和 adminStatisticsRepository.js 的全平台 WEEKLY_TREND_WEEKS（=8）分開。這個區間同時用於商家自己的趨勢圖，
// 以及管理員深入查看單店時重用的查詢。這兩張圖都不會和全平台管理圖出現在同一頁，因此不必為了同頁一致而對齊區間（見 adminStatisticsRepository.js 對它的兩張圖須一致的說明）。原本為 13 週（約 3 個月），因為手機圖表的 13 根長條太擠而縮短。
const WEEKLY_TREND_WEEKS = 9;

// 以下所有數字共用一套門市銷售訂單定義，讓營收、折扣和熱門飲品都基於同一批訂單。
// - 訂單所屬活動必須來自這間門市。這是唯一的租戶邊界，$1 為該門市 ID。
// - payment_status = 'captured' 表示款項確實已收取。authorized/voided/failed 的訂單都沒有產生營收。
// 方案 B 自行回報退款（merchant_refund_marks，2026-10-21）即使退全額也不會改回 'refunded'，因此在下方從營收扣除這些標記的退款。
// - orders.status <> 'cancelled' 且 activity.status <> 'cancelled'。管理員可以取消已結算的活動，取消流程會略過已請款的訂單，
// 這些飲品卻不會製作，因此不計入銷售。
// 未領取的訂單（pickup_status 為 'expired'）仍計入，因為顧客已付款，依取餐規則不會自動退款，門市仍保有這筆款項。
const SALES_ORDER_FILTER = `
  activity.store_id = $1
  AND activity.status <> 'cancelled'
  AND orders.payment_status = 'captured'
  AND orders.status <> 'cancelled'
  AND orders.final_amount IS NOT NULL
`;

// 這是一間門市的統計。門市 ID 在進入此處前，路由已依呼叫端的權杖完成授權檢查。每項查詢都以此 ID 篩選，因此各門市只能看到自己的資料。
async function getStoreStatisticsPostgres(database, storeId) {
  const [salesResult, activityResult, drinksResult] = await Promise.all([
    // 部分或全額退款都會從營收扣除，因為款項已退回（見上方 SALES_ORDER_FILTER 的說明）。
    // 折扣依 original_amount - final_amount 計算，不受退款影響。
    // 訂單數和折扣總額仍計入全額退款訂單。是否調整這兩項指標仍待產品決策。此處只調整營收，見 docs/payment-rules-and-flow.md 的「退款」一節。
    // 此處有兩個獨立的退款來源，都會從營收扣除。merchant_refund_marks 是方案 B 的自行回報流程，永不變更 payment_status。
    // payment_refunds 則是仍在使用的管理員審核流程，部分退款也不會變更 payment_status，只有全額退款才會，而全額退款已由 SALES_ORDER_FILTER 排除。
    // 這裡對每筆訂單分別加總兩張表，再把金額相加。原本設計上，同一訂單不會在兩張表同時有資料，因此未使用 UNION。payment_refunds 是現已限管理員使用的舊流程，
    // merchant_refund_marks 是新的商家流程。
    database.query(`
      SELECT
        COUNT(*) AS order_count,
        COALESCE(SUM(orders.final_amount), 0) AS gross_revenue,
        COALESCE(SUM(mark_refund.refunded_amount), 0) + COALESCE(SUM(provider_refund.refunded_amount), 0) AS refund_total,
        COALESCE(SUM(orders.original_amount - orders.final_amount), 0) AS discount_given_total
      FROM orders
      JOIN group_buy_activities activity ON activity.id = orders.activity_id
      LEFT JOIN (
        SELECT order_id, SUM(amount) AS refunded_amount
        FROM merchant_refund_marks
        WHERE status = 'active'
        GROUP BY order_id
      ) mark_refund ON mark_refund.order_id = orders.id
      LEFT JOIN (
        SELECT order_id, SUM(refund_amount) AS refunded_amount
        FROM payment_refunds
        WHERE status = 'refunded'
        GROUP BY order_id
      ) provider_refund ON provider_refund.order_id = orders.id
      WHERE ${SALES_ORDER_FILTER}
    `, [storeId]),
    // 成功指達到第一級折扣門檻，且只統計已結算的團購。
    // 招募中的團購尚無結果，門市取消的團購也不會進入結算。
    // 結算後才取消的團購同樣排除，讓成功率與上方銷售數字使用相同的活動範圍。
    database.query(`
      SELECT
        COUNT(*) FILTER (WHERE settlement.outcome = 'qualified') AS qualified_count,
        COUNT(*) FILTER (WHERE settlement.outcome = 'failed') AS failed_count
      FROM activity_settlements settlement
      JOIN group_buy_activities activity ON activity.id = settlement.activity_id
      WHERE activity.store_id = $1
        AND activity.status <> 'cancelled'
    `, [storeId]),
    database.query(`
      SELECT item.item_name_snapshot AS name, SUM(item.quantity) AS cups
      FROM order_items item
      JOIN orders ON orders.id = item.order_id
      JOIN group_buy_activities activity ON activity.id = orders.activity_id
      WHERE ${SALES_ORDER_FILTER}
      GROUP BY item.item_name_snapshot
      ORDER BY cups DESC, name ASC
      LIMIT $2
    `, [storeId, TOP_DRINKS_LIMIT]),
  ]);

  const sales = salesResult.rows[0] || {};
  const activities = activityResult.rows[0] || {};
  const qualifiedActivityCount = Number(activities.qualified_count || 0);
  const settledActivityCount = qualifiedActivityCount + Number(activities.failed_count || 0);

  return {
    totalRevenue: Number(sales.gross_revenue || 0) - Number(sales.refund_total || 0),
    orderCount: Number(sales.order_count || 0),
    discountGivenTotal: Number(sales.discount_given_total || 0),
    settledActivityCount,
    qualifiedActivityCount,
    qualifiedRate: settledActivityCount > 0 ? qualifiedActivityCount / settledActivityCount : null,
    topDrinks: drinksResult.rows.map((row) => ({ name: row.name, cups: Number(row.cups) })),
  };
}

// 只查此門市最近 WEEKLY_TREND_WEEKS 週的資料。每個日曆週各一筆（Asia/Taipei，週一開始），並沿用上方的 SALES_ORDER_FILTER，
// 讓門市摘要和趨勢圖統計同一批訂單。week_series 先產生區間內每一週，再用 LEFT JOIN 接上實際訂單，因此沒有訂單的一週也會回傳值為零的資料列。
// 每週畫一根長條需要每週都有一筆資料，否則冷清的週次會直接從 X 軸消失。此處的營收和折扣不調整退款金額，因為退款可能與原訂單落在不同週，無法明確歸到單週。
// 只有 getStoreStatistics 的總計會扣除退款。
async function getStoreWeeklyTrendPostgres(database, storeId) {
  const result = await database.query(`
    WITH week_series AS (
      SELECT generate_series(
        date_trunc('week', now() AT TIME ZONE 'Asia/Taipei') - make_interval(weeks => $2::int - 1),
        date_trunc('week', now() AT TIME ZONE 'Asia/Taipei'),
        interval '1 week'
      ) AS week_start
    ),
    order_data AS (
      SELECT
        date_trunc('week', orders.submitted_at AT TIME ZONE 'Asia/Taipei') AS week_start,
        COUNT(*) AS order_count,
        COALESCE(SUM(orders.final_amount), 0) AS revenue,
        COALESCE(SUM(orders.original_amount - orders.final_amount), 0) AS discount_amount
      FROM orders
      JOIN group_buy_activities activity ON activity.id = orders.activity_id
      WHERE ${SALES_ORDER_FILTER}
        -- Deliberately NOT "date_trunc('week', now() AT TIME ZONE 'Asia/Taipei') - make_interval(...)"
        -- here: that expression is a naive timestamp (AT TIME ZONE strips the zone), and comparing a
        -- naive timestamp to submitted_at (timestamptz) makes Postgres cast it back using the
        -- session's own timezone (UTC on Azure), not Asia/Taipei -- silently shifting the boundary by
        -- the UTC+8 offset and dropping real orders from the oldest week. Comparing two timestamptz
        -- values instead (like adminStatisticsRepository.js's getWeeklyTrendPostgres/getCustomerRetentionPostgres
        -- already do) has no such ambiguity; using the full week count here (not $2 - 1) makes this
        -- boundary a few days earlier than week_series' own earliest row needs, which is fine since
        -- order_data rows that fall outside week_series just don't match anything in the LEFT JOIN below.
        AND orders.submitted_at >= now() - make_interval(weeks => $2::int)
      GROUP BY 1
    )
    SELECT
      to_char(week_series.week_start, 'YYYY-MM-DD') AS week_start,
      COALESCE(order_data.order_count, 0) AS order_count,
      COALESCE(order_data.revenue, 0) AS revenue,
      COALESCE(order_data.discount_amount, 0) AS discount_amount
    FROM week_series
    LEFT JOIN order_data ON order_data.week_start = week_series.week_start
    ORDER BY week_series.week_start
  `, [storeId, WEEKLY_TREND_WEEKS]);

  return result.rows.map((row) => ({
    weekStart: row.week_start,
    orderCount: Number(row.order_count),
    revenue: Number(row.revenue),
    discountAmount: Number(row.discount_amount),
  }));
}

function createMerchantStatisticsRepository(input = {}) {
  const ownsDatabase = !input.database;
  const database = input.database || createRuntimeDatabaseAdapter({ ...input, runtime: "postgres" });
  return {
    kind: "postgres",
    getStoreStatistics: (storeId) => getStoreStatisticsPostgres(database, storeId),
    getStoreWeeklyTrend: (storeId) => getStoreWeeklyTrendPostgres(database, storeId),
    close: async () => {
      if (ownsDatabase) await database.close();
    },
  };
}

module.exports = {
  createMerchantStatisticsRepository,
};
