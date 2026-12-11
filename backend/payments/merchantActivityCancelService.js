const { voidLinePayAuthorization } = require("./linePayService");
const { sendPaymentMismatchAlert } = require("./alertNotifier");
const { notifyUsers } = require("../notifications/pushSender");

const ACTIVITY_LOCK_MINUTES_DEFAULT = 30;
const ORDER_LOCK_LEASE_MS = 300_000;

async function cancelMerchantOrder({
  order,
  activityId,
  actorUserId,
  reason,
  now,
  merchantGroupBuyActivityCancelRepository,
  paymentAuthorizationCancelRepository,
  storePaymentAccountRepository
}) {
  const idempotencyKey = `merchant-cancel-activity-${activityId}-order-${order.id}`;
  const orderCancelOperation = async () => {
    const voidInput = {
      orderId: order.id,
      provider: order.payment_provider || "line_pay",
      reason: "merchant_cancelled_group_buy_activity",
      authorizationCancelRepository: paymentAuthorizationCancelRepository,
      storePaymentAccountRepository,
      operationLockHeld: paymentAuthorizationCancelRepository?.kind === "postgres"
    };
    if (order.payment_status === "authorized") {
      await voidLinePayAuthorization(voidInput);
    } else if (order.payment_status === "failed" && order.payment_provider) {
      // 結算請款失敗的訂單，LINE Pay 上原本的圈存還在（listEligibleOrders 只在有已授權的授權時帶出 payment_provider）。
      // 取消時要一併解除；解除失敗（例如圈存已過期）不擋取消，因為款項沒被扣，改發警報讓人工確認。
      try {
        await voidLinePayAuthorization(voidInput);
      } catch (error) {
        await sendPaymentMismatchAlert({
          orderId: order.id, providerTransactionId: null, amount: null,
          reason: `merchant_cancel_leftover_hold_void_failed: ${error.message}`
        });
      }
    }
    const cancelResult = await merchantGroupBuyActivityCancelRepository.cancelOrder({
      activityId,
      orderId: order.id,
      actorUserId,
      idempotencyKey,
      reason,
      now
    });
    if (cancelResult.error) {
      throw new Error(cancelResult.error);
    }
    return cancelResult;
  };

  return merchantGroupBuyActivityCancelRepository.withOperationLock(
    { orderId: order.id, leaseMs: ORDER_LOCK_LEASE_MS, now },
    orderCancelOperation
  );
}

async function cancelMerchantGroupBuyActivity(input = {}) {
  const now = input.now || new Date().toISOString();
  const merchantGroupBuyActivityCancelRepository = input.merchantGroupBuyActivityCancelRepository;
  const paymentAuthorizationCancelRepository = input.paymentAuthorizationCancelRepository;
  const logger = input.logger || console;

  const activity = await merchantGroupBuyActivityCancelRepository.getActivityForCancellation({
    activityId: input.activityId,
    now
  });
  if (!activity) return { error: "activity_not_found" };
  if (!input.canManageStore(activity.store_id)) return { error: "store_access_denied" };
  if (activity.status === "cancelled") {
    return {
      activity: await merchantGroupBuyActivityCancelRepository.cancelActivityStatus({
        activityId: input.activityId,
        now
      }),
      cancelledOrderIds: [],
      cancelledOrderCount: 0,
      failedOrderIds: [],
      idempotent: true
    };
  }
  // 管理員取消（input.unconditional）會略過下方的「僅招募中」與截止鎖定檢查。這是讓操作人員處理卡住或進行中團購的明確覆寫權限，防止商家在截止前臨時退出的自助保護不適用。
  // 已請款訂單在兩種情況下都保留（listEligibleOrders 排除 captured/refunded）。如需退款，另走退款申請流程，避免連帶自動退款。
  if (!input.unconditional) {
    if (activity.status !== "recruiting") {
      return { error: "activity_not_cancellable", status: activity.status };
    }

    const deadline = Date.parse(activity.deadline_at);
    const lockMinutes = Number(activity.withdrawal_lock_minutes ?? ACTIVITY_LOCK_MINUTES_DEFAULT);
    if (!Number.isNaN(deadline) && deadline - Date.parse(now) <= lockMinutes * 60_000) {
      return { error: "activity_locked_by_deadline", deadlineAt: activity.deadline_at, lockMinutes };
    }
  }

  const eligibleOrders = await merchantGroupBuyActivityCancelRepository.listEligibleOrders({
    activityId: input.activityId
  });

  const orderResults = await Promise.allSettled(eligibleOrders.map((order) => cancelMerchantOrder({
    order,
    activityId: input.activityId,
    actorUserId: input.actorUserId,
    reason: input.reason,
    now,
    merchantGroupBuyActivityCancelRepository,
    paymentAuthorizationCancelRepository,
    storePaymentAccountRepository: input.storePaymentAccountRepository
  })));

  const cancelledOrderIds = [];
  const failedOrderIds = [];
  orderResults.forEach((result, index) => {
    const order = eligibleOrders[index];
    if (result.status === "fulfilled") {
      cancelledOrderIds.push(order.id);
      return;
    }
    logger.error?.("[merchant-cancel-activity] order cancel failed", {
      activityId: input.activityId,
      orderId: order.id,
      message: result.reason?.message,
      stack: result.reason?.stack
    });
    failedOrderIds.push(order.id);
  });

  const activityResult = await merchantGroupBuyActivityCancelRepository.cancelActivityStatus({
    activityId: input.activityId,
    reason: input.reason,
    actorUserId: input.actorUserId,
    now,
    actionType: input.actionType || "merchant_cancel_group_buy_activity"
  });

  // 不等待推播完成。notifyUsers 不會拋出例外（見 ../notifications/pushSender.js），等候取消結果的商家或管理員也不必等 Expo 回應。
  // 只有確實取消的訂單才通知「未扣款」。解除授權失敗的訂單（failedOrderIds）可能仍有圈存，因此不發通知，以免告知錯誤訊息。
  if (!activityResult?.error) {
    const notification = buildActivityCancelledNotification({ activity, eligibleOrders, cancelledOrderIds });
    if (notification.userIds.length > 0) {
      notifyUsers(notification, {
        pushTokenRepository: input.pushTokenRepository,
        logger
      }).catch((error) => {
        logger.error?.("[push-notification] failed to notify group buy cancelled", {
          activityId: input.activityId,
          message: error.message
        });
      });
    }
  }

  return {
    activity: activityResult,
    cancelledOrderIds,
    cancelledOrderCount: cancelledOrderIds.length,
    failedOrderIds
  };
}

// 使用無副作用的純函式，讓通知對象和用詞可在不用資料庫或呼叫 Expo 推播的情況下做單元測試。已請款訂單不會進入 `eligibleOrders`（見 listEligibleOrders），
// 因此不會告知已扣款的顧客「未扣款」。
function buildActivityCancelledNotification({ activity, eligibleOrders, cancelledOrderIds }) {
  const cancelled = new Set(cancelledOrderIds);
  const userIds = [...new Set(
    eligibleOrders
      .filter((order) => cancelled.has(order.id))
      .map((order) => order.customer_user_id)
      .filter(Boolean)
  )];
  return {
    userIds,
    title: "團購已取消",
    body: `${activity.title || "你參加的團購"}已被取消，你的訂單不會扣款`,
    data: { type: "group_buy_cancelled", activityId: activity.id }
  };
}

module.exports = {
  cancelMerchantGroupBuyActivity,
  buildActivityCancelledNotification
};
