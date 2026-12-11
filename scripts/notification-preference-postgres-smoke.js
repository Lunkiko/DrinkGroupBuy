// 檢查 PostgreSQL 的訂單通知偏好及推播權杖儲存。

"use strict";

const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { createRuntimeDatabaseAdapter } = require("../backend/database");
const {
  createNotificationPreferenceRepository,
} = require("../backend/database/repositories/notificationPreferenceRepository");
const { createPushTokenRepository } = require("../backend/database/repositories/pushTokenRepository");

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");

  const suffix = randomUUID();
  const firstUserId = `notification-pref-a-${suffix}`;
  const secondUserId = `notification-pref-b-${suffix}`;
  const database = createRuntimeDatabaseAdapter({ runtime: "postgres" });
  const preferenceRepository = createNotificationPreferenceRepository({ database });
  const pushTokenRepository = createPushTokenRepository({ database });

  try {
    await database.query(`
      INSERT INTO users (id, login_name, display_name, status, created_at, updated_at)
      VALUES
        ($1, $2, 'Notification Preference A', 'active', now(), now()),
        ($3, $4, 'Notification Preference B', 'active', now(), now())
    `, [firstUserId, `notification-a-${suffix}`, secondUserId, `notification-b-${suffix}`]);
    await database.query(`
      INSERT INTO push_tokens (id, user_id, expo_push_token, platform)
      VALUES
        ($1, $2, $3, 'android'),
        ($4, $2, $5, 'android'),
        ($6, $7, $8, 'android')
    `, [
      `push-a1-${suffix}`, firstUserId, `token-a1-${suffix}`,
      `push-a2-${suffix}`, `token-a2-${suffix}`,
      `push-b1-${suffix}`, secondUserId, `token-b1-${suffix}`,
    ]);

    assert.deepEqual(
      await preferenceRepository.getOrderNotificationPreference(firstUserId),
      { orderNotificationsEnabled: true }
    );
    assert.deepEqual(
      (await pushTokenRepository.getPushTokensForUsers([firstUserId])).sort(),
      [`token-a1-${suffix}`, `token-a2-${suffix}`].sort()
    );

    assert.deepEqual(
      await preferenceRepository.updateOrderNotificationPreference(firstUserId, false),
      { orderNotificationsEnabled: false }
    );
    assert.deepEqual(
      await pushTokenRepository.getPushTokensForUsers([firstUserId, secondUserId]),
      [`token-b1-${suffix}`]
    );

    assert.deepEqual(
      await preferenceRepository.updateOrderNotificationPreference(firstUserId, true),
      { orderNotificationsEnabled: true }
    );
    assert.deepEqual(
      (await pushTokenRepository.getPushTokensForUsers([firstUserId, secondUserId])).sort(),
      [`token-a1-${suffix}`, `token-a2-${suffix}`, `token-b1-${suffix}`].sort()
    );

    console.log("Notification preference PostgreSQL repository proof passed.");
  } finally {
    await database.query("DELETE FROM push_tokens WHERE user_id = ANY($1::text[])", [[firstUserId, secondUserId]]);
    await database.query("DELETE FROM users WHERE id = ANY($1::text[])", [[firstUserId, secondUserId]]);
    const cleanup = await database.query(
      "SELECT COUNT(*)::integer AS count FROM users WHERE id = ANY($1::text[])",
      [[firstUserId, secondUserId]]
    );
    assert.equal(cleanup.rows[0].count, 0);
    await database.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
