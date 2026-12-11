"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const {
  requestLinePayAuthorization, requestManualLinePayRepayment, resolveLinePayAccountOverrides, refundLinePayPayment,
} = require("./linePayService");
const { getPickupOverdueRule } = require("./orderRuleConsent");
const { findPendingLinePayPayment } = require("./linePayPendingStore");

// 假 repository 沿用 storePaymentAccountRepository.js 的介面，
// 僅提供測試 resolveLinePayAccountOverrides 各分支所需的行為。
// repository 的實際 SQL 由 scripts/store-payment-account-postgres-smoke.js 在真實 PostgreSQL 驗證。
function createFakeRepository({ storeId = "store-with-account", account = null } = {}) {
  const calls = [];
  return {
    calls,
    async getOrderStoreId(input) {
      calls.push(["getOrderStoreId", input]);
      return input.orderId === "order-no-store" ? null : storeId;
    },
    async getActiveAccountForStore(input) {
      calls.push(["getActiveAccountForStore", input]);
      return account;
    },
  };
}

test("provider other than line_pay never queries the repository", async () => {
  const repository = createFakeRepository();
  const result = await resolveLinePayAccountOverrides({
    orderId: "order-1", provider: "mock_line_pay", storePaymentAccountRepository: repository,
  });
  assert.deepEqual(result, {});
  assert.deepEqual(repository.calls, []);
});

test("no repository injected falls back to {} without throwing", async () => {
  const result = await resolveLinePayAccountOverrides({ orderId: "order-1", provider: "line_pay" });
  assert.deepEqual(result, {});
});

test("no orderId falls back to {} without querying", async () => {
  const repository = createFakeRepository();
  const result = await resolveLinePayAccountOverrides({
    provider: "line_pay", storePaymentAccountRepository: repository,
  });
  assert.deepEqual(result, {});
  assert.deepEqual(repository.calls, []);
});

test("an order whose store can't be resolved falls back to {}", async () => {
  const repository = createFakeRepository();
  const result = await resolveLinePayAccountOverrides({
    orderId: "order-no-store", provider: "line_pay", storePaymentAccountRepository: repository,
  });
  assert.deepEqual(result, {});
});

test("a store with no account row yet falls back to {} -- the global env default, not an error", async () => {
  const repository = createFakeRepository({ account: null });
  const result = await resolveLinePayAccountOverrides({
    orderId: "order-1", provider: "line_pay", storePaymentAccountRepository: repository,
  });
  assert.deepEqual(result, {});
});

test("a store with an active account gets back exactly its own credentials", async () => {
  const repository = createFakeRepository({
    storeId: "store-42",
    account: { channelId: "channel-42", channelSecret: "secret-42" },
  });
  const result = await resolveLinePayAccountOverrides({
    orderId: "order-1", provider: "line_pay", storePaymentAccountRepository: repository,
  });
  assert.deepEqual(result, { channelId: "channel-42", channelSecret: "secret-42" });
  assert.deepEqual(repository.calls, [
    ["getOrderStoreId", { orderId: "order-1" }],
    ["getActiveAccountForStore", { storeId: "store-42", provider: "line_pay" }],
  ]);
});

