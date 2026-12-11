const { randomUUID } = require("node:crypto");
const {
  acquireOperationLock,
  authorizeLinePayPaymentInDatabase,
  cancelPendingLinePayAuthorizationInDatabase,
  captureLinePayAuthorizationInDatabase,
  completeManualLinePayRepaymentInDatabase,
  completeLinePayRefundInDatabase,
  createPendingLinePayAuthorization,
  createPendingLinePayRefundInDatabase,
  enqueuePaymentReliabilityJob,
  failLinePayRefundInDatabase,
  getLinePayAuthorizationContext,
  getLatestLinePayAuthorizationForOrder,
  getLatestLinePayAuthorizationForOrderRevision,
  getManualLinePayRepaymentContext,
  getOrderPaymentContext,
  getOrderRevisionPaymentContext,
  recordLinePayCaptureFailureInDatabase,
  recordOrderRuleConsentInDatabase,
  recordLinePayVoidFailureInDatabase,
  releaseOperationLock,
  voidLinePayAuthorizationInDatabase
} = require("../db");
const {
  captureLinePayPaymentAuthorization,
  confirmLinePayPayment,
  getLinePayConfig,
  requestLinePayPayment,
  refundLinePayPayment: refundLinePayPaymentTransaction,
  retrieveLinePayPaymentDetails,
  voidLinePayPaymentAuthorization
} = require("./linePayClient");
const {
  clearPendingLinePayAuthorizationsForOrderUpdate,
  deletePendingLinePayPayment,
  findPendingLinePayPayment,
  savePendingLinePayPayment
} = require("./linePayPendingStore");
const {
  OperationLeaseError,
  withOperationLease
} = require("../reliability/operationLease");
const {
  buildOrderRuleConsentRecord,
  validatePickupOverdueRuleConsent
} = require("./orderRuleConsent");
const { sendPaymentMismatchAlert } = require("./alertNotifier");

const manualRepaymentRequestsInFlight = new Set();

class PaymentServiceError extends Error {
  constructor(statusCode, payload) {
    super(payload.error);
    this.statusCode = statusCode;
    this.payload = payload;
  }
}

function createLinePayProviderOrderId() {
  return `dgb-${randomUUID()}`;
}

function toLinePayRequestServiceError(error) {
  if (!error?.linePayPayload) return null;

  const returnCode = String(error.linePayPayload.returnCode || "");
  const providerReturnCode = /^\d{1,16}$/.test(returnCode) ? returnCode : null;

  return new PaymentServiceError(502, {
    error: "line_pay_request_failed",
    status: "provider_rejected",
    providerReturnCode
  });
}

// 多通路 LINE Pay 帳號（2026-10-22）。找出此訂單所屬門市用來呼叫實際服務商（"line_pay"，非模擬）的憑證。
// 如果未注入 `storePaymentAccountRepository`、服務商不是 "line_pay"，或門市還沒有帳號資料列，就回傳 {}，
// 讓 linePayClient.js 的 getLinePayConfig 繼續讀取共用的 LINE_PAY_CHANNEL_ID/SECRET 環境變數。
// 現有與未來的每間門市都能繼續使用共用帳號，直到明確分配專屬帳號。見 storePaymentAccountRepository.js。
async function resolveLinePayAccountOverrides({ orderId, provider, storePaymentAccountRepository }) {
  if (provider !== "line_pay" || !storePaymentAccountRepository || !orderId) return {};
  const storeId = await storePaymentAccountRepository.getOrderStoreId({ orderId });
  if (!storeId) return {};
  const account = await storePaymentAccountRepository.getActiveAccountForStore({ storeId, provider: "line_pay" });
  if (!account) return {};
  return { channelId: account.channelId, channelSecret: account.channelSecret };
}

function createMockLinePayPayload(returnMessage, transactionId, orderId) {
  return {
    returnCode: "0000",
    returnMessage,
    info: {
      transactionId,
      orderId
    }
  };
}

function createMockLinePayRefundPayload(transactionId, refundAmount) {
  return {
    returnCode: "0000",
    returnMessage: "mock_refund",
    info: {
      refundTransactionId: `mock-refund-${transactionId}`,
      refundTransactionDate: new Date().toISOString(),
      refundAmount
    }
  };
}

// 專門分類 Confirm/Capture 呼叫失敗時的 returnCode。下方 getLinePayCaptureProviderState 的 catch 另外分類 Payment Details Query 的失敗，reliabilityService.js 的 switch 則解讀 Payment Status Check 的代碼。它們是不同的 LINE Pay API，各自有編號規則，例如 0121/0122/0123。雖然形式相似，但三者的代碼意義各自獨立，因此刻意不合併成共用表，避免用其他端點的含義解讀某端點回傳的代碼。
function classifyLinePayCaptureError(error) {
  const returnCode = String(error?.linePayPayload?.returnCode || "").toUpperCase();
  const retryable = !returnCode
    || returnCode === "1145"
    || returnCode === "1179"
    || returnCode === "1198"
    || returnCode === "9000"
    || returnCode.startsWith("190");

  return {
    returnCode: returnCode || null,
    retryable,
    reason: retryable ? "temporary_capture_failure" : "non_retryable_capture_failure"
  };
}

async function getLinePayCaptureProviderState({
  transactionId, orderId, provider = "line_pay", paymentCaptureRepository, storePaymentAccountRepository
}) {
  const contextInput = {
    orderId,
    providerTransactionId: transactionId,
    provider
  };
  const context = paymentCaptureRepository
    ? await paymentCaptureRepository.getAuthorizationContext(contextInput)
    : getLinePayAuthorizationContext(contextInput);
  if (!context) {
    return { state: "missing", payload: null };
  }

  if (provider === "mock_line_pay") {
    return {
      state: context.authorization.status === "captured" ? "captured" : "authorized",
      payload: createMockLinePayPayload("mock_payment_details", transactionId, orderId)
    };
  }

  try {
    const accountOverrides = await resolveLinePayAccountOverrides({ orderId, provider, storePaymentAccountRepository });
    const payload = await retrieveLinePayPaymentDetails(transactionId, accountOverrides);
    return {
      state: inferLinePayPaymentState(payload),
      payload
    };
  } catch (error) {
    const returnCode = String(error?.linePayPayload?.returnCode || "").toUpperCase();
    if (returnCode === "1150") {
      return {
        state: "not_capturable",
        payload: error.linePayPayload,
        returnCode
      };
    }
    if (
      ["1155", "1159", "1180", "1199"].includes(returnCode)
      || /^12(?:8[0-9]|9[0-8])$/.test(returnCode)
    ) {
      return {
        state: "not_capturable",
        payload: error.linePayPayload,
        returnCode
      };
    }
    return {
      state: "unknown",
      payload: error.linePayPayload || { message: error.message },
      returnCode: returnCode || null
    };
  }
}

