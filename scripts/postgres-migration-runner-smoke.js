"use strict";

const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { Client } = require("pg");
const { runMigrations, getAppliedVersions, listMigrationFiles } = require("../database/migrate");

// 驗證統一的遷移執行器（database/migrate.js）能在一次執行中把完全空白的 PostgreSQL 目標更新到目前的 schema，記錄已套用的遷移，並在第二次執行時保持冪等。
// 這是全新伺服器部署需要的能力。測試在用完即丟的 schema 上執行，可以重複執行而不接觸真實資料。
const schemaName = `migration_runner_smoke_${randomUUID().replace(/-/g, "_")}`;

async function main() {
  if (!process.env.DATABASE_URL) {
    console.log("PostgreSQL migration runner smoke skipped: DATABASE_URL is not set.");
    return;
  }
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    const expectedFiles = listMigrationFiles();
    assert.ok(expectedFiles.length > 0, "expected at least one migration file to exist");

    await client.query(`CREATE SCHEMA "${schemaName}"`);
    await client.query(`SET search_path TO "${schemaName}"`);

    // 1. 第一次在完全空白的 schema 上執行，依序套用所有遷移。
    const firstRun = await runMigrations(client);
    assert.equal(firstRun.appliedCount, expectedFiles.length, "first run should apply every migration");
    assert.equal(firstRun.latestVersion, expectedFiles[expectedFiles.length - 1].version);

    const appliedVersions = await getAppliedVersions(client);
    for (const file of expectedFiles) {
      assert.ok(appliedVersions.has(file.version), `${file.name} should be recorded as applied`);
    }

    const tableCountResult = await client.query(
      "SELECT COUNT(*)::integer AS count FROM information_schema.tables WHERE table_schema = $1",
      [schemaName]
    );
    assert.ok(
      Number(tableCountResult.rows[0].count) > 10,
      "a fresh schema should end up with a non-trivial number of tables after all migrations"
    );

    // 2. 第二次在已更新到最新的 schema 上執行，不會套用任何遷移（具備冪等性）。
    const secondRun = await runMigrations(client);
    assert.equal(secondRun.appliedCount, 0, "second run should find nothing pending");
    assert.equal(secondRun.totalCount, expectedFiles.length);

    // 3. 兩個連線同時對仍有待套用遷移的 schema 呼叫 runMigrations()。驗證協調鎖（2026-10-22 程式碼審查發現）確實讓兩者依序執行，
    // 避免同時把同一項遷移視為「待處理」而搶著套用。先重設成空白 schema，確保有實際待執行的工作可競爭。
    await client.query(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`);
    await client.query(`CREATE SCHEMA "${schemaName}"`);
    await client.query(`SET search_path TO "${schemaName}"`);
    const raceClientA = new Client({ connectionString: process.env.DATABASE_URL });
    const raceClientB = new Client({ connectionString: process.env.DATABASE_URL });
    await raceClientA.connect();
    await raceClientB.connect();
    try {
      await raceClientA.query(`SET search_path TO "${schemaName}"`);
      await raceClientB.query(`SET search_path TO "${schemaName}"`);
      const [raceResultA, raceResultB] = await Promise.all([
        runMigrations(raceClientA),
        runMigrations(raceClientB),
      ]);
      // 先取得鎖的一方會套用全部遷移，另一方輪到時已沒有待處理項目。兩者不可同時套用，也都不得出錯。
      const appliedCounts = [raceResultA.appliedCount, raceResultB.appliedCount].sort((a, b) => a - b);
      assert.deepEqual(
        appliedCounts, [0, expectedFiles.length],
        "exactly one of the two racing runs should apply every migration, the other nothing"
      );
      const raceAppliedVersions = await getAppliedVersions(client);
      assert.equal(
        raceAppliedVersions.size, expectedFiles.length,
        "schema_migrations should end up with exactly one row per migration, not duplicates from the race"
      );
    } finally {
      await raceClientA.end();
      await raceClientB.end();
    }

    console.log(
      `PostgreSQL migration runner proof passed: ${expectedFiles.length} migration(s) applied `
      + `to a fresh schema, idempotent re-run confirmed, residue-free schema dropped below.`
    );
  } finally {
    await client.query(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`);
    await client.end();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
