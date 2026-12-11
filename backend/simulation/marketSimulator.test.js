"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  getSimulationBlockedReason,
  simulatedCupLimit,
  readSimulatorConfig,
  createMarketSimulator,
  startMarketSimulationScheduler
} = require("./marketSimulator");

test("預設關閉，LINE_PAY_ENV=production 一律拒絕啟動", () => {
  assert.match(getSimulationBlockedReason({}), /not true/);
  assert.match(
    getSimulationBlockedReason({ MARKET_SIMULATION_ENABLED: "true", LINE_PAY_ENV: "production" }),
    /production/
  );
  assert.equal(getSimulationBlockedReason({ MARKET_SIMULATION_ENABLED: "true", LINE_PAY_ENV: "sandbox" }), null);

  const scheduler = startMarketSimulationScheduler({
    env: { MARKET_SIMULATION_ENABLED: "true", LINE_PAY_ENV: "production" }
  });
  assert.equal(scheduler.enabled, false);
});

test("設定值有上下限，間隔至少 10 秒、截止時間至少 31 分鐘", () => {
  const config = readSimulatorConfig({
    MARKET_SIMULATION_INTERVAL_MS: "1",
    MARKET_SIMULATION_MIN_DEADLINE_MINUTES: "5",
    MARKET_SIMULATION_JOIN_PROBABILITY: "9"
  });
  assert.equal(config.intervalMs, 10_000);
  assert.equal(config.minDeadlineMinutes, 31);
  assert.equal(config.joinProbability, 1);
  assert.equal(config.joinScope, "simulated");
});

function createFakes({ openCount = 0, stores = [{ store_id: "store-1", merchant_user_id: "merchant-1" }], activities = [] } = {}) {
  const calls = { activities: [], orders: [], pending: [], confirms: [], sql: [] };
  const database = {
    async query(sql) {
      calls.sql.push(sql);
      if (/COUNT\(\*\)::integer AS open_count/.test(sql)) return { rows: [{ open_count: openCount }] };
      if (/FROM stores store/.test(sql)) return { rows: stores };
      if (/SELECT activity\.id, activity\.store_id/.test(sql)) return { rows: activities };
      if (/FROM users user_account/.test(sql)) return { rows: [{ id: "sim-customer-001" }] };
      if (/FROM menu_items WHERE/.test(sql)) return { rows: [{ id: "menu-1" }] };
      if (/FROM customization_options/.test(sql)) {
        return { rows: [{ id: "opt-s", option_type: "size" }, { id: "opt-t", option_type: "topping" }] };
      }
      return { rows: [] };
    }
  };
  return {
    calls,
    deps: {
      database,
      activityRepository: {
        async createActivity(input) { calls.activities.push(input); return { id: "activity-1" }; }
      },
      orderRepository: {
        async createOrder(input) {
          calls.orders.push(input);
          return { order: { id: "order-1", originalAmount: 120 } };
        }
      },
      authorizationRequestRepository: {
        async createPendingAuthorization(input) { calls.pending.push(input); return { id: "auth-1" }; }
      },
      authorizationConfirmRepository: {
        async confirmAuthorization(input) { calls.confirms.push(input); return { status: "authorized" }; }
      }
    }
  };
}

const alwaysYes = { openProbability: 1, joinProbability: 1 };

test("開團：用商家帳號建立活動，帶 sim- 冪等鍵，截止晚於 30 分鐘、取餐晚於截止 30 分鐘", async () => {
  const { calls, deps } = createFakes();
  const simulator = createMarketSimulator({
    ...deps,
    config: { ...readSimulatorConfig({}), ...alwaysYes },
    random: () => 0,
    nowProvider: () => "2026-12-02T10:00:00.000Z"
  });
  const summary = await simulator.tick();

  assert.equal(summary.opened.opened, true);
  assert.equal(calls.activities.length, 1);
  const activity = calls.activities[0];
  assert.equal(activity.createdByUserId, "merchant-1");
  assert.match(activity.idempotencyKey, /^sim-/);
  for (const time of [activity.deadlineAt, activity.pickupStartAt, activity.pickupEndAt]) {
    assert.equal(Date.parse(time) % (5 * 60_000), 0, `應為 5 分鐘整數：${time}`);
  }
  const deadlineGap = Date.parse(activity.deadlineAt) - Date.parse(activity.startAt);
  assert.ok(deadlineGap >= 31 * 60_000);
  assert.ok(Date.parse(activity.pickupStartAt) - Date.parse(activity.deadlineAt) >= 30 * 60_000);
});