function inferLinePayPaymentState(payload) {
  const infoItems = Array.isArray(payload?.info)
    ? payload.info
    : payload?.info
      ? [payload.info]
      : [];
  const explicitStatusValues = infoItems.flatMap((info) => [
    info.payStatus,
    info.paymentStatus,
    info.status
  ]).filter(Boolean).map((value) => String(value).toUpperCase());
  const transactionTypes = infoItems
    .map((info) => info.transactionType)
    .filter(Boolean)
    .map((value) => String(value).toUpperCase());

  if (explicitStatusValues.some((value) => value.includes("CAPTURE") || value === "PAID")) {
    return "captured";
  }
  if (explicitStatusValues.some((value) => (
    value.includes("VOID")
    || value.includes("CANCEL")
    || value.includes("EXPIRE")
    || value.includes("REFUND")
  ))) {
    return "not_capturable";
  }
  if (explicitStatusValues.some((value) => value.includes("AUTHORIZATION") || value === "AUTHORIZED")) {
    return "authorized";
  }
  if (transactionTypes.some((value) => value.includes("REFUND"))) {
    return "not_capturable";
  }
  if (transactionTypes.some((value) => value.includes("CAPTURE"))) {
    return "captured";
  }
  if (transactionTypes.includes("PAYMENT")) {
    return infoItems.some((info) => info.authorizationExpireDate) ? "authorized" : "captured";
  }
  return infoItems.length === 0 ? "missing" : "unknown";
}

async function enqueuePendingAuthorizationReconciliation(authorization, input = {}, dependencies = {}) {
  if (!authorization?.id || !authorization.providerAuthorizationId) return null;
  const now = input.now || new Date().toISOString();
  const jobInput = {
    jobType: "reconcile_line_pay_request",
    resourceType: "payment_authorization",
    resourceId: authorization.id,
    payload: {
      orderId: authorization.orderId,
      providerTransactionId: authorization.providerAuthorizationId,
      paymentFlow: authorization.paymentFlow || "authorization",
      amount: input.amount
    },
    maxAttempts: 40,
    runAfter: new Date(Date.parse(now) + 30_000).toISOString(),
    now
  };
  return dependencies.reliabilityJobRepository
    ? dependencies.reliabilityJobRepository.enqueueJob(jobInput)
    : enqueuePaymentReliabilityJob(jobInput);
}


async function requestLinePayAuthorization(input) {
  const { body, authorizationRequestRepository } = input;
  const validationError = validateLinePayRequest(body);
  if (validationError) {
    throw new PaymentServiceError(400, { error: validationError });
  }
  const consentError = validatePickupOverdueRuleConsent(body.ruleConsent);
  if (consentError) {
    throw new PaymentServiceError(consentError.statusCode, consentError.payload);
  }
  const operation = () => requestLinePayAuthorizationUnlocked(input);
  try {
    if (authorizationRequestRepository?.kind === "postgres") {
      return await authorizationRequestRepository.withRequestLock(body.orderId, operation);
    }
    return await withOperationLease({
      lockKey: `line-pay-request:${body.orderId}`,
      leaseMs: 120_000
    }, operation);
  } catch (error) {
    if (error instanceof OperationLeaseError || error?.code === "operation_locked") {
      throw new PaymentServiceError(409, {
        error: "LINE Pay authorization request is already in progress",
        status: "authorization_request_in_progress",
        lockKey: error.lock?.lockKey || null,
        lockedUntil: error.lock?.lockedUntil || null
      });
    }
    throw error;
  }
}

async function requestLinePayAuthorizationUnlocked({
  authUser,
  body,
  now,
  authorizationRequestRepository,
  authorizationCancelRepository,
  orderRevisionRepository,
  reliabilityJobRepository,
  storePaymentAccountRepository,
  requestPayment = requestLinePayPayment
}) {
  const revision = body.orderRevisionId
    ? await (orderRevisionRepository
        ? orderRevisionRepository.getRevisionPaymentContext({ orderRevisionId: body.orderRevisionId })
        : getOrderRevisionPaymentContext(body.orderRevisionId))
    : null;
  if (body.orderRevisionId && !revision) {
    throw new PaymentServiceError(404, {
      error: "Order revision not found"
    });
  }
  if (revision && revision.orderId !== body.orderId) {
    throw new PaymentServiceError(409, {
      error: "Order revision does not belong to order",
      orderId: body.orderId,
      orderRevisionId: body.orderRevisionId
    });
  }
  if (revision && revision.status !== "pending_authorization") {
    throw new PaymentServiceError(409, {
      error: "Order revision is not waiting for authorization",
      status: revision.status
    });
  }

  const order = revision
    ? {
        id: revision.orderId,
        customerUserId: revision.customerUserId,
        originalAmount: revision.originalAmount,
        paymentStatus: revision.paymentStatus,
        authorizationStatus: revision.authorizationStatus,
        orderStatus: revision.orderStatus,
        activityStatus: revision.activityStatus,
        deadlineAt: revision.deadlineAt
      }
    : await (authorizationRequestRepository
        ? authorizationRequestRepository.getOrderPaymentContext(body.orderId)
        : getOrderPaymentContext(body.orderId));
  if (!order) {
    throw new PaymentServiceError(404, {
      error: "Order not found in backend database",
      nextStep: "Create the order in the backend before requesting LINE Pay authorization."
    });
  }
  if (order.customerUserId !== authUser.id) {
    throw new PaymentServiceError(403, { error: "Order access denied" });
  }
  // 先前沒有阻擋顧客為已截止的活動申請新授權，也沒有阻擋 LINE Pay 確認該授權。結算只讀取建立快照前已授權或請款的訂單，截止後的授權不會納入團購杯數、容量或結算結果，卻仍會實際圈存顧客款項。
  const deadlineTime = Date.parse(order.deadlineAt);
  const nowTime = Date.parse(now || new Date().toISOString());
  if (!Number.isNaN(deadlineTime) && !Number.isNaN(nowTime) && nowTime >= deadlineTime) {
    throw new PaymentServiceError(409, {
      error: "Group buy activity deadline has already passed",
      status: "activity_deadline_passed",
      deadlineAt: order.deadlineAt
    });
  }
  // 已取消、已請款或已退款的訂單，以及已取消或已結算（含提前結算）的團購，都不能再建立付款。
  // 否則 LINE Pay 會再圈存一次，這筆圈存之後不會被請款也不會被解除。已授權的情況由下方另外處理。
  const notPayableReason = getOrderNotPayableReason(order);
  if (notPayableReason) {
    throw new PaymentServiceError(409, {
      error: "Order is not payable",
      status: notPayableReason,
      orderStatus: order.orderStatus,
      paymentStatus: order.paymentStatus,
      activityStatus: order.activityStatus
    });
  }
  if (order.originalAmount !== Number(body.amount)) {
    throw new PaymentServiceError(409, {
      error: "LINE Pay authorization amount does not match order original amount",
      orderOriginalAmount: order.originalAmount,
      requestedAmount: Number(body.amount)
    });
  }
  const linePayConfig = getLinePayConfig();
  if (!linePayConfig.captureSeparated) {
    throw new PaymentServiceError(409, {
      error: "LINE Pay capture-separated payment is not enabled",
      status: "capture_separated_not_enabled",
      nextStep: "Set LINE_PAY_CAPTURE_SEPARATED=true only after LINE Pay has enabled capture-separated payments for this channel."
    });
  }

  const existingAuthorization = revision
    ? await (authorizationRequestRepository
        ? authorizationRequestRepository.getLatestAuthorizationForOrderRevision(revision.id)
        : getLatestLinePayAuthorizationForOrderRevision(revision.id))
    : await (authorizationRequestRepository
        ? authorizationRequestRepository.getLatestAuthorizationForOrder(body.orderId)
        : getLatestLinePayAuthorizationForOrder(body.orderId));
  if (!revision && (order.paymentStatus === "authorized" || existingAuthorization?.status === "authorized")) {
    throw new PaymentServiceError(409, {
      error: "Order is already authorized",
      status: "already_authorized",
      authorization: existingAuthorization
    });
  }
  if (revision && existingAuthorization?.status === "authorized") {
    throw new PaymentServiceError(409, {
      error: "Order revision is already authorized",
      status: "already_authorized",
      authorization: existingAuthorization
    });
  }
  if (existingAuthorization?.status === "pending") {
    // 顧客先前已開啟 LINE Pay，但沒有完成，例如關閉頁面或按返回。LINE Pay 沒有 API 可取消尚未確認的請求，因此無法確定舊請求已失效。可安全放棄舊請求並開始新的請求，
    // 因為 confirmLinePayAuthorizationUnlocked 的防護（authorization_not_pending）會對已非 "pending" 的本機資料拒絕呼叫 LINE Pay 確認 API。即使顧客回到舊頁面完成操作，系統也不會為此實際圈存款項。沿用對帳工作的取消路徑，讓稽核紀錄、訂單修改處理和冪等性都和既有已測案例一致。
    const cancelInput = {
      orderId: order.id,
      providerTransactionId: existingAuthorization.providerAuthorizationId,
      reason: "customer_retried_before_confirmation"
    };
    if (authorizationCancelRepository) {
      await authorizationCancelRepository.cancelPendingAuthorization(cancelInput);
    } else {
      cancelPendingLinePayAuthorizationInDatabase(cancelInput);
    }
  }

  const ruleConsentInput = buildOrderRuleConsentRecord({
    orderId: order.id,
    customerUserId: authUser.id
  });
  const ruleConsent = authorizationRequestRepository
    ? await authorizationRequestRepository.recordRuleConsent(ruleConsentInput)
    : recordOrderRuleConsentInDatabase(ruleConsentInput);
  if (!isValidPersistedRuleConsent(ruleConsent, ruleConsentInput)) {
    throw new PaymentServiceError(500, {
      error: "Failed to persist pickup overdue rule consent",
      status: "rule_consent_persistence_failed"
    });
  }

  const accountOverrides = await resolveLinePayAccountOverrides({
    orderId: body.orderId, provider: "line_pay", storePaymentAccountRepository
  });
  const providerOrderId = createLinePayProviderOrderId();
  let payload;
  try {
    // 只轉送顯示用欄位。幣別與是否分離請款一律由後端設定決定，不可用 ...body 整包帶入。
    payload = await requestPayment({
      orderId: body.orderId,
      providerOrderId,
      amount: Number(body.amount),
      productName: body.productName,
      packageName: body.packageName,
      products: body.products
    }, accountOverrides);
  } catch (error) {
    const serviceError = toLinePayRequestServiceError(error);
    if (serviceError) throw serviceError;
    throw error;
  }
  const info = payload.info || {};
  const transactionId = info.transactionId ? String(info.transactionId) : null;
  const authorizationInput = {
    orderId: body.orderId,
    orderRevisionId: revision?.id || null,
    amount: Number(body.amount),
    providerTransactionId: transactionId
  };
  const authorization = authorizationRequestRepository
    ? await authorizationRequestRepository.createPendingAuthorization(authorizationInput)
    : createPendingLinePayAuthorization(authorizationInput);
  if (!authorization) {
    // 前面的金額檢查完成後，到這次嘗試寫入前，訂單發生變更，例如同時收到 PATCH /api/orders/:orderId。
    // 上方的 requestPayment() 已向 LINE Pay 取得真實 transactionId，因而留下沒有本機資料對應的服務商付款請求。目前的修正是明確回傳錯誤，
    // 避免帶著 authorization: null 卻回傳 "success"。若另外以補償操作解除這筆孤立的 LINE Pay 請求，可進一步處理缺口，但超出此次修正範圍。
    throw new PaymentServiceError(409, {
      error: "Order changed before the LINE Pay authorization could be persisted",
      status: "order_changed_retry"
    });
  }
  await enqueuePendingAuthorizationReconciliation(
    authorization,
    { amount: Number(body.amount) },
    { reliabilityJobRepository }
  );
  const pendingPayment = {
    orderId: body.orderId,
    orderRevisionId: revision?.id || null,
    amount: Number(body.amount),
    currency: linePayConfig.currency,
    transactionId,
    authorizationId: authorization?.id,
    createdAt: new Date().toISOString()
  };

  savePendingLinePayPayment(pendingPayment);

  return {
    provider: "line_pay",
    orderId: body.orderId,
    orderRevisionId: revision?.id || null,
    transactionId,
    authorization,
    paymentUrl: info.paymentUrl,
    paymentAccessToken: info.paymentAccessToken,
    status: "payment_url_created"
  };
}

