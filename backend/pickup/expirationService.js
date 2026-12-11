const {
  expireGroupBuyPickupWindow,
  listDueGroupBuyActivitiesForPickupExpiration
} = require("../db");
const { withOperationLeaseSync } = require("../reliability/operationLease");
const { notifyUsers } = require("../notifications/pushSender");
const { voidLinePayAuthorization } = require("../payments/linePayService");
const { sendPaymentMismatchAlert } = require("../payments/alertNotifier");

const LEFTOVER_HOLD_RELEASE_REASON = "leftover_hold_released_after_repayment_window";

// 請款失敗、顧客也沒在期限內重新付款的訂單，LINE Pay 上的圈存會留到 LINE Pay 自行過期（沙盒約 5 天）。
// 這裡主動請 LINE Pay 釋放，只會把錢還給顧客，不會扣款。只支援 PostgreSQL。
async function releaseLeftoverPaymentHolds(input = {}) {
  const repository = input.pickupCredentialRepository;
  const summary = { checkedCount: 0, releasedCount: 0, failedCount: 0 };
  if (repository?.kind !== "postgres" || !input.authorizationCancelRepository) return summary;

  const holds = await repository.listLeftoverPaymentHolds({
    now: input.now || new Date().toISOString(),
    limit: input.limit
  });
  summary.checkedCount = holds.length;
  for (const hold of holds) {
    try {
      await voidLinePayAuthorization({
        orderId: hold.orderId,
        transactionId: hold.providerTransactionId,
        provider: hold.provider,
        reason: LEFTOVER_HOLD_RELEASE_REASON,
        authorizationCancelRepository: input.authorizationCancelRepository,
        storePaymentAccountRepository: input.storePaymentAccountRepository
      });
      summary.releasedCount += 1;
    } catch (error) {
      // 訂單正被其他付款操作鎖住時，下次排程再試即可，不算失敗。
      if (error.payload?.status === "retry_later") continue;
      summary.failedCount += 1;
      if (!hold.previouslyFailed) {
        await sendPaymentMismatchAlert({
          orderId: hold.orderId,
          providerTransactionId: hold.providerTransactionId,
          amount: null,
          reason: `leftover_hold_release_failed: ${error.message}`
        }, { logger: input.logger });
      }
    }
  }
  return summary;
}

async function runDuePickupExpirations(input = {}) {
  const now = input.now || new Date().toISOString();
  const limit = normalizeSchedulerNumber(input.limit, 20);
  const actorUserId = input.actorUserId || null;
  const repository = input.pickupCredentialRepository;
  const dueActivities = repository?.kind === "postgres"
    ? await repository.listDueActivities({ now, limit })
    : listDueGroupBuyActivitiesForPickupExpiration({ now, limit });
  const results = [];
  const failures = [];

  for (const activity of dueActivities) {
    try {
      let result;
      if (repository?.kind === "postgres") {
        result = await repository.withOperationLock(
          { activityId: activity.id },
          () => repository.expireWindow({ activityId: activity.id, actorUserId, now })
        );
      } else {
        result = withOperationLeaseSync({
          lockKey: `pickup:activity:${activity.id}:transition`,
          leaseMs: 120_000
        }, () => expireGroupBuyPickupWindow(activity.id, { now, actorUserId }));
      }
      results.push({ activityId: activity.id, status: result.status, ...result });
    } catch (error) {
      failures.push({ activityId: activity.id, error: error.message });
    }
  }

  return {
    checkedAt: now,
    dueActivityCount: dueActivities.length,
    expiredActivityCount: results.filter((result) => result.status === "completed").length,
    skippedCount: results.filter((result) => result.status !== "completed").length,
    failedCount: failures.length,
    results,
    failures
  };
}

const DEFAULT_REMINDER_LEAD_MINUTES = 30;

// 使用無副作用的純函式，讓通知用詞能在不用資料庫或呼叫 Expo 推播的情況下做單元測試。`group` 是 claimPickupReminders 取回的單一活動批次。
function buildPickupReminderNotification(group) {
  const closesAt = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Taipei",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  }).format(new Date(group.expiresAt));
  const where = group.storeName ? `你在 ${group.storeName} 的飲料` : "你的飲料";
  return {
    userIds: group.customerUserIds,
    title: "取餐時間快結束了",
    body: `${where}還沒領取，請在 ${closesAt} 前領取`,
    data: { type: "pickup_closing_soon", activityId: group.activityId }
  };
}

