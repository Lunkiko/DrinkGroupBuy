"use strict";

// 用 database/demo-menu/menus.json 的完整菜單取代展示商家原先的種子菜單。這份檔案從 Azure 展示後端匯出，分類已用中文。種子資料中每家店只有一兩種飲料，
// 展示內容不夠豐富。此命令相當於把各商家的 CSV 貼到 /admin/stores/<id>/import-menu，且只需一次執行。
// 舊品項會下架（is_available = false）並保留記錄，讓歷史訂單的參照依然有效。此指令碼與管理員匯入頁面呼叫同一個 repository。
//
// node scripts/import-demo-menus.js                    只預覽，顯示將變更的內容
//  node scripts/import-demo-menus.js --apply            寫入變更
//
// 選項如下。
//  --stores store-001,store-003   只處理這些商家（預設處理檔案中的所有商家）
//  --file <path>                  使用其他菜單檔（預設為 database/demo-menu/menus.json）
//  --allow-remote                 DATABASE_URL 指向本機以外的資料庫時必須指定
//
// 安全限制如下。未指定 --apply 時一律不寫入，非本機資料庫還需指定 --allow-remote。有進行中團購（draft、recruiting、confirmed、ordering、
// ready_for_pickup）的商家會略過。菜單與檔案相同的商家也會略過，重複執行不會變更資料。每家商家各自在一筆交易中處理。請先備份，
// 虛擬機上可使用 scripts\backup-vm-database.ps1。
//
// 請在 scripts/seed-demo-data.js 之前執行，因為展示訂單會使用當時存在的菜單品項建立。

const fs = require("node:fs");
const path = require("node:path");
require("../backend/auth"); // 從 backend/.env 載入尚未設定的變數。
const { createRuntimeDatabaseAdapter } = require("../backend/database");
const { createMerchantMenuImportRepository } = require("../backend/database/repositories/merchantMenuImportRepository");

const { describeTarget } = require("./helpers/databaseTarget");
const BUSY_ACTIVITY_STATUSES = ["draft", "recruiting", "confirmed", "ordering", "ready_for_pickup"];
const OPTION_TYPES = new Set(["sweetness", "ice", "size", "topping"]);
const DEFAULT_FILE = path.join(__dirname, "..", "database", "demo-menu", "menus.json");

function parseArguments(argv) {
  const options = { apply: false, allowRemote: false, help: false, stores: null, file: DEFAULT_FILE };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === "--apply") options.apply = true;
    else if (flag === "--allow-remote") options.allowRemote = true;
    else if (flag === "--help" || flag === "-h") options.help = true;
    else if (flag === "--stores" || flag === "--file") {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("--")) throw new Error(`${flag} 需要一個值`);
      index += 1;
      if (flag === "--stores") options.stores = value.split(",").map((text) => text.trim()).filter(Boolean);
      else options.file = path.resolve(value);
    } else {
      throw new Error(`不認得的參數：${flag}（用 --help 看說明）`);
    }
  }
  return options;
}