const PAYABLE_ACTIVITY_STATUSES = new Set(["recruiting", "confirmed"]);
const NON_PAYABLE_PAYMENT_STATUSES = new Set(["captured", "refunded"]);

function getOrderNotPayableReason(order) {
  if (!PAYABLE_ACTIVITY_STATUSES.has(order.activityStatus)) return "activity_not_joinable";
  if (order.orderStatus !== "submitted") return "order_not_payable";
  if (NON_PAYABLE_PAYMENT_STATUSES.has(order.paymentStatus)) return "order_not_payable";
  return null;
}

function isValidPersistedRuleConsent(record, expected) {
  if (!record?.id) return false;
  return record.orderId === expected.orderId
    && record.customerUserId === expected.customerUserId
    && record.ruleType === expected.ruleType
    && record.ruleVersion === expected.ruleVersion
    && record.ruleContentSnapshot === expected.ruleContentSnapshot;
}

async function requestManualLinePayRepayment(input = {}) {
  const orderId = input.body?.orderId;
  const repository = input.manualRepaymentRepository;
  if (!orderId) return requestManualLinePayRepaymentUnlocked(input);
  const operation = () => requestManualLinePayRepaymentUnlocked(input);
  try {
    if (repository?.kind === "postgres") {
      return await repository.withOperationLock({ orderId, now: input.now }, operation);
    }
    return await withOperationLease({
      lockKey: `order:${orderId}:payment-lifecycle`,
      leaseMs: 300_000,
      now: input.now
    }, operation);
  } catch (error) {
    if (error instanceof OperationLeaseError || error?.code === "operation_locked") {
      throw new PaymentServiceError(409, {
        error: "payment_operation_locked",
        status: "retry_later",
        lockKey: error.lock?.lockKey || null,
        lockedUntil: error.lock?.lockedUntil || null
      });
    }
    throw error;
  }
}

