"use strict";

// 備份還原演練（只用本機 Docker 的開發資料庫）：匯出 → 還原到臨時資料庫 → 比對每張表的筆數與限制數量。
// 來源資料庫只讀取。臨時資料庫與容器內的傾印檔結束後一律刪除，資料不離開容器。
//
//   npm run db:restore-drill
//
// 筆數在匯出後才讀取，執行期間請先停止後端，否則新寫入的資料會讓比對失敗。
// 這只證明 pg_dump／pg_restore 流程可用，不代表 Azure 或學校 VM 的備份排程已經設定或可還原。

const { spawnSync } = require("node:child_process");

const container = process.env.RESTORE_DRILL_CONTAINER || "drink-group-buy-postgres-dev";
const database = process.env.RESTORE_DRILL_DATABASE || "drink_group_buy";
const user = process.env.RESTORE_DRILL_USER || "drink_group_buy";
const stamp = Date.now();
const drillDatabase = `restore_drill_${stamp}`;
const dumpPath = `/tmp/${drillDatabase}.dump`;

function inContainer(args) {
  const result = spawnSync("docker", ["exec", container, ...args], { encoding: "utf8", maxBuffer: 20 * 1024 * 1024 });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${args[0]} failed (exit ${result.status}): ${result.stderr.trim()}`);
  return result.stdout.trim();
}

const query = (databaseName, sql) => inContainer(["psql", "-U", user, "-d", databaseName, "-v", "ON_ERROR_STOP=1", "-Atc", sql]);

function snapshot(databaseName) {
  const tables = query(databaseName, `
    SELECT format('%I.%I', table_schema, table_name) FROM information_schema.tables
    WHERE table_type = 'BASE TABLE' AND table_schema NOT IN ('pg_catalog', 'information_schema')
    ORDER BY 1`).split("\n").filter(Boolean);
  const counts = new Map(tables.map((table) => [table, query(databaseName, `SELECT count(*) FROM ${table}`)]));
  counts.set("限制數量", query(databaseName, "SELECT count(*) FROM pg_constraint"));
  counts.set("索引數量", query(databaseName, "SELECT count(*) FROM pg_indexes WHERE schemaname NOT IN ('pg_catalog', 'information_schema')"));
  return counts;
}

function main() {
  let created = false;
  try {
    inContainer(["pg_dump", "-U", user, "-Fc", "-f", dumpPath, database]);
    inContainer(["createdb", "-U", user, drillDatabase]);
    created = true;
    inContainer(["pg_restore", "-U", user, "-d", drillDatabase, "--exit-on-error", "--no-owner", dumpPath]);

    const source = snapshot(database);
    const restored = snapshot(drillDatabase);
    const names = new Set([...source.keys(), ...restored.keys()]);
    const differences = [...names].filter((name) => source.get(name) !== restored.get(name));
    if (differences.length > 0) {
      for (const name of differences) console.error(`不一致 ${name}：來源 ${source.get(name)}，還原後 ${restored.get(name)}`);
      throw new Error(`還原結果有 ${differences.length} 項不一致`);
    }
    const tableCount = source.size - 2;
    const rowCount = [...source].slice(0, tableCount).reduce((sum, [, count]) => sum + Number(count), 0);
    if (tableCount === 0 || rowCount === 0) throw new Error("來源資料庫沒有資料，演練不能證明任何事");
    console.log(`還原演練通過：${tableCount} 張表、${rowCount} 筆資料，限制與索引數量一致。`);
  } finally {
    if (created) inContainer(["dropdb", "-U", user, drillDatabase]);
    inContainer(["rm", "-f", dumpPath]);
  }
}

try {
  main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
