"use strict";

// 多通道 LINE Pay 帳號（2026-10-22）。讓每家商家在 store_payment_accounts 有自己的記錄，以便端到端驗證每家商家對應專屬 LINE Pay 通道的架構。
// 這批只有一組有效的真實憑證，就是既有的 LINE_PAY_CHANNEL_ID/SECRET 環境變數，已登記為真實的 LINE Pay 沙盒通道，
// 因此只分配給冒煙測試與瀏覽器展示流程使用的參考商家（store-001）。其他商家都填入明顯是虛構的預留值。在分配實際的沙盒或正式帳號前，這些商家呼叫 LINE Pay 預期都會失敗。
//
// node scripts/seed-store-payment-accounts.js            只預覽，顯示將寫入的內容
//  node scripts/seed-store-payment-accounts.js --apply    寫入資料
//
// 具備冪等性。依 (store_id, provider) 新增或更新，重複執行不會產生重複記錄。見 storePaymentAccountRepository.js 的 upsertAccount。
//
// 安全限制如下。未指定 --apply 時一律不寫入，非本機資料庫還需指定 --allow-remote。規則與 scripts/seed-demo-data.js 相同。

require("../backend/auth"); // 從 backend/.env 載入尚未設定的變數。
const { createRuntimeDatabaseAdapter } = require("../backend/database");
const {
  createStorePaymentAccountRepository,
} = require("../backend/database/repositories/storePaymentAccountRepository");
const { describeTarget } = require("./helpers/databaseTarget");

const REFERENCE_STORE_ID = "store-001";
const PLACEHOLDER_STORE_IDS = ["store-002", "store-003", "store-004", "store-005", "store-006", "store-007"];

async function main() {
  const apply = process.argv.includes("--apply");
  const allowRemote = process.argv.includes("--allow-remote");

  if (!process.env.DATABASE_URL) {
    console.log("seed-store-payment-accounts skipped: DATABASE_URL is not set.");
    return;
  }
  const target = describeTarget(process.env.DATABASE_URL);
  if (!target.isLocal && !allowRemote) {
    console.error(
      `拒絕執行：DATABASE_URL 指向 ${target.host}/${target.database}，不是本機資料庫。` +
      "確定要在這個資料庫上寫入，請加上 --allow-remote。"
    );
    process.exitCode = 1;
    return;
  }

  if (!process.env.LINE_PAY_CHANNEL_ID || !process.env.LINE_PAY_CHANNEL_SECRET) {
    console.error("LINE_PAY_CHANNEL_ID / LINE_PAY_CHANNEL_SECRET 未設定，無法給參考店家配真的帳號。");
    process.exitCode = 1;
    return;
  }

  const accounts = [
    { storeId: REFERENCE_STORE_ID, channelId: process.env.LINE_PAY_CHANNEL_ID, channelSecret: process.env.LINE_PAY_CHANNEL_SECRET, real: true },
    ...PLACEHOLDER_STORE_IDS.map((storeId) => ({
      storeId,
      channelId: `mock-channel-${storeId}`,
      channelSecret: `mock-secret-${storeId}`,
      real: false,
    })),
  ];

  console.log(`目標資料庫：${target.host}/${target.database}（${target.isLocal ? "本機" : "遠端，已用 --allow-remote 確認"}）`);
  for (const account of accounts) {
    console.log(`  ${account.storeId}: ${account.real ? "真的 LINE Pay sandbox 帳號（沿用現有環境變數）" : `假帳號 ${account.channelId}`}`);
  }

  if (!apply) {
    console.log("\n只是預覽，沒有寫入。加上 --apply 才會真的寫進資料庫。");
    return;
  }

  const database = createRuntimeDatabaseAdapter({ runtime: "postgres" });
  const repository = createStorePaymentAccountRepository({ database });
  try {
    for (const account of accounts) {
      await repository.upsertAccount({
        storeId: account.storeId,
        provider: "line_pay",
        channelId: account.channelId,
        channelSecret: account.channelSecret,
      });
    }
    console.log(`\n已寫入 ${accounts.length} 筆 store_payment_accounts。`);
  } finally {
    await database.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
