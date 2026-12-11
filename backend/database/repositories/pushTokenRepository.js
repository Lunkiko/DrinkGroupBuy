"use strict";

const { randomUUID } = require("node:crypto");
const { createRuntimeDatabaseAdapter } = require("..");

// 以權杖本身識別（UNIQUE(expo_push_token)），範圍不限於 (user_id, expo_push_token)。權杖屬於裝置，日後有不同使用者登入同一部裝置時，
// upsert 會重新指向該使用者的 user_id。原因見 database/migrations/009_push_tokens_postgres.sql。
//
// latitude/longitude 是選填欄位，行動 App 會在可取得時盡力傳送（見 registerForPushNotifications）。省略時，COALESCE 會保留現有位置，
// 且只有收到新位置才更新 location_updated_at。不能直接沿用 updated_at 的原因，
// 見 database/migrations/016_push_token_location_postgres.sql。
async function upsertPushTokenPostgres(database, { userId, expoPushToken, platform, latitude, longitude }) {
  const lat = typeof latitude === "number" ? latitude : null;
  const lng = typeof longitude === "number" ? longitude : null;
  await database.query(`
    INSERT INTO push_tokens (
      id, user_id, expo_push_token, platform, latitude, longitude, location_updated_at, created_at, updated_at
    )
    VALUES ($1, $2, $3, $4, $5::double precision, $6, CASE WHEN $5::double precision IS NOT NULL THEN now() ELSE NULL END, now(), now())
    ON CONFLICT (expo_push_token)
    DO UPDATE SET
      user_id = excluded.user_id,
      platform = excluded.platform,
      latitude = COALESCE(excluded.latitude, push_tokens.latitude),
      longitude = COALESCE(excluded.longitude, push_tokens.longitude),
      location_updated_at = CASE WHEN excluded.latitude IS NOT NULL THEN now() ELSE push_tokens.location_updated_at END,
      updated_at = now()
  `, [`push-token-${randomUUID()}`, userId, expoPushToken, platform, lat, lng]);
}

// 取得在 (latitude, longitude) 的 radiusKm 範圍內，且位置更新時間夠近的顧客裝置。回傳 userIds，
// 呼叫端必須再透過 notifyUsers()/getPushTokensForUsers() 取得權杖，
// 才會套用 order_notifications_enabled 的退出設定（見 getPushTokensForUsersPostgres 上方的提醒）。
async function findNearbyCustomerUserIdsPostgres(database, { latitude, longitude, radiusKm, maxAgeDays }) {
  const result = await database.query(`
    SELECT DISTINCT pt.user_id
    FROM push_tokens pt
    JOIN user_roles ur
      ON ur.user_id = pt.user_id
     AND ur.role = 'customer'
     AND ur.status = 'active'
    WHERE pt.latitude IS NOT NULL
      AND pt.longitude IS NOT NULL
      AND pt.location_updated_at >= now() - ($4 || ' days')::interval
      AND 6371 * acos(LEAST(1.0, GREATEST(-1.0,
            cos(radians($1)) * cos(radians(pt.latitude)) * cos(radians(pt.longitude) - radians($2))
            + sin(radians($1)) * sin(radians(pt.latitude))
          ))) <= $3
  `, [latitude, longitude, radiusKm, maxAgeDays]);
  return result.rows.map((row) => row.user_id);
}

// 一位顧客可能有數部裝置，因此回傳指定使用者所有已登記的權杖。呼叫端應先對 userIds 去重。
//
// 只有 order_notifications_enabled 會執行帳號層級的停用通知設定，涵蓋成團、取消、取餐提醒等所有推播類型，沒有個別類型的旗標。任何新增的推播權杖取得方式，
// 不論是新查詢、快取，還是直接呼叫 database.query，都必須透過這個函式或套用同樣的篩選條件，否則已停用通知的使用者仍會收到推播。
async function getPushTokensForUsersPostgres(database, userIds) {
  if (!Array.isArray(userIds) || userIds.length === 0) return [];
  const result = await database.query(
    `SELECT pt.expo_push_token
     FROM push_tokens pt
     JOIN users u ON u.id = pt.user_id
     WHERE pt.user_id = ANY($1::text[])
       AND u.order_notifications_enabled = true`,
    [userIds]
  );
  return result.rows.map((row) => row.expo_push_token);
}

function createPushTokenRepository(input = {}) {
  const ownsDatabase = !input.database;
  const database = input.database || createRuntimeDatabaseAdapter({ ...input, runtime: "postgres" });
  return {
    kind: "postgres",
    upsertPushToken: (value) => upsertPushTokenPostgres(database, value),
    getPushTokensForUsers: (userIds) => getPushTokensForUsersPostgres(database, userIds),
    findNearbyCustomerUserIds: (value) => findNearbyCustomerUserIdsPostgres(database, value),
    close: async () => {
      if (ownsDatabase) await database.close();
    },
  };
}

module.exports = {
  createPushTokenRepository,
};