// 貼到管理員匯入頁面的菜單也會套用相同規則（backend/server.js 中的 validateMenuItemInput）。這裡在任何寫入前先檢查，讓有誤的檔案在開始前就整份失敗，避免寫入一半才中止。
function validateMenusFile(data) {
  const problems = [];
  if (!data || typeof data.stores !== "object" || data.stores === null) return ["檔案裡沒有 stores 物件"];
  for (const [storeId, store] of Object.entries(data.stores)) {
    if (!Array.isArray(store.items) || store.items.length === 0) { problems.push(`${storeId}：沒有任何品項`); continue; }
    const names = new Set();
    for (const item of store.items) {
      const where = `${storeId}「${item.name}」`;
      if (!String(item.name || "").trim()) { problems.push(`${storeId}：有品項沒有名稱`); continue; }
      if (names.has(item.name)) problems.push(`${where}：品名重複`);
      names.add(item.name);
      if (!String(item.category || "").trim()) problems.push(`${where}：分類空白`);
      if (!Number.isInteger(item.basePrice) || item.basePrice < 0) problems.push(`${where}：價格必須是不小於 0 的整數`);
      if (typeof item.isAvailable !== "boolean") problems.push(`${where}：isAvailable 必須是布林值`);
      const seenTypes = new Set();
      for (const group of item.customizationGroups || []) {
        if (!OPTION_TYPES.has(group.optionType)) problems.push(`${where}：選項類型 ${group.optionType} 不合法`);
        if (seenTypes.has(group.optionType)) problems.push(`${where}：選項類型 ${group.optionType} 重複`);
        seenTypes.add(group.optionType);
        const labels = new Set();
        for (const option of group.options || []) {
          if (!String(option.label || "").trim()) problems.push(`${where}：${group.optionType} 有選項沒有名稱`);
          if (labels.has(option.label)) problems.push(`${where}：${group.optionType} 的「${option.label}」重複`);
          labels.add(option.label);
          if (!Number.isInteger(option.priceDelta) || option.priceDelta < 0) problems.push(`${where}：${group.optionType}「${option.label}」加價必須是不小於 0 的整數`);
        }
        const availableCount = (group.options || []).filter((option) => option.isAvailable !== false).length;
        const { minSelections, maxSelections } = group;
        if (!Number.isInteger(minSelections) || minSelections < 0 || !Number.isInteger(maxSelections) || maxSelections < minSelections || maxSelections > availableCount) {
          problems.push(`${where}：${group.optionType} 的可選數量（${minSelections}～${maxSelections}）不合理（可選項目 ${availableCount} 個）`);
        }
      }
    }
  }
  return problems;
}

// 將整份上架菜單轉為可比對的文字，包括品項、選項群組（含選擇限制）和選項（含加價與排序）。檔案與資料庫都轉成此格式，因此「已經相同」代表顧客看到的完整菜單相同，連飲料名稱以外的內容都一併比對。
function menuSignature(items) {
  return JSON.stringify(items
    .map((item) => [
      item.name, item.category, Number(item.basePrice), item.description || null,
      [...item.groups]
        .sort((left, right) => left.optionType.localeCompare(right.optionType))
        .map((group) => [group.optionType, Number(group.minSelections), Number(group.maxSelections),
          group.options.map((option) => [option.label, Number(option.priceDelta), option.isAvailable !== false])]),
    ])
    .sort((left, right) => left[0].localeCompare(right[0])));
}

// 只計入顧客看得到的品項。repository 會依各品項本身的 isAvailable 旗標儲存，檔案中標為不可用的品項會寫入，但不會上架。
function liveFileItems(store) {
  return store.items
    .filter((item) => item.isAvailable)
    .map((item) => ({ ...item, groups: item.customizationGroups }));
}

async function loadLiveMenu(database, storeId) {
  const items = (await database.query(
    "SELECT id, name, category, base_price, description FROM menu_items WHERE store_id = $1 AND is_available = true", [storeId],
  )).rows;
  const itemIds = items.map((row) => row.id);
  if (itemIds.length === 0) return [];
  const rules = (await database.query(
    "SELECT menu_item_id, option_type, min_selections, max_selections FROM menu_item_customization_rules WHERE menu_item_id = ANY($1::text[])",
    [itemIds],
  )).rows;
  const options = (await database.query(
    "SELECT menu_item_id, option_type, label, price_delta, is_available FROM customization_options "
    + "WHERE menu_item_id = ANY($1::text[]) ORDER BY menu_item_id, option_type, sort_order, id",
    [itemIds],
  )).rows;
  return items.map((row) => ({
    name: row.name, category: row.category, basePrice: row.base_price, description: row.description,
    groups: rules.filter((rule) => rule.menu_item_id === row.id).map((rule) => ({
      optionType: rule.option_type, minSelections: rule.min_selections, maxSelections: rule.max_selections,
      options: options
        .filter((option) => option.menu_item_id === row.id && option.option_type === rule.option_type)
        .map((option) => ({ label: option.label, priceDelta: option.price_delta, isAvailable: option.is_available })),
    })),
  }));
}

