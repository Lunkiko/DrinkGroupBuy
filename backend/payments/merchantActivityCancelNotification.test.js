"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const {
  cancelMerchantGroupBuyActivity,
  buildActivityCancelledNotification
} = require("./merchantActivityCancelService");

// 和 settlementService 一樣，呼叫推播後不等待，測試需先讓它完成。
function flushMicrotasks() {
  return new Promise((resolve) => setImmediate(resolve));
}

function fakeCancelRepository({ activityStatus = "recruiting", orders, failOrderIds = [] }) {
  return {
    kind: "postgres",
    getActivityForCancellation: async () => ({
      id: "activity-1",
      store_id: "store-1",
      title: "手搖飲團購",
      status: activityStatus,
      deadline_at: "2099-01-01T00:00:00.000Z",
      withdrawal_lock_minutes: 30
    }),
    listEligibleOrders: async () => orders,
    cancelOrder: async ({ orderId }) => {
      if (failOrderIds.includes(orderId)) return { error: "boom" };
      return { orderId };
    },
    cancelActivityStatus: async () => ({ id: "activity-1", status: "cancelled" }),
    withOperationLock: (lockInput, operation) => operation()
  };
}

const baseInput = (repository, extra = {}) => ({
  activityId: "activity-1",
  actorUserId: "merchant-1",
  reason: "店休",
  now: "2026-10-04T00:00:00.000Z",
  canManageStore: () => true,
  merchantGroupBuyActivityCancelRepository: repository,
  paymentAuthorizationCancelRepository: undefined,
  logger: { error() {} },
  ...extra
});

test("buildActivityCancelledNotification only addresses customers whose order was really cancelled", () => {
  const notification = buildActivityCancelledNotification({
    activity: { id: "activity-1", title: "手搖飲團購" },
    eligibleOrders: [
      { id: "order-1", customer_user_id: "user-1" },
      { id: "order-2", customer_user_id: "user-1" },
      { id: "order-3", customer_user_id: "user-2" },
      { id: "order-4", customer_user_id: null }
    ],
    cancelledOrderIds: ["order-1", "order-2", "order-4"]
  });

  assert.deepEqual(notification.userIds, ["user-1"]);
  assert.equal(notification.title, "團購已取消");
  assert.match(notification.body, /手搖飲團購/);
  assert.match(notification.body, /不會扣款/);
  assert.deepEqual(notification.data, { type: "group_buy_cancelled", activityId: "activity-1" });
});

test("cancelMerchantGroupBuyActivity pushes to customers of cancelled orders but not to one whose cancel failed", async (t) => {
  const fetchCalls = [];
  t.mock.method(global, "fetch", async (url, options) => {
    fetchCalls.push({ url, options });
    return { ok: true, status: 200 };
  });
  const repository = fakeCancelRepository({
    orders: [
      { id: "order-1", customer_user_id: "user-ok", payment_status: "pending" },
      { id: "order-2", customer_user_id: "user-void-failed", payment_status: "pending" }
    ],
    failOrderIds: ["order-2"]
  });

  const result = await cancelMerchantGroupBuyActivity(baseInput(repository, {
    pushTokenRepository: {
      getPushTokensForUsers: async (userIds) => {
        assert.deepEqual(userIds, ["user-ok"]);
        return ["token-ok"];
      }
    }
  }));
  await flushMicrotasks();

  assert.deepEqual(result.cancelledOrderIds, ["order-1"]);
  assert.deepEqual(result.failedOrderIds, ["order-2"]);
  assert.equal(fetchCalls.length, 1);
  const [message] = JSON.parse(fetchCalls[0].options.body);
  assert.equal(message.to, "token-ok");
  assert.equal(message.data.type, "group_buy_cancelled");
});

test("cancelMerchantGroupBuyActivity sends nothing when the activity was already cancelled (idempotent retry)", async (t) => {
  const fetchMock = t.mock.method(global, "fetch", async () => {
    throw new Error("fetch should not be called");
  });
  const repository = fakeCancelRepository({
    activityStatus: "cancelled",
    orders: [{ id: "order-1", customer_user_id: "user-1", payment_status: "pending" }]
  });

  const result = await cancelMerchantGroupBuyActivity(baseInput(repository, {
    pushTokenRepository: { getPushTokensForUsers: async () => ["token-a"] }
  }));
  await flushMicrotasks();

  assert.equal(result.idempotent, true);
  assert.equal(fetchMock.mock.callCount(), 0);
});

test("cancelMerchantGroupBuyActivity still succeeds when no push repository is wired", async () => {
  const repository = fakeCancelRepository({
    orders: [{ id: "order-1", customer_user_id: "user-1", payment_status: "pending" }]
  });

  const result = await cancelMerchantGroupBuyActivity(baseInput(repository));

  assert.deepEqual(result.cancelledOrderIds, ["order-1"]);
});