test("開團數量已達上限時不再開團", async () => {
  const { calls, deps } = createFakes({ openCount: 3 });
  const simulator = createMarketSimulator({
    ...deps,
    config: { ...readSimulatorConfig({}), ...alwaysYes, maxOpenActivities: 3 },
    random: () => 0,
    nowProvider: () => "2026-12-02T10:00:00.000Z"
  });
  const summary = await simulator.tick();
  assert.equal(summary.opened.opened, false);
  assert.equal(summary.opened.reason, "open_activity_cap_reached");
  assert.equal(calls.activities.length, 0);
});

test("加入：模擬顧客下單後用 mock_line_pay 建立並確認授權，不呼叫真金流", async () => {
  const { calls, deps } = createFakes({ activities: [{ id: "activity-9", store_id: "store-1" }] });
  const simulator = createMarketSimulator({
    ...deps,
    config: { ...readSimulatorConfig({}), openProbability: 0, joinProbability: 1 },
    random: () => 0,
    nowProvider: () => "2026-12-02T10:00:00.000Z"
  });
  const summary = await simulator.tick();

  assert.equal(summary.joins.length, 1);
  assert.equal(summary.joins[0].joined, true);
  assert.equal(calls.orders[0].customerUserId, "sim-customer-001");
  assert.equal(calls.orders[0].activityId, "activity-9");
  assert.deepEqual(calls.orders[0].items[0].customizationOptionIds, ["opt-s"]);
  assert.equal(calls.pending[0].provider, "mock_line_pay");
  assert.equal(calls.pending[0].amount, 120);
  assert.equal(calls.confirms[0].provider, "mock_line_pay");
  assert.equal(calls.confirms[0].providerTransactionId, calls.pending[0].providerTransactionId);
  assert.match(calls.pending[0].providerTransactionId, /^sim-tx-/);
});

test("授權沒成功就不算加入成功", async () => {
  const { deps } = createFakes({ activities: [{ id: "activity-9", store_id: "store-1" }] });
  deps.authorizationConfirmRepository.confirmAuthorization = async () => ({ error: "capacity_exceeded" });
  const simulator = createMarketSimulator({
    ...deps,
    config: { ...readSimulatorConfig({}), openProbability: 0, joinProbability: 1 },
    random: () => 0
  });
  const summary = await simulator.tick();
  assert.equal(summary.joins[0].joined, false);
  assert.equal(summary.joins[0].reason, "capacity_exceeded");
});

test("停止杯數介於成團門檻與上限之間，而且多數團不會滿", () => {
  const limits = Array.from({ length: 200 }, (_, index) => simulatedCupLimit(`activity-${index}`, 5, 20));
  assert.ok(limits.every((limit) => limit >= 5 && limit <= 20));
  assert.ok(limits.filter((limit) => limit === 20).length < 40);
  assert.equal(simulatedCupLimit("activity-1", 5, 20), simulatedCupLimit("activity-1", 5, 20));
});

test("超過停止杯數就不下單", async () => {
  const { calls, deps } = createFakes({ activities: [{ id: "activity-9", store_id: "store-1" }] });
  const query = deps.database.query;
  deps.database.query = async (sql, params) => (/FROM promotion_tiers/.test(sql)
    ? { rows: [{ first_tier_cups: 5, maximum_cups: 20, current_cups: 20 }] }
    : query(sql, params));
  const simulator = createMarketSimulator({
    ...deps,
    config: { ...readSimulatorConfig({}), openProbability: 0, joinProbability: 1 },
    random: () => 0
  });
  const summary = await simulator.tick();
  assert.equal(summary.joins[0].reason, "simulated_cup_limit");
  assert.equal(calls.orders.length, 0);
});

