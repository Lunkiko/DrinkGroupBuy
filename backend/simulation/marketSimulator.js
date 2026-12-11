"use strict";

// 市場模擬器：定時讓商家自動開團，並讓模擬顧客隨機加入，讓展示／測試環境不用一直手動開團。
//
// 安全設計（金流相關，請勿放寬）：
// - 預設關閉，必須明確設定 MARKET_SIMULATION_ENABLED=true 才會啟動。
// - LINE_PAY_ENV=production 時一律拒絕啟動，避免在真金流環境產生假訂單。
// - 模擬訂單使用 provider = 'mock_line_pay' 的授權。請款與解除授權本來就對 mock_line_pay 走模擬回應、不呼叫 LINE Pay，
//   所以不需要修改任何結算程式。
// - 模擬顧客帳號 id 一律以 sim-customer- 開頭；模擬活動以 audit_logs 的 idempotencyKey 前綴 sim- 辨識。不新增欄位或 migration。
// - 只用既有的 repository 寫入（建立活動、建立訂單、授權確認），因此容量、截止時間、折扣門檻檢查都和真實流程一致。

const { randomUUID } = require("node:crypto");

const SIM_CUSTOMER_PREFIX = "sim-customer-";
const SIM_ACTIVITY_KEY_PREFIX = "sim-";
const SIM_PROVIDER = "mock_line_pay";
const MINUTE_MS = 60 * 1000;

// 定時開團（展示用）：指定門市在固定時段每 30 分鐘結一團，每團截止前 1 小時開，模擬顧客補到只剩 1～2 杯。
const FOCUS_SLOT_MS = 30 * MINUTE_MS;
const FOCUS_LEAD_MS = 60 * MINUTE_MS;
const FOCUS_MIN_REMAINING_MS = 31 * MINUTE_MS;
const FOCUS_MAX_SLOTS = 48;
const FOCUS_TIERS = [
  { targetCups: 8, discountPercent: 5 },
  { targetCups: 12, discountPercent: 10 },
  { targetCups: 16, discountPercent: 15 }
];

const ACTIVITY_TITLES = ["下午茶揪團", "下班一起喝", "宿舍團購", "社團補給團", "辦公室下午茶", "週末放鬆團"];
const CUSTOMER_NAMES = [
  "小明", "阿華", "小美", "阿傑", "小芸", "阿翔", "小琪", "阿豪", "小宇", "阿玲",
  "小安", "阿成", "小涵", "阿哲", "小薇", "阿凱", "小雯", "阿宏", "小柔", "阿德"
];

function readBoolean(value, fallback) {
  if (value == null || value === "") return fallback;
  return ["1", "true", "yes", "on"].includes(String(value).trim().toLowerCase());
}

// 截止與取餐時間取到 5 分鐘整數（無秒數）；往後取，才不會低於最短截止時間。
function roundUpToFiveMinutes(timeMs) {
  const step = 5 * MINUTE_MS;
  return Math.ceil(timeMs / step) * step;
}

function readNumber(value, fallback, { min, max } = {}) {
  const number = Number(value);
  if (value == null || value === "" || !Number.isFinite(number)) return fallback;
  return Math.min(max ?? Infinity, Math.max(min ?? -Infinity, number));
}

// 模擬顧客不把每團塞滿：每團依 id 固定抽一個停止杯數，介於成團門檻與上限之間，真人仍可繼續加入。
function simulatedCupLimit(activityId, firstTierCups, maximumCups) {
  const hash = [...String(activityId)].reduce((sum, char) => (sum * 31 + char.charCodeAt(0)) % 100003, 7);
  return firstTierCups + (hash % (maximumCups - firstTierCups + 1));
}

