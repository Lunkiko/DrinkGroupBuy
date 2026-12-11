"use strict";

const { randomUUID } = require("node:crypto");
const { createRuntimeDatabaseAdapter } = require("..");

// 僅支援 PostgreSQL，理由和 customerRegistrationRepository.js 相同。這是全新流程，沒有舊版 SQLite 行為需要保留，
// 而且 AUTH_PROFILE_READ_RUNTIME 已永久切換至 postgres（見 AGENTS.md）。
function createAccountClosureRepository(input = {}) {
  const ownsDatabase = !input.database;
  const database = input.database || createRuntimeDatabaseAdapter({ ...input, runtime: "postgres" });
  return {
    kind: "postgres",
    closeAccount: (value) => closeAccountPostgres(database, value),
    close: async () => {
      if (ownsDatabase) await database.close();
    },
  };
}

// users.status 本身就能阻止登入，因為 authProfileReadRepository 的 getById 只匹配 status = 'active'。
// 在此更新狀態即可「立即停用登入」。刻意保留 firebase_uid（不設成 null），讓同一個 Google 帳號日後嘗試登入時仍能對應這筆資料，
// 並收到 account_disabled（見 customerRegistrationRepository.resolveOrRegisterCustomerPostgres），
// 以免悄悄建立新帳號。訂單、付款、結算、status_history 和 audit_logs 都保留，這些是業務規則要求保留的交易與會計紀錄。
async function closeAccountPostgres(database, input = {}) {
  const userId = input.userId;
  const now = input.now || new Date().toISOString();

  return database.transaction(async (transaction) => {
    const userResult = await transaction.query(
      "SELECT id, status FROM users WHERE id = $1 FOR UPDATE", [userId]
    );
    const user = userResult.rows[0];
    if (!user) return { error: "account_not_found" };
    if (user.status !== "active") return { alreadyClosed: true };

    await transaction.query(`
      UPDATE users
      SET status = 'deleted', display_name = '已關閉帳號的使用者',
        login_name = NULL, phone_number = NULL, email = NULL, updated_at = $2
      WHERE id = $1
    `, [userId, now]);

    await transaction.query("DELETE FROM user_private_profiles WHERE user_id = $1", [userId]);
    await transaction.query("DELETE FROM user_public_profiles WHERE user_id = $1", [userId]);
    await transaction.query("DELETE FROM push_tokens WHERE user_id = $1", [userId]);

    // status_history.resource_type 受共用 CHECK 約束限制，適用於 activity/order/payment_authorization/pickup。
    // 只為這項使用者層級的狀態轉換而擴大約束範圍，會增加共用 schema 的風險。audit_logs 支援多種資源類型，此處也已保存狀態變更前後的值，因此涵蓋這次操作的完整紀錄。
    await transaction.query(`
      INSERT INTO audit_logs (
        id, actor_user_id, action_type, resource_type, resource_id, metadata_json, created_at
      ) VALUES ($1, $2, 'account_closed', 'user', $2, $3::jsonb, $4)
    `, [`audit-log-${randomUUID()}`, userId, JSON.stringify({ fromStatus: user.status, toStatus: "deleted" }), now]);

    return { closed: true };
  });
}

module.exports = {
  createAccountClosureRepository,
};
