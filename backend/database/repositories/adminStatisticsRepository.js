"use strict";

const { createRuntimeDatabaseAdapter } = require("..");

// 仍處於 draft/recruiting 的活動尚無結果，因此不列入成功率的分母。若把尚未結束的活動算進去，成功率會被低估。
const SUCCESSFUL_ACTIVITY_STATUSES = ["confirmed", "ordering", "ready_for_pickup", "completed"];
const UNSUCCESSFUL_ACTIVITY_STATUSES = ["failed", "cancelled"];
const TOP_STORES_LIMIT = 10;
const WEEKLY_TREND_WEEKS = 8;

// 下列週次和時段分組一律使用 Asia/Taipei 當地時間。Azure 託管的 PostgreSQL 預設採 UTC，
// 但管理員查看「顧客活躍時段」時，需要的是台灣顧客和門市的當地時間。

function createAdminStatisticsRepository(input = {}) {
  const ownsDatabase = !input.database;
  const database = input.database || createRuntimeDatabaseAdapter({ ...input, runtime: "postgres" });
  return {
    kind: "postgres",
    getBasicStatistics: () => getBasicStatisticsPostgres(database),
    getWeeklyTrend: () => getWeeklyTrendPostgres(database),
    getPeakHours: () => getPeakHoursPostgres(database),
    getCustomerRetention: () => getCustomerRetentionPostgres(database),
    close: async () => {
      if (ownsDatabase) await database.close();
    },
  };
}

async function getBasicStatisticsPostgres(database) {
  const [activityResult, orderResult, topStoresResult] = await Promise.all([
    database.query(`
      SELECT
        COUNT(*) FILTER (WHERE status = ANY($1::text[])) AS successful_count,
        COUNT(*) FILTER (WHERE status = ANY($2::text[])) AS unsuccessful_count,
        COUNT(*) AS total_count
      FROM group_buy_activities
    `, [SUCCESSFUL_ACTIVITY_STATUSES, UNSUCCESSFUL_ACTIVITY_STATUSES]),
    // total_revenue 會扣除兩種不會把 payment_status 從 'captured' 改回其他狀態的退款。這兩種來源是 merchant_refund_marks（方案 B，
    // 由商家自行回報）和仍在使用的管理員審核 payment_refunds 流程。兩者分別加總再合併，
    // 沿用 merchantStatisticsRepository.js 的 getStoreStatisticsPostgres 計算單一門市營收的方法。
    // average_order_value 刻意不扣退款，因為它描述已請款訂單的金額分布，日後退掉其中一筆也不會改變該筆訂單的原始金額。
    database.query(`
      SELECT
        COUNT(*) AS total_orders,
        COUNT(*) FILTER (WHERE payment_status = 'captured') AS captured_orders,
        COUNT(*) FILTER (WHERE status = 'cancelled') AS cancelled_orders,
        COALESCE(SUM(orders.final_amount) FILTER (WHERE orders.payment_status = 'captured'), 0)
          - COALESCE(SUM(mark_refund.refunded_amount) FILTER (WHERE orders.payment_status = 'captured'), 0)
          - COALESCE(SUM(provider_refund.refunded_amount) FILTER (WHERE orders.payment_status = 'captured'), 0)
          AS total_revenue,
        COALESCE(AVG(orders.final_amount) FILTER (WHERE orders.payment_status = 'captured'), 0) AS average_order_value
      FROM orders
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
    `),
    // 逐間門市沿用上面的退款扣除方式。
    database.query(`
      SELECT
        store_record.id,
        store_record.name,
        COUNT(DISTINCT activity.id) AS activity_count,
        COUNT(order_record.id) FILTER (WHERE order_record.payment_status = 'captured') AS captured_order_count,
        COALESCE(SUM(order_record.final_amount) FILTER (WHERE order_record.payment_status = 'captured'), 0)
          - COALESCE(SUM(mark_refund.refunded_amount) FILTER (WHERE order_record.payment_status = 'captured'), 0)
          - COALESCE(SUM(provider_refund.refunded_amount) FILTER (WHERE order_record.payment_status = 'captured'), 0)
          AS revenue
      FROM stores store_record
      JOIN group_buy_activities activity ON activity.store_id = store_record.id
      LEFT JOIN orders order_record ON order_record.activity_id = activity.id
      LEFT JOIN (
        SELECT order_id, SUM(amount) AS refunded_amount
        FROM merchant_refund_marks
        WHERE status = 'active'
        GROUP BY order_id
      ) mark_refund ON mark_refund.order_id = order_record.id
      LEFT JOIN (
        SELECT order_id, SUM(refund_amount) AS refunded_amount
        FROM payment_refunds
        WHERE status = 'refunded'
        GROUP BY order_id
      ) provider_refund ON provider_refund.order_id = order_record.id
      GROUP BY store_record.id, store_record.name
      ORDER BY revenue DESC, activity_count DESC
      LIMIT $1
    `, [TOP_STORES_LIMIT]),
  ]);

  const activityRow = activityResult.rows[0];
  const resolvedActivityCount = Number(activityRow.successful_count) + Number(activityRow.unsuccessful_count);
  const orderRow = orderResult.rows[0];

  return {
    activities: {
      totalCount: Number(activityRow.total_count),
      successfulCount: Number(activityRow.successful_count),
      unsuccessfulCount: Number(activityRow.unsuccessful_count),
      successRate: resolvedActivityCount > 0
        ? Number(activityRow.successful_count) / resolvedActivityCount
        : null,
    },
    orders: {
      totalOrders: Number(orderRow.total_orders),
      capturedOrders: Number(orderRow.captured_orders),
      cancelledOrders: Number(orderRow.cancelled_orders),
      totalRevenue: Number(orderRow.total_revenue),
      averageOrderValue: Math.round(Number(orderRow.average_order_value)),
    },
    topStores: topStoresResult.rows.map((row) => ({
      id: row.id,
      name: row.name,
      activityCount: Number(row.activity_count),
      capturedOrderCount: Number(row.captured_order_count),
      revenue: Number(row.revenue),
    })),
  };
}

