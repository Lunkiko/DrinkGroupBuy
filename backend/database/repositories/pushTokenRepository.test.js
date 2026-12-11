"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createPushTokenRepository } = require("./pushTokenRepository");

function createFakeDatabase(rows = []) {
  const queries = [];
  return {
    queries,
    database: {
      async query(sql, parameters = []) {
        queries.push({ sql: String(sql).replace(/\s+/g, " ").trim(), parameters });
        return { rows };
      },
    },
  };
}

test("upsertPushToken binds userId/expoPushToken/platform as parameters, not interpolated", async () => {
  const fake = createFakeDatabase();
  const repository = createPushTokenRepository({ database: fake.database });

  await repository.upsertPushToken({
    userId: "user-001'; DROP TABLE push_tokens; --",
    expoPushToken: "ExponentPushToken[abc123]",
    platform: "android",
  });

  assert.equal(fake.queries.length, 1);
  const { sql, parameters } = fake.queries[0];
  assert.match(sql, /INSERT INTO push_tokens/);
  assert.match(sql, /ON CONFLICT \(expo_push_token\)/);
  assert.match(sql, /DO UPDATE SET/);
  assert.match(sql, /user_id = excluded\.user_id/);
  assert.match(sql, /platform = excluded\.platform/);
  assert.match(sql, /updated_at = now\(\)/);
  assert.ok(!sql.includes("DROP TABLE"));
  assert.equal(parameters[1], "user-001'; DROP TABLE push_tokens; --");
  assert.equal(parameters[2], "ExponentPushToken[abc123]");
  assert.equal(parameters[3], "android");
  assert.equal(parameters[4], null);
  assert.equal(parameters[5], null);
});

test("upsertPushToken binds latitude/longitude when the app reports a position", async () => {
  const fake = createFakeDatabase();
  const repository = createPushTokenRepository({ database: fake.database });

  await repository.upsertPushToken({
    userId: "user-001",
    expoPushToken: "ExponentPushToken[abc123]",
    platform: "android",
    latitude: 24.1511,
    longitude: 120.6817,
  });

  const { sql, parameters } = fake.queries[0];
  assert.match(sql, /latitude = COALESCE\(excluded\.latitude, push_tokens\.latitude\)/);
  assert.match(sql, /longitude = COALESCE\(excluded\.longitude, push_tokens\.longitude\)/);
  assert.match(sql, /location_updated_at = CASE WHEN excluded\.latitude IS NOT NULL THEN now\(\) ELSE push_tokens\.location_updated_at END/);
  assert.equal(parameters[4], 24.1511);
  assert.equal(parameters[5], 120.6817);
});

test("upsertPushToken repoints an existing token's user_id instead of creating a duplicate row", async () => {
  // 假資料庫無法執行真正的 UNIQUE(expo_push_token) 約束，因此此測試只能驗證查詢文字有 ON CONFLICT upsert。
  // 約束配合 upsert 確實能讓資料列重新對應使用者，要靠真實 PostgreSQL 的基本驗證指令碼確認。
  const fake = createFakeDatabase();
  const repository = createPushTokenRepository({ database: fake.database });

  await repository.upsertPushToken({ userId: "user-old", expoPushToken: "token-shared", platform: "ios" });
  await repository.upsertPushToken({ userId: "user-new", expoPushToken: "token-shared", platform: "ios" });

  assert.equal(fake.queries.length, 2);
  assert.match(fake.queries[1].sql, /ON CONFLICT \(expo_push_token\) DO UPDATE SET user_id = excluded\.user_id/);
});

test("getPushTokensForUsers returns every token for the given users", async () => {
  const fake = createFakeDatabase([
    { expo_push_token: "token-a" },
    { expo_push_token: "token-b" },
  ]);
  const repository = createPushTokenRepository({ database: fake.database });

  const tokens = await repository.getPushTokensForUsers(["user-1", "user-2"]);

  assert.deepEqual(tokens, ["token-a", "token-b"]);
  assert.equal(fake.queries.length, 1);
  assert.deepEqual(fake.queries[0].parameters, [["user-1", "user-2"]]);
  assert.match(fake.queries[0].sql, /FROM push_tokens pt JOIN users u ON u\.id = pt\.user_id/);
  assert.match(fake.queries[0].sql, /WHERE pt\.user_id = ANY\(\$1::text\[\]\)/);
  assert.match(fake.queries[0].sql, /u\.order_notifications_enabled = true/);
});

test("getPushTokensForUsers skips the query entirely for an empty or missing user list", async () => {
  const fake = createFakeDatabase([{ expo_push_token: "should-not-be-returned" }]);
  const repository = createPushTokenRepository({ database: fake.database });

  assert.deepEqual(await repository.getPushTokensForUsers([]), []);
  assert.deepEqual(await repository.getPushTokensForUsers(undefined), []);
  assert.equal(fake.queries.length, 0);
});

test("findNearbyCustomerUserIds filters to fresh customer positions within the radius", async () => {
  const fake = createFakeDatabase([{ user_id: "user-nearby-1" }, { user_id: "user-nearby-2" }]);
  const repository = createPushTokenRepository({ database: fake.database });

  const userIds = await repository.findNearbyCustomerUserIds({
    latitude: 24.1511,
    longitude: 120.6817,
    radiusKm: 2,
    maxAgeDays: 3,
  });

  assert.deepEqual(userIds, ["user-nearby-1", "user-nearby-2"]);
  assert.equal(fake.queries.length, 1);
  const { sql, parameters } = fake.queries[0];
  assert.match(sql, /ur\.role = 'customer'/);
  assert.match(sql, /pt\.location_updated_at >= now\(\) - \(\$4 \|\| ' days'\)::interval/);
  assert.match(sql, /acos\(LEAST\(1\.0, GREATEST\(-1\.0,/);
  assert.deepEqual(parameters, [24.1511, 120.6817, 2, 3]);
});