async function planStore(database, storeId, store) {
  const storeRow = (await database.query("SELECT id, name FROM stores WHERE id = $1", [storeId])).rows[0];
  if (!storeRow) return { storeId, action: "skip", reason: "資料庫裡沒有這間店" };
  const current = await loadLiveMenu(database, storeId);
  const incoming = liveFileItems(store);
  const busy = (await database.query(
    "SELECT COUNT(*)::integer AS n FROM group_buy_activities WHERE store_id = $1 AND status = ANY($2::text[])",
    [storeId, BUSY_ACTIVITY_STATUSES],
  )).rows[0].n;
  const base = { storeId, name: storeRow.name, currentCount: current.length, newCount: incoming.length };
  if (busy > 0) return { ...base, action: "skip", reason: `有 ${busy} 場進行中的團購，不動這間店的菜單` };
  if (menuSignature(current) === menuSignature(incoming)) return { ...base, action: "skip", reason: "菜單已經跟檔案一樣" };
  return { ...base, action: "import" };
}

async function main() {
  const options = parseArguments(process.argv.slice(2));
  if (options.help) {
    console.log(fs.readFileSync(__filename, "utf8").split("\n").slice(2, 26).map((line) => line.replace(/^\/\/ ?/, "")).join("\n"));
    return;
  }
  if (!process.env.DATABASE_URL) throw new Error("需要設定 DATABASE_URL 才知道要連哪個資料庫。");
  const target = describeTarget(process.env.DATABASE_URL);
  console.log(`目標資料庫：${target.host} / ${target.database}（${target.isLocal ? "本機" : "遠端"}）`);
  if (!target.isLocal && !options.allowRemote) {
    throw new Error("目標不是本機資料庫。若確定要寫入遠端，請加上 --allow-remote。");
  }

  const data = JSON.parse(fs.readFileSync(options.file, "utf8"));
  const problems = validateMenusFile(data);
  if (problems.length > 0) throw new Error(`菜單檔案有問題，沒有動資料庫：\n  - ${problems.join("\n  - ")}`);
  const storeIds = options.stores || Object.keys(data.stores);
  const unknown = storeIds.filter((storeId) => !data.stores[storeId]);
  if (unknown.length > 0) throw new Error(`檔案裡沒有這些店家：${unknown.join("、")}`);

  const database = createRuntimeDatabaseAdapter({ runtime: "postgres" });
  try {
    const plans = [];
    for (const storeId of storeIds) plans.push(await planStore(database, storeId, data.stores[storeId]));

    console.log("\n計畫：");
    for (const plan of plans) {
      const label = `${plan.storeId} ${plan.name || ""}`.trim();
      if (plan.action === "import") console.log(`  匯入  ${label}：目前上架 ${plan.currentCount} 項 → 換成 ${plan.newCount} 項（舊品項下架，不刪除）`);
      else console.log(`  略過  ${label}：${plan.reason}`);
    }
    const toImport = plans.filter((plan) => plan.action === "import");
    if (toImport.length === 0) return console.log("\n沒有需要匯入的店家。");
    if (!options.apply) return console.log("\n這是預覽，沒有寫入任何東西。確定要寫入請加上 --apply（寫入前請先備份）。");

    const repository = createMerchantMenuImportRepository({ database });
    console.log("");
    for (const plan of toImport) {
      const result = await repository.importMenuItems({
        storeId: plan.storeId, actorUserId: null, items: data.stores[plan.storeId].items, now: new Date().toISOString(),
      });
      if (result.error) throw new Error(`${plan.storeId} 匯入失敗：${result.error}`);
      const after = (await database.query(
        "SELECT COUNT(*)::integer AS n FROM menu_items WHERE store_id = $1 AND is_available = true", [plan.storeId],
      )).rows[0].n;
      if (after !== plan.newCount) throw new Error(`${plan.storeId} 匯入後上架品項是 ${after} 項，預期 ${plan.newCount} 項`);
      console.log(`  已匯入 ${plan.storeId}：新增 ${result.menuItemIds.length} 項、下架舊的 ${result.retiredCount} 項，現在上架 ${after} 項`);
    }
    console.log("\n完成。接著可以執行 scripts/seed-demo-data.js（展示用歷史訂單會用這些新菜單）。");
  } finally {
    await database.close();
  }
}

main().catch((error) => {
  console.error(`失敗：${error.message}`);
  process.exitCode = 1;
});
