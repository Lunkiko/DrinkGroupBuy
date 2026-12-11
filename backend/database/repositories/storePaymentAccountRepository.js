"use strict";

const { randomUUID } = require("node:crypto");
const { createRuntimeDatabaseAdapter } = require("..");

// 多通路 LINE Pay 帳號（2026-10-22）從一開始就只支援 PostgreSQL，
// 理由和 merchantApplicationRepository.js 及 merchantRefundMarkRepository.js 相同。此資料表為新功能所建立，
// 專案執行環境也已永久切換到 PostgreSQL。
function createStorePaymentAccountRepository(input = {}) {
  const ownsDatabase = !input.database;
  const database = input.database || createRuntimeDatabaseAdapter({ ...input, runtime: "postgres" });
  return {
    kind: "postgres",
    getOrderStoreId: (value) => getOrderStoreIdPostgres(database, value),
    getActiveAccountForStore: (value) => getActiveAccountForStorePostgres(database, value),
    upsertAccount: (value) => upsertAccountPostgres(database, value),
    close: async () => {
      if (ownsDatabase) await database.close();
    },
  };
}

async function getOrderStoreIdPostgres(database, { orderId }) {
  const result = await database.query(`
    SELECT activity.store_id AS store_id
    FROM orders
    JOIN group_buy_activities activity ON activity.id = orders.activity_id
    WHERE orders.id = $1
  `, [orderId]);
  return result.rows[0]?.store_id || null;
}

// 門市沒有這個金流服務商的有效帳號時回傳 null。呼叫端 linePayService.js 的 resolveLinePayAccountOverrides 會將 null 視為沿用共用的 LINE_PAY_CHANNEL_ID/SECRET 環境變數。推出功能時，大多數門市還沒有資料列，在門市被明確配置專屬帳號前，現有和未來的訂單都必須能繼續使用共用帳號。
async function getActiveAccountForStorePostgres(database, { storeId, provider }) {
  const result = await database.query(`
    SELECT channel_id, channel_secret
    FROM store_payment_accounts
    WHERE store_id = $1 AND provider = $2 AND status = 'active'
  `, [storeId, provider]);
  const row = result.rows[0];
  if (!row) return null;
  return { channelId: row.channel_id, channelSecret: row.channel_secret };
}

// 僅供種子資料與管理員使用的寫入路徑。模擬帳號的種子資料指令碼會使用它，付款請求則不會。以 (store_id, provider) 執行 upsert，讓重跑指令碼維持冪等。
async function upsertAccountPostgres(database, { storeId, provider, channelId, channelSecret, status = "active" }) {
  const now = new Date().toISOString();
  const id = `store-payment-account-${randomUUID()}`;
  const result = await database.query(`
    INSERT INTO store_payment_accounts (id, store_id, provider, channel_id, channel_secret, status, created_at, updated_at)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $7)
    ON CONFLICT (store_id, provider) DO UPDATE SET
      channel_id = EXCLUDED.channel_id,
      channel_secret = EXCLUDED.channel_secret,
      status = EXCLUDED.status,
      updated_at = EXCLUDED.updated_at
    RETURNING id, store_id, provider, channel_id, channel_secret, status
  `, [id, storeId, provider, channelId, channelSecret, status, now]);
  return mapAccount(result.rows[0]);
}

function mapAccount(row) {
  return {
    id: row.id,
    storeId: row.store_id,
    provider: row.provider,
    channelId: row.channel_id,
    channelSecret: row.channel_secret,
    status: row.status,
  };
}

module.exports = {
  createStorePaymentAccountRepository,
};
