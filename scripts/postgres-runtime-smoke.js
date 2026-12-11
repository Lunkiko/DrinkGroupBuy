// 有 DATABASE_URL 時，驗證後端在 PostgreSQL 上的執行行為。

"use strict";

const assert = require("node:assert/strict");
const { createRuntimeDatabaseAdapter } = require("../backend/database");
const {
  createStoreMenuReadRepository,
} = require("../backend/database/repositories/storeMenuReadRepository");
const {
  createGroupBuyActivityReadRepository,
} = require("../backend/database/repositories/groupBuyActivityReadRepository");
const {
  createAuthProfileReadRepository,
} = require("../backend/database/repositories/authProfileReadRepository");

async function main() {
  if (!process.env.DATABASE_URL) {
    console.log("PostgreSQL runtime smoke skipped: DATABASE_URL is not set.");
    return;
  }
  const database = createRuntimeDatabaseAdapter({ runtime: "postgres" });
  try {
    const health = await database.healthCheck();
    assert.equal(health.ok, true);
    const requiredTables = await database.query(`
      SELECT table_name
      FROM information_schema.tables
      WHERE table_schema = 'public'
        AND table_name IN ('payment_reliability_jobs', 'operation_locks')
      ORDER BY table_name
    `);
    assert.deepEqual(
      requiredTables.rows.map((row) => row.table_name),
      ["operation_locks", "payment_reliability_jobs"]
    );
    const storeMenuRepository = createStoreMenuReadRepository({
      runtime: "postgres",
      database,
    });
    const menu = await storeMenuRepository.getPublicStoreMenu("store-001");
    assert.equal(menu?.store.id, "store-001");
    assert.equal(menu?.menuItems.length, 2);
    assert.ok(menu.menuItems.every((item) => item.customizationGroups.length === 4));
    const groupBuyActivityRepository = createGroupBuyActivityReadRepository({
      runtime: "postgres",
      database,
    });
    const activities = await groupBuyActivityRepository.listActivities();
    assert.ok(Array.isArray(activities));
    const authProfileRepository = createAuthProfileReadRepository({
      runtime: "postgres",
      database,
    });
    const merchant = await authProfileRepository.getById("user-merchant-001");
    assert.deepEqual(merchant?.roles, ["merchant"]);
    assert.equal(merchant?.merchantStores[0]?.id, "store-001");
    assert.equal(merchant?.merchantStores[0]?.permissionLevel, null);
    const devUsers = await authProfileRepository.listDevUsers();
    assert.equal(devUsers.length, 12);
    console.log("PostgreSQL runtime smoke test passed.");
  } finally {
    await database.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