// 資安審查（2026-10-22）。以 captureId/providerTransactionId 指定的退款必須使用該筆請款實際所屬門市的帳號。以 captureId 查找退款時，
// 請求中的 body.orderId 未經驗證，可能指向與實際退款請款不同的訂單或門市。
test("a refund keyed by captureId uses the capture's real store's account, not body.orderId's", async () => {
  const storePaymentAccountRepository = (() => {
    const calls = [];
    const accountsByStore = {
      "store-A-wrong": { channelId: "channel-A", channelSecret: "secret-A" },
      "store-B-real": { channelId: "channel-B", channelSecret: "secret-B" },
    };
    const storeByOrder = { "order-A-wrong": "store-A-wrong", "order-B-real": "store-B-real" };
    return {
      calls,
      async getOrderStoreId(input) {
        calls.push(["getOrderStoreId", input]);
        return storeByOrder[input.orderId];
      },
      async getActiveAccountForStore(input) {
        calls.push(["getActiveAccountForStore", input]);
        return accountsByStore[input.storeId];
      },
    };
  })();

  const paymentRefundRepository = {
    kind: "postgres",
    withOperationLock: (input, operation) => operation(),
    async createPendingRefund() {
      return {
        refund: { id: "refund-1", refundAmount: 30 },
        alreadyExists: false,
        capture: { id: "capture-B" },
        authorization: { orderId: "order-B-real", providerAuthorizationId: "txn-123" },
        order: { id: "order-B-real" },
        remainingRefundableAmount: 70,
        totalRefundedAmount: 0,
      };
    },
    async completeRefund() {
      return { refund: { id: "refund-1", status: "refunded", refundAmount: 30 } };
    },
  };

  const providerCalls = [];
  const providerRefunder = async (transactionId, input, accountOverrides) => {
    providerCalls.push({ transactionId, input, accountOverrides });
    return { info: { refundTransactionId: "r1", refundTransactionDate: "now", refundAmount: 30 } };
  };

  await refundLinePayPayment({
    authUser: { id: "admin-1", roles: ["admin"] },
    body: { captureId: "capture-B", orderId: "order-A-wrong" },
    paymentRefundRepository,
    storePaymentAccountRepository,
    providerRefunder,
  });

  assert.deepEqual(providerCalls[0].accountOverrides, { channelId: "channel-B", channelSecret: "secret-B" });
  assert.deepEqual(
    storePaymentAccountRepository.calls.find(([name]) => name === "getOrderStoreId"),
    ["getOrderStoreId", { orderId: "order-B-real" }],
    "must resolve the store from the capture's real order, not body.orderId"
  );
});

// 攔截對 LINE Pay 的 HTTP 呼叫並換上假憑證，不會連到任何伺服器。測試結束後還原環境變數。
function stubLinePayHttp(t, respond) {
  const fakeEnv = {
    LINE_PAY_CHANNEL_ID: "platform-channel",
    LINE_PAY_CHANNEL_SECRET: "platform-secret",
    LINE_PAY_CONFIRM_URL: "http://127.0.0.1:9/confirm",
    LINE_PAY_CANCEL_URL: "http://127.0.0.1:9/cancel",
    LINE_PAY_API_BASE_URL: "http://127.0.0.1:9",
    LINE_PAY_CURRENCY: "TWD",
    LINE_PAY_CAPTURE_SEPARATED: "true",
  };
  const previous = Object.fromEntries(Object.keys(fakeEnv).map((key) => [key, process.env[key]]));
  Object.assign(process.env, fakeEnv);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const sent = [];
  t.mock.method(global, "fetch", async (url, options) => {
    sent.push({ url: String(url), headers: options.headers, body: options.body ? JSON.parse(options.body) : null });
    const payload = respond?.(String(url)) || { returnCode: "0000", info: { transactionId: "tx-1", paymentUrl: {} } };
    return { ok: true, status: 200, text: async () => JSON.stringify(payload) };
  });
  return sent;
}

test("a client cannot override currency or turn authorization into immediate capture", async (t) => {
  const sent = stubLinePayHttp(t);
  const { ruleType, ruleVersion } = getPickupOverdueRule();

  await requestLinePayAuthorization({
    authUser: { id: "customer-1", roles: ["customer"] },
    body: {
      orderId: "order-tamper",
      amount: 100,
      currency: "JPY",
      captureSeparated: false,
      providerOrderId: "client-chosen-id",
      ruleConsent: { accepted: true, ruleType, ruleVersion },
    },
    now: "2026-11-26T00:00:00.000Z",
    authorizationRequestRepository: {
      kind: "postgres",
      withRequestLock: async (orderId, operation) => operation(),
      getOrderPaymentContext: async () => ({
        id: "order-tamper", customerUserId: "customer-1", originalAmount: 100,
        paymentStatus: "pending",
        orderStatus: "submitted",
        activityStatus: "recruiting", deadlineAt: "2999-01-01T00:00:00.000Z",
      }),
      getLatestAuthorizationForOrder: async () => null,
      recordRuleConsent: async (input) => ({ id: "consent-1", ...input }),
      createPendingAuthorization: async (input) => ({
        id: "authorization-1", orderId: input.orderId, providerAuthorizationId: input.providerTransactionId,
      }),
    },
    reliabilityJobRepository: { enqueueJob: async () => ({}) },
  });

  assert.equal(sent.length, 1);
  assert.equal(sent[0].body.currency, "TWD");
  assert.deepEqual(sent[0].body.options, { payment: { capture: false } });
  assert.notEqual(sent[0].body.orderId, "client-chosen-id");
  assert.equal(findPendingLinePayPayment({ orderId: "order-tamper" }).currency, "TWD");
});