// 三個設定要一起給且時間合法，否則視為沒有定時開團。
function readFocusSchedule(env) {
  const storeId = String(env.MARKET_SIMULATION_FOCUS_STORE_ID || "").trim();
  const firstMs = Date.parse(env.MARKET_SIMULATION_FOCUS_FIRST_DEADLINE || "");
  const lastMs = Date.parse(env.MARKET_SIMULATION_FOCUS_LAST_DEADLINE || "");
  if (!storeId || !Number.isFinite(firstMs) || !Number.isFinite(lastMs) || lastMs < firstMs) return null;
  return { storeId, firstMs, lastMs };
}

function readSimulatorConfig(env = process.env) {
  const joinScope = String(env.MARKET_SIMULATION_JOIN_SCOPE || "simulated").trim().toLowerCase();
  return {
    enabled: readBoolean(env.MARKET_SIMULATION_ENABLED, false),
    intervalMs: readNumber(env.MARKET_SIMULATION_INTERVAL_MS, 60_000, { min: 10_000 }),
    maxOpenActivities: Math.floor(readNumber(env.MARKET_SIMULATION_MAX_OPEN_ACTIVITIES, 3, { min: 0, max: 20 })),
    customerPoolSize: Math.floor(readNumber(env.MARKET_SIMULATION_CUSTOMER_POOL, 30, { min: 1, max: 200 })),
    openProbability: readNumber(env.MARKET_SIMULATION_OPEN_PROBABILITY, 0.2, { min: 0, max: 1 }),
    joinProbability: readNumber(env.MARKET_SIMULATION_JOIN_PROBABILITY, 0.35, { min: 0, max: 1 }),
    joinScope: joinScope === "all" ? "all" : "simulated",
    focus: readFocusSchedule(env),
    minDeadlineMinutes: Math.floor(readNumber(env.MARKET_SIMULATION_MIN_DEADLINE_MINUTES, 45, { min: 31, max: 600 })),
    maxDeadlineMinutes: Math.floor(readNumber(env.MARKET_SIMULATION_MAX_DEADLINE_MINUTES, 120, { min: 31, max: 1380 }))
  };
}

// 啟動前的守門條件。回傳不能啟動的原因；null 表示可以啟動。
function getSimulationBlockedReason(env = process.env) {
  if (!readBoolean(env.MARKET_SIMULATION_ENABLED, false)) return "MARKET_SIMULATION_ENABLED is not true";
  if (String(env.LINE_PAY_ENV || "").trim().toLowerCase() === "production") {
    return "LINE_PAY_ENV=production: simulated orders must never run against real payments";
  }
  return null;
}

