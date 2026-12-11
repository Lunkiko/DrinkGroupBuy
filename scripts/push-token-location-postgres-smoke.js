"use strict";

// 使用真實資料庫驗證 pushTokenRepository.test.js 的假資料庫單元測試無法驗證的兩件事。
//  1. 當後續呼叫省略 latitude／longitude 時（例如重新註冊權杖時尚未取得新的 GPS 定位），
// upsertPushToken 的 COALESCE 寫法確實會保留先前儲存的位置，且只有收到新位置時才更新 location_updated_at。
//  2. findNearbyCustomerUserIds 的半正矢距離 SQL 符合真實經緯度計算。半徑 radiusKm 內的顧客會納入，更遠的顧客會排除。
// 定位超過 maxAgeDays 的顧客角色裝置也會排除，而商家角色裝置即使有最新且附近的定位仍會排除。
//  只寫入採用自動產生 ID 的記錄，並在之後刪除。請透過 scripts/with-temp-schema.js（npm run test:db）執行，讓這些記錄完全不接觸有重要資料的資料庫。

const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { createRuntimeDatabaseAdapter } = require("../backend/database");
const { createPushTokenRepository } = require("../backend/database/repositories/pushTokenRepository");

const suffix = randomUUID();
// 接近 drink-group-buy 常用的展示商家座標。緯度相差 1 度約為 111 公里，因此 +0.003 約為 0.33 公里（在 3 公里半徑內），
// +0.05 約為 5.6 公里（在半徑外）。經度保持原值，避免還得計算其距離比例隨緯度改變。
const STORE_LATITUDE = 24.1511;
const STORE_LONGITUDE = 120.6817;
const NEAR_LATITUDE = STORE_LATITUDE + 0.003;
const FAR_LATITUDE = STORE_LATITUDE + 0.05;

const userIds = {
  nearCustomer: `push-loc-near-${suffix}`,
  farCustomer: `push-loc-far-${suffix}`,
  staleCustomer: `push-loc-stale-${suffix}`,
  nearMerchant: `push-loc-merchant-${suffix}`,
};
const allUserIds = Object.values(userIds);

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");

  const database = createRuntimeDatabaseAdapter({ runtime: "postgres" });
  const pushTokenRepository = createPushTokenRepository({ database });

  try {
    await verifyUpsertPreservesLocationWhenOmitted(database, pushTokenRepository);
    await verifyFindNearbyCustomerUserIds(database, pushTokenRepository);
    console.log("PostgreSQL push-token location proof passed: COALESCE upsert and Haversine nearby query both match real data.");
  } finally {
    await cleanup(database);
    await database.close();
  }
}

async function verifyUpsertPreservesLocationWhenOmitted(database, pushTokenRepository) {
  const token = `token-coalesce-${suffix}`;
  const userId = userIds.nearCustomer;
  // 也用作 verifyFindNearbyCustomerUserIds 中「定位新且位於半徑內的顧客」測試資料。
  await ensureUser(database, userId, "customer");

  await pushTokenRepository.upsertPushToken({
    userId, expoPushToken: token, platform: "android", latitude: NEAR_LATITUDE, longitude: STORE_LONGITUDE,
  });
  const firstRow = await readPushToken(database, token);
  assert.equal(firstRow.latitude, NEAR_LATITUDE);
  assert.ok(firstRow.location_updated_at, "location_updated_at should be set once a position is given");

  // 後續呼叫未提供位置時（例如這次啟動時 GPS 無法使用），不得清除已儲存的位置，也不得變更 location_updated_at。兩者都用來驗證 CASE／COALESCE 子句的實際行為。
  await new Promise((resolve) => setTimeout(resolve, 20));
  await pushTokenRepository.upsertPushToken({ userId, expoPushToken: token, platform: "android" });
  const secondRow = await readPushToken(database, token);
  assert.equal(secondRow.latitude, NEAR_LATITUDE);
  assert.equal(secondRow.longitude, STORE_LONGITUDE);
  assert.equal(
    new Date(secondRow.location_updated_at).getTime(),
    new Date(firstRow.location_updated_at).getTime(),
    "location_updated_at must not move when the call carries no fresh position"
  );
}

async function verifyFindNearbyCustomerUserIds(database, pushTokenRepository) {
  await ensureUser(database, userIds.farCustomer, "customer");
  await ensureUser(database, userIds.staleCustomer, "customer");
  await ensureUser(database, userIds.nearMerchant, "merchant");

  await database.query(`
    INSERT INTO push_tokens (id, user_id, expo_push_token, platform, latitude, longitude, location_updated_at)
    VALUES
      ($1, $2, $3, 'android', $4, $5, now()),
      ($6, $7, $8, 'android', $9, $5, now() - interval '10 days'),
      ($10, $11, $12, 'android', $4, $5, now())
  `, [
    `push-far-${suffix}`, userIds.farCustomer, `token-far-${suffix}`, FAR_LATITUDE, STORE_LONGITUDE,
    `push-stale-${suffix}`, userIds.staleCustomer, `token-stale-${suffix}`, NEAR_LATITUDE,
    `push-merchant-${suffix}`, userIds.nearMerchant, `token-merchant-${suffix}`,
  ]);

  const nearbyUserIds = await pushTokenRepository.findNearbyCustomerUserIds({
    latitude: STORE_LATITUDE, longitude: STORE_LONGITUDE, radiusKm: 3, maxAgeDays: 3,
  });

  assert.ok(nearbyUserIds.includes(userIds.nearCustomer), "a fresh, in-radius customer must be found");
  assert.ok(!nearbyUserIds.includes(userIds.farCustomer), "a customer outside the radius must not be found");
  assert.ok(!nearbyUserIds.includes(userIds.staleCustomer), "a stale position must not be found");
  assert.ok(!nearbyUserIds.includes(userIds.nearMerchant), "a non-customer role must not be found");
}

async function ensureUser(database, userId, role) {
  await database.query(`
    INSERT INTO users (id, login_name, display_name, status, created_at, updated_at)
    VALUES ($1, $2, 'Push Token Location Smoke', 'active', now(), now())
    ON CONFLICT (id) DO NOTHING
  `, [userId, `push-loc-${userId}`]);
  await database.query(`
    INSERT INTO user_roles (id, user_id, role, status, granted_at)
    VALUES ($1, $2, $3, 'active', now())
    ON CONFLICT (user_id, role) DO NOTHING
  `, [`role-${userId}`, userId, role]);
}

async function readPushToken(database, expoPushToken) {
  const result = await database.query(
    "SELECT latitude, longitude, location_updated_at FROM push_tokens WHERE expo_push_token = $1",
    [expoPushToken]
  );
  return result.rows[0];
}

async function cleanup(database) {
  await database.query("DELETE FROM push_tokens WHERE user_id = ANY($1::text[])", [allUserIds]);
  await database.query("DELETE FROM user_roles WHERE user_id = ANY($1::text[])", [allUserIds]);
  await database.query("DELETE FROM users WHERE id = ANY($1::text[])", [allUserIds]);
  const residue = await database.query(
    "SELECT COUNT(*)::integer AS count FROM users WHERE id = ANY($1::text[])",
    [allUserIds]
  );
  assert.equal(residue.rows[0].count, 0, "cleanup left users behind");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
