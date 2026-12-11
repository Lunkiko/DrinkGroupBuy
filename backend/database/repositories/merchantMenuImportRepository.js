"use strict";

const { randomUUID } = require("node:crypto");
const { createRuntimeDatabaseAdapter } = require("..");

// 僅支援 PostgreSQL，理由和 merchantApplicationRepository.js 相同。這是新的管理工具，沒有舊版 SQLite 路徑要保留，
// 而且專案執行環境已永久切換至 PostgreSQL（見 AGENTS.md）。
//
// 更換既有菜單時不會永久刪除舊資料。order_items、cart_draft_items 和 order_revision_items 都參照 menu_items(id)，
// 而且沒有 ON DELETE 子句（見 database/schema.sql）。曾經接過訂單的門市若執行 DELETE，會違反外鍵約束。就算門市還沒接過訂單，刪除也只會失去來源紀錄。
// 做法是將目前所有可販售品項停用（is_available = false），再新增送來的品項。顧客和商家會看到一份全新菜單，歷史訂單也仍然參照有效且未被改動的舊品項。
function createMerchantMenuImportRepository(input = {}) {
  const ownsDatabase = !input.database;
  const database = input.database || createRuntimeDatabaseAdapter({ ...input, runtime: "postgres" });
  return {
    kind: "postgres",
    importMenuItems: (value) => importMenuItemsPostgres(database, value),
    close: async () => {
      if (ownsDatabase) await database.close();
    },
  };
}

async function importMenuItemsPostgres(database, input = {}) {
  const now = input.now || new Date().toISOString();

  return database.transaction(async (transaction) => {
    const storeResult = await transaction.query(
      "SELECT id FROM stores WHERE id = $1 FOR UPDATE", [input.storeId]
    );
    if (!storeResult.rows[0]) return { error: "store_not_found" };

    const retiredResult = await transaction.query(`
      UPDATE menu_items SET is_available = false, updated_at = $2
      WHERE store_id = $1 AND is_available = true
      RETURNING id
    `, [input.storeId, now]);
    const retiredMenuItemIds = retiredResult.rows.map((row) => row.id);

    const createdMenuItemIds = [];
    for (const item of input.items) {
      const menuItemId = `menu-item-${randomUUID()}`;
      await transaction.query(`
        INSERT INTO menu_items (
          id, store_id, name, category, description, base_price,
          is_available, created_at, updated_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8)
      `, [
        menuItemId, input.storeId, item.name, item.category,
        item.description || null, Number(item.basePrice), Boolean(item.isAvailable), now,
      ]);

      for (const group of item.customizationGroups) {
        await transaction.query(`
          INSERT INTO menu_item_customization_rules (
            menu_item_id, option_type, min_selections, max_selections, created_at, updated_at
          ) VALUES ($1, $2, $3, $4, $5, $5)
        `, [menuItemId, group.optionType, Number(group.minSelections), Number(group.maxSelections), now]);

        for (const [index, option] of group.options.entries()) {
          await transaction.query(`
            INSERT INTO customization_options (
              id, menu_item_id, option_type, label, price_delta, sort_order, is_available
            ) VALUES ($1, $2, $3, $4, $5, $6, $7)
          `, [
            `customization-option-${randomUUID()}`, menuItemId, group.optionType,
            option.label, Number(option.priceDelta), index, Boolean(option.isAvailable),
          ]);
        }
      }

      createdMenuItemIds.push(menuItemId);
    }

    await transaction.query(`
      INSERT INTO audit_logs (
        id, actor_user_id, action_type, resource_type, resource_id, metadata_json, created_at
      ) VALUES ($1, $2, 'admin_import_menu_items', 'store', $3, $4::jsonb, $5)
    `, [
      `audit-log-${randomUUID()}`, input.actorUserId || null, input.storeId,
      JSON.stringify({
        menuItemIds: createdMenuItemIds,
        importedCount: createdMenuItemIds.length,
        retiredMenuItemIds,
        retiredCount: retiredMenuItemIds.length,
      }), now,
    ]);

    return { menuItemIds: createdMenuItemIds, retiredCount: retiredMenuItemIds.length };
  });
}

module.exports = {
  createMerchantMenuImportRepository,
};
