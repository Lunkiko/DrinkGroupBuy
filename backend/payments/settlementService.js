const { randomUUID } = require("node:crypto");
const {
  acquireOperationLock,
  captureLinePayAuthorizationInDatabase,
  claimPaymentReliabilityJobs,
  completeGroupBuySettlement,
  completePaymentReliabilityJob,
  createGroupBuySettlementPlan,
  enqueuePaymentReliabilityJob,
  getLinePayCaptureRetryState,
  listDueGroupBuyActivitiesForSettlement,
  recordLinePayCaptureFailureInDatabase,
  releaseOperationLock,
  reschedulePaymentReliabilityJob
} = require("../db");
const {
  captureLinePayAuthorization,
  getLinePayCaptureProviderState,
  voidLinePayAuthorization
} = require("./linePayService");
const { sendPaymentReliabilityJobAlert, sendSchedulerFailureAlert } = require("./alertNotifier");
const { notifyUsers } = require("../notifications/pushSender");

const CAPTURE_MAX_ATTEMPTS = 3;
const CAPTURE_RETRY_INTERVAL_MS = 30_000;

async function settleGroupBuyActivity(input = {}) {
  if (input.settlementRepository?.kind === "postgres") {
    return input.settlementRepository.withOperationLock({
      ...input,
      now: undefined,
    }, () => (
      settleGroupBuyActivityUnlocked(input)
    ));
  }
  const ownerId = input.lockOwnerId || `settlement-${process.pid}-${randomUUID()}`;
  const lockKey = `settlement:activity:${input.activityId}`;
  const lock = acquireOperationLock({
    lockKey,
    ownerId,
    leaseMs: input.leaseMs || 300_000
  });
  if (!lock.acquired) {
    return {
      error: "settlement_locked",
      activityId: input.activityId,
      lockedUntil: lock.lockedUntil
    };
  }
  try {
    return await settleGroupBuyActivityUnlocked(input);
  } finally {
    releaseOperationLock({ lockKey, ownerId });
  }
}