async function requestManualLinePayRepaymentUnlocked({
  authUser,
  body,
  now,
  manualRepaymentRepository,
  paymentCaptureRepository,
  authorizationCancelRepository,
  authorizationRequestRepository,
  reliabilityJobRepository,
  storePaymentAccountRepository
} = {}) {
  if (!body?.orderId) {
    throw new PaymentServiceError(400, { error: "Missing required field: orderId" });
  }
  if (!authUser?.roles?.includes("customer")) {
    throw new PaymentServiceError(403, { error: "Customer role required" });
  }
  if (manualRepaymentRequestsInFlight.has(body.orderId)) {
    throw new PaymentServiceError(409, {
      error: "Manual repayment request is already being created",
      status: "repayment_request_in_progress"
    });
  }

  manualRepaymentRequestsInFlight.add(body.orderId);
  try {
    const repayment = manualRepaymentRepository
      ? await manualRepaymentRepository.getRepaymentContext(body.orderId, { now })
      : getManualLinePayRepaymentContext(body.orderId, { now });
    if (!repayment) {
      throw new PaymentServiceError(404, { error: "Order not found" });
    }
    if (repayment.customerUserId !== authUser.id && !authUser.roles.includes("admin")) {
      throw new PaymentServiceError(403, { error: "Order access denied" });
    }
    if (!repayment.eligible) {
      throw new PaymentServiceError(409, {
        error: manualRepaymentErrorMessage(repayment.reason),
        status: repayment.reason,
        manualRepayment: repayment
      });
    }

    const originalAuthorization = repayment.originalAuthorization;
    if (!originalAuthorization?.providerAuthorizationId) {
      throw new PaymentServiceError(409, {
        error: "Original LINE Pay transaction is missing",
        status: "original_transaction_missing"
      });
    }

    const providerState = await getLinePayCaptureProviderState({
      orderId: repayment.orderId,
      transactionId: originalAuthorization.providerAuthorizationId,
      provider: originalAuthorization.provider,
      paymentCaptureRepository,
      storePaymentAccountRepository
    });
    if (providerState.state === "captured") {
      const captureInput = {
        orderId: repayment.orderId,
        providerTransactionId: originalAuthorization.providerAuthorizationId,
        provider: originalAuthorization.provider,
        providerCaptureId: originalAuthorization.providerAuthorizationId,
        amount: repayment.finalAmount,
        finalAmount: repayment.finalAmount,
        reason: "manual_repayment_original_capture_reconciled",
        providerPayload: providerState.payload
      };
      const reconciled = paymentCaptureRepository
        ? await paymentCaptureRepository.captureAuthorization(captureInput)
        : captureLinePayAuthorizationInDatabase(captureInput);
      throw new PaymentServiceError(409, {
        error: "Original LINE Pay payment was already captured",
        status: "already_paid",
        order: reconciled?.order || null
      });
    }
    if (providerState.state === "unknown") {
      throw new PaymentServiceError(503, {
        error: "Unable to verify the original LINE Pay transaction",
        status: "original_payment_state_unknown"
      });
    }

    let originalVoidResult = null;
    if (providerState.state === "authorized") {
      try {
        originalVoidResult = await voidLinePayAuthorization({
          orderId: repayment.orderId,
          transactionId: originalAuthorization.providerAuthorizationId,
          provider: originalAuthorization.provider,
          reason: "manual_repayment_release_original_authorization",
          authorizationCancelRepository,
          storePaymentAccountRepository,
          // requestManualLinePayRepaymentUnlocked 已在同一個 order:{orderId}:payment-lifecycle 鎖內執行（見上方 requestManualLinePayRepayment）。缺少這項處理時，voidLinePayAuthorization 會嘗試再次取得該鎖，每次都收到 operation_locked，使手動補繳無法解除原授權。merchantActivityCancelService.js 已正確使用相同做法。
          operationLockHeld: authorizationCancelRepository?.kind === "postgres"
        });
      } catch (error) {
        throw new PaymentServiceError(502, {
          error: "Unable to release the original LINE Pay authorization",
          status: "original_authorization_void_failed",
          providerError: error.linePayPayload || { message: error.message }
        });
      }
    }

    const providerOrderId = `repay-${repayment.orderId}-${randomUUID()}`.slice(0, 100);
    const repaymentAccountOverrides = await resolveLinePayAccountOverrides({
      orderId: repayment.orderId, provider: "line_pay", storePaymentAccountRepository
    });
    const payload = await requestLinePayPayment({
      orderId: repayment.orderId,
      providerOrderId,
      amount: repayment.finalAmount,
      productName: body.productName || "DrinkGroupBuy 訂單重新付款",
      packageName: body.packageName || "DrinkGroupBuy",
      products: [{
        name: body.productName || "DrinkGroupBuy 訂單重新付款",
        quantity: 1,
        price: repayment.finalAmount
      }],
      captureSeparated: false
    }, repaymentAccountOverrides);
    const info = payload.info || {};
    const transactionId = info.transactionId ? String(info.transactionId) : null;
    if (!transactionId) {
      throw new PaymentServiceError(502, {
        error: "LINE Pay did not return a transaction ID",
        status: "provider_transaction_missing"
      });
    }
    const pendingAuthorizationInput = {
      orderId: repayment.orderId,
      amount: repayment.finalAmount,
      providerTransactionId: transactionId,
      paymentFlow: "direct_repayment"
    };
    const authorization = authorizationRequestRepository
      ? await authorizationRequestRepository.createPendingAuthorization(pendingAuthorizationInput)
      : createPendingLinePayAuthorization(pendingAuthorizationInput);
    await enqueuePendingAuthorizationReconciliation(authorization, {
      amount: repayment.finalAmount,
      now
    }, { reliabilityJobRepository });
    if (!authorization) {
      throw new PaymentServiceError(500, {
        error: "Unable to persist the LINE Pay repayment",
        status: "repayment_persistence_failed"
      });
    }
    const pendingPayment = {
      orderId: repayment.orderId,
      amount: repayment.finalAmount,
      currency: getLinePayConfig().currency,
      transactionId,
      authorizationId: authorization?.id,
      paymentFlow: "direct_repayment",
      createdAt: new Date().toISOString()
    };
    savePendingLinePayPayment(pendingPayment);

    return {
      provider: "line_pay",
      paymentFlow: "direct_repayment",
      orderId: repayment.orderId,
      transactionId,
      authorization,
      originalVoidResult,
      amount: repayment.finalAmount,
      cutoffAt: repayment.cutoffAt,
      paymentUrl: info.paymentUrl,
      paymentAccessToken: info.paymentAccessToken,
      status: "payment_url_created"
    };
  } finally {
    manualRepaymentRequestsInFlight.delete(body.orderId);
  }
}

function manualRepaymentErrorMessage(reason) {
  const messages = {
    already_paid: "Order is already paid",
    order_cancelled: "Order or group buy has been cancelled",
    repayment_already_pending: "Order already has a pending repayment",
    payment_not_failed: "Order payment has not failed",
    automatic_capture_not_finished: "Automatic capture attempts are not finished",
    final_amount_missing: "Final payment amount is missing",
    manual_repayment_expired: "Manual repayment period has ended"
  };
  return messages[reason] || "Order is not eligible for manual repayment";
}

async function withLinePayOperationLock(input, operation) {
  const ownerId = `line-pay-operation-${process.pid}-${randomUUID()}`;
  const lockKey = `line-pay:${input.transactionId || input.orderId}`;
  const lock = acquireOperationLock({
    lockKey,
    ownerId,
    leaseMs: input.leaseMs || 120_000
  });
  if (!lock.acquired) {
    throw new PaymentServiceError(409, {
      error: "payment_operation_locked",
      status: "retry_later",
      lockKey,
      lockedUntil: lock.lockedUntil
    });
  }
  try {
    return await operation();
  } finally {
    releaseOperationLock({ lockKey, ownerId });
  }
}

async function confirmLinePayAuthorization(input) {
  const repository = input.authorizationConfirmRepository;
  const operation = () => confirmLinePayAuthorizationUnlocked(input);
  if (repository?.kind !== "postgres") {
    return withLinePayOperationLock(input, operation);
  }
  try {
    return await repository.withConfirmLock(input, operation);
  } catch (error) {
    if (error?.code === "operation_locked") {
      throw new PaymentServiceError(409, {
        error: "payment_operation_locked",
        status: "retry_later",
        lockKey: error.lock?.lockKey || null,
        lockedUntil: error.lock?.lockedUntil || null
      });
    }
    throw error;
  }
}

