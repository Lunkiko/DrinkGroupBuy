// 讀取和更新指定帳號的訂單通知偏好。

"use strict";

const { createRuntimeDatabaseAdapter } = require("..");

function mapPreferenceRow(row) {
  if (!row) return null;
  return { orderNotificationsEnabled: row.order_notifications_enabled };
}

async function getOrderNotificationPreferencePostgres(database, userId) {
  const result = await database.query(
    "SELECT order_notifications_enabled FROM users WHERE id = $1",
    [userId]
  );
  return mapPreferenceRow(result.rows[0]);
}

async function updateOrderNotificationPreferencePostgres(database, userId, orderNotificationsEnabled) {
  const result = await database.query(`
    UPDATE users
    SET order_notifications_enabled = $2, updated_at = now()
    WHERE id = $1
    RETURNING order_notifications_enabled
  `, [userId, orderNotificationsEnabled]);
  return mapPreferenceRow(result.rows[0]);
}

function createNotificationPreferenceRepository(input = {}) {
  const ownsDatabase = !input.database;
  const database = input.database || createRuntimeDatabaseAdapter({ ...input, runtime: "postgres" });
  return {
    kind: "postgres",
    getOrderNotificationPreference: (userId) => getOrderNotificationPreferencePostgres(database, userId),
    updateOrderNotificationPreference: (userId, enabled) => (
      updateOrderNotificationPreferencePostgres(database, userId, enabled)
    ),
    close: async () => {
      if (ownsDatabase) await database.close();
    },
  };
}

module.exports = {
  createNotificationPreferenceRepository,
};
