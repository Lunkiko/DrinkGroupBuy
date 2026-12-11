// 驗證逾期釋放圈存失敗時的處理：第一次失敗發警報、之後不重複發；訂單被鎖住時跳過，不算失敗。

"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { releaseLeftoverPaymentHolds } = require("./expirationService");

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
    const payload = String(url).includes("/void") ? { returnCode: voidReturnCode } : {};
    return { ok: true, status: 200, text: async () => JSON.stringify(payload) };
  });
  return urls;
}

function createInput(holds, { locked = false } = {}) {
  return {
    now: "2026-11-29T00:00:00.000Z",
    logger: { error() {}, info() {} },
    pickupCredentialRepository: { kind: "postgres", listLeftoverPaymentHolds: async () => holds },
    authorizationCancelRepository: {
      kind: "postgres",
      withOperationLock: async (input, operation) => {
        if (locked) {
          const error = new Error("locked");
          error.code = "operation_locked";
          throw error;
        }
        return operation();
      },
      getAuthorizationContext: async ({ orderId }) => ({
        authorization: { id: `authorization-${orderId}`, orderId, status: "authorized", providerAuthorizationId: `tx-${orderId}` }
      }),
      voidAuthorization: async () => ({ status: "authorization_voided" }),
      recordVoidFailure: async () => null
    }
  };
}

test("a failed release alerts once, and not again for a hold that already failed before", async (t) => {
  const urls = stubLinePay(t, "1165");
  const summary = await releaseLeftoverPaymentHolds(createInput([
    { orderId: "first", providerTransactionId: "tx-first", provider: "line_pay", previouslyFailed: false },
    { orderId: "again", providerTransactionId: "tx-again", provider: "line_pay", previouslyFailed: true }
  ]));
  assert.deepEqual(summary, { checkedCount: 2, releasedCount: 0, failedCount: 2 });
  assert.equal(urls.filter((url) => url.endsWith("/alert")).length, 1);
});

test("a hold whose order is locked by another payment operation is skipped without an alert", async (t) => {
  const urls = stubLinePay(t, "0000");
  const summary = await releaseLeftoverPaymentHolds(createInput([
    { orderId: "busy", providerTransactionId: "tx-busy", provider: "line_pay", previouslyFailed: false }
  ], { locked: true }));
  assert.deepEqual(summary, { checkedCount: 1, releasedCount: 0, failedCount: 0 });
  assert.equal(urls.length, 0);
});

test("nothing happens without the PostgreSQL repositories", async () => {
  assert.deepEqual(await releaseLeftoverPaymentHolds({}), { checkedCount: 0, releasedCount: 0, failedCount: 0 });
});
