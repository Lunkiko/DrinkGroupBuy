"use strict";

// 除了既有的結構化日誌，也會將付款可靠性警示送到操作人員設定的 webhook。只記日誌會仰賴人員主動查找，
// docs/payment-rules-and-flow.md 與 PROGRESS.md 將此列為正式上線前的阻礙。
// ALERT_WEBHOOK_URL 可用 Slack、Discord、Mattermost 的傳入 webhook，或任何接受 JSON POST 的自訂端點，不綁定特定通知供應商。
// 做法沿用 LINE Pay 確認與取消 URL 放在環境變數的方式。
// 未設定 ALERT_WEBHOOK_URL 時會刻意略過傳送。沙盒、開發環境與專案的自動測試都不會設定它。

const WEBHOOK_TIMEOUT_MS = 5_000;

async function sendPaymentReliabilityJobAlert(entry, { source, logger = console } = {}) {
  const job = entry?.job;
  if (!job) return { sent: false, reason: "missing_job" };

  const lastError = summarizeLastErrorForAlert(job.lastError);
  const lines = [
    "[DrinkGroupBuy] 付款背景工作失敗，已放棄重試，需要人工處理",
    `來源: ${source}`,
    `工作類型: ${job.jobType}`,
    `資源: ${job.resourceType} ${job.resourceId}`,
    `狀態: ${job.status}（已重試 ${job.attemptCount}/${job.maxAttempts} 次）`,
    `最後錯誤: ${lastError ? JSON.stringify(lastError) : "無"}`
  ];

  return postAlertWebhook({
    text: lines.join("\n"),
    kind: "payment_reliability_job_alert",
    source,
    job: {
      id: job.id,
      jobType: job.jobType,
      resourceType: job.resourceType,
      resourceId: job.resourceId,
      status: job.status,
      attemptCount: job.attemptCount,
      maxAttempts: job.maxAttempts,
      lastError
    }
  }, logger);
}

// 結算排程會將活動的完整結果存入 job.lastError，讓值班人員能直接從資料庫或伺服器日誌除錯。settlement_payment_failures 工作的錯誤包含 `plan`、
// `results` 和 `failures`，每個陣列都有活動內的所有訂單，包含 customerUserId、providerTransactionId 和各訂單金額。
// webhook 會送往操作人員指定的第三方（Slack、Discord 等），資料流出的範圍比只留在伺服器上更廣，因此離開程序前將這些逐筆訂單的陣列縮成筆數。
// 對帳工作的錯誤結構（{message, linePayPayload}）原本就很小，所以保留。
function summarizeLastErrorForAlert(lastError) {
  if (!lastError || typeof lastError !== "object") return lastError ?? null;
  const { plan, results, failures, ...safeFields } = lastError;
  const summary = { ...safeFields };
  if (Array.isArray(failures)) summary.failureCount = failures.length;
  if (Array.isArray(results)) summary.resultCount = results.length;
  if (Array.isArray(plan?.orders)) summary.orderCount = plan.orders.length;
  return summary;
}

async function sendSchedulerFailureAlert(error, { source, logger = console } = {}) {
  const lines = [
    "[DrinkGroupBuy] 付款背景排程本身執行失敗（不是單一工作失敗，是整個排程掛了）",
    `來源: ${source}`,
    `錯誤訊息: ${error?.message || String(error)}`
  ];

  return postAlertWebhook({
    text: lines.join("\n"),
    kind: "scheduler_failure_alert",
    source,
    error: { message: error?.message || String(error) }
  }, logger);
}

async function postAlertWebhook(payload, logger) {
  const webhookUrl = process.env.ALERT_WEBHOOK_URL;
  if (!webhookUrl) return { sent: false, reason: "not_configured" };

  try {
    const response = await fetch(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS)
    });
    if (!response.ok) {
      logger.error?.("[payment-reliability-alert] webhook responded with an error status", {
        status: response.status,
        kind: payload.kind
      });
      return { sent: false, reason: `http_${response.status}` };
    }
    return { sent: true };
  } catch (error) {
    // webhook 失敗絕不能讓可靠性排程停止。若呼叫失敗，同時寫入的結構化日誌仍是查證依據。
    logger.error?.("[payment-reliability-alert] webhook call failed", {
      message: error.message,
      kind: payload.kind
    });
    return { sent: false, reason: "request_failed" };
  }
}

// LINE Pay 上的款項與系統紀錄不一致，例如已扣款卻沒記到訂單、或被拒絕的圈存沒能解除。不自動退款，交由人工核對後處理。
async function sendPaymentMismatchAlert(detail, { logger = console } = {}) {
  logger.error?.("[payment-reliability-alert] LINE Pay money state does not match the system record", detail);
  const lines = [
    "[DrinkGroupBuy] LINE Pay 款項與系統紀錄不一致（可能重複收款或圈存未解除），需要人工核對",
    `訂單: ${detail.orderId}`,
    `LINE Pay 交易: ${detail.providerTransactionId}`,
    `金額: ${detail.amount}`,
    `原因: ${detail.reason}`
  ];
  return postAlertWebhook({ text: lines.join("\n"), kind: "payment_mismatch_alert", ...detail }, logger);
}

module.exports = { sendPaymentReliabilityJobAlert, sendSchedulerFailureAlert, sendPaymentMismatchAlert };