async function settleGroupBuyActivityUnlocked(input = {}) {
  const {
    activityId,
    actorUserId,
    force = false,
    now,
    settlementRepository,
    paymentCaptureRepository,
    authorizationCancelRepository,
    storePaymentAccountRepository
  } = input;
  const planInput = { activityId, actorUserId, force, now };
  const plan = settlementRepository
    ? await settlementRepository.createPlan(planInput)
    : createGroupBuySettlementPlan(activityId, { actorUserId, force, now });

  if (!plan || plan.error) {
    return plan;
  }

  const results = [];
  const failures = [];
  const pendingRetries = [];

  for (const order of plan.orders) {
    if (order.action === "already_captured") {
      results.push({
        orderId: order.id,
        action: order.action,
        status: "skipped",
        reason: order.actionReason
      });
      continue;
    }

    // 前一輪已確定請款失敗，只計入杯數與失敗筆數，不再請款或解除授權（顧客可在期限內重新付款）。
    if (order.action === "capture_already_failed") {
      results.push(createTerminalCaptureFailureResult(order, null, order.actionReason));
      continue;
    }

    if (order.action === "error_missing_authorization") {
      failures.push({
        orderId: order.id,
        action: order.action,
        error: order.actionReason
      });
      continue;
    }

    try {
      if (order.action === "capture") {
        const retryInput = {
          orderId: order.id,
          providerTransactionId: order.providerTransactionId,
          provider: order.paymentProvider,
          maxAttempts: CAPTURE_MAX_ATTEMPTS,
          now
        };
        const retryState = settlementRepository
          ? await settlementRepository.getCaptureRetryState(retryInput)
          : getLinePayCaptureRetryState(retryInput);
        // 重試次數用完就不要再自動重打了，直接當作失敗處理。
        if (retryState?.exhausted) {
          const failureInput = {
            orderId: order.id,
            providerTransactionId: order.providerTransactionId,
            provider: order.paymentProvider,
            amount: order.captureAmount,
            finalAmount: order.finalAmount,
            reason: "capture_retry_exhausted",
            retryable: false,
            maxAttempts: CAPTURE_MAX_ATTEMPTS,
            retryIntervalMs: CAPTURE_RETRY_INTERVAL_MS
          };
          const stopped = paymentCaptureRepository
            ? await paymentCaptureRepository.recordCaptureFailure(failureInput)
            : recordLinePayCaptureFailureInDatabase(failureInput);
          results.push(createTerminalCaptureFailureResult(order, stopped || retryState, "capture_retry_exhausted"));
          continue;
        }
        // 時間還沒到就先放著，晚點再處理。
        if (retryState && retryState.attemptCount > 0 && !retryState.retryDue) {
          pendingRetries.push({
            orderId: order.id,
            action: "capture",
            attemptCount: retryState.attemptCount,
            nextRetryAt: retryState.nextRetryAt
          });
          continue;
        }

        // 之前失敗過的話，要先問 LINE Pay 狀態，不能直接重打。
        if (retryState && retryState.attemptCount > 0) {
          const providerState = await getLinePayCaptureProviderState({
            orderId: order.id,
            transactionId: order.providerTransactionId,
            provider: order.paymentProvider,
            paymentCaptureRepository,
            storePaymentAccountRepository
          });
          // LINE Pay 說其實扣到了，就只補紀錄，不要重複扣款。
          if (providerState.state === "captured") {
            const reconciliationInput = {
              orderId: order.id,
              providerTransactionId: order.providerTransactionId,
              provider: order.paymentProvider,
              providerCaptureId: order.providerTransactionId,
              amount: order.captureAmount,
              finalAmount: order.finalAmount,
              reason: "line_pay_provider_capture_reconciled",
              providerPayload: providerState.payload
            };
            const reconciled = paymentCaptureRepository
              ? await paymentCaptureRepository.captureAuthorization(reconciliationInput)
              : captureLinePayAuthorizationInDatabase(reconciliationInput);
            results.push({
              orderId: order.id,
              action: "capture",
              status: "captured",
              capture: reconciled?.capture || null,
              reconciled: true
            });
            continue;
          }
          // 連問都問不出結果，先不要猜，晚點再查一次。
          if (providerState.state === "unknown") {
            pendingRetries.push({
              orderId: order.id,
              action: "capture",
              attemptCount: retryState.attemptCount,
              nextRetryAt: new Date(Date.now() + CAPTURE_RETRY_INTERVAL_MS).toISOString(),
              reason: "capture_provider_state_unknown"
            });
            continue;
          }
          // 狀態不正常的話就當作失敗，不要再重試了。
          if (!["authorized", "not_captured"].includes(providerState.state)) {
            const failureInput = {
              orderId: order.id,
              providerTransactionId: order.providerTransactionId,
              provider: order.paymentProvider,
              amount: order.captureAmount,
              finalAmount: order.finalAmount,
              reason: `capture_retry_provider_${providerState.state}`,
              retryable: false,
              maxAttempts: CAPTURE_MAX_ATTEMPTS,
              retryIntervalMs: CAPTURE_RETRY_INTERVAL_MS,
              providerPayload: providerState.payload
            };
            const stopped = paymentCaptureRepository
              ? await paymentCaptureRepository.recordCaptureFailure(failureInput)
              : recordLinePayCaptureFailureInDatabase(failureInput);
            results.push(createTerminalCaptureFailureResult(
              order,
              stopped,
              `capture_retry_provider_${providerState.state}`
            ));
            continue;
          }
        }

        const captureResult = await captureLinePayAuthorization({
          orderId: order.id,
          transactionId: order.providerTransactionId,
          provider: order.paymentProvider,
          amount: order.captureAmount,
          finalAmount: order.finalAmount,
          reason: `deadline_settlement_${order.actionReason}`,
          paymentCaptureRepository,
          storePaymentAccountRepository
        });

        results.push({
          orderId: order.id,
          action: "capture",
          status: captureResult?.status || "captured",
          capture: captureResult?.capture || null
        });
        continue;
      }

      const voidResult = await voidLinePayAuthorization({
        orderId: order.id,
        transactionId: order.providerTransactionId,
        provider: order.paymentProvider,
        reason: `deadline_settlement_${order.actionReason}`,
        authorizationCancelRepository,
        storePaymentAccountRepository
      });

      results.push({
        orderId: order.id,
        action: "void",
        status: voidResult?.status || "authorization_voided",
        authorization: voidResult?.authorization || null
      });
    } catch (error) {
      const captureFailure = error.captureFailure;
      if (order.action === "capture" && captureFailure) {
        if (captureFailure.retryable && captureFailure.attemptCount < CAPTURE_MAX_ATTEMPTS) {
          pendingRetries.push({
            orderId: order.id,
            action: "capture",
            attemptCount: captureFailure.attemptCount,
            nextRetryAt: captureFailure.nextRetryAt,
            error: error.linePayPayload || { message: error.message }
          });
        } else {
          results.push(createTerminalCaptureFailureResult(
            order,
            captureFailure,
            error.captureClassification?.reason || "capture_retry_exhausted"
          ));
        }
        continue;
      }

      failures.push({
        orderId: order.id,
        action: order.action,
        error: error.payload || { message: error.message }
      });
    }
  }

  if (failures.length > 0) {
    return {
      error: "settlement_payment_failures",
      plan,
      results,
      failures
    };
  }

  if (pendingRetries.length > 0) {
    return {
      error: "settlement_retry_pending",
      plan,
      results,
      pendingRetries
    };
  }

  const capturedOrderCount = plan.orders.filter((order) => order.action === "already_captured").length
    + results.filter((result) => result.action === "capture" && result.status === "captured").length;
  const voidedOrderCount = results
    .filter((result) => result.action === "void" && result.status === "authorization_voided")
    .length;
  const failedOrderCount = results
    .filter((result) => result.action === "capture" && result.status === "failed")
    .length;
  const completionInput = {
    activityId,
    actorUserId,
    outcome: plan.outcome,
    authorizedCups: plan.authorizedCups,
    appliedTierId: plan.appliedTier?.id || null,
    discountPercent: plan.discountPercent,
    totalDiscountAmount: plan.totalDiscountAmount,
    discountFunder: plan.discountFunder,
    capturedOrderCount,
    voidedOrderCount,
    failedOrderCount,
    reason: failedOrderCount > 0
      ? "deadline_settlement_completed_with_payment_failures"
      : "deadline_settlement_completed",
    now
  };
  const completion = settlementRepository
    ? await settlementRepository.completeSettlement(completionInput)
    : completeGroupBuySettlement(activityId, completionInput);

  // 只有這次真正完成結算時才發送通知。重試發現結算已記錄（completion.alreadyCompleted）時，通知先前已發出。
  // 不等待推播完成。notifyUsers 不會拋出例外（見 pushSender.js），等待結算 HTTP 回應的商家或管理員也不必等資料庫讀取或 Expo 往返（最長 5 秒）。
  if (!completion?.error && !completion?.alreadyCompleted) {
    sendSettlementNotifications({ plan, results, input }).catch((error) => {
      (input.logger || console).error?.("[push-notification] failed to notify settlement outcome", {
        activityId,
        message: error.message,
      });
    });
  }

  return {
    plan,
    results,
    capturedOrderCount,
    voidedOrderCount,
    failedOrderCount,
    settlement: completion?.settlement || null,
    activity: completion?.activity || null
  };
}