async function confirmLinePayAuthorizationUnlocked({
  transactionId,
  orderId,
  now,
  authorizationConfirmRepository,
  authorizationCancelRepository,
  manualRepaymentRepository,
  storePaymentAccountRepository,
  providerConfirmer,
  providerVoider
}) {
  const pendingPayment = findPendingLinePayPayment({ orderId, transactionId });
  const contextQuery = { orderId, providerTransactionId: transactionId };
  const context = authorizationConfirmRepository
    ? await authorizationConfirmRepository.getAuthorizationContext(contextQuery)
    : getLinePayAuthorizationContext(contextQuery);

  if (!transactionId || (!pendingPayment && !context)) {
    return null;
  }

  const resolvedOrderId = pendingPayment?.orderId || context?.authorization?.orderId;
  const resolvedOrderRevisionId = pendingPayment?.orderRevisionId
    || context?.authorization?.orderRevisionId
    || null;
  const amount = pendingPayment?.amount ?? context?.amount;
  const currency = pendingPayment?.currency || context?.currency;
  if (!resolvedOrderId || !Number.isInteger(amount) || !currency) {
    return null;
  }
  const resolvedPendingPayment = pendingPayment || {
    orderId: resolvedOrderId,
    amount,
    currency,
    transactionId,
    authorizationId: context.authorization.id,
    orderRevisionId: context.authorization.orderRevisionId || null,
    paymentFlow: context.authorization.paymentFlow || "authorization",
    source: "database"
  };
  const paymentFlow = pendingPayment?.paymentFlow
    || context?.authorization?.paymentFlow
    || "authorization";

  if (paymentFlow === "direct_repayment") {
    if (context?.authorization?.status === "captured") {
      return {
        authorization: context.authorization,
        payload: { returnCode: "already_captured" },
        paymentFlow,
        pendingPayment: resolvedPendingPayment
      };
    }
    if (context?.authorization?.status && context.authorization.status !== "pending") {
      return {
        error: "repayment_not_pending",
        authorization: context.authorization,
        paymentFlow,
        pendingPayment: resolvedPendingPayment
      };
    }

    const repayment = manualRepaymentRepository
      ? await manualRepaymentRepository.getRepaymentContext(resolvedOrderId, { now })
      : getManualLinePayRepaymentContext(resolvedOrderId);
    const currentRepaymentIsPending = repayment?.reason === "repayment_already_pending"
      && repayment.latestRepayment?.id === resolvedPendingPayment.authorizationId;
    if (!repayment || (!repayment.eligible && !currentRepaymentIsPending)) {
      const cancelInput = {
        orderId: resolvedOrderId,
        providerTransactionId: transactionId,
        reason: repayment?.reason || "manual_repayment_not_available"
      };
      if (authorizationCancelRepository) {
        await authorizationCancelRepository.cancelPendingAuthorization(cancelInput);
      } else {
        cancelPendingLinePayAuthorizationInDatabase(cancelInput);
      }
      deletePendingLinePayPayment({ orderId: resolvedOrderId, transactionId });
      return {
        error: repayment?.reason || "manual_repayment_not_available",
        paymentFlow,
        manualRepayment: repayment,
        pendingPayment: resolvedPendingPayment
      };
    }

    const directRepaymentOverrides = await resolveLinePayAccountOverrides({
      orderId: resolvedOrderId, provider: "line_pay", storePaymentAccountRepository
    });
    const payload = await confirmLinePayPayment(transactionId, { amount, currency }, directRepaymentOverrides);
    const repaymentResult = manualRepaymentRepository
      ? await manualRepaymentRepository.completeRepayment({
          orderId: resolvedOrderId,
          providerTransactionId: transactionId,
          amount,
          providerCaptureId: transactionId,
          providerPayload: payload,
          now
        })
      : completeManualLinePayRepaymentInDatabase({
          orderId: resolvedOrderId,
          providerTransactionId: transactionId,
          amount,
          providerCaptureId: transactionId,
          providerPayload: payload,
          now
        });
    deletePendingLinePayPayment({ orderId: resolvedOrderId, transactionId });
    if (!repaymentResult || repaymentResult.error) {
      await sendPaymentMismatchAlert({
        orderId: resolvedOrderId,
        providerTransactionId: transactionId,
        amount,
        reason: repaymentResult?.error || "repayment_record_not_found"
      });
    }
    return {
      ...repaymentResult,
      paymentFlow,
      payload,
      pendingPayment: resolvedPendingPayment
    };
  }

  if (context?.authorization?.status === "authorized") {
    return {
      authorization: context.authorization,
      payload: { returnCode: "already_authorized" },
      pendingPayment: resolvedPendingPayment
    };
  }

  if (context?.authorization?.status && context.authorization.status !== "pending") {
    return {
      error: "authorization_not_pending",
      authorization: context.authorization,
      pendingPayment: resolvedPendingPayment
    };
  }

  const confirmProviderPayment = providerConfirmer || confirmLinePayPayment;
  const confirmAccountOverrides = await resolveLinePayAccountOverrides({
    orderId: resolvedOrderId, provider: "line_pay", storePaymentAccountRepository
  });
  const payload = await confirmProviderPayment(transactionId, {
    amount,
    currency
  }, confirmAccountOverrides);
  const confirmationInput = {
    orderId: resolvedOrderId,
    orderRevisionId: resolvedOrderRevisionId,
    providerTransactionId: transactionId,
    amount,
    providerPayload: payload,
    now
  };
  const authorizationResult = authorizationConfirmRepository
    ? await authorizationConfirmRepository.confirmAuthorization(confirmationInput)
    : authorizeLinePayPaymentInDatabase(confirmationInput);
  deletePendingLinePayPayment({
    orderId: resolvedOrderId,
    transactionId
  });

  if (!authorizationResult) {
    return {
      error: "authorization_not_found_after_confirm",
      payload,
      pendingPayment: resolvedPendingPayment
    };
  }

  if (authorizationResult?.error) {
    // 到此處時，providerConfirmer 已成功（約第 844 行）。無論資料庫端的 confirmAuthorization 因何拒絕，LINE Pay 都已在對方系統確認付款或授權。
    // 拒絕時一律執行補償，免得新增或未預料的拒絕原因讓實際圈存未被解除。如果確實沒有可解除的授權，compensateRejectedAuthorization 會安全失敗並記錄 voidError。
    const { voidResult, voidError } = await compensateRejectedAuthorization({
      authorizationConfirmRepository,
      orderId: resolvedOrderId,
      transactionId,
      baseReason: authorizationResult.error,
      providerVoider,
      storePaymentAccountRepository
    });

    return {
      ...authorizationResult,
      payload,
      pendingPayment: resolvedPendingPayment,
      voidResult,
      voidError
    };
  }

  if (authorizationResult?.status && authorizationResult.status !== "authorized") {
    return {
      error: "authorization_not_authorized",
      authorization: authorizationResult,
      payload,
      pendingPayment: resolvedPendingPayment
    };
  }

  const replacementVoidResult = await voidReplacedAuthorizationIfNeeded({
    authorizationResult,
    orderId: resolvedOrderId,
    authorizationCancelRepository,
    storePaymentAccountRepository
  });

  return {
    authorization: authorizationResult,
    replacementVoidResult,
    payload,
    pendingPayment: resolvedPendingPayment
  };
}