// 重新付款的原交易查詢必須走 PostgreSQL repository。漏傳時會改查舊的 SQLite 並得到 missing，
// 讓「原交易已扣款」與「解除原授權」兩道檢查都被跳過。
function createRepaymentDependencies(calls) {
  const original = {
    id: "authorization-original", orderId: "order-repay", provider: "line_pay",
    status: "authorized", providerAuthorizationId: "tx-original",
  };
  return {
    authUser: { id: "customer-1", roles: ["customer"] },
    body: { orderId: "order-repay" },
    now: "2026-11-26T00:00:00.000Z",
    manualRepaymentRepository: {
      kind: "postgres",
      withOperationLock: async (value, operation) => operation(),
      getRepaymentContext: async () => ({
        orderId: "order-repay", customerUserId: "customer-1", eligible: true,
        finalAmount: 90, cutoffAt: "2999-01-01T00:00:00.000Z", originalAuthorization: original,
      }),
    },
    paymentCaptureRepository: {
      getAuthorizationContext: async () => ({ authorization: original }),
      captureAuthorization: async (value) => {
        calls.push(["captureAuthorization", value.providerTransactionId]);
        return { order: { id: "order-repay", paymentStatus: "captured" } };
      },
    },
    authorizationCancelRepository: {
      kind: "postgres",
      getAuthorizationContext: async () => ({ authorization: original }),
      voidAuthorization: async (value) => {
        calls.push(["voidAuthorization", value.providerTransactionId]);
        return { ...original, status: "authorization_voided" };
      },
      recordVoidFailure: async () => {},
    },
    authorizationRequestRepository: {
      createPendingAuthorization: async (input) => ({
        id: "authorization-repay", orderId: input.orderId, providerAuthorizationId: input.providerTransactionId,
      }),
    },
    reliabilityJobRepository: { enqueueJob: async () => ({}) },
  };
}

function respondWithOriginalStatus(payStatus) {
  return (url) => (url.includes("/v3/payments?") || url.endsWith("/v3/payments")
    ? { returnCode: "0000", info: [{ transactionId: "tx-original", payStatus }] }
    : null);
}

test("repayment releases the still-authorized original transaction before creating a new payment", async (t) => {
  const sent = stubLinePayHttp(t, respondWithOriginalStatus("AUTHORIZATION"));
  const calls = [];

  await requestManualLinePayRepayment(createRepaymentDependencies(calls));

  assert.deepEqual(calls, [["voidAuthorization", "tx-original"]]);
  assert.equal(sent.length, 3);
  assert.match(sent[0].url, /transactionId=tx-original/);
  assert.ok(sent[1].url.endsWith("/authorizations/tx-original/void"));
  assert.ok(sent[2].url.endsWith("/payments/request"));
  assert.equal(sent[2].body.currency, "TWD");
});

test("repayment is refused when LINE Pay says the original transaction was already captured", async (t) => {
  const sent = stubLinePayHttp(t, respondWithOriginalStatus("CAPTURE"));
  const calls = [];

  await assert.rejects(
    requestManualLinePayRepayment(createRepaymentDependencies(calls)),
    (error) => error.statusCode === 409 && error.payload.status === "already_paid",
  );

  assert.deepEqual(calls, [["captureAuthorization", "tx-original"]]);
  assert.equal(sent.some((request) => request.url.includes("payments/request")), false);
});