// 刻意維持純函式且沒有副作用，讓接收者與推播內容可直接做單元測試，無須模擬資料庫或 Expo 推播。
// 需讀取 results（本次每筆訂單的實際請款或取消授權結果），因為 plan 只記錄預定的結算操作。
// 即使達標，個別訂單仍可能請款重試用盡（見 createTerminalCaptureFailureResult）。這些訂單會以 "failed" 留在 results，
// 而非會中止整次結算的 failures。須先過濾，避免未扣款的顧客收到「團購成團囉，請留意取貨通知」。
// 實際請款成功的判斷與上方 capturedOrderCount 相同。
function buildGroupBuyQualifiedNotification(plan, results) {
  const capturedOrderIds = new Set([
    ...(plan.orders || [])
      .filter((order) => order.action === "already_captured")
      .map((order) => order.id),
    ...(results || [])
      .filter((result) => result.action === "capture" && result.status === "captured")
      .map((result) => result.orderId),
  ]);
  const customerUserIds = [...new Set(
    (plan.orders || [])
      .filter((order) => capturedOrderIds.has(order.id))
      .map((order) => order.customerUserId)
      .filter(Boolean)
  )];
  return {
    userIds: customerUserIds,
    title: "團購成團囉！",
    body: `${plan.activity?.title || "你參加的團購"}已達成團門檻，請留意取貨通知`,
    data: { type: "group_buy_qualified", activityId: plan.activity?.id },
  };
}

