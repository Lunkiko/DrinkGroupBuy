"use strict";

const { randomUUID } = require("node:crypto");
const { createRuntimeDatabaseAdapter } = require("..");

// 此錯誤碼只在這裡定義。backend/server.js 直接匯入，不必在顧客／商家路由和管理員登入頁的內嵌指令碼各寫一次。行動端的 RoleSelectScreen.jsx 仍以字面值比對，
// 因為它獨立打包成 React Native 套件，未與後端共用模組系統。App 回傳的其他錯誤碼也沿用這個方式（見 server.js 中 describeBackendError 和 getLoginErrorMessage 的「Keep in sync with…」註解）。
const EMAIL_REGISTRATION_DISABLED_ERROR = "email_registration_disabled";

// 僅支援 PostgreSQL，理由和 merchantApplicationRepository.js 相同。這是首次 Google 登入時建立「顧客」帳號資料的第一條執行路徑，
// 沒有舊版 SQLite 行為需要保留，而且 AUTH_PROFILE_READ_RUNTIME 已永久切換至 postgres（見 AGENTS.md）。
function createCustomerRegistrationRepository(input = {}) {
  const ownsDatabase = !input.database;
  const database = input.database || createRuntimeDatabaseAdapter({ ...input, runtime: "postgres" });
  return {
    kind: "postgres",
    resolveOrRegisterCustomer: (value) => resolveOrRegisterCustomerPostgres(database, value),
    close: async () => {
      if (ownsDatabase) await database.close();
    },
  };
}

// 自助註冊暫時只開放 Google。任何人仍可透過 Firebase 的 API 直接建立 Firebase 電子郵件與密碼帳號，
// 但除非明確啟用 ALLOW_EMAIL_PASSWORD_REGISTRATION，否則這個函式不會在這種帳號首次登入時建立實際的使用者資料列。將規則集中在此，
// 讓現在及未來所有 resolveOrRegisterCustomer 的呼叫端自動沿用同一套政策，免得每個呼叫端都要記得檢查 signInProvider。
function isEmailPasswordRegistrationEnabled() {
  return readBooleanEnv(process.env.ALLOW_EMAIL_PASSWORD_REGISTRATION, false);
}

function readBooleanEnv(value, fallback = false) {
  if (value == null || value === "") return fallback;
  return ["1", "true", "yes", "on"].includes(String(value).trim().toLowerCase());
}

// 此處只接受直接取自已驗證 Firebase ID 權杖的宣告（見 backend/server.js），絕不採用用戶端可自行填入的請求主體欄位。
async function resolveOrRegisterCustomerPostgres(database, input = {}) {
  const { firebaseUid, email, displayName, signInProvider } = input;
  const now = input.now || new Date().toISOString();

  // 不論狀態都依 firebase_uid 查找。停用或已刪除的帳號必須拒絕，避免因被當成首次遇到該 UID 而悄悄重建帳號。
  const existing = await database.query(
    "SELECT id, status FROM users WHERE firebase_uid = $1", [firebaseUid]
  );
  if (existing.rows[0]) {
    return finalizeExistingUser(existing.rows[0]);
  }

  // 已註冊的電子郵件與密碼帳號不受影響，上方的 firebase_uid 查詢已找到並回傳，流程不會走到此處。這項限制只會阻止全新的電子郵件與密碼登入建立第一筆資料列。
  if (signInProvider === "password" && !isEmailPasswordRegistrationEnabled()) {
    return { error: EMAIL_REGISTRATION_DISABLED_ERROR };
  }

  const userId = `user-${randomUUID()}`;
  try {
    return await database.transaction(async (transaction) => {
      await transaction.query(`
        INSERT INTO users (id, firebase_uid, email, display_name, status, created_at, updated_at)
        VALUES ($1, $2, $3, $4, 'active', $5, $5)
      `, [userId, firebaseUid, email || null, displayName, now]);

      await transaction.query(`
        INSERT INTO user_roles (id, user_id, role, status, granted_at)
        VALUES ($1, $2, 'customer', 'active', $3)
      `, [`user-role-${randomUUID()}`, userId, now]);

      await insertAudit(transaction, "customer_self_registered", userId, { firebaseUid }, userId, now);

      return { userId, created: true };
    });
  } catch (error) {
    // 同一帳號的兩筆並行首次登入可能在任一交易提交前，都通過上面的 SELECT 存在性檢查。真正的防護是 firebase_uid 的 UNIQUE 約束，
    // 做法和 merchantApplicationRepository 的待審申請索引相同。
    if (error?.code === "23505" && error?.constraint === "users_firebase_uid_key") {
      const winner = await database.query("SELECT id, status FROM users WHERE firebase_uid = $1", [firebaseUid]);
      return finalizeExistingUser(winner.rows[0]);
    }
    // 這個電子郵件已屬於另一個既有帳號，通常是手動建立、還沒對應 firebase_uid 的帳號。直接拒絕，避免擅自認定是同一人或悄悄建立重複帳號。
    if (error?.code === "23505" && error?.constraint === "users_email_key") {
      return { error: "email_already_registered" };
    }
    throw error;
  }
}

function finalizeExistingUser(user) {
  if (!user || user.status !== "active") {
    return { error: "account_disabled" };
  }
  return { userId: user.id, created: false };
}

async function insertAudit(database, actionType, resourceId, metadata, actorUserId, now) {
  await database.query(`
    INSERT INTO audit_logs (
      id, actor_user_id, action_type, resource_type, resource_id, metadata_json, created_at
    ) VALUES ($1, $2, $3, 'user', $4, $5::jsonb, $6)
  `, [`audit-log-${randomUUID()}`, actorUserId || null, actionType, resourceId, JSON.stringify(metadata), now]);
}

module.exports = {
  createCustomerRegistrationRepository,
  EMAIL_REGISTRATION_DISABLED_ERROR,
};
