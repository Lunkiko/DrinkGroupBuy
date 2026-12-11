"use strict";

// 統一執行 PostgreSQL 遷移。舊有 apply-postgres-*.js 腳本各自探查特定表或欄位，判斷該次遷移是否已套用。
// 現在改用遷移工具慣用的 schema_migrations 追蹤表。
//
// 用法：DATABASE_URL=postgres://... node database/migrate.js
//
// 新遷移檔案的規則（database/migrations/NNN_description.sql）。
// - 檔名須以數字版本開頭，例如 "005_add_thing.sql"。
// - 檔案內請勿自行加 BEGIN/COMMIT，執行器會為每個檔案開啟交易。
// - 001 與 002 早於此執行器，已有 BEGIN/COMMIT。PostgreSQL 遇到交易內的 BEGIN 會發出警告並略過，因此這兩檔仍可執行。
//   但檔案內的 COMMIT 會早於執行器記錄版本的 INSERT，讓這兩個操作之間留下已知的短暫空窗。詳見下方說明。

const fs = require("node:fs");
const path = require("node:path");
const { Client } = require("pg");
const { createPostgresConnectionOptions } = require("../backend/database/postgresConnection");

const migrationsDir = path.join(__dirname, "migrations");

// 下方的協調鎖使用一個任選但固定的鍵。程式庫內每個呼叫端都須在存取 schema_migrations 前取得同一把鎖。
// 可選其他數值，前提是所有呼叫端一致。
const MIGRATION_ADVISORY_LOCK_KEY = 729001;

// 連線只在「連線、遷移、關閉」的短時間內開啟，和 App 的連線池分開。
// 較短的連線逾時，以及 statement_timeout 和 lock_timeout，能讓緩慢或被鎖住的 PostgreSQL 在幾秒內明確回報錯誤，
// 避免呼叫端（例如伺服器啟動流程）無限等待。
const MIGRATION_CONNECT_TIMEOUT_MS = 10_000;
const MIGRATION_STATEMENT_TIMEOUT_MS = 30_000;
const MIGRATION_LOCK_TIMEOUT_MS = 15_000;

async function main() {
  if (!process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL is required");
  }
  const result = await connectAndRunMigrations();
  if (result.appliedCount === 0) {
    console.log(`Already up to date (${result.totalCount} migration(s) applied, nothing pending).`);
  } else {
    console.log(`Applied ${result.appliedCount} migration(s). Now at version ${result.latestVersion}.`);
  }
}

// main() 命令列入口與 backend/server.js 的啟動程序共用連線、遷移與關閉流程。
// 遷移連線的開啟和關閉集中於此處的 try/finally。
async function connectAndRunMigrations() {
  const client = new Client({
    ...createPostgresConnectionOptions(),
    connectionTimeoutMillis: MIGRATION_CONNECT_TIMEOUT_MS,
    statement_timeout: MIGRATION_STATEMENT_TIMEOUT_MS,
    lock_timeout: MIGRATION_LOCK_TIMEOUT_MS,
  });
  await client.connect();
  try {
    return await runMigrations(client);
  } finally {
    await client.end();
  }
}

// main() 與快速驗證腳本 scripts/postgres-migration-runner-smoke.js 共用此邏輯，
// 兩者透過真實 pg 用戶端執行相同流程，避免測試自行重寫遷移步驟而與實際行為不同。
//
// 檢查或套用遷移前先取得協調鎖，無論回傳或拋錯，都會在 finally 釋放。
// 若兩個程序同時啟動，同一版本可能同時被判斷為待執行。此鎖讓另一方等待，避免兩邊同時執行 DDL 或觸發唯一鍵衝突。
// 上方連線的 lock_timeout 限制等鎖時間，逾時會回報明確錯誤。
async function runMigrations(client) {
  await client.query("SELECT pg_advisory_lock($1)", [MIGRATION_ADVISORY_LOCK_KEY]);
  try {
    const files = listMigrationFiles();
    await ensureMigrationsTable(client);
    const applied = await getAppliedVersions(client);
    const pending = files.filter((file) => !applied.has(file.version));

    for (const file of pending) {
      await applyMigration(client, file);
    }

    return {
      totalCount: files.length,
      appliedCount: pending.length,
      latestVersion: files.length > 0 ? files[files.length - 1].version : null,
    };
  } finally {
    await client.query("SELECT pg_advisory_unlock($1)", [MIGRATION_ADVISORY_LOCK_KEY]);
  }
}

function listMigrationFiles() {
  if (!fs.existsSync(migrationsDir)) return [];
  const names = fs.readdirSync(migrationsDir).filter((name) => name.endsWith(".sql"));
  const files = names.map((name) => {
    const match = name.match(/^(\d+)_/);
    if (!match) {
      throw new Error(
        `Migration file ${name} does not start with a numeric version prefix `
        + `(expected e.g. "005_description.sql")`
      );
    }
    return { version: match[1], name, path: path.join(migrationsDir, name) };
  });

  const seen = new Map();
  for (const file of files) {
    const existing = seen.get(file.version);
    if (existing) {
      throw new Error(`Duplicate migration version ${file.version}: ${existing.name} and ${file.name}`);
    }
    seen.set(file.version, file);
  }

  files.sort((a, b) => a.version.localeCompare(b.version, undefined, { numeric: true }));
  return files;
}

async function ensureMigrationsTable(client) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version text PRIMARY KEY,
      name text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `);
}

async function getAppliedVersions(client) {
  const result = await client.query("SELECT version FROM schema_migrations");
  return new Set(result.rows.map((row) => row.version));
}

// 已知限制：若遷移檔內含自己的 BEGIN/COMMIT（僅 001 和 002），檔內 COMMIT 會先結束交易，
// 之後才執行 INSERT INTO schema_migrations。這兩步對這兩份檔案並非原子操作。
// 若程序在兩者之間中止，結構已套用但版本未記錄，重跑會因 "relation already exists" 失敗，
// 需手動執行 INSERT INTO schema_migrations (version, name) VALUES (...) 來補記錄。
// 新遷移檔請勿自行加 BEGIN/COMMIT，讓結構變更與版本記錄同時在同一交易提交。
async function applyMigration(client, file) {
  const sql = fs.readFileSync(file.path, "utf8");
  await client.query("BEGIN");
  try {
    await client.query(sql);
    await client.query(
      "INSERT INTO schema_migrations (version, name, applied_at) VALUES ($1, $2, now())",
      [file.version, file.name]
    );
    await client.query("COMMIT");
    console.log(`Applied ${file.name}`);
  } catch (error) {
    await client.query("ROLLBACK");
    throw new Error(`Failed to apply ${file.name}: ${error.message}`, { cause: error });
  }
}

module.exports = {
  listMigrationFiles,
  runMigrations,
  ensureMigrationsTable,
  getAppliedVersions,
  connectAndRunMigrations,
};

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
