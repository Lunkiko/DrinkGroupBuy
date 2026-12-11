"use strict";

// 證明 storeSettingsRepository.updatePickupClosingTime 的行為：擋住沒有這間店的商家、
// 寫入格式（HH:MM 或 NULL）能被真實 PostgreSQL 的 CHECK 約束接受，清空（設回 NULL）也能成功。

const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { createRuntimeDatabaseAdapter } = require("../backend/database");
const {
  createStoreSettingsRepository,
} = require("../backend/database/repositories/storeSettingsRepository");

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");

  const database = createRuntimeDatabaseAdapter({ runtime: "postgres" });
  const repository = createStoreSettingsRepository({ database });

  const suffix = randomUUID();
  const merchantId = `store-settings-merchant-${suffix}`;
  const storeId = `store-settings-store-${suffix}`;
  const ownerUserId = `store-settings-owner-${suffix}`;
  const strangerUserId = `store-settings-stranger-${suffix}`;

  try {
    await database.query(`
      INSERT INTO merchants (id, name, status, created_at, updated_at)
      VALUES ($1, '測試商家', 'active', now(), now())
    `, [merchantId]);
    await database.query(`
      INSERT INTO stores (id, merchant_id, name, address, latitude, longitude, created_at, updated_at)
      VALUES ($1, $2, '測試門市', '測試地址', 24.15, 120.68, now(), now())
    `, [storeId, merchantId]);
    await database.query(`
      INSERT INTO users (id, firebase_uid, email, display_name, status, created_at, updated_at)
      VALUES
        ($1, $2, $3, '店主', 'active', now(), now()),
        ($4, $5, $6, '陌生人', 'active', now(), now())
    `, [
      ownerUserId, `firebase-${suffix}-owner`, `owner-${suffix}@example.com`,
      strangerUserId, `firebase-${suffix}-stranger`, `stranger-${suffix}@example.com`,
    ]);
    await database.query(`
      INSERT INTO user_roles (id, user_id, role, status, granted_at)
      VALUES ($1, $2, 'merchant', 'active', now())
    `, [`user-role-${randomUUID()}`, ownerUserId]);
    await database.query(`
      INSERT INTO merchant_users (id, store_id, user_id, status, created_at)
      VALUES ($1, $2, $3, 'active', now())
    `, [`merchant-user-${randomUUID()}`, storeId, ownerUserId]);

    // 店家不存在。
    const notFound = await repository.updatePickupClosingTime({
      storeId: `no-such-store-${suffix}`, actorUserId: ownerUserId, pickupClosingTime: "22:00",
    });
    assert.deepEqual(notFound, { error: "store_not_found" });

    // 不是這間店的商家成員，不能改。
    const denied = await repository.updatePickupClosingTime({
      storeId, actorUserId: strangerUserId, pickupClosingTime: "22:00",
    });
    assert.deepEqual(denied, { error: "store_access_denied", storeId });

    // 設定打烊時間：確實寫進真實 PostgreSQL（含 CHECK 約束驗證格式）。
    const updated = await repository.updatePickupClosingTime({
      storeId, actorUserId: ownerUserId, pickupClosingTime: "22:30",
    });
    assert.deepEqual(updated, { storeId, pickupClosingTime: "22:30" });
    const settingsAfterUpdate = await repository.getSettings({ storeId });
    assert.deepEqual(settingsAfterUpdate, { storeId, pickupClosingTime: "22:30" });

    // 清空（設回 NULL）：恢復不設上限。
    const cleared = await repository.updatePickupClosingTime({
      storeId, actorUserId: ownerUserId, pickupClosingTime: null,
    });
    assert.deepEqual(cleared, { storeId, pickupClosingTime: null });

    console.log("Store settings PostgreSQL repository proof passed: access control enforced, HH:MM format accepted by the real CHECK constraint, clearing back to NULL works.");
  } finally {
    await database.query("DELETE FROM merchant_users WHERE store_id = $1", [storeId]);
    await database.query("DELETE FROM user_roles WHERE user_id = ANY($1)", [[ownerUserId, strangerUserId]]);
    await database.query("DELETE FROM users WHERE id = ANY($1)", [[ownerUserId, strangerUserId]]);
    await database.query("DELETE FROM stores WHERE id = $1", [storeId]);
    await database.query("DELETE FROM merchants WHERE id = $1", [merchantId]);
    await database.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