// 有專屬 LINE Pay 帳號的店家，取消團購解除授權時必須使用該店的憑證，不可退回全平台共用帳號。
test("cancelMerchantGroupBuyActivity voids with the store's own LINE Pay account", async (t) => {
  const previousBaseUrl = process.env.LINE_PAY_API_BASE_URL;
  const fakeEnv = { LINE_PAY_CONFIRM_URL: "http://127.0.0.1:9/confirm", LINE_PAY_CANCEL_URL: "http://127.0.0.1:9/cancel" };
  const previous = Object.fromEntries(Object.keys(fakeEnv).map((key) => [key, process.env[key]]));
  Object.assign(process.env, fakeEnv, { LINE_PAY_API_BASE_URL: "http://127.0.0.1:9" });
  t.after(() => {
    for (const [key, value] of Object.entries({ ...previous, LINE_PAY_API_BASE_URL: previousBaseUrl })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const channelIds = [];
  t.mock.method(global, "fetch", async (url, options) => {
    channelIds.push(options.headers["X-LINE-ChannelId"]);
    return { ok: true, status: 200, text: async () => JSON.stringify({ returnCode: "0000" }) };
  });

  const result = await cancelMerchantGroupBuyActivity(baseInput(
    fakeCancelRepository({
      orders: [{ id: "order-1", customer_user_id: "user-1", payment_status: "authorized", payment_provider: "line_pay" }]
    }),
    {
      paymentAuthorizationCancelRepository: {
        kind: "postgres",
        getAuthorizationContext: async () => ({
          authorization: { orderId: "order-1", status: "authorized", providerAuthorizationId: "tx-1" }
        }),
        voidAuthorization: async () => ({ status: "voided" })
      },
      storePaymentAccountRepository: {
        getOrderStoreId: async () => "store-1",
        getActiveAccountForStore: async () => ({ channelId: "store-1-channel", channelSecret: "store-1-secret" })
      }
    }
  ));

  assert.deepEqual(result.failedOrderIds, []);
  assert.deepEqual(channelIds, ["store-1-channel"]);
});

// 結算請款失敗的訂單在 LINE Pay 仍有圈存，管理員強制取消時要一併解除；解除失敗也照樣取消並發警報。
function fakeVoidRepository(authorizationStatus, voided) {
  return {
    kind: "postgres",
    getAuthorizationContext: async () => ({
      authorization: { id: "authorization-1", orderId: "order-failed", status: authorizationStatus, providerAuthorizationId: "tx-failed" }
    }),
    voidAuthorization: async (input) => { voided.push(input); return { status: "authorization_voided" }; },
    recordVoidFailure: async () => null
  };
}

function stubLinePay(t, voidReturnCode) {
  const keys = ["LINE_PAY_CHANNEL_ID", "LINE_PAY_CHANNEL_SECRET", "LINE_PAY_API_BASE_URL", "LINE_PAY_CONFIRM_URL", "LINE_PAY_CANCEL_URL", "ALERT_WEBHOOK_URL"];
  const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  Object.assign(process.env, {
    LINE_PAY_CHANNEL_ID: "channel", LINE_PAY_CHANNEL_SECRET: "secret",
    LINE_PAY_CONFIRM_URL: "http://127.0.0.1:9/confirm", LINE_PAY_CANCEL_URL: "http://127.0.0.1:9/cancel",
    LINE_PAY_API_BASE_URL: "http://127.0.0.1:9", ALERT_WEBHOOK_URL: "http://127.0.0.1:9/alert"
  });
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const urls = [];
  t.mock.method(global, "fetch", async (url) => {
    urls.push(String(url));
    const payload = String(url).includes("/void") ? { returnCode: voidReturnCode } : { returnCode: "0000" };
    return { ok: true, status: 200, text: async () => JSON.stringify(payload) };
  });
  return urls;
}

test("admin cancel releases the leftover LINE Pay hold of an order whose capture failed", async (t) => {
  const urls = stubLinePay(t, "0000");
  const voided = [];
  const repository = fakeCancelRepository({
    activityStatus: "ordering",
    orders: [{ id: "order-failed", customer_user_id: "user-1", payment_status: "failed", payment_provider: "line_pay" }]
  });
  const result = await cancelMerchantGroupBuyActivity(baseInput(repository, {
    unconditional: true,
    paymentAuthorizationCancelRepository: fakeVoidRepository("authorized", voided)
  }));
  assert.deepEqual(result.cancelledOrderIds, ["order-failed"]);
  assert.ok(urls.some((url) => url.endsWith("/v3/payments/authorizations/tx-failed/void")), urls.join(", "));
  assert.equal(voided.length, 1);
});

test("admin cancel still cancels a capture-failed order and alerts when the leftover hold cannot be released", async (t) => {
  const urls = stubLinePay(t, "1165");
  const voided = [];
  const repository = fakeCancelRepository({
    activityStatus: "ordering",
    orders: [{ id: "order-failed", customer_user_id: "user-1", payment_status: "failed", payment_provider: "line_pay" }]
  });
  const result = await cancelMerchantGroupBuyActivity(baseInput(repository, {
    unconditional: true,
    paymentAuthorizationCancelRepository: fakeVoidRepository("authorized", voided)
  }));
  assert.deepEqual(result.cancelledOrderIds, ["order-failed"]);
  assert.equal(voided.length, 0);
  assert.ok(urls.includes("http://127.0.0.1:9/alert"), urls.join(", "));
});

test("a failed order with no live LINE Pay hold is cancelled without calling LINE Pay", async (t) => {
  const urls = stubLinePay(t, "0000");
  const repository = fakeCancelRepository({
    orders: [{ id: "order-never-paid", customer_user_id: "user-1", payment_status: "failed", payment_provider: null }]
  });
  const result = await cancelMerchantGroupBuyActivity(baseInput(repository));
  await flushMicrotasks();
  assert.deepEqual(result.cancelledOrderIds, ["order-never-paid"]);
  assert.ok(!urls.some((url) => url.includes("/void")), urls.join(", "));
});