async function compensateRejectedAuthorization({
  authorizationConfirmRepository,
  orderId,
  transactionId,
  baseReason,
  providerVoider,
  storePaymentAccountRepository
}) {
  try {
    const voidResult = authorizationConfirmRepository?.kind === "postgres"
      ? await compensateRejectedPostgresAuthorization({
          repository: authorizationConfirmRepository,
          orderId,
          transactionId,
          reason: `${baseReason}_at_confirm`,
          providerVoider,
          storePaymentAccountRepository
        })
      : await voidLinePayAuthorization({
          orderId,
          transactionId,
          reason: `${baseReason}_at_confirm`,
          storePaymentAccountRepository
        });
    return { voidResult, voidError: null };
  } catch (error) {
    try {
      const failureInput = {
        orderId,
        providerTransactionId: transactionId,
        reason: `${baseReason}_at_confirm_void_failed`,
        providerPayload: error.linePayPayload || { message: error.message }
      };
      if (authorizationConfirmRepository?.kind === "postgres") {
        await authorizationConfirmRepository.recordCompensatingVoidFailure(failureInput);
      } else {
        recordLinePayVoidFailureInDatabase(failureInput);
      }
    } catch {
      // 讓呼叫端看得到原始的 LINE Pay 解除授權錯誤。
    }
    await sendPaymentMismatchAlert({
      orderId,
      providerTransactionId: transactionId,
      amount: null,
      reason: `${baseReason}_at_confirm_void_failed`
    });
    return {
      voidResult: null,
      voidError: {
        message: error.message,
        linePayPayload: error.linePayPayload || null
      }
    };
  }
}

async function compensateRejectedPostgresAuthorization({
  repository,
  orderId,
  transactionId,
  reason,
  providerVoider,
  storePaymentAccountRepository
}) {
  const voidProviderPayment = providerVoider || voidLinePayPaymentAuthorization;
  const accountOverrides = await resolveLinePayAccountOverrides({
    orderId, provider: "line_pay", storePaymentAccountRepository
  });
  const payload = await voidProviderPayment(transactionId, accountOverrides);
  const authorization = await repository.recordCompensatingVoidSuccess({
    orderId,
    providerTransactionId: transactionId,
    reason,
    providerPayload: payload
  });
  return { authorization, payload, status: "authorization_voided" };
}

async function voidReplacedAuthorizationIfNeeded({
  authorizationResult,
  orderId,
  authorizationCancelRepository,
  storePaymentAccountRepository
}) {
  const replacedAuthorization = authorizationResult?.replacedAuthorization;
  if (!replacedAuthorization || replacedAuthorization.status !== "authorized") {
    return null;
  }

  try {
    return await voidLinePayAuthorization({
      orderId,
      transactionId: replacedAuthorization.providerAuthorizationId,
      provider: replacedAuthorization.provider,
      reason: "order_revision_replaced_authorization",
      authorizationCancelRepository,
      storePaymentAccountRepository
    });
  } catch (error) {
    try {
      const failureInput = {
        orderId,
        provider: replacedAuthorization.provider,
        providerTransactionId: replacedAuthorization.providerAuthorizationId,
        reason: "order_revision_replaced_authorization_void_failed",
        providerPayload: error.linePayPayload || { message: error.message }
      };
      if (authorizationCancelRepository) {
        await authorizationCancelRepository.recordVoidFailure(failureInput);
      } else {
        recordLinePayVoidFailureInDatabase(failureInput);
      }
    } catch {
      // 讓呼叫端得知替代授權已成功。
    }

    return {
      error: "replacement_void_failed",
      message: error.message,
      linePayPayload: error.linePayPayload || null
    };
  }
}

async function captureLinePayAuthorization(input) {
  const repository = input.paymentCaptureRepository;
  const operation = () => captureLinePayAuthorizationUnlocked(input);
  if (input.operationLockHeld) return operation();
  if (repository?.kind === "postgres") {
    try {
      return await repository.withOperationLock(input, operation);
    } catch (error) {
      if (error?.code === "operation_locked") {
        throw new PaymentServiceError(409, {
          error: "payment_operation_locked",
          status: "retry_later",
          lockKey: error.lock?.lockKey || null,
          lockedUntil: error.lock?.lockedUntil || null
        });
      }
      throw error;
    }
  }
  return withLinePayOperationLock(input, operation);
}

async function captureLinePayAuthorizationUnlocked({
  transactionId,
  orderId,
  provider = "line_pay",
  amount,
  finalAmount,
  currency,
  reason = "line_pay_capture",
  paymentCaptureRepository,
  storePaymentAccountRepository,
  providerCapturer
}) {
  const contextInput = {
    orderId,
    providerTransactionId: transactionId,
    provider
  };
  const context = paymentCaptureRepository
    ? await paymentCaptureRepository.getAuthorizationContext(contextInput)
    : getLinePayAuthorizationContext(contextInput);

  if (!context) {
    return null;
  }

  const authorization = context.authorization;
  const resolvedTransactionId = transactionId || authorization.providerAuthorizationId;
  const captureAmount = amount == null ? authorization.authorizedAmount : Number(amount);
  const resolvedFinalAmount = finalAmount == null ? captureAmount : Number(finalAmount);
  const resolvedCurrency = currency || context.currency;

  if (!resolvedTransactionId) {
    throw new PaymentServiceError(409, {
      error: "LINE Pay transaction ID is required to capture authorization"
    });
  }

  if (authorization.status === "captured") {
    return {
      authorization,
      payload: { returnCode: "already_captured" },
      status: "captured"
    };
  }

  if (authorization.status !== "authorized") {
    throw new PaymentServiceError(409, {
      error: "LINE Pay authorization is not capturable",
      status: authorization.status,
      authorization
    });
  }

  if (!Number.isInteger(captureAmount) || captureAmount <= 0) {
    throw new PaymentServiceError(400, {
      error: "capture amount must be a positive integer"
    });
  }

  if (!Number.isInteger(resolvedFinalAmount) || resolvedFinalAmount < 0) {
    throw new PaymentServiceError(400, {
      error: "final amount must be a non-negative integer"
    });
  }

  if (captureAmount > authorization.authorizedAmount) {
    throw new PaymentServiceError(409, {
      error: "capture amount exceeds authorized amount",
      authorizedAmount: authorization.authorizedAmount,
      captureAmount
    });
  }

  let payload;
  try {
    const captureProviderPayment = providerCapturer || captureLinePayPaymentAuthorization;
    const accountOverrides = await resolveLinePayAccountOverrides({
      orderId: authorization.orderId, provider, storePaymentAccountRepository
    });
    payload = provider === "mock_line_pay"
      ? createMockLinePayPayload("mock_capture", resolvedTransactionId, authorization.orderId)
      : await captureProviderPayment(resolvedTransactionId, {
          amount: captureAmount,
          currency: resolvedCurrency
        }, accountOverrides);
  } catch (error) {
    const classification = classifyLinePayCaptureError(error);
    let captureFailure = null;
    try {
      const failureInput = {
        orderId: authorization.orderId,
        providerTransactionId: resolvedTransactionId,
        provider,
        amount: captureAmount,
        finalAmount: resolvedFinalAmount,
        reason: reason + "_failed",
        retryable: classification.retryable,
        providerPayload: error.linePayPayload || { message: error.message }
      };
      captureFailure = paymentCaptureRepository
        ? await paymentCaptureRepository.recordCaptureFailure(failureInput)
        : recordLinePayCaptureFailureInDatabase(failureInput);
    } catch {
      // 讓呼叫端看得到原始的 LINE Pay 請款錯誤。
    }
    error.captureFailure = captureFailure;
    error.captureClassification = classification;
    throw error;
  }

  const captureInput = {
    orderId: authorization.orderId,
    providerTransactionId: resolvedTransactionId,
    provider,
    providerCaptureId: payload.info?.transactionId ? String(payload.info.transactionId) : null,
    amount: captureAmount,
    finalAmount: resolvedFinalAmount,
    reason,
    providerPayload: payload
  };
  const captureResult = paymentCaptureRepository
    ? await paymentCaptureRepository.captureAuthorization(captureInput)
    : captureLinePayAuthorizationInDatabase(captureInput);

  if (captureResult?.error) {
    throw new PaymentServiceError(409, captureResult);
  }

  return {
    ...captureResult,
    payload
  };
}