async function sendSettlementNotifications({ plan, results, input }) {
  const finalOrders = await loadFinalOutcomeOrders(plan, input);
  for (const notification of buildSettlementNotifications(plan, results, finalOrders)) {
    await notifyUsers(notification, {
      pushTokenRepository: input.pushTokenRepository,
      logger: input.logger,
    });
  }
}

// 僅適用於未達標的活動。此處要讀取訂單資料的原因，見 listPostgresSettlementOutcomeOrders。null 代表資料無法取得（repository 沒有對應方法，
// 或讀取失敗），呼叫端會改用本輪結果。
async function loadFinalOutcomeOrders(plan, input) {
  const repository = input.settlementRepository;
  if (plan.outcome === "qualified" || typeof repository?.listSettlementOutcomeOrders !== "function") {
    return null;
  }
  try {
    return await repository.listSettlementOutcomeOrders({ activityId: plan.activity?.id });
  } catch (error) {
    (input.logger || console).error?.("[push-notification] could not read final settlement outcomes", {
      activityId: plan.activity?.id,
      message: error.message,
    });
    return null;
  }
}

// 將影響顧客款項的所有結算結果整理成通知清單。每種訊息各一則，讓各組顧客收到符合其訂單實際結果的說明。
// - 達標：按折扣價扣款（buildGroupBuyQualifiedNotification）。
// - 未達標，解除授權：已解除預先授權，未扣款。
// - 未達標，請款：顧客事先同意在此情況下依原價扣款。
// - 請款失敗：已嘗試扣款，確認失敗（無論活動是否達標）。
// 和上方 buildGroupBuyQualifiedNotification 的理由相同，每組通知對象都必須依本輪各筆訂單的實際結果選出，不能只看 `plan`。
// 若有提供 `finalOrders`（訂單的實際最終狀態），兩組未達標通知優先採用它，讓分多輪完成的結算也能通知先前輪次已解除授權或已扣款的顧客。沒有通知對象的項目會略過。
function buildSettlementNotifications(plan, results, finalOrders = null) {
  const activityTitle = plan.activity?.title || "你參加的團購";
  const activityId = plan.activity?.id;
  const customerByOrderId = new Map((plan.orders || []).map((order) => [order.id, order.customerUserId]));
  const customerIdsFor = (matchesResult) => [...new Set(
    (results || [])
      .filter(matchesResult)
      .map((result) => customerByOrderId.get(result.orderId))
      .filter(Boolean)
  )];

  const uniqueCustomerIds = (orders) => [...new Set(orders.map((order) => order.customerUserId).filter(Boolean))];

  const notifications = [];
  if (plan.outcome === "qualified") {
    notifications.push(buildGroupBuyQualifiedNotification(plan, results));
  } else {
    notifications.push({
      userIds: finalOrders
        ? uniqueCustomerIds(finalOrders.filter((order) => order.paymentStatus === "authorization_voided"))
        : customerIdsFor((result) => result.action === "void" && result.status === "authorization_voided"),
      title: "團購未成團",
      body: `${activityTitle}未達成團門檻，已取消預授權，不會扣款`,
      data: { type: "group_buy_not_qualified", activityId },
    });
    notifications.push({
      userIds: finalOrders
        ? uniqueCustomerIds(finalOrders.filter((order) => (
          order.paymentStatus === "captured" && order.fallbackPurchasePreference === "accept_original_price"
        )))
        : customerIdsFor((result) => result.action === "capture" && result.status === "captured"),
      title: "團購未達優惠門檻",
      body: `${activityTitle}未達優惠門檻，已依你的設定以原價購買，請留意取貨通知`,
      data: { type: "group_buy_original_price_purchase", activityId },
    });
  }
  notifications.push({
    userIds: customerIdsFor((result) => result.action === "capture" && result.status === "failed"),
    title: "訂單扣款失敗",
    body: `${activityTitle}的訂單扣款失敗，請到「我的訂單」查看並處理`,
    data: { type: "payment_capture_failed", activityId },
  });
  return notifications.filter((notification) => notification.userIds.length > 0);
}