// 最近 WEEKLY_TREND_WEEKS 週，每個日曆週各一筆（Asia/Taipei，週一開始）。
// revenue 和 discountAmount 沿用 getBasicStatistics 的規則，只計已請款訂單。discountAmount 是這些訂單的原價減實付金額。
async function getWeeklyTrendPostgres(database) {
  const result = await database.query(`
    SELECT
      to_char(date_trunc('week', submitted_at AT TIME ZONE 'Asia/Taipei'), 'YYYY-MM-DD') AS week_start,
      COUNT(*) FILTER (WHERE payment_status = 'captured') AS order_count,
      COALESCE(SUM(final_amount) FILTER (WHERE payment_status = 'captured'), 0) AS revenue,
      COALESCE(SUM(original_amount - final_amount) FILTER (WHERE payment_status = 'captured'), 0) AS discount_amount
    FROM orders
    WHERE submitted_at >= now() - make_interval(weeks => $1::int)
    GROUP BY 1
    ORDER BY 1
  `, [WEEKLY_TREND_WEEKS]);

  return result.rows.map((row) => ({
    weekStart: row.week_start,
    orderCount: Number(row.order_count),
    revenue: Number(row.revenue),
    discountAmount: Number(row.discount_amount),
  }));
}

// 一天的每個小時（0–23）都會填入，即使該時段從未有訂單送出。無論最後結果如何（captured、cancelled 等），每筆訂單都列入。這項指標衡量顧客實際下單的時間，日後取消也不會抹去這項行為。
async function getPeakHoursPostgres(database) {
  const result = await database.query(`
    SELECT
      EXTRACT(HOUR FROM submitted_at AT TIME ZONE 'Asia/Taipei')::int AS hour_of_day,
      COUNT(*) AS order_count
    FROM orders
    GROUP BY 1
    ORDER BY 1
  `);

  const countByHour = new Map(result.rows.map((row) => [Number(row.hour_of_day), Number(row.order_count)]));
  return Array.from({ length: 24 }, (_, hour) => ({ hour, orderCount: countByHour.get(hour) ?? 0 }));
}

// 「回購」和「回流」在此指同一件事，即顧客有不只一筆符合條件的訂單。此處刻意比上面的 getBasicStatisticsPostgres 的 captured_orders 和 getWeeklyTrendPostgres 的 order_count 更嚴格，這兩項只要求 payment_status = 'captured'，不排除特定狀態。衡量顧客是否真的回流時，活動日後取消的訂單不列入。平台整體營收與訂單數則依各自的統計目的，仍將這些訂單列為已請款。
const QUALIFYING_RETENTION_ORDER_FILTER = "payment_status = 'captured' AND status <> 'cancelled'";

async function getCustomerRetentionPostgres(database) {
  const [overallResult, weeklyResult] = await Promise.all([
    database.query(`
      SELECT
        COUNT(*) AS total_customers,
        COUNT(*) FILTER (WHERE order_count >= 2) AS repeat_customers
      FROM (
        SELECT customer_user_id, COUNT(*) AS order_count
        FROM orders
        WHERE ${QUALIFYING_RETENTION_ORDER_FILTER}
        GROUP BY customer_user_id
      ) per_customer
    `),
    // first_week 是依顧客完整下單紀錄計算的視窗函式，包含所有符合資格的資料，未先套用下方週數範圍。
    // 幾個月前初次下單、本週再下單的顧客，應算回購。
    // 先算完 first_week，才在外層 WHERE 篩選範圍。外層使用與 getWeeklyTrendPostgres 相同的 submitted_at 範圍，
    // 因此管理後台的兩張「近 8 週」圖表涵蓋相同週次。
    database.query(`
      WITH qualifying_orders AS (
        SELECT
          customer_user_id,
          submitted_at,
          date_trunc('week', submitted_at AT TIME ZONE 'Asia/Taipei') AS week_start,
          MIN(date_trunc('week', submitted_at AT TIME ZONE 'Asia/Taipei'))
            OVER (PARTITION BY customer_user_id) AS first_week
        FROM orders
        WHERE ${QUALIFYING_RETENTION_ORDER_FILTER}
      )
      SELECT
        to_char(week_start, 'YYYY-MM-DD') AS week_start,
        COUNT(DISTINCT customer_user_id) AS active_customer_count,
        COUNT(DISTINCT customer_user_id) FILTER (WHERE week_start > first_week) AS returning_customer_count
      FROM qualifying_orders
      WHERE submitted_at >= now() - make_interval(weeks => $1::int)
      GROUP BY week_start
      ORDER BY week_start
    `, [WEEKLY_TREND_WEEKS]),
  ]);

  const overallRow = overallResult.rows[0];
  const totalCustomers = Number(overallRow.total_customers);
  const repeatCustomers = Number(overallRow.repeat_customers);

  return {
    repeatPurchaseRate: totalCustomers > 0 ? repeatCustomers / totalCustomers : null,
    totalCustomers,
    repeatCustomers,
    weeklyReturning: weeklyResult.rows.map((row) => {
      const activeCustomerCount = Number(row.active_customer_count);
      const returningCustomerCount = Number(row.returning_customer_count);
      return {
        weekStart: row.week_start,
        activeCustomerCount,
        returningCustomerCount,
        returningRate: returningCustomerCount / activeCustomerCount,
      };
    }),
  };
}

module.exports = {
  createAdminStatisticsRepository,
};
