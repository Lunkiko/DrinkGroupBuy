// 使用假資料庫驗證個人資料讀取、顯示名稱的備用值，以及 upsert 參數。

"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createUserPublicProfileRepository } = require("./userPublicProfileRepository");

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

test("getUserPublicProfile binds the user id and maps the stored row", async () => {
  const fake = createFakeDatabase([{ rows: [{ display_alias: "小藍", avatar_key: "lemon_tea" }] }]);
  const repository = createUserPublicProfileRepository({ database: fake.database });
  const maliciousUserId = "user-001'; UPDATE users SET status = 'active'; --";

  const profile = await repository.getUserPublicProfile(maliciousUserId, "Fallback Name");

  assert.deepEqual(profile, { displayAlias: "小藍", avatarKey: "lemon_tea" });
  assert.deepEqual(fake.queries[0].parameters, [maliciousUserId]);
  assert.match(fake.queries[0].sql, /SELECT display_alias, avatar_key FROM user_public_profiles WHERE user_id = \$1/);
  assert.ok(!fake.queries[0].sql.includes(maliciousUserId));
});

test("getUserPublicProfile falls back to the given display name without writing a row", async () => {
  const fake = createFakeDatabase([{ rows: [] }]);
  const repository = createUserPublicProfileRepository({ database: fake.database });

  const profile = await repository.getUserPublicProfile("user-001", "Fallback Name");

  assert.deepEqual(profile, { displayAlias: "Fallback Name", avatarKey: null });
  assert.equal(fake.queries.length, 1);
});

test("updateUserPublicProfile upserts and binds the exact values", async () => {
  const fake = createFakeDatabase([{ rows: [{ display_alias: "小藍", avatar_key: "lemon_tea" }] }]);
  const repository = createUserPublicProfileRepository({ database: fake.database });

  const profile = await repository.updateUserPublicProfile("user-001", { displayAlias: "小藍", avatarKey: "lemon_tea" });

  assert.deepEqual(profile, { displayAlias: "小藍", avatarKey: "lemon_tea" });
  assert.deepEqual(fake.queries[0].parameters, ["user-001", "小藍", "lemon_tea"]);
  assert.match(fake.queries[0].sql, /INSERT INTO user_public_profiles \(user_id, display_alias, avatar_key, created_at, updated_at\)/);
  assert.match(fake.queries[0].sql, /ON CONFLICT \(user_id\) DO UPDATE/);
});
