"use strict";

// 在用完即丟的 PostgreSQL schema 內執行真實資料庫冒煙測試。先建立 schema，再對它套用所有遷移，
// 將 DATABASE_URL 指向該 schema 後執行指定的各個指令碼，最後刪除該 schema。因此這些指令碼建立的測試記錄不會碰到 DATABASE_URL 原先指定的資料庫中的既有資料表。
//
//   node scripts/with-temp-schema.js scripts/pickup-credential-postgres-smoke.js scripts/pickup-concurrency-postgres-smoke.js
//   npm run test:db
//
// 單元測試（npm test）使用假資料庫，完全不會把此專案的 SQL 送到 PostgreSQL。因此 PostgreSQL 拒絕執行的查詢也可能通過所有單元測試並上線，
// 例如 2026-10-01 標記可取餐時的「FOR UPDATE cannot be applied to the nullable side of an outer join」。
// 這些冒煙測試能發現此類問題，而此執行器讓它們可透過一個指令安全執行。
//
// 拒絕連線至不在本機的資料庫。此指令碼會建立及刪除 schema，絕不能對共用或正式資料庫執行這些操作。

require("../backend/auth"); // 從 backend/.env 載入尚未設定的變數。
const { spawnSync } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const path = require("node:path");
const { Client } = require("pg");
const { runMigrations } = require("../database/migrate");

const { describeTarget } = require("./helpers/databaseTarget");

const repoRoot = path.join(__dirname, "..");
// 冒煙測試若一直無法結束（例如連線池未關閉、鎖未釋放），應讓執行失敗，避免整個流程卡住。
const SCRIPT_TIMEOUT_MS = 5 * 60_000;

async function main() {
  const scripts = process.argv.slice(2);
  if (scripts.length === 0) throw new Error("用法：node scripts/with-temp-schema.js <smoke 腳本> [更多腳本...]");
  if (!process.env.DATABASE_URL) throw new Error("需要設定 DATABASE_URL 才知道要連哪個資料庫。");

  const target = describeTarget(process.env.DATABASE_URL);
  if (!target.isLocal) {
    throw new Error(`拒絕執行：${target.host} 不是本機資料庫。這個執行器會建立並刪除 schema，只能用在本機。`);
  }

  const schema = `temp_smoke_${randomUUID().replace(/-/g, "_")}`;
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  let failed = 0;
  try {
    await client.query(`CREATE SCHEMA "${schema}"`);
    await client.query(`SET search_path TO "${schema}"`);
    const migrated = await runMigrations(client);
    console.log(`暫時 schema ${schema}：已套用 ${migrated.appliedCount} 個 migration`);

    const scriptUrl = new URL(process.env.DATABASE_URL);
    scriptUrl.searchParams.set("options", `-c search_path=${schema}`);
    for (const script of scripts) {
      const result = spawnSync(process.execPath, [script], {
        cwd: repoRoot, env: { ...process.env, DATABASE_URL: scriptUrl.toString() }, encoding: "utf8",
        timeout: SCRIPT_TIMEOUT_MS,
      });
      const ok = result.status === 0;
      console.log(`\n${ok ? "通過" : "失敗"}  ${script}`);
      if (result.stdout?.trim()) console.log(result.stdout.trim());
      if (result.error) console.log(`無法完成：${result.error.code === "ETIMEDOUT" ? `超過 ${SCRIPT_TIMEOUT_MS / 1000} 秒沒結束，已強制停止` : result.error.message}`);
      if (!ok && result.stderr?.trim()) console.log(result.stderr.trim());
      if (!ok) failed += 1;
    }
  } finally {
    await client.query("RESET search_path");
    await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await client.end();
  }
  console.log(`\n${failed === 0 ? "全部通過" : `${failed} 個失敗`}（共 ${scripts.length} 個，暫時 schema 已刪除）`);
  if (failed > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(`失敗：${error.message}`);
  process.exitCode = 1;
});
