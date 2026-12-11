"use strict";

const { createRuntimeDatabaseAdapter } = require("..");

// 商家自助設定門市基本設定（目前只有每日打烊時間），之前只能直接改資料庫。
// 新功能，比照 storePaymentAccountRepository.js 只支援 PostgreSQL。
function createStoreSettingsRepository(input = {}) {
  const ownsDatabase = !input.database;
  const database = input.database || createRuntimeDatabaseAdapter({ ...input, runtime: "postgres" });
  return {
    kind: "postgres",
    getSettings: (value) => getSettingsPostgres(database, value),
    updatePickupClosingTime: (value) => updatePickupClosingTimePostgres(database, value),
    close: async () => {
      if (ownsDatabase) await database.close();
    },
  };
}

async function getSettingsPostgres(database, { storeId }) {
  const result = await database.query(`
    SELECT id, pickup_closing_time FROM stores WHERE id = $1
  `, [storeId]);
  const row = result.rows[0];
  if (!row) return null;
  return { storeId: row.id, pickupClosingTime: row.pickup_closing_time };
}

// 再次檢查 merchant_users 是否仍為該店家有效成員，原因與 merchantMenuRepository.js 的 savePostgresMerchantMenuItem 相同：
// 路由層的 canManageStore() 只比對登入時快取的 authUser.merchantStores，可能已過期。
async function updatePickupClosingTimePostgres(database, { storeId, actorUserId, pickupClosingTime }) {
  return database.transaction(async (transaction) => {
    const storeResult = await transaction.query(`
      SELECT id FROM stores WHERE id = $1 FOR UPDATE
    `, [storeId]);
    if (!storeResult.rows[0]) return { error: "store_not_found" };

    const accessResult = await transaction.query(`
      SELECT merchant_user.id
      FROM merchant_users merchant_user
      JOIN users user_account ON user_account.id = merchant_user.user_id
      JOIN user_roles user_role
        ON user_role.user_id = user_account.id
       AND user_role.role = 'merchant'
       AND user_role.status = 'active'
      WHERE merchant_user.user_id = $1
        AND merchant_user.store_id = $2
        AND merchant_user.status = 'active'
        AND user_account.status = 'active'
      FOR SHARE OF merchant_user, user_account, user_role
    `, [actorUserId, storeId]);
    if (!accessResult.rows[0]) return { error: "store_access_denied", storeId };

    const updateResult = await transaction.query(`
      UPDATE stores SET pickup_closing_time = $2, updated_at = $3
      WHERE id = $1
      RETURNING id, pickup_closing_time
    `, [storeId, pickupClosingTime, new Date().toISOString()]);

    return { storeId: updateResult.rows[0].id, pickupClosingTime: updateResult.rows[0].pickup_closing_time };
  });
}

module.exports = {
  createStoreSettingsRepository,
};
