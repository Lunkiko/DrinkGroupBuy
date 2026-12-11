"use strict";

// 證明 adminAccountRoleRepository.setAccountStatus 的行為：
// 停用一個啟用中的帳號會立即生效（因為 getById 只查 status = 'active'，之後每次 API 都會重查），
// 重複停用具冪等性；重新啟用可以復原；管理員帳號與已關閉（deleted）帳號受保護，不能被這個動作改變。

const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { createRuntimeDatabaseAdapter } = require("../backend/database");
const {
  createAdminAccountRoleRepository,
} = require("../backend/database/repositories/adminAccountRoleRepository");

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");

  const database = createRuntimeDatabaseAdapter({ runtime: "postgres" });
  const repository = createAdminAccountRoleRepository({ database });

  const suffix = randomUUID();
  const customerUserId = `admin-status-customer-${suffix}`;
  const customerFirebaseUid = `firebase-${suffix}`;
  const adminUserId = `admin-status-admin-${suffix}`;
  const adminFirebaseUid = `firebase-admin-${suffix}`;
  const deletedUserId = `admin-status-deleted-${suffix}`;
  const deletedFirebaseUid = `firebase-deleted-${suffix}`;
  const actorUserId = `admin-status-actor-${suffix}`;

  const insertedUserIds = [actorUserId, customerUserId, adminUserId, deletedUserId];

  try {
    await database.query(`
      INSERT INTO users (id, firebase_uid, email, display_name, status, created_at, updated_at)
      VALUES
        ($1, $2, $3, '操作者', 'active', now(), now()),
        ($4, $5, $6, '一般顧客', 'active', now(), now()),
        ($7, $8, $9, '管理員', 'active', now(), now()),
        ($10, $11, $12, '已關閉帳號', 'deleted', now(), now())
    `, [
      actorUserId, `firebase-actor-${suffix}`, `actor-${suffix}@example.com`,
      customerUserId, customerFirebaseUid, `customer-${suffix}@example.com`,
      adminUserId, adminFirebaseUid, `admin-${suffix}@example.com`,
      deletedUserId, deletedFirebaseUid, `deleted-${suffix}@example.com`,
    ]);
    await database.query(`
      INSERT INTO user_roles (id, user_id, role, status, granted_at)
      VALUES ($1, $2, 'admin', 'active', now())
    `, [`user-role-${randomUUID()}`, adminUserId]);

    // 找不到帳號。
    const notFound = await repository.setAccountStatus({
      actorUserId, userId: `no-such-user-${suffix}`, targetStatus: "disabled",
    });
    assert.deepEqual(notFound, { error: "account_not_found" });

    // 管理員帳號受保護，不能被這個動作停用。
    const protectedResult = await repository.setAccountStatus({
      actorUserId, userId: adminUserId, targetStatus: "disabled",
    });
    assert.deepEqual(protectedResult, { error: "admin_account_protected" });

    // 已關閉（deleted）帳號不能再被停用或啟用。
    const deletedResult = await repository.setAccountStatus({
      actorUserId, userId: deletedUserId, targetStatus: "active",
    });
    assert.deepEqual(deletedResult, { error: "account_deleted" });

    // 停用一般顧客帳號：立即生效，回傳 firebaseUid 供呼叫端同步 Firebase。
    const disabled = await repository.setAccountStatus({
      actorUserId, userId: customerUserId, targetStatus: "disabled",
    });
    assert.deepEqual(disabled, {
      userId: customerUserId, status: "disabled", firebaseUid: customerFirebaseUid, changed: true,
    });

    const statusAfterDisable = (await database.query(
      "SELECT status FROM users WHERE id = $1", [customerUserId]
    )).rows[0].status;
    assert.equal(statusAfterDisable, "disabled");

    const disableAudit = (await database.query(
      "SELECT metadata_json FROM audit_logs WHERE resource_type = 'user' AND resource_id = $1 AND action_type = 'admin_account_status_changed' ORDER BY created_at ASC",
      [customerUserId]
    )).rows;
    assert.equal(disableAudit.length, 1);
    assert.deepEqual(disableAudit[0].metadata_json, { fromStatus: "active", toStatus: "disabled" });

    // 再停用一次：冪等，不會重複寫入 audit log。
    const disabledAgain = await repository.setAccountStatus({
      actorUserId, userId: customerUserId, targetStatus: "disabled",
    });
    assert.deepEqual(disabledAgain, {
      userId: customerUserId, status: "disabled", firebaseUid: customerFirebaseUid, changed: false,
    });
    const auditCountAfterRepeat = (await database.query(
      "SELECT COUNT(*)::integer AS count FROM audit_logs WHERE resource_type = 'user' AND resource_id = $1 AND action_type = 'admin_account_status_changed'",
      [customerUserId]
    )).rows[0].count;
    assert.equal(auditCountAfterRepeat, 1);

    // 重新啟用：可以復原。
    const enabled = await repository.setAccountStatus({
      actorUserId, userId: customerUserId, targetStatus: "active",
    });
    assert.deepEqual(enabled, {
      userId: customerUserId, status: "active", firebaseUid: customerFirebaseUid, changed: true,
    });
    const statusAfterEnable = (await database.query(
      "SELECT status FROM users WHERE id = $1", [customerUserId]
    )).rows[0].status;
    assert.equal(statusAfterEnable, "active");

    console.log("Admin account status PostgreSQL repository proof passed: disable takes effect immediately, is idempotent, is reversible, and protects admin/deleted accounts.");
  } finally {
    await database.query(
      "DELETE FROM audit_logs WHERE resource_type = 'user' AND resource_id = ANY($1)",
      [insertedUserIds]
    );
    await database.query("DELETE FROM user_roles WHERE user_id = ANY($1)", [insertedUserIds]);
    await database.query("DELETE FROM users WHERE id = ANY($1)", [insertedUserIds]);
    await database.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