// 每筆已可取餐但未領取，且取餐時段將在 `leadMinutes` 內結束的訂單各發一則提醒。
// 只有 repository 使用 PostgreSQL（需要 migration 010 的 orders.pickup_reminder_sent_at）且已接上推播時才執行。
// 此函式不拋出例外，以免提醒失敗讓逾期作業一起中止。
async function runDuePickupReminders(input = {}) {
  const none = { reminderGroupCount: 0, reminderOrderCount: 0, undeliveredGroupCount: 0 };
  const repository = input.pickupCredentialRepository;
  const leadMinutes = input.leadMinutes ?? DEFAULT_REMINDER_LEAD_MINUTES;
  if (repository?.kind !== "postgres" || !input.pushTokenRepository || !(leadMinutes > 0)) {
    return none;
  }
  const logger = input.logger || console;
  try {
    const groups = await repository.claimPickupReminders({ now: input.now, leadMinutes });
    let undeliveredGroupCount = 0;
    for (const group of groups) {
      const outcome = await notifyUsers(buildPickupReminderNotification(group), {
        pushTokenRepository: input.pushTokenRepository,
        logger
      });
      // 這些訂單已標記為已提醒，傳送失敗時不會重試，所以應留下可查的紀錄。"no_recipients" 只表示這組顧客沒有任何已登記的裝置，屬於正常情況。
      if (!outcome?.sent && outcome?.reason !== "no_recipients") {
        undeliveredGroupCount += 1;
        logger.error?.("[pickup-reminder] reminder claimed but not delivered", {
          activityId: group.activityId,
          orderCount: group.orderIds.length,
          reason: outcome?.reason
        });
      }
    }
    return {
      reminderGroupCount: groups.length,
      reminderOrderCount: groups.reduce((sum, group) => sum + group.orderIds.length, 0),
      undeliveredGroupCount
    };
  } catch (error) {
    logger.error?.("[pickup-reminder] run failed", { message: error.message });
    return { ...none, error: error.message };
  }
}

function readReminderLeadMinutes(value) {
  if (value == null || value === "") return DEFAULT_REMINDER_LEAD_MINUTES;
  const minutes = Number(value);
  return Number.isFinite(minutes) && minutes >= 0 ? minutes : DEFAULT_REMINDER_LEAD_MINUTES;
}

function startPickupExpirationScheduler(input = {}) {
  const env = input.env || process.env;
  const enabled = readBooleanEnv(env.PICKUP_EXPIRATION_SCHEDULER_ENABLED, true);
  if (!enabled) return createStoppedScheduler("disabled");

  const intervalMs = normalizeSchedulerNumber(
    env.PICKUP_EXPIRATION_SCHEDULER_INTERVAL_MS ?? input.intervalMs,
    30_000
  );
  const limit = normalizeSchedulerNumber(
    env.PICKUP_EXPIRATION_SCHEDULER_BATCH_SIZE ?? input.limit,
    20
  );
  const actorUserId = env.PICKUP_EXPIRATION_SCHEDULER_ACTOR_USER_ID || input.actorUserId || null;
  // 設為 PICKUP_REMINDER_LEAD_MINUTES=0 即可關閉取餐即將截止的推播提醒。
  const reminderLeadMinutes = readReminderLeadMinutes(env.PICKUP_REMINDER_LEAD_MINUTES ?? input.reminderLeadMinutes);
  const logger = input.logger || console;
  let running = false;
  let stopped = false;

  async function runOnce() {
    if (running || stopped) return null;
    running = true;
    try {
      const summary = await runDuePickupExpirations({
        actorUserId,
        limit,
        now: input.nowProvider ? input.nowProvider() : undefined,
        pickupCredentialRepository: input.pickupCredentialRepository
      });
      if (summary.dueActivityCount > 0 || summary.failedCount > 0) {
        logger.info?.("[pickup-expiration-scheduler] run completed", summary);
      }
      const reminders = await runDuePickupReminders({
        now: input.nowProvider ? input.nowProvider() : undefined,
        leadMinutes: reminderLeadMinutes,
        pickupCredentialRepository: input.pickupCredentialRepository,
        pushTokenRepository: input.pushTokenRepository,
        logger
      });
      if (reminders.reminderOrderCount > 0) {
        logger.info?.("[pickup-expiration-scheduler] pickup reminders sent", reminders);
      }
      const releasedHolds = await releaseLeftoverPaymentHolds({
        now: input.nowProvider ? input.nowProvider() : undefined,
        limit,
        pickupCredentialRepository: input.pickupCredentialRepository,
        authorizationCancelRepository: input.authorizationCancelRepository,
        storePaymentAccountRepository: input.storePaymentAccountRepository,
        logger
      });
      if (releasedHolds.checkedCount > 0) {
        logger.info?.("[pickup-expiration-scheduler] leftover payment holds processed", releasedHolds);
      }
      return summary;
    } catch (error) {
      logger.error?.("[pickup-expiration-scheduler] run failed", {
        message: error.message,
        stack: error.stack
      });
      return { error: error.message };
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

function normalizeSchedulerNumber(value, fallback) {
  const numberValue = Number(value ?? fallback);
  if (!Number.isInteger(numberValue) || numberValue <= 0) return fallback;
  return numberValue;
}

function readBooleanEnv(value, fallback) {
  if (value == null || value === "") return fallback;
  return ["1", "true", "yes", "on"].includes(String(value).toLowerCase());
}

module.exports = {
  buildPickupReminderNotification,
  releaseLeftoverPaymentHolds,
  runDuePickupExpirations,
  runDuePickupReminders,
  startPickupExpirationScheduler
};
