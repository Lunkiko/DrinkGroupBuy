// 驗證核准商家退款申請時，退款是用該門市自己的 LINE Pay 帳號送出。

"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { approveRefundRequest } = require("./refundRequestService");

test("approving a refund request refunds through the store's own LINE Pay channel", async (t) => {
  const fakeEnv = {
    LINE_PAY_CHANNEL_ID: "platform-channel",
    LINE_PAY_CHANNEL_SECRET: "platform-secret",
    LINE_PAY_API_BASE_URL: "http://127.0.0.1:9",
    LINE_PAY_CONFIRM_URL: "http://127.0.0.1:9/confirm",
    LINE_PAY_CANCEL_URL: "http://127.0.0.1:9/cancel",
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
    sent.push({ url: String(url), headers: options.headers });
    return { ok: true, status: 200, text: async () => JSON.stringify({ returnCode: "0000", info: { refundTransactionId: "refund-tx" } }) };
  });

  const refund = { id: "refund-1", refundAmount: 30, status: "pending" };
  await approveRefundRequest({
    authUser: { id: "admin-1", roles: ["admin"] },
    requestId: "request-1",
    paymentRefundRepository: {
      kind: "postgres",
      withOperationLock: async (input, operation) => operation(),
      getRefundRequestById: async () => ({ id: "request-1", orderId: "order-1", requestedAmount: 30, status: "pending" }),
      getLatestAuthorizationForOrder: async () => ({ provider: "line_pay" }),
      createPendingRefund: async () => ({
        refund, alreadyExists: false,
        authorization: { providerAuthorizationId: "tx-1" },
        order: { id: "order-1" },
      }),
      completeRefund: async () => ({ refund: { ...refund, status: "refunded" } }),
      approveRefundRequest: async () => ({ id: "request-1", status: "approved" }),
    },
    storePaymentAccountRepository: {
      getOrderStoreId: async () => "store-2",
      getActiveAccountForStore: async () => ({ channelId: "store-2-channel", channelSecret: "store-2-secret" }),
    },
  });

  const refundCall = sent.find((call) => call.url.endsWith("/v3/payments/tx-1/refund"));
  assert.ok(refundCall, sent.map((call) => call.url).join(", "));
  assert.equal(refundCall.headers["X-LINE-ChannelId"], "store-2-channel");
});
