"use strict";

const { createRuntimeDatabaseAdapter } = require("..");

// 顧客確實以折扣價付款，且飲品仍可領取或已領取，訂單才算入「省下的金額」。
// - payment_status = 'captured' 表示確實收取了折扣後的 final_amount。
// pending/authorized/voided/failed 都沒有實際支付的最終價格可比較。方案 B 的自行回報退款（merchant_refund_marks，
// 2026-10-21）不會把狀態改回 'refunded'。先前由金流服務商執行的退款會反映在狀態上，而現在只有商家標記能表明已全額退款，因此下方用 EXISTS 排除全額退款的訂單。
// - status <> 'cancelled'，取消的訂單不算購買。
// - pickup_status <> expired，未領取的訂單仍維持 payment_status = 'captured'（不退款，
// 見 pickupCredentialRepository），但顧客沒有拿到飲品，因此沒有省下任何金額。
// - activity.status <> 'cancelled'，管理員可取消已結算的活動。
// 該流程會略過已請款訂單（merchantGroupBuyActivityCancelRepository），訂單仍維持已請款且永不逾期，但已無法取餐。
// 刻意不扣部分退款。退款是對問題的補償，團購折扣本身沒有改變，因此省下的金額仍為 original_amount - final_amount。
// 顧客訂單清單 API 採游標分頁，因此直接用 SQL 加總。若由手機加總單頁結果，會漏掉較早的訂單。
async function getCustomerSavingsSummaryPostgres(database, customerUserId) {
  const result = await database.query(`
    SELECT
      COALESCE(SUM(orders.original_amount - orders.final_amount), 0) AS total_saved_amount,
      COUNT(*) AS saved_order_count,
      COALESCE(SUM(orders.total_cups), 0) AS saved_cup_count
    FROM orders
    JOIN group_buy_activities activity ON activity.id = orders.activity_id
    WHERE orders.customer_user_id = $1
      AND orders.payment_status = 'captured'
      AND orders.status <> 'cancelled'
      AND orders.pickup_status IN ('not_ready', 'ready', 'picked_up')
      AND orders.final_amount IS NOT NULL
      AND orders.original_amount > orders.final_amount
      AND activity.status <> 'cancelled'
      AND orders.final_amount > COALESCE((
        SELECT SUM(mark.amount) FROM merchant_refund_marks mark
        WHERE mark.order_id = orders.id AND mark.status = 'active'
      ), 0)
  `, [customerUserId]);

  const row = result.rows[0] || {};
  return {
    totalSavedAmount: Number(row.total_saved_amount || 0),
    savedOrderCount: Number(row.saved_order_count || 0),
    savedCupCount: Number(row.saved_cup_count || 0),
  };
}

function createCustomerSavingsRepository(input = {}) {
  const ownsDatabase = !input.database;
  const database = input.database || createRuntimeDatabaseAdapter({ ...input, runtime: "postgres" });
  return {
    kind: "postgres",
    getSavingsSummary: (customerUserId) => getCustomerSavingsSummaryPostgres(database, customerUserId),
    close: async () => {
      if (ownsDatabase) await database.close();
    },
  };
}

module.exports = {
  createCustomerSavingsRepository,
};
