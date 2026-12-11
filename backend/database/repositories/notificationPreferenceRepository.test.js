// 驗證偏好查詢有綁定帳號 ID，並保留原本的布林值。

"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createNotificationPreferenceRepository } = require("./notificationPreferenceRepository");

function createFakeDatabase(results = []) {
  const queries = [];
  let resultIndex = 0;
  return {
    queries,
    database: {
      async query(sql, parameters = []) {
        queries.push({ sql: String(sql).replace(/\s+/g, " ").trim(), parameters });
        const result = results[resultIndex] || { rows: [] };
        resultIndex += 1;
        return result;
      },
    },
  };
}

test("getOrderNotificationPreference binds the authenticated user id and maps the boolean", async () => {
  const fake = createFakeDatabase([{ rows: [{ order_notifications_enabled: false }] }]);
  const repository = createNotificationPreferenceRepository({ database: fake.database });
  const maliciousUserId = "user-001'; UPDATE users SET status = 'active'; --";

  const preference = await repository.getOrderNotificationPreference(maliciousUserId);

  assert.deepEqual(preference, { orderNotificationsEnabled: false });
  assert.deepEqual(fake.queries[0].parameters, [maliciousUserId]);
  assert.match(fake.queries[0].sql, /SELECT order_notifications_enabled FROM users WHERE id = \$1/);
  assert.ok(!fake.queries[0].sql.includes(maliciousUserId));
});

test("updateOrderNotificationPreference binds the user id and exact boolean", async () => {
  const fake = createFakeDatabase([{ rows: [{ order_notifications_enabled: false }] }]);
  const repository = createNotificationPreferenceRepository({ database: fake.database });

  const preference = await repository.updateOrderNotificationPreference("user-001", false);

  assert.deepEqual(preference, { orderNotificationsEnabled: false });
  assert.deepEqual(fake.queries[0].parameters, ["user-001", false]);
  assert.match(fake.queries[0].sql, /UPDATE users SET order_notifications_enabled = \$2, updated_at = now\(\) WHERE id = \$1 RETURNING order_notifications_enabled/);
});

test("notification preference reads and updates return null when the user row is absent", async () => {
  const fake = createFakeDatabase([{ rows: [] }, { rows: [] }]);
  const repository = createNotificationPreferenceRepository({ database: fake.database });

  assert.equal(await repository.getOrderNotificationPreference("missing-user"), null);
  assert.equal(await repository.updateOrderNotificationPreference("missing-user", true), null);
});
