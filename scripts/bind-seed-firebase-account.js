"use strict";

// 載入 backend/auth.js 是為了讓它在 require 時將專案根目錄的 .env 和 backend/.env 載入 process.env，
// 這個獨立指令碼才能取得 DATABASE_URL 與 FIREBASE_*。
require("../backend/auth");

const { randomUUID } = require("node:crypto");
const { createRuntimeDatabaseAdapter } = require("../backend/database");
const { getFirebaseAuth } = require("../backend/firebaseAuth");

// 取代舊的 scripts/map-firebase-user.js。舊指令碼只會修改本機 SQLite 檔案，
// 在專案永久切換到 PostgreSQL 後早已無效（見 AGENTS.md 與 PROGRESS.md 的「known gap」紀錄）。
// 這裡透過 Admin SDK 建立已預先驗證的 Firebase 帳號，刻意跳過「點擊信箱中的連結」。這麼做只適用於由開發者指定且已知的測試信箱（可用 .test 網域），無法用於不受信任的人輸入的信箱。
const SEED_TARGETS = {
  customer: "user-customer-yinji",
  "customer-a": "user-customer-yinji",
  "customer-b": "user-customer-bolun",
  merchant: "user-merchant-001",
  admin: "user-admin-001"
};

async function main() {
  const target = process.argv[2];
  const email = getArgValue("--email");
  const password = getArgValue("--password");
  const isHelpRequest = target === "--help" || target === "-h";

  if (isHelpRequest || !target || !email || !password) {
    printUsage();
    process.exit(isHelpRequest ? 0 : 1);
  }

  const userId = SEED_TARGETS[target] || target;
  const database = createRuntimeDatabaseAdapter({ runtime: "postgres" });
  try {
    const userResult = await database.query(
      "SELECT id, display_name, email, firebase_uid, status FROM users WHERE id = $1",
      [userId]
    );
    const seedUser = userResult.rows[0];
    if (!seedUser) throw new Error(`找不到這個種子帳號：${userId}`);
    if (seedUser.status !== "active") throw new Error(`這個帳號目前不是啟用狀態：${userId}`);

    const firebaseAuth = getFirebaseAuth();
    const firebaseUser = await upsertFirebaseUser(firebaseAuth, { email, password, displayName: seedUser.display_name });
    const now = new Date().toISOString();

    await database.transaction(async (transaction) => {
      // 一個 firebase_uid 只能綁定到 users 的一筆記錄，必須先清除其他地方的綁定。這批種子資料之前曾留有手動測試時的舊綁定，見 PROGRESS.md 2026-09-11。
      await transaction.query(
        "UPDATE users SET firebase_uid = NULL WHERE firebase_uid = $1 AND id != $2",
        [firebaseUser.uid, userId]
      );
      await transaction.query(
        "UPDATE users SET firebase_uid = $1, email = $2, updated_at = $3 WHERE id = $4",
        [firebaseUser.uid, email, now, userId]
      );
      // 沿用 grant-admin-role.js 的 audit_logs 寫法。這個操作會重新指定誰能以既有身分登入，所以和其他身分異動一樣，
      // 要留下「誰在什麼時候做了什麼變更」的稽核紀錄（見 adminAccountRoleRepository.js 的 insertAudit）。
      await transaction.query(`
        INSERT INTO audit_logs (id, actor_user_id, action_type, resource_type, resource_id, metadata_json, created_at)
        VALUES ($1, NULL, 'seed_account_firebase_rebind', 'user', $2, $3::jsonb, $4)
      `, [
        `audit-log-${randomUUID()}`,
        userId,
        JSON.stringify({
          previousEmail: seedUser.email,
          previousFirebaseUid: seedUser.firebase_uid,
          newEmail: email,
          newFirebaseUid: firebaseUser.uid,
          operator: "scripts/bind-seed-firebase-account.js"
        }),
        now
      ]);
    });

    const rolesResult = await database.query(
      "SELECT role FROM user_roles WHERE user_id = $1 AND status = 'active' ORDER BY role",
      [userId]
    );
    const roles = rolesResult.rows.map((row) => row.role).join(", ") || "(無)";
    console.log(`已將 ${userId}（${seedUser.display_name}）綁定到 Firebase 帳號 ${email}（UID ${firebaseUser.uid}）`);
    console.log(`角色：${roles}`);
    console.log(`這個帳號現在可以直接用信箱 ${email} ＋剛剛設定的密碼，透過信箱密碼登入頁登入。`);
  } finally {
    await database.close();
  }
}

async function upsertFirebaseUser(firebaseAuth, { email, password, displayName }) {
  try {
    const existing = await firebaseAuth.getUserByEmail(email);
    return await firebaseAuth.updateUser(existing.uid, { password, emailVerified: true });
  } catch (error) {
    if (error.code !== "auth/user-not-found") throw error;
    return await firebaseAuth.createUser({ email, password, emailVerified: true, displayName });
  }
}

function getArgValue(name) {
  const prefix = `${name}=`;
  const argument = process.argv.find((item) => item.startsWith(prefix));
  return argument ? argument.slice(prefix.length) : null;
}

function printUsage() {
  console.log(`用法：
  node scripts/bind-seed-firebase-account.js customer --email=<email> --password=<password>
  node scripts/bind-seed-firebase-account.js customer-b --email=<email> --password=<password>
  node scripts/bind-seed-firebase-account.js merchant --email=<email> --password=<password>
  node scripts/bind-seed-firebase-account.js admin --email=<email> --password=<password>

透過 Firebase Admin SDK 直接建立（或更新）指定信箱的帳號，並直接標記為「信箱已驗證」，
不需要真的收信點連結——只適合綁定這種內部已知的測試身份，不是給一般使用者自助註冊用的。

目標名稱：
  customer / customer-a  -> user-customer-yinji
  customer-b             -> user-customer-bolun
  merchant               -> user-merchant-001
  admin                  -> user-admin-001
  （或直接填完整的 user id）`);
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