function createTerminalCaptureFailureResult(order, retryState, reason) {
  return {
    orderId: order.id,
    action: "capture",
    status: "failed",
    reason,
    attemptCount: retryState?.attemptCount || 0,
    maxAttempts: retryState?.maxAttempts || CAPTURE_MAX_ATTEMPTS,
    retryable: false,
    capture: retryState?.capture || retryState?.latestAttempt || null
  };
}

async function enqueueDueGroupBuySettlementJobs(input = {}) {
  const now = input.now || new Date().toISOString();
  const dueInput = {
    now,
    limit: input.limit
  };
  const dueActivities = input.settlementRepository
    ? await input.settlementRepository.listDueActivities(dueInput)
    : listDueGroupBuyActivitiesForSettlement(dueInput);
  return Promise.all(dueActivities.map((activity) => {
    const jobInput = {
      jobType: "settle_group_buy_activity",
      resourceType: "activity",
      resourceId: activity.id,
      payload: {
        activityId: activity.id,
        actorUserId: input.actorUserId || null
      },
      maxAttempts: input.maxAttempts || 20,
      runAfter: now,
      now
    };
    return input.settlementRepository
      ? input.settlementRepository.enqueueJob(jobInput)
      : enqueuePaymentReliabilityJob(jobInput);
  }));
}

async function completeSettlementJob(input, jobInput) {
  return input.settlementRepository
    ? input.settlementRepository.completeJob(jobInput)
    : completePaymentReliabilityJob(jobInput);
}

async function rescheduleSettlementJob(input, jobInput) {
  return input.settlementRepository
    ? input.settlementRepository.rescheduleJob(jobInput)
    : reschedulePaymentReliabilityJob(jobInput);
}

async function runDueGroupBuySettlementJobs(input = {}) {
  const now = input.now || new Date().toISOString();
  const workerId = input.workerId || `settlement-worker-${process.pid}-${randomUUID()}`;
  const retryIntervalMs = normalizeSchedulerNumber(
    input.retryIntervalMs,
    null,
    CAPTURE_RETRY_INTERVAL_MS
  );
  const queued = await enqueueDueGroupBuySettlementJobs(input);
  const claimInput = {
    jobType: "settle_group_buy_activity",
    workerId,
    limit: input.limit || 20,
    leaseMs: input.leaseMs || 300_000,
    now
  };
  const jobs = input.settlementRepository
    ? await input.settlementRepository.claimJobs(claimInput)
    : claimPaymentReliabilityJobs(claimInput);
  const results = [];

  for (const job of jobs) {
    try {
      const result = await settleGroupBuyActivity({
        activityId: job.payload.activityId || job.resourceId,
        actorUserId: job.payload.actorUserId || input.actorUserId || null,
        lockOwnerId: `${workerId}:${job.id}`,
        leaseMs: input.leaseMs || 300_000,
        now,
        settlementRepository: input.settlementRepository,
        paymentCaptureRepository: input.paymentCaptureRepository,
        authorizationCancelRepository: input.authorizationCancelRepository,
        storePaymentAccountRepository: input.storePaymentAccountRepository,
        pushTokenRepository: input.pushTokenRepository,
        logger: input.logger
      });
      const retryable = !result
        || result.error === "settlement_retry_pending"
        || result.error === "settlement_locked"
        || (result.error && result.error !== "activity_already_settled" && result.error !== "settlement_not_due");
      const persisted = retryable
        ? await rescheduleSettlementJob(input, {
            jobId: job.id,
            workerId,
            runAfter: new Date(Date.parse(now) + retryIntervalMs).toISOString(),
            error: result || { error: "activity_not_found" },
            terminal: !result,
            now
          })
        : await completeSettlementJob(input, { jobId: job.id, workerId, now });
      results.push({ job: persisted, result });
    } catch (error) {
      const persisted = await rescheduleSettlementJob(input, {
        jobId: job.id,
        workerId,
        runAfter: new Date(Date.parse(now) + retryIntervalMs).toISOString(),
        error: error.payload || { message: error.message },
        now
      });
      results.push({ job: persisted, error: error.payload || { message: error.message } });
    }
  }

  return {
    checkedAt: now,
    queuedCount: queued.length,
    claimedCount: jobs.length,
    succeededCount: results.filter((entry) => entry.job?.status === "succeeded").length,
    retryPendingCount: results.filter((entry) => entry.job?.status === "retry_wait").length,
    failedCount: results.filter((entry) => entry.job?.status === "failed").length,
    results
  };
}

