"use strict";

const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { createRuntimeDatabaseAdapter } = require("../backend/database");
const {
  createAccountClosureRepository,
} = require("../backend/database/repositories/accountClosureRepository");

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");

  const suffix = randomUUID();
  const userId = `account-closure-${suffix}`;
  const firebaseUid = `firebase-${suffix}`;
  const database = createRuntimeDatabaseAdapter({ runtime: "postgres" });
  const closureRepository = createAccountClosureRepository({ database });

  try {
    await database.query(`
      INSERT INTO users (id, login_name, phone_number, email, firebase_uid, display_name, status, created_at, updated_at)
      VALUES ($1, $2, $3, $4, $5, '真實姓名王小明', 'active', now(), now())
    `, [userId, `login-${suffix}`, `0900${suffix.slice(0, 6)}`, `${suffix}@example.com`, firebaseUid]);
    await database.query(`
      INSERT INTO user_private_profiles (user_id, real_name, contact_phone, contact_email, created_at, updated_at)
      VALUES ($1, '真實姓名王小明', '0900000000', 'private@example.com', now(), now())
    `, [userId]);
    await database.query(`
      INSERT INTO user_public_profiles (user_id, display_alias, created_at, updated_at)
      VALUES ($1, '小明愛喝珍奶', now(), now())
    `, [userId]);
    await database.query(`
      INSERT INTO push_tokens (id, user_id, expo_push_token, platform, created_at, updated_at)
      VALUES ($1, $2, $3, 'android', now(), now())
    `, [`push-token-${suffix}`, userId, `ExponentPushToken[${suffix}]`]);

    const result = await closureRepository.closeAccount({ userId });
    assert.deepEqual(result, { closed: true });

    const userRow = (await database.query(
      "SELECT status, display_name, login_name, phone_number, email, firebase_uid FROM users WHERE id = $1",
      [userId]
    )).rows[0];
    assert.equal(userRow.status, "deleted");
    assert.equal(userRow.display_name, "已關閉帳號的使用者");
    assert.equal(userRow.login_name, null);
    assert.equal(userRow.phone_number, null);
    assert.equal(userRow.email, null);
    // 關閉帳號後必須保留 firebase_uid。日後以同一個 Google 帳號登入時，系統必須找到這筆記錄並以 account_disabled 拒絕登入，避免悄悄建立新帳號。
    assert.equal(userRow.firebase_uid, firebaseUid);

    const privateCount = (await database.query(
      "SELECT COUNT(*)::integer AS count FROM user_private_profiles WHERE user_id = $1", [userId]
    )).rows[0].count;
    assert.equal(privateCount, 0);
    const publicCount = (await database.query(
      "SELECT COUNT(*)::integer AS count FROM user_public_profiles WHERE user_id = $1", [userId]
    )).rows[0].count;
    assert.equal(publicCount, 0);
    const pushTokenCount = (await database.query(
      "SELECT COUNT(*)::integer AS count FROM push_tokens WHERE user_id = $1", [userId]
    )).rows[0].count;
    assert.equal(pushTokenCount, 0);

    const auditRow = (await database.query(
      "SELECT metadata_json FROM audit_logs WHERE resource_type = 'user' AND resource_id = $1 AND action_type = 'account_closed'",
      [userId]
    )).rows[0];
    assert.ok(auditRow, "expected an account_closed audit log row");
    assert.deepEqual(auditRow.metadata_json, { fromStatus: "active", toStatus: "deleted" });

    // 關閉帳號必須具備冪等性。再次關閉已關閉的帳號時，不得拋出錯誤或重複產生副作用。
    const secondResult = await closureRepository.closeAccount({ userId });
    assert.deepEqual(secondResult, { alreadyClosed: true });
    const auditCountAfter = (await database.query(
      "SELECT COUNT(*)::integer AS count FROM audit_logs WHERE resource_type = 'user' AND resource_id = $1 AND action_type = 'account_closed'",
      [userId]
    )).rows[0].count;
    assert.equal(auditCountAfter, 1);

    const missingResult = await closureRepository.closeAccount({ userId: `nonexistent-${suffix}` });
    assert.deepEqual(missingResult, { error: "account_not_found" });

    console.log("Account closure PostgreSQL repository proof passed: status flip, PII cleared, firebase_uid kept, idempotent, audit trail written.");
  } finally {
    await database.query("DELETE FROM audit_logs WHERE resource_type = 'user' AND resource_id = $1", [userId]);
    await database.query("DELETE FROM push_tokens WHERE user_id = $1", [userId]);
    await database.query("DELETE FROM user_public_profiles WHERE user_id = $1", [userId]);
    await database.query("DELETE FROM user_private_profiles WHERE user_id = $1", [userId]);
    await database.query("DELETE FROM users WHERE id = $1", [userId]);
    await database.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
