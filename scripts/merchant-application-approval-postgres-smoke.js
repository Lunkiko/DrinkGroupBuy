"use strict";

// 證明 merchantApplicationRepository.approveApplication 的角色轉換行為：
// 曾以 Google 登入自行註冊成顧客的申請人，審核通過後顧客角色會被停用、商家角色啟用，不會兩者同時啟用中；
// 全新申請人（沒有既有顧客角色）審核通過則不會有「轉換」這回事；重複核准同一筆申請具冪等性，不會留下重複的商家/門市資料。

const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { createRuntimeDatabaseAdapter } = require("../backend/database");
const {
  createMerchantApplicationRepository,
} = require("../backend/database/repositories/merchantApplicationRepository");

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");

  const database = createRuntimeDatabaseAdapter({ runtime: "postgres" });
  const repository = createMerchantApplicationRepository({ database });

  const existingSuffix = randomUUID();
  const existingUserId = `merchant-approval-user-${existingSuffix}`;
  const existingFirebaseUid = `firebase-${existingSuffix}`;
  const existingApplicationId = `merchant-approval-application-${existingSuffix}`;

  const freshSuffix = randomUUID();
  const freshFirebaseUid = `firebase-${freshSuffix}`;
  const freshApplicationId = `merchant-approval-application-${freshSuffix}`;

  const insertedUserIds = [];

  try {
    // 情境一：申請人先前已透過 Google 登入自行註冊成顧客，有一筆啟用中的 customer 角色。
    await database.query(`
      INSERT INTO users (id, firebase_uid, email, display_name, status, created_at, updated_at)
      VALUES ($1, $2, $3, '王小明', 'active', now(), now())
    `, [existingUserId, existingFirebaseUid, `${existingSuffix}@example.com`]);
    insertedUserIds.push(existingUserId);
    await database.query(`
      INSERT INTO user_roles (id, user_id, role, status, granted_at)
      VALUES ($1, $2, 'customer', 'active', now())
    `, [`user-role-${randomUUID()}`, existingUserId]);
    await database.query(`
      INSERT INTO merchant_applications (
        id, applicant_firebase_uid, applicant_email, applicant_display_name,
        contact_phone, store_name, address, status, created_at, updated_at
      ) VALUES ($1, $2, $3, '王小明', '0900000001', $4, '台中市北屯區', 'pending', now(), now())
    `, [existingApplicationId, existingFirebaseUid, `${existingSuffix}@example.com`, `測試飲料店-${existingSuffix}`]);

    const approved = await repository.approveApplication({
      applicationId: existingApplicationId,
      latitude: 24.15,
      longitude: 120.68,
    });
    assert.equal(approved.application.status, "approved");
    assert.equal(approved.application.resultingUserId, existingUserId);

    const existingRoles = (await database.query(
      "SELECT role, status FROM user_roles WHERE user_id = $1 ORDER BY role", [existingUserId]
    )).rows;
    assert.deepEqual(existingRoles, [
      { role: "customer", status: "disabled" },
      { role: "merchant", status: "active" },
    ]);

    const existingAudit = (await database.query(
      "SELECT metadata_json FROM audit_logs WHERE resource_type = 'merchant_application' AND resource_id = $1 AND action_type = 'merchant_application_approved'",
      [existingApplicationId]
    )).rows[0];
    assert.ok(existingAudit, "expected a merchant_application_approved audit log row");
    assert.equal(existingAudit.metadata_json.customerRoleConverted, true);

    // 情境二：全新申請人，沒有既有的 users 或 user_roles 資料列，審核通過才第一次建立帳號。
    await database.query(`
      INSERT INTO merchant_applications (
        id, applicant_firebase_uid, applicant_email, applicant_display_name,
        contact_phone, store_name, address, status, created_at, updated_at
      ) VALUES ($1, $2, $3, '林小華', '0900000002', $4, '台中市北屯區', 'pending', now(), now())
    `, [freshApplicationId, freshFirebaseUid, `${freshSuffix}@example.com`, `測試飲料店-${freshSuffix}`]);

    const freshApproved = await repository.approveApplication({
      applicationId: freshApplicationId,
      latitude: 24.15,
      longitude: 120.68,
    });
    assert.equal(freshApproved.application.status, "approved");
    const freshUserId = freshApproved.application.resultingUserId;
    assert.ok(freshUserId, "expected approveApplication to create a new user");
    insertedUserIds.push(freshUserId);

    const freshRoles = (await database.query(
      "SELECT role, status FROM user_roles WHERE user_id = $1", [freshUserId]
    )).rows;
    assert.deepEqual(freshRoles, [{ role: "merchant", status: "active" }]);

    const freshAudit = (await database.query(
      "SELECT metadata_json FROM audit_logs WHERE resource_type = 'merchant_application' AND resource_id = $1 AND action_type = 'merchant_application_approved'",
      [freshApplicationId]
    )).rows[0];
    assert.equal(freshAudit.metadata_json.customerRoleConverted, false);

    // 核准必須具備冪等性：對同一筆已核准的申請再次呼叫，不得拋出錯誤或建立重複的 merchants/stores 資料列。
    const secondApproval = await repository.approveApplication({
      applicationId: existingApplicationId,
      latitude: 24.15,
      longitude: 120.68,
    });
    assert.equal(secondApproval.application.id, existingApplicationId);
    const merchantCount = (await database.query(
      "SELECT COUNT(*)::integer AS count FROM merchants WHERE name = $1", [`測試飲料店-${existingSuffix}`]
    )).rows[0].count;
    assert.equal(merchantCount, 1);

    console.log("Merchant application approval PostgreSQL repository proof passed: customer role disabled on conversion, fresh applicant has no conversion, approval is idempotent.");
  } finally {
    await database.query(
      "DELETE FROM audit_logs WHERE resource_type = 'merchant_application' AND resource_id = ANY($1)",
      [[existingApplicationId, freshApplicationId]]
    );
    await database.query(
      "DELETE FROM merchant_applications WHERE id = ANY($1)",
      [[existingApplicationId, freshApplicationId]]
    );
    await database.query(
      "DELETE FROM merchant_users WHERE user_id = ANY($1)", [insertedUserIds]
    );
    await database.query(
      "DELETE FROM stores WHERE merchant_id IN (SELECT id FROM merchants WHERE name = $1 OR name = $2)",
      [`測試飲料店-${existingSuffix}`, `測試飲料店-${freshSuffix}`]
    );
    await database.query(
      "DELETE FROM merchants WHERE name = $1 OR name = $2",
      [`測試飲料店-${existingSuffix}`, `測試飲料店-${freshSuffix}`]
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