function createMarketSimulator(input = {}) {
  const { database, activityRepository, orderRepository, authorizationRequestRepository, authorizationConfirmRepository } = input;
  if (!database || !activityRepository || !orderRepository
    || !authorizationRequestRepository || !authorizationConfirmRepository) {
    throw new Error("database and activity/order/authorization repositories are required");
  }
  const config = input.config || readSimulatorConfig(input.env);
  const random = input.random || Math.random;
  const nowProvider = input.nowProvider || (() => new Date().toISOString());
  const logger = input.logger || console;

  const pick = (list) => list[Math.floor(random() * list.length)];
  const randomInt = (min, max) => min + Math.floor(random() * (max - min + 1));

  // 每團隨機 2～3 級：杯數與折扣都逐級遞增，最後一級的杯數就是該團上限。
  function randomTiers() {
    let targetCups = pick([4, 5, 6, 8, 10]);
    let discountPercent = pick([5, 8, 10]);
    return Array.from({ length: pick([2, 3]) }, (_, index) => {
      if (index > 0) {
        targetCups += pick([4, 5, 6, 8, 10]);
        discountPercent += pick([3, 5]);
      }
      return { targetCups, discountPercent };
    });
  }

  async function ensureCustomers(now) {
    const ids = [];
    for (let index = 1; index <= config.customerPoolSize; index += 1) {
      const id = `${SIM_CUSTOMER_PREFIX}${String(index).padStart(3, "0")}`;
      ids.push(id);
      await database.query(`
        INSERT INTO users (id, display_name, status, created_at, updated_at)
        VALUES ($1, $2, 'active', $3, $3)
        ON CONFLICT (id) DO NOTHING
      `, [id, `${CUSTOMER_NAMES[(index - 1) % CUSTOMER_NAMES.length]}${index}`, now]);
      await database.query(`
        INSERT INTO user_roles (id, user_id, role, status, granted_at)
        VALUES ($1, $2, 'customer', 'active', $3)
        ON CONFLICT (user_id, role) DO NOTHING
      `, [`user-role-${id}-customer`, id, now]);
    }
    return ids;
  }

  async function countOpenSimulatedActivities(now) {
    const result = await database.query(`
      SELECT COUNT(*)::integer AS open_count
      FROM group_buy_activities activity
      WHERE activity.status IN ('recruiting', 'confirmed')
        AND activity.deadline_at::timestamptz > $1::timestamptz
        AND EXISTS (
          SELECT 1 FROM audit_logs audit_log
          WHERE audit_log.resource_id = activity.id
            AND audit_log.action_type = 'merchant_create_group_buy_activity'
            AND audit_log.metadata_json->>'idempotencyKey' LIKE $2
        )
    `, [now, `${SIM_ACTIVITY_KEY_PREFIX}%`]);
    return Number(result.rows[0]?.open_count ?? 0);
  }

  // 只挑目前沒有進行中團購、有可點菜單、且有啟用中商家帳號的門市。
  async function listEligibleStores(now) {
    const result = await database.query(`
      SELECT store.id AS store_id, merchant_user.user_id AS merchant_user_id
      FROM stores store
      JOIN merchant_users merchant_user
        ON merchant_user.store_id = store.id AND merchant_user.status = 'active'
      JOIN users user_account
        ON user_account.id = merchant_user.user_id AND user_account.status = 'active'
      JOIN user_roles user_role
        ON user_role.user_id = user_account.id AND user_role.role = 'merchant' AND user_role.status = 'active'
      WHERE EXISTS (
          SELECT 1 FROM menu_items menu_item WHERE menu_item.store_id = store.id AND menu_item.is_available = true
        )
        AND NOT EXISTS (
          SELECT 1 FROM group_buy_activities activity
          WHERE activity.store_id = store.id
            AND activity.status IN ('recruiting', 'confirmed')
            AND activity.deadline_at::timestamptz > $1::timestamptz
        )
    `, [now]);
    return result.rows;
  }

  // 定時時段前後，指定門市只歸定時開團管，隨機開團要跳過它。
  function isFocusStore(storeId, now) {
    const focus = config.focus;
    if (!focus || focus.storeId !== storeId) return false;
    const nowMs = Date.parse(now);
    const guardStartMs = focus.firstMs - FOCUS_LEAD_MS - config.maxDeadlineMinutes * MINUTE_MS;
    return nowMs >= guardStartMs && nowMs < focus.lastMs;
  }

  // 同一時段的冪等鍵固定，重啟或重跑都只會有一團。剩不到 31 分鐘的時段不補開。
  async function openFocusActivities(now) {
    const focus = config.focus;
    if (!focus) return [];
    const nowMs = Date.parse(now);
    const dueSlots = [];
    for (let index = 0; index < FOCUS_MAX_SLOTS; index += 1) {
      const deadlineMs = focus.firstMs + index * FOCUS_SLOT_MS;
      if (deadlineMs > focus.lastMs) break;
      const remainingMs = deadlineMs - nowMs;
      if (remainingMs <= FOCUS_LEAD_MS && remainingMs >= FOCUS_MIN_REMAINING_MS) dueSlots.push(deadlineMs);
    }
    if (dueSlots.length === 0) return [];

    const merchant = await database.query(`
      SELECT merchant_user.user_id AS merchant_user_id
      FROM merchant_users merchant_user
      JOIN users user_account ON user_account.id = merchant_user.user_id AND user_account.status = 'active'
      JOIN user_roles user_role
        ON user_role.user_id = user_account.id AND user_role.role = 'merchant' AND user_role.status = 'active'
      WHERE merchant_user.store_id = $1 AND merchant_user.status = 'active'
      ORDER BY merchant_user.user_id
      LIMIT 1
    `, [focus.storeId]);
    const merchantUserId = merchant.rows[0]?.merchant_user_id;
    if (!merchantUserId) return [{ opened: false, reason: "focus_store_has_no_merchant" }];

    const results = [];
    for (const deadlineMs of dueSlots) {
      const pickupStartMs = deadlineMs + 45 * MINUTE_MS;
      const activity = await activityRepository.createActivity({
        storeId: focus.storeId,
        title: pick(ACTIVITY_TITLES),
        startAt: new Date(nowMs).toISOString(),
        deadlineAt: new Date(deadlineMs).toISOString(),
        pickupStartAt: new Date(pickupStartMs).toISOString(),
        pickupEndAt: new Date(pickupStartMs + 3 * 60 * MINUTE_MS).toISOString(),
        tiers: FOCUS_TIERS,
        createdByUserId: merchantUserId,
        idempotencyKey: `${SIM_ACTIVITY_KEY_PREFIX}focus-${new Date(deadlineMs).toISOString()}`,
        now
      });
      if (!activity || activity.error) {
        logger.error?.("[market-simulation] focus activity failed", { reason: activity?.error || "create_failed" });
        results.push({ opened: false, reason: activity?.error || "create_failed" });
        continue;
      }
      if (activity.isIdempotentReplay) continue;
      results.push({ opened: true, activityId: activity.id, storeId: focus.storeId });
    }
    return results;
  }

  async function openActivity(now) {
    if (random() >= config.openProbability) return { opened: false, reason: "skipped_by_probability" };
    if (await countOpenSimulatedActivities(now) >= config.maxOpenActivities) {
      return { opened: false, reason: "open_activity_cap_reached" };
    }
    const stores = (await listEligibleStores(now)).filter((store) => !isFocusStore(store.store_id, now));
    if (stores.length === 0) return { opened: false, reason: "no_eligible_store" };

    const target = pick(stores);
    const startMs = Date.parse(now);
    const maxDeadline = Math.max(config.minDeadlineMinutes, config.maxDeadlineMinutes);
    const deadlineMs = roundUpToFiveMinutes(startMs + randomInt(config.minDeadlineMinutes, maxDeadline) * MINUTE_MS);
    // 取餐開始時間至少在截止後 30 分鐘；多留一些空檔，避免剛好踩線。
    const pickupStartMs = roundUpToFiveMinutes(deadlineMs + randomInt(40, 90) * MINUTE_MS);
    const activity = await activityRepository.createActivity({
      storeId: target.store_id,
      title: pick(ACTIVITY_TITLES),
      startAt: new Date(startMs).toISOString(),
      deadlineAt: new Date(deadlineMs).toISOString(),
      pickupStartAt: new Date(pickupStartMs).toISOString(),
      pickupEndAt: new Date(pickupStartMs + 3 * 60 * MINUTE_MS).toISOString(),
      tiers: randomTiers(),
      createdByUserId: target.merchant_user_id,
      idempotencyKey: `${SIM_ACTIVITY_KEY_PREFIX}${randomUUID()}`,
      now
    });
    if (!activity || activity.error) {
      return { opened: false, reason: activity?.error || "create_failed", storeId: target.store_id };
    }
    return { opened: true, activityId: activity.id, storeId: target.store_id };
  }

  async function listJoinableActivities(now) {
    const scopeFilter = config.joinScope === "all" ? "" : `
        AND EXISTS (
          SELECT 1 FROM audit_logs audit_log
          WHERE audit_log.resource_id = activity.id
            AND audit_log.action_type = 'merchant_create_group_buy_activity'
            AND audit_log.metadata_json->>'idempotencyKey' LIKE $2
        )`;
    const params = config.joinScope === "all" ? [now] : [now, `${SIM_ACTIVITY_KEY_PREFIX}%`];
    const result = await database.query(`
      SELECT activity.id, activity.store_id
      FROM group_buy_activities activity
      WHERE activity.status IN ('recruiting', 'confirmed')
        AND activity.deadline_at::timestamptz > $1::timestamptz
        ${scopeFilter}
    `, params);
    return result.rows;
  }

  async function pickCustomerWithoutOrder(activityId) {
    const result = await database.query(`
      SELECT user_account.id
      FROM users user_account
      WHERE user_account.id LIKE $1
        AND user_account.status = 'active'
        AND NOT EXISTS (
          SELECT 1 FROM orders order_record
          WHERE order_record.activity_id = $2
            AND order_record.customer_user_id = user_account.id
            AND order_record.status != 'cancelled'
        )
    `, [`${SIM_CUSTOMER_PREFIX}%`, activityId]);
    if (result.rows.length === 0) return null;
    return pick(result.rows).id;
  }

  // 組出合法的品項：每個品項每種選項群組挑一個，加料不選，符合必選規則即可。伺服器端的 repository 仍會重新驗證與計價。
  async function buildRandomItems(storeId) {
    const menuResult = await database.query(`
      SELECT id FROM menu_items WHERE store_id = $1 AND is_available = true
    `, [storeId]);
    if (menuResult.rows.length === 0) return null;

    const itemCount = randomInt(1, Math.min(3, menuResult.rows.length));
    const chosen = [...menuResult.rows].sort(() => random() - 0.5).slice(0, itemCount);
    const items = [];
    for (const menuItem of chosen) {
      const optionsResult = await database.query(`
        SELECT id, option_type FROM customization_options
        WHERE menu_item_id = $1 AND is_available = true
      `, [menuItem.id]);
      const rulesResult = await database.query(`
        SELECT option_type, min_selections FROM menu_item_customization_rules WHERE menu_item_id = $1
      `, [menuItem.id]);
      const optionIds = [];
      const types = [...new Set(optionsResult.rows.map((option) => option.option_type))];
      for (const type of types) {
        const rule = rulesResult.rows.find((candidate) => candidate.option_type === type);
        const minSelections = rule ? Number(rule.min_selections) : (type === "topping" ? 0 : 1);
        const pool = optionsResult.rows.filter((option) => option.option_type === type);
        const count = Math.min(pool.length, Math.max(minSelections, 0));
        optionIds.push(...[...pool].sort(() => random() - 0.5).slice(0, count).map((option) => option.id));
      }
      items.push({ menuItemId: menuItem.id, quantity: randomInt(1, 2), customizationOptionIds: optionIds });
    }
    return items;
  }

  async function exceedsCupLimit(activityId, addedCups, isFocus) {
    const result = await database.query(`
      SELECT MIN(tier.target_cups)::integer AS first_tier_cups,
             MAX(tier.target_cups)::integer AS maximum_cups,
             (SELECT COALESCE(SUM(order_record.total_cups), 0)::integer FROM orders order_record
              WHERE order_record.activity_id = $1 AND order_record.status <> 'cancelled'
                AND order_record.payment_status = 'authorized') AS current_cups
      FROM promotion_tiers tier
      WHERE tier.activity_id = $1
    `, [activityId]);
    const row = result.rows[0];
    if (!row?.maximum_cups) return false;
    // 定時團固定補到上限前 1 杯，湊不進的訂單會被略過，所以最後停在剩 1～2 杯。
    const limit = isFocus
      ? row.maximum_cups - 1
      : simulatedCupLimit(activityId, row.first_tier_cups, row.maximum_cups);
    return row.current_cups + addedCups > limit;
  }

  async function joinActivity(activity, now) {
    const customerUserId = await pickCustomerWithoutOrder(activity.id);
    if (!customerUserId) return { joined: false, activityId: activity.id, reason: "no_free_customer" };
    const items = await buildRandomItems(activity.store_id);
    if (!items) return { joined: false, activityId: activity.id, reason: "no_menu" };
    const addedCups = items.reduce((sum, item) => sum + item.quantity, 0);
    if (await exceedsCupLimit(activity.id, addedCups, isFocusStore(activity.store_id, now))) {
      return { joined: false, activityId: activity.id, reason: "simulated_cup_limit" };
    }

    const created = await orderRepository.createOrder({
      activityId: activity.id,
      customerUserId,
      items,
      fallbackPurchasePreference: random() < 0.7 ? "accept_original_price" : "decline_original_price",
      now
    });
    if (!created?.order) {
      return { joined: false, activityId: activity.id, reason: created?.error || "create_order_failed" };
    }
    const order = created.order;
    const orderId = order.id;
    const providerTransactionId = `sim-tx-${randomUUID()}`;
    const pending = await authorizationRequestRepository.createPendingAuthorization({
      orderId,
      amount: order.originalAmount,
      provider: SIM_PROVIDER,
      providerTransactionId,
      now
    });
    if (!pending) return { joined: false, activityId: activity.id, reason: "authorization_create_failed" };

    const confirmed = await authorizationConfirmRepository.confirmAuthorization({
      orderId,
      provider: SIM_PROVIDER,
      providerTransactionId,
      amount: order.originalAmount,
      providerPayload: { simulated: true },
      now
    });
    if (!confirmed || confirmed.error || confirmed.status !== "authorized") {
      return { joined: false, activityId: activity.id, reason: confirmed?.error || confirmed?.status || "confirm_failed" };
    }
    return { joined: true, activityId: activity.id, orderId, customerUserId };
  }

  async function joinCustomers(now) {
    const activities = await listJoinableActivities(now);
    const results = [];
    for (const activity of activities) {
      // 定時團每輪都嘗試加入，幾分鐘內就接近滿團。
      if (!isFocusStore(activity.store_id, now) && random() >= config.joinProbability) continue;
      results.push(await joinActivity(activity, now));
    }
    return results;
  }

  // 每次排程呼叫一次。任何一步失敗都只記錄、不拋出，避免排程把伺服器弄掛。
  async function tick() {
    const now = nowProvider();
    const summary = { opened: null, focus: [], joins: [] };
    try {
      await ensureCustomers(now);
      summary.focus = await openFocusActivities(now);
      summary.opened = await openActivity(now);
      summary.joins = await joinCustomers(now);
    } catch (error) {
      logger.error?.("[market-simulation] tick failed", { message: error.message });
      summary.error = error.message;
    }
    return summary;
  }

  return { tick, config };
}

function startMarketSimulationScheduler(input = {}) {
  const env = input.env || process.env;
  const blockedReason = getSimulationBlockedReason(env);
  if (blockedReason) return { enabled: false, reason: blockedReason, stop() {} };

  const simulator = createMarketSimulator({ ...input, env });
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      const summary = await simulator.tick();
      const joined = summary.joins.filter((join) => join.joined).length;
      const opened = [summary.opened, ...summary.focus].filter((result) => result?.opened).length;
      if (opened > 0 || joined > 0) {
        console.log(`[market-simulation] opened=${opened} joined=${joined}`);
      }
    } finally {
      running = false;
    }
  }, simulator.config.intervalMs);
  timer.unref?.();
  return {
    enabled: true,
    intervalMs: simulator.config.intervalMs,
    stop() { clearInterval(timer); }
  };
}

module.exports = {
  SIM_CUSTOMER_PREFIX,
  SIM_ACTIVITY_KEY_PREFIX,
  simulatedCupLimit,
  readSimulatorConfig,
  getSimulationBlockedReason,
  createMarketSimulator,
  startMarketSimulationScheduler
};