// 管理員退款入口。
async function refundLinePayPayment(input = {}) {
  return runRefundWithOperationLock(input, () => refundLinePayPaymentUnlocked(input));
}

async function runRefundWithOperationLock(input, operation) {
  const repository = input.paymentRefundRepository;
  const lockInput = {
    orderId: input.body?.orderId || input.body?.paymentCaptureId || input.body?.providerTransactionId
  };
  if (repository?.kind === "postgres") {
    try {
      return await repository.withOperationLock(lockInput, operation);
    } catch (error) {
      if (error?.code === "operation_locked") {
        throw new PaymentServiceError(409, {
          error: "payment_operation_locked",
          status: "retry_later",
          lockKey: error.lock?.lockKey || null,
          lockedUntil: error.lock?.lockedUntil || null
        });
      }
      throw error;
    }
  }
  return withLinePayOperationLock(lockInput, operation);
}

async function refundLinePayPaymentUnlocked(input = {}) {
  if (!input.authUser?.roles?.includes("admin")) {
    throw new PaymentServiceError(403, { error: "Admin role required" });
  }
  return executeLinePayRefund(input);
}

async function executeLinePayRefund({
  authUser, body, paymentRefundRepository, storePaymentAccountRepository, providerRefunder
} = {}) {
  if (!body?.orderId && !body?.captureId && !body?.providerTransactionId) {
    throw new PaymentServiceError(400, {
      error: "Missing required field: orderId, captureId, or providerTransactionId"
    });
  }

  const provider = resolveRefundProvider(body.provider);
  const createPendingRefundInput = {
    orderId: body.orderId,
    captureId: body.captureId,
    providerTransactionId: body.providerTransactionId,
    provider,
    refundAmount: body.refundAmount ?? body.amount,
    idempotencyKey: body.idempotencyKey,
    reason: body.reason || "line_pay_refund_requested",
    actorUserId: authUser.id
  };
  const pendingRefund = paymentRefundRepository
    ? await paymentRefundRepository.createPendingRefund(createPendingRefundInput)
    : createPendingLinePayRefundInDatabase(createPendingRefundInput);

  if (!pendingRefund) {
    throw new PaymentServiceError(404, { error: "Captured payment not found" });
  }
  if (pendingRefund.error) {
    // 先展開 `...pendingRefund`，其 `error` 欄位是原始機器代碼。如果最後才展開，會悄悄覆寫下方供人閱讀的訊息與狀態。
    throw new PaymentServiceError(refundErrorStatusCode(pendingRefund.error), {
      ...pendingRefund,
      error: refundErrorMessage(pendingRefund.error),
      status: pendingRefund.error
    });
  }
  if (pendingRefund.alreadyExists) {
    const existingStatus = pendingRefund.refund?.status;
    if (existingStatus === "refunded") {
      return {
        ...pendingRefund,
        status: "refunded",
        idempotent: true
      };
    }
    throw new PaymentServiceError(409, {
      error: existingStatus === "pending"
        ? "Refund is already pending"
        : "Refund request already failed; use a new idempotency key to retry",
      status: existingStatus === "pending" ? "refund_already_pending" : "refund_already_failed",
      refund: pendingRefund.refund
    });
  }

  const transactionId = pendingRefund.authorization?.providerAuthorizationId;
  if (!transactionId) {
    const failInput = {
      refundId: pendingRefund.refund.id,
      reason: "provider_transaction_missing",
      actorUserId: authUser.id
    };
    const failed = paymentRefundRepository
      ? await paymentRefundRepository.failRefund(failInput)
      : failLinePayRefundInDatabase(failInput);
    throw new PaymentServiceError(409, {
      error: "LINE Pay transaction ID is missing",
      status: "provider_transaction_missing",
      refund: failed?.refund || pendingRefund.refund
    });
  }

  let payload;
  try {
    // orderId 取自 pendingRefund.order.id，由 findRefundablePaymentCapturePostgres 依實際請款資料列找出。
    // 請求可用 captureId 或 providerTransactionId 指定退款，此時 body.orderId 未經驗證，可能指向與實際退款請款不同的訂單或門市，因此不可直接採用。
    const accountOverrides = await resolveLinePayAccountOverrides({
      orderId: pendingRefund.order?.id, provider, storePaymentAccountRepository
    });
    const refundProviderPayment = providerRefunder || refundLinePayPaymentTransaction;
    payload = provider === "mock_line_pay"
      ? createMockLinePayRefundPayload(transactionId, pendingRefund.refund.refundAmount)
      : await refundProviderPayment(transactionId, {
          refundAmount: pendingRefund.refund.refundAmount
        }, accountOverrides);
  } catch (error) {
    const failInput = {
      refundId: pendingRefund.refund.id,
      reason: "line_pay_refund_failed",
      actorUserId: authUser.id,
      providerPayload: error.linePayPayload || { message: error.message }
    };
    const failed = paymentRefundRepository
      ? await paymentRefundRepository.failRefund(failInput)
      : failLinePayRefundInDatabase(failInput);
    throw new PaymentServiceError(error.statusCode || 502, {
      error: "LINE Pay refund failed",
      status: "refund_failed",
      refund: failed?.refund || pendingRefund.refund,
      providerError: error.linePayPayload || { message: error.message }
    });
  }

  const completeRefundInput = {
    refundId: pendingRefund.refund.id,
    providerRefundId: payload.info?.refundTransactionId ? String(payload.info.refundTransactionId) : null,
    providerPayload: payload,
    actorUserId: authUser.id
  };
  const completedRefund = paymentRefundRepository
    ? await paymentRefundRepository.completeRefund(completeRefundInput)
    : completeLinePayRefundInDatabase(completeRefundInput);

  if (completedRefund?.error) {
    throw new PaymentServiceError(409, {
      ...completedRefund,
      error: completeRefundErrorMessage(completedRefund.error),
      status: completedRefund.error
    });
  }

  return {
    ...completedRefund,
    provider,
    providerTransactionId: transactionId,
    payload
  };
}

function resolveRefundProvider(provider) {
  if (provider == null || provider === "") return "line_pay";
  if (provider === "mock_line_pay" && process.env.NODE_ENV !== "production") {
    return "mock_line_pay";
  }
  if (provider === "line_pay") return "line_pay";
  throw new PaymentServiceError(400, { error: "Invalid refund provider" });
}

function refundErrorStatusCode(error) {
  const statusCodes = {
    captured_payment_not_found: 404,
    invalid_refund_amount: 400,
    refund_amount_exceeds_remaining_amount: 409,
    already_fully_refunded: 409
  };
  return statusCodes[error] || 409;
}