function startDeadlineSettlementScheduler(input = {}) {
  const env = input.env || process.env;
  const enabled = readBooleanEnv(env.SETTLEMENT_SCHEDULER_ENABLED, true);
  const linePayEnv = String(env.LINE_PAY_ENV || "sandbox").toLowerCase();
  const allowProduction = readBooleanEnv(env.SETTLEMENT_SCHEDULER_ALLOW_PRODUCTION, false);

  if (!enabled) {
    return createStoppedScheduler("disabled");
  }

  if (linePayEnv === "production" && !allowProduction) {
    return createStoppedScheduler("production_guard");
  }

  const intervalMs = normalizeSchedulerNumber(env.SETTLEMENT_SCHEDULER_INTERVAL_MS, input.intervalMs, 30_000);
  const limit = normalizeSchedulerNumber(env.SETTLEMENT_SCHEDULER_BATCH_SIZE, input.limit, 20);
  const actorUserId = env.SETTLEMENT_SCHEDULER_ACTOR_USER_ID || input.actorUserId || null;
  const logger = input.logger || console;
  let running = false;
  let stopped = false;

  async function runOnce() {
    if (running || stopped) {
      return null;
    }

    running = true;
    try {
      const summary = await runDueGroupBuySettlementJobs({
        actorUserId,
        limit,
        now: input.nowProvider ? input.nowProvider() : undefined,
        settlementRepository: input.settlementRepository,
        paymentCaptureRepository: input.paymentCaptureRepository,
        authorizationCancelRepository: input.authorizationCancelRepository,
        storePaymentAccountRepository: input.storePaymentAccountRepository,
        pushTokenRepository: input.pushTokenRepository,
        logger
      });

      if (summary.queuedCount > 0 || summary.failedCount > 0) {
        logger.info?.("[settlement-scheduler] run completed", {
          checkedAt: summary.checkedAt,
          queuedCount: summary.queuedCount,
          claimedCount: summary.claimedCount,
          succeededCount: summary.succeededCount,
          retryPendingCount: summary.retryPendingCount,
          failedCount: summary.failedCount
        });
      }

      for (const entry of summary.results || []) {
        if (!entry.job?.alertRequired) continue;
        logger.error?.("[payment-reliability-alert]", {
          source: "group_buy_settlement",
          jobId: entry.job.id,
          jobType: entry.job.jobType,
          resourceId: entry.job.resourceId,
          status: entry.job.status,
          attemptCount: entry.job.attemptCount,
          maxAttempts: entry.job.maxAttempts,
          lastError: entry.job.lastError
        });
        sendPaymentReliabilityJobAlert(entry, { source: "group_buy_settlement", logger });
      }
      return summary;
    } catch (error) {
      logger.error?.("[settlement-scheduler] run failed", {
        message: error.message,
        stack: error.stack
      });
      sendSchedulerFailureAlert(error, { source: "group_buy_settlement", logger });
      return {
        error: error.message
      };
    } finally {
      running = false;
    }
  }

  const interval = setInterval(runOnce, intervalMs);
  runOnce();

  return {
    enabled: true,
    reason: "enabled",
    intervalMs,
    limit,
    runOnce,
    stop() {
      stopped = true;
      clearInterval(interval);
    }
  };
}

function createStoppedScheduler(reason) {
  return {
    enabled: false,
    reason,
    runOnce: async () => null,
    stop() {}
  };
}

function normalizeSchedulerNumber(envValue, inputValue, fallback) {
  const numberValue = Number(envValue ?? inputValue ?? fallback);
  if (!Number.isInteger(numberValue) || numberValue <= 0) {
    return fallback;
  }
  return numberValue;
}

function readBooleanEnv(value, fallback) {
  if (value == null || value === "") return fallback;
  return ["1", "true", "yes", "on"].includes(String(value).toLowerCase());
}

module.exports = {
  enqueueDueGroupBuySettlementJobs,
  runDueGroupBuySettlementJobs,
  startDeadlineSettlementScheduler,
  settleGroupBuyActivity,
  buildGroupBuyQualifiedNotification,
  buildSettlementNotifications
};
