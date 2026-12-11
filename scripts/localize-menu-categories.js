"use strict";

// 將種子商家仍在使用的英文分類代碼（coffee、fruit、milk_tea、tea）改成其他商家已使用的中文名稱。顧客點餐畫面會直接顯示分類欄位的原始值，因此顧客會看到英文標籤。
// 只變更 menu_items 的分類文字，價格、品項、選項及訂單均保留原樣。也會一併修改已下架的舊品項，避免同一商家同時使用兩種寫法。
//
// node scripts/localize-menu-categories.js                  只預覽，顯示將變更的內容
//  node scripts/localize-menu-categories.js --apply          寫入變更
//
// 選項如下。
//  --allow-remote   DATABASE_URL 指向本機以外的資料庫時必須指定，例如 Azure 展示資料庫
//
// 依 002 與 007 門市既有用語對應類別：coffee 為咖啡類，fruit 為果茶類，milk_tea 為鮮奶茶類，tea 為茶類。
//
// 安全限制如下。未指定 --apply 時一律不寫入，非本機資料庫還需指定 --allow-remote。整批變更在同一筆交易中執行，重複執行不會變更資料。
// 對有重要資料的資料庫使用 --apply 前請先備份（Azure 展示資料庫可用 pg_dump 或 Azure 入口網站的備份功能）。

require("../backend/auth"); // 從 backend/.env 載入尚未設定的變數。
const { randomUUID } = require("node:crypto");
const { createRuntimeDatabaseAdapter } = require("../backend/database");

const { describeTarget } = require("./helpers/databaseTarget");
const CATEGORY_MAP = [
  ["coffee", "咖啡類"],
  ["fruit", "果茶類"],
  ["milk_tea", "鮮奶茶類"],
  ["tea", "茶類"],
];

async function countByStoreAndCategory(database) {
  const result = await database.query(`
    SELECT store_id, category, COUNT(*)::integer AS n
    FROM menu_items WHERE category = ANY($1::text[])
    GROUP BY store_id, category ORDER BY store_id, category
  `, [CATEGORY_MAP.map(([from]) => from)]);
  return result.rows;
}

async function main() {
  const argv = process.argv.slice(2);
  const unknown = argv.filter((flag) => !["--apply", "--allow-remote", "--help", "-h"].includes(flag));
  if (unknown.length > 0) throw new Error(`不認得的參數：${unknown.join("、")}（用 --help 看說明）`);
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(require("node:fs").readFileSync(__filename, "utf8").split("\n").slice(2, 20).map((line) => line.replace(/^\/\/ ?/, "")).join("\n"));
    return;
  }
  const apply = argv.includes("--apply");
  if (!process.env.DATABASE_URL) throw new Error("需要設定 DATABASE_URL 才知道要連哪個資料庫。");
  const target = describeTarget(process.env.DATABASE_URL);
  console.log(`目標資料庫：${target.host} / ${target.database}（${target.isLocal ? "本機" : "遠端"}）`);
  if (!target.isLocal && !argv.includes("--allow-remote")) {
    throw new Error("目標不是本機資料庫。若確定要寫入遠端（例如 Azure 展示環境），請加上 --allow-remote。");
  }

  const database = createRuntimeDatabaseAdapter({ runtime: "postgres" });
  try {
    const rows = await countByStoreAndCategory(database);
    if (rows.length === 0) return console.log("沒有英文分類代碼，不需要修改。");
    const toChinese = new Map(CATEGORY_MAP);
    console.log("\n將要修改（含已下架的舊品項）：");
    for (const row of rows) console.log(`  ${row.store_id}  ${row.category} → ${toChinese.get(row.category)}：${row.n} 筆`);
    const total = rows.reduce((sum, row) => sum + row.n, 0);
    if (!apply) return console.log(`\n共 ${total} 筆。這是預覽，沒有寫入任何東西。確定要寫入請加上 --apply（寫入前請先備份）。`);

    const now = new Date().toISOString();
    await database.transaction(async (transaction) => {
      for (const [from, to] of CATEGORY_MAP) {
        await transaction.query("UPDATE menu_items SET category = $2, updated_at = $3 WHERE category = $1", [from, to, now]);
      }
      await transaction.query(`
        INSERT INTO audit_logs (id, actor_user_id, action_type, resource_type, resource_id, metadata_json, created_at)
        VALUES ($1, NULL, 'admin_localize_menu_categories', 'menu_items', 'category-localization', $2::jsonb, $3)
      `, [`audit-log-${randomUUID()}`, JSON.stringify({ map: Object.fromEntries(CATEGORY_MAP), updatedCount: total }), now]);
    });
    const left = await countByStoreAndCategory(database);
    if (left.length > 0) throw new Error(`修改後仍有英文分類代碼：${JSON.stringify(left)}`);
    console.log(`\n已修改 ${total} 筆，英文分類代碼殘留 0 筆。`);
  } finally {
    await database.close();
  }
}

main().catch((error) => {
  console.error(`失敗：${error.message}`);
  process.exitCode = 1;
});