function refundErrorMessage(error) {
  const messages = {
    captured_payment_not_found: "Captured payment not found",
    invalid_refund_amount: "Refund amount must be a positive integer",
    refund_amount_exceeds_remaining_amount: "Refund amount exceeds the remaining refundable amount",
    already_fully_refunded: "Payment is already fully refunded"
  };
  return messages[error] || "Refund cannot be created";
}

function completeRefundErrorMessage(error) {
  const messages = {
    refund_not_pending: "Refund is not pending completion",
    capture_not_refundable: "The underlying payment capture is no longer refundable"
  };
  return messages[error] || "Refund could not be completed";
}

async function voidLinePayAuthorization(input) {
  const repository = input.authorizationCancelRepository;
  const operation = () => voidLinePayAuthorizationUnlocked(input);
  if (input.operationLockHeld) return operation();
  if (repository?.kind === "postgres") {
    try {
      return await repository.withOperationLock(input, operation);
    } catch (error) {
      if (error?.code === "operation_locked") {
        throw new PaymentServiceError(409, {
          error: "payment_operation_locked",
          status: "retry_later",
          lockKey: error.lock?.lockKey || null,
          lockedUntil: error.lock?.lockedUntil || null
        });
      }
      throw error;
    }
  }
  return withLinePayOperationLock(input, operation);
}

async function voidLinePayAuthorizationUnlocked({
  transactionId,
  orderId,
  provider = "line_pay",
  reason = "line_pay_void_authorization",
  authorizationCancelRepository,
  storePaymentAccountRepository,
  providerVoider
}) {
  const contextInput = {
    orderId,
    providerTransactionId: transactionId,
    provider
  };
  const context = authorizationCancelRepository
    ? await authorizationCancelRepository.getAuthorizationContext(contextInput)
    : getLinePayAuthorizationContext(contextInput);

  if (!context) {
    return null;
  }

  const authorization = context.authorization;
  const resolvedTransactionId = transactionId || authorization.providerAuthorizationId;

  if (!resolvedTransactionId) {
    throw new PaymentServiceError(409, {
      error: "LINE Pay transaction ID is required to void authorization"
    });
  }

  if (authorization.status === "authorization_voided") {
    return {
      authorization,
      payload: { returnCode: "already_voided" },
      status: "authorization_voided"
    };
  }

  if (authorization.status === "captured") {
    throw new PaymentServiceError(409, {
      error: "Captured LINE Pay authorization cannot be voided; refund is required",
      authorization
    });
  }

  if (!["authorized", "failed"].includes(authorization.status)) {
    throw new PaymentServiceError(409, {
      error: "LINE Pay authorization is not voidable",
      status: authorization.status,
      authorization
    });
  }

  let payload;
  try {
    const voidProviderPayment = providerVoider || voidLinePayPaymentAuthorization;
    const accountOverrides = await resolveLinePayAccountOverrides({
      orderId: authorization.orderId, provider, storePaymentAccountRepository
    });
    payload = provider === "mock_line_pay"
      ? createMockLinePayPayload("mock_void", resolvedTransactionId, authorization.orderId)
      : await voidProviderPayment(resolvedTransactionId, accountOverrides);
  } catch (error) {
    const failureInput = {
      orderId: authorization.orderId,
      providerTransactionId: resolvedTransactionId,
      provider,
      reason: reason + "_void_failed",
      providerPayload: error.linePayPayload || { message: error.message }
    };
    try {
      if (authorizationCancelRepository) {
        await authorizationCancelRepository.recordVoidFailure(failureInput);
      } else {
        recordLinePayVoidFailureInDatabase(failureInput);
      }
    } catch {
      // 讓呼叫端看得到金流服務商錯誤。
    }
    throw error;
  }
  const persistenceInput = {
    orderId: authorization.orderId,
    providerTransactionId: resolvedTransactionId,
    provider,
    reason,
    providerPayload: payload
  };
  const voidedAuthorization = authorizationCancelRepository
    ? await authorizationCancelRepository.voidAuthorization(persistenceInput)
    : voidLinePayAuthorizationInDatabase(persistenceInput);

  if (voidedAuthorization?.error) {
    throw new PaymentServiceError(409, voidedAuthorization);
  }

  return {
    authorization: voidedAuthorization,
    payload,
    status: "authorization_voided"
  };
}

async function cancelLinePayAuthorization(input = {}) {
  const repository = input.authorizationCancelRepository;
  const lockResourceId = input.orderId || input.transactionId;
  if (!lockResourceId) return cancelLinePayAuthorizationUnlocked(input);
  try {
    if (repository?.kind === "postgres") {
      return await repository.withOperationLock({
        orderId: input.orderId,
        transactionId: input.transactionId,
        leaseMs: 120_000,
        now: input.now
      }, () => cancelLinePayAuthorizationUnlocked(input));
    }
    return await withOperationLease({
      lockKey: `order:${lockResourceId}:payment-lifecycle`,
      leaseMs: 120_000,
      now: input.now
    }, () => cancelLinePayAuthorizationUnlocked(input));
  } catch (error) {
    if (error instanceof OperationLeaseError || error?.code === "operation_locked") {
      throw new PaymentServiceError(409, {
        error: "payment_operation_locked",
        status: "retry_later",
        lockKey: error.lock.lockKey,
        lockedUntil: error.lock.lockedUntil
      });
    }
    throw error;
  }
}

async function cancelLinePayAuthorizationUnlocked({
  transactionId,
  orderId,
  authorizationCancelRepository
}) {
  const pendingPayment = findPendingLinePayPayment({ orderId, transactionId });
  const context = pendingPayment
    ? null
    : await (authorizationCancelRepository
        ? authorizationCancelRepository.getAuthorizationContext({
            orderId,
            providerTransactionId: transactionId
          })
        : getLinePayAuthorizationContext({
            orderId,
            providerTransactionId: transactionId
          }));
  const resolvedOrderId = pendingPayment?.orderId || context?.authorization?.orderId || orderId;
  const resolvedTransactionId = pendingPayment?.transactionId
    || context?.authorization?.providerAuthorizationId
    || transactionId;
  const cancellationInput = {
    orderId: resolvedOrderId,
    providerTransactionId: resolvedTransactionId,
    reason: "line_pay_cancel_redirect"
  };
  const authorization = authorizationCancelRepository
    ? await authorizationCancelRepository.cancelPendingAuthorization(cancellationInput)
    : cancelPendingLinePayAuthorizationInDatabase(cancellationInput);

  deletePendingLinePayPayment({
    orderId: resolvedOrderId,
    transactionId: resolvedTransactionId
  });

  return {
    authorization,
    pendingPayment,
    orderId: resolvedOrderId,
    transactionId: resolvedTransactionId
  };
}

function validateLinePayRequest(body) {
  if (!body.orderId) return "Missing required field: orderId";
  if (!Number.isInteger(Number(body.amount)) || Number(body.amount) <= 0) {
    return "amount must be a positive integer";
  }
  if (body.products != null && !Array.isArray(body.products)) {
    return "products must be an array";
  }
  return null;
}

module.exports = {
  PaymentServiceError,
  cancelLinePayAuthorization,
  captureLinePayAuthorization,
  classifyLinePayCaptureError,
  clearPendingLinePayAuthorizationsForOrderUpdate,
  confirmLinePayAuthorization,
  getLinePayCaptureProviderState,
  inferLinePayPaymentState,
  requestManualLinePayRepayment,
  requestLinePayAuthorization,
  refundLinePayPayment,
  resolveLinePayAccountOverrides,
  voidLinePayAuthorization
};