test("tick 內部出錯只記錄、不拋出", async () => {
  const { deps } = createFakes();
  deps.database.query = async () => { throw new Error("db down"); };
  const logged = [];
  const simulator = createMarketSimulator({
    ...deps,
    config: readSimulatorConfig({}),
    logger: { error: (...args) => logged.push(args) }
  });
  const summary = await simulator.tick();
  assert.equal(summary.error, "db down");
  assert.equal(logged.length, 1);
});

const focusEnv = {
  MARKET_SIMULATION_FOCUS_STORE_ID: "store-1",
  MARKET_SIMULATION_FOCUS_FIRST_DEADLINE: "2026-12-04T17:30:00+08:00",
  MARKET_SIMULATION_FOCUS_LAST_DEADLINE: "2026-12-04T20:30:00+08:00"
};

function createFocusSimulator(deps, now, overrides = {}) {
  return createMarketSimulator({
    ...deps,
    config: { ...readSimulatorConfig(focusEnv), openProbability: 0, joinProbability: 0, ...overrides },
    random: () => 0,
    nowProvider: () => now
  });
}

function createFocusFakes(options) {
  const fakes = createFakes(options);
  const query = fakes.deps.database.query;
  fakes.deps.database.query = async (sql, params) => (/ORDER BY merchant_user\.user_id/.test(sql)
    ? { rows: [{ merchant_user_id: "merchant-1" }] }
    : query(sql, params));
  return fakes;
}

test("定時開團：設定不完整就停用", () => {
  assert.equal(readSimulatorConfig({}).focus, null);
  assert.equal(readSimulatorConfig({ ...focusEnv, MARKET_SIMULATION_FOCUS_LAST_DEADLINE: "x" }).focus, null);
});

test("定時開團：截止前 1 小時開，同一時段冪等鍵固定", async () => {
  const { calls, deps } = createFocusFakes();
  assert.deepEqual((await createFocusSimulator(deps, "2026-12-04T08:29:00.000Z").tick()).focus, []);

  const summary = await createFocusSimulator(deps, "2026-12-04T08:30:00.000Z").tick();
  assert.equal(summary.focus.length, 1);
  assert.equal(calls.activities.length, 1);
  assert.equal(calls.activities[0].deadlineAt, "2026-12-04T09:30:00.000Z");
  assert.equal(calls.activities[0].idempotencyKey, "sim-focus-2026-12-04T09:30:00.000Z");
});

test("定時開團：七個時段各開一次，重送不算新開團", async () => {
  const { deps } = createFocusFakes();
  const seen = new Set();
  deps.activityRepository.createActivity = async (input) => {
    const replay = seen.has(input.idempotencyKey);
    seen.add(input.idempotencyKey);
    return { id: input.idempotencyKey, isIdempotentReplay: replay };
  };
  let opened = 0;
  for (let time = Date.parse("2026-12-04T08:00:00.000Z"); time <= Date.parse("2026-12-04T13:00:00.000Z"); time += 60_000) {
    opened += (await createFocusSimulator(deps, new Date(time).toISOString()).tick()).focus.length;
  }
  assert.equal(seen.size, 7);
  assert.equal(opened, 7);
});

test("定時開團：時段內隨機開團跳過該門市", async () => {
  const { deps } = createFocusFakes();
  const summary = await createFocusSimulator(deps, "2026-12-04T10:00:00.000Z", { openProbability: 1 }).tick();
  assert.equal(summary.opened.reason, "no_eligible_store");
});

test("定時開團：模擬顧客補到上限前 1 杯為止", async () => {
  const run = async (currentCups) => {
    const { deps } = createFocusFakes({ activities: [{ id: "activity-9", store_id: "store-1" }] });
    const query = deps.database.query;
    deps.database.query = async (sql, params) => (/FROM promotion_tiers/.test(sql)
      ? { rows: [{ first_tier_cups: 8, maximum_cups: 16, current_cups: currentCups }] }
      : query(sql, params));
    return (await createFocusSimulator(deps, "2026-12-04T10:00:00.000Z").tick()).joins[0];
  };
  assert.equal((await run(14)).joined, true);
  assert.equal((await run(15)).reason, "simulated_cup_limit");
});
