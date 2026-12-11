"use strict";

// 以唯讀方式預覽 TRUNCATE TABLE group_buy_activities CASCADE 會刪除哪些資料。請在套用遷移 008 前執行，
// 因為 database/migrations/008_percentage_discount_postgres.sql 會在尚有活動資料時拒絕執行。
// 本指令碼只開一筆最後必定回滾的 READ ONLY 交易，全程不修改資料，也不顯示連線字串、使用者名稱或密碼。
//
// 使用方式：DATABASE_URL=postgres://... node scripts/preview-clear-activities.js
//  遠端資料庫（Azure）還需要 DATABASE_SSL=true 和 DATABASE_SSL_REJECT_UNAUTHORIZED=true，與 database/migrate.js 相同。

const { Client } = require("pg");
const { createPostgresConnectionOptions } = require("../backend/database/postgresConnection");

async function main() {
  const options = createPostgresConnectionOptions();
  console.log(describeTarget(options.connectionString));

  const client = new Client(options);
  await client.connect();
  try {
    await client.query("BEGIN READ ONLY");
    const migrations = await readAppliedMigrations(client);
    const affected = await readRowsThatWouldBeCleared(client);
    const unsettled = await readUnsettledAuthorizations(client);
    const kept = await readKeptTablesWithHistory(client);
    printReport({ migrations, affected, unsettled, kept });
  } finally {
    await client.query("ROLLBACK").catch(() => {});
    await client.end().catch(() => {});
  }
}

function describeTarget(connectionString) {
  try {
    const url = new URL(connectionString);
    const local = ["localhost", "127.0.0.1", "::1"].includes(url.hostname);
    return `目標資料庫：主機 ${url.hostname}（${local ? "本機" : "遠端，請確認這是你要檢查的環境"}），資料庫 ${url.pathname.replace(/^\//, "")}`;
  } catch {
    return "目標資料庫：無法解析 DATABASE_URL（不顯示內容）";
  }
}

async function readAppliedMigrations(client) {
  const exists = await client.query("SELECT to_regclass('schema_migrations') AS name");
  if (exists.rows[0].name === null) return [];
  const result = await client.query("SELECT version FROM schema_migrations ORDER BY version");
  return result.rows.map((row) => row.version);
}

// PostgreSQL 會清空所有以外鍵指向被截斷資料表的資料表，以及所有再指向這些資料表的資料表。沿著相同的外鍵關係找出所有資料表，再逐一計算記錄數。
async function readRowsThatWouldBeCleared(client) {
  const result = await client.query(`
    WITH RECURSIVE deps(oid) AS (
      SELECT 'group_buy_activities'::regclass::oid
      UNION
      SELECT con.conrelid FROM pg_constraint con JOIN deps d ON con.confrelid = d.oid WHERE con.contype = 'f'
    ),
    affected AS (
      SELECT n.nspname AS schema_name, c.relname AS table_name
      FROM deps d
      JOIN pg_class c ON c.oid = d.oid
      JOIN pg_namespace n ON n.oid = c.relnamespace
    )
    SELECT table_name,
           (xpath('/row/c/text()', query_to_xml(format('SELECT count(*) AS c FROM %I.%I', schema_name, table_name), false, true, '')))[1]::text::int AS row_count
    FROM affected
    ORDER BY table_name`);
  return result.rows;
}

// 尚未請款或撤銷的授權，可能仍在 LINE Pay 占用信用額度。清空資料表只會失去這些記錄，並不會釋放額度。
async function readUnsettledAuthorizations(client) {
  const result = await client.query(
    "SELECT status, count(*)::int AS n FROM payment_authorizations WHERE status IN ('pending', 'authorized') GROUP BY status ORDER BY status"
  );
  return result.rows;
}

// 這些資料表沒有外鍵連到活動，因此不會被清空，但可能保留提到即將消失的訂單的歷史記錄。
async function readKeptTablesWithHistory(client) {
  const result = await client.query(`
    SELECT 'audit_logs' AS table_name, count(*)::int AS n FROM audit_logs
    UNION ALL SELECT 'payment_provider_events', count(*)::int FROM payment_provider_events
    UNION ALL SELECT 'payment_reliability_jobs', count(*)::int FROM payment_reliability_jobs
    UNION ALL SELECT 'status_history', count(*)::int FROM status_history
    ORDER BY table_name`);
  return result.rows;
}

function printReport({ migrations, affected, unsettled, kept }) {
  const totalRows = affected.reduce((sum, row) => sum + row.row_count, 0);
  const has008 = migrations.includes("008");

  console.log(`已套用的 migration：${migrations.length ? migrations.join("、") : "（沒有）"}${has008 ? "（008 已套用）" : "（008 尚未套用）"}`);
  console.log(`\n--- 執行 TRUNCATE TABLE group_buy_activities CASCADE 會清空 ${affected.length} 張表，共 ${totalRows} 筆 ---`);
  for (const row of affected) console.log(`  ${row.table_name.padEnd(36)} ${row.row_count}`);

  console.log("\n--- 需要留意 ---");
  if (unsettled.length === 0) console.log("  沒有「已授權但還沒請款也沒取消」的付款授權。");
  for (const row of unsettled) console.log(`  付款授權 ${row.status}：${row.n} 筆（清空後系統會忘記它們；LINE Pay 端可能仍保留額度）`);
  console.log("  不會被清空、但可能記著即將消失的訂單的紀錄（筆數）：");
  for (const row of kept) console.log(`    ${row.table_name.padEnd(30)} ${row.n}`);

  console.log("\n--- 結論 ---");
  if (has008) console.log("  008 已經套用，不需要清空。");
  else if (totalRows === 0) console.log("  沒有團購相關資料，可以直接套用 008：npm run postgres:migrate");
  else console.log(`  有 ${totalRows} 筆資料。套用 008 前必須先清空（刪除後無法復原，請先備份）。`);
  console.log("\n這個指令沒有修改任何資料。");
}

main().catch((error) => {
  console.error("檢查失敗：" + String(error.message).split("\n")[0]);
  process.exitCode = 1;
});
