// 驗證對帳日誌只回報需要處理的工作。

"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { logAlertRequiredJobs } = require("./reliabilityService");

test("payment reliability alert logger only reports jobs requiring attention", () => {
  const calls = [];
  const logger = {
    error(label, payload) {
      calls.push({ label, payload });
    }
  };

  logAlertRequiredJobs([
    {
      job: {
        id: "job-alert",
        jobType: "reconcile_line_pay_request",
        resourceType: "payment_authorization",
        resourceId: "authorization-001",
        status: "failed",
        attemptCount: 3,
        maxAttempts: 3,
        alertRequired: true,
        lastError: { message: "provider unavailable" }
      }
    },
    {
      job: {
        id: "job-retry",
        alertRequired: false
      }
    },
    { result: { status: "completed" } }
  ], logger, "line_pay_reconciliation");

  assert.deepEqual(calls, [{
    label: "[payment-reliability-alert]",
    payload: {
      source: "line_pay_reconciliation",
      jobId: "job-alert",
      jobType: "reconcile_line_pay_request",
      resourceType: "payment_authorization",
      resourceId: "authorization-001",
      status: "failed",
      attemptCount: 3,
      maxAttempts: 3,
      lastError: { message: "provider unavailable" }
    }
  }]);
});

test("payment reliability alert logger tolerates an empty result", () => {
  assert.doesNotThrow(() => logAlertRequiredJobs(undefined, {}, "line_pay_reconciliation"));
});

// LINE Pay 已確認、但系統拒絕的圈存（例如團購已取消或已結算），對帳時要解除，失敗就發警報。
const { reconcileLinePayRequestJob } = require("./reliabilityService");

function stubLinePayHttp(t, respond) {
  const fakeEnv = {
    LINE_PAY_CHANNEL_ID: "platform-channel",
    LINE_PAY_CHANNEL_SECRET: "platform-secret",
    LINE_PAY_API_BASE_URL: "http://127.0.0.1:9",
    LINE_PAY_CONFIRM_URL: "http://127.0.0.1:9/confirm",
    LINE_PAY_CANCEL_URL: "http://127.0.0.1:9/cancel",
    ALERT_WEBHOOK_URL: "http://127.0.0.1:9/alert-webhook",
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
  t.mock.method(global, "fetch", async (url) => {
    sent.push(String(url));
    const payload = respond(String(url));
    return { ok: true, status: 200, text: async () => JSON.stringify(payload) };
  });
  return sent;
}

function createRejectedReconciliation(voided) {
  const authorization = { id: "authorization-r", orderId: "order-r", providerAuthorizationId: "tx-r", paymentFlow: "authorization" };
  return {
    job: { payload: { orderId: "order-r", providerTransactionId: "tx-r" } },
    dependencies: {
      checker: async () => ({ returnCode: "0123" }),
      detailsRetriever: async () => ({ returnCode: "0000", info: [{ payStatus: "AUTHORIZATION" }] }),
      repositories: {
        authorizationConfirmRepository: {
          getAuthorizationContext: async () => ({ authorization: { ...authorization, status: "pending" }, amount: 100 }),
          confirmAuthorization: async () => ({ error: "activity_not_joinable" }),
        },
        authorizationCancelRepository: {
          kind: "postgres",
          withOperationLock: async (input, operation) => operation(),
          getAuthorizationContext: async () => ({ authorization: { ...authorization, status: "failed" } }),
          voidAuthorization: async (input) => { voided.push(input); return { ...authorization, status: "authorization_voided" }; },
          recordVoidFailure: async () => null,
        },
      },
    },
  };
}

test("reconciliation releases a LINE Pay hold that the system rejected at confirm", async (t) => {
  const sent = stubLinePayHttp(t, () => ({ returnCode: "0000", info: {} }));
  const voided = [];
  const { job, dependencies } = createRejectedReconciliation(voided);
  const result = await reconcileLinePayRequestJob(job, dependencies);
  assert.equal(result.status, "rejected");
  assert.ok(sent.some((url) => url.endsWith("/v3/payments/authorizations/tx-r/void")), sent.join(", "));
  assert.equal(voided[0]?.reason, "activity_not_joinable_at_reconcile");
});

test("reconciliation alerts operators when the rejected hold cannot be released", async (t) => {
  const sent = stubLinePayHttp(t, (url) => (url.includes("/void") ? { returnCode: "9000", returnMessage: "temporary" } : {}));
  const voided = [];
  const { job, dependencies } = createRejectedReconciliation(voided);
  const result = await reconcileLinePayRequestJob(job, dependencies);
  assert.equal(result.voidResult.error, "void_failed");
  assert.equal(voided.length, 0);
  assert.ok(sent.includes("http://127.0.0.1:9/alert-webhook"), sent.join(", "));
});
