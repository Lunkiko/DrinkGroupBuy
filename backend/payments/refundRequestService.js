const {
  approveRefundRequestInDatabase,
  createRefundRequestInDatabase,
  getLatestLinePayAuthorizationForOrder,
  getOrderStoreId,
  getRefundRequestById,
  rejectRefundRequestInDatabase
} = require("../db");
const { PaymentServiceError, refundLinePayPayment } = require("./linePayService");

// 商家發起的退款申請在接觸資料庫前，必須確認商家角色、有效的金額與原因，以及訂單確實屬於呼叫端名下的某間門市。
async function resolveMerchantRefundInput({ authUser, orderId, body, paymentRefundRepository }) {
  if (!authUser?.roles?.includes("merchant")) {
    throw new PaymentServiceError(403, { error: "Merchant role required" });
  }
  if (!orderId) {
    throw new PaymentServiceError(400, { error: "Missing required field: orderId" });
  }

  const requestedAmount = body?.requestedAmount ?? body?.amount;
  if (!Number.isInteger(requestedAmount) || requestedAmount <= 0) {
    throw new PaymentServiceError(400, { error: "requestedAmount must be a positive integer" });
  }

  const reason = typeof body?.reason === "string" ? body.reason.trim() : "";
  if (!reason) {
    throw new PaymentServiceError(400, { error: "reason is required" });
  }

  const storeId = paymentRefundRepository
    ? await paymentRefundRepository.getOrderStoreId({ orderId })
    : getOrderStoreId(orderId);
  if (!storeId) {
    throw new PaymentServiceError(404, { error: "Order not found" });
  }
  if (!authUser.merchantStores?.some((store) => store.id === storeId)) {
    throw new PaymentServiceError(403, { error: "Store access denied" });
  }

  return { storeId, requestedAmount, reason };
}

async function createMerchantRefundRequest({ authUser, orderId, body, paymentRefundRepository } = {}) {
  const { storeId, requestedAmount, reason } = await resolveMerchantRefundInput({
    authUser, orderId, body, paymentRefundRepository
  });

  const createInput = {
    orderId,
    storeId,
    requestedAmount,
    reason,
    idempotencyKey: body?.idempotencyKey,
    actorUserId: authUser.id
  };
  const result = paymentRefundRepository
    ? await paymentRefundRepository.createRefundRequest(createInput)
    : createRefundRequestInDatabase(createInput);

  if (result.error) {
    // 先展開 `...result`。它含有 remainingRefundableAmount 等額外欄位，但其中的 `error` 是原始機器代碼。
    // 下方供人閱讀的訊息與 `status` 必須放在展開之後，避免被悄悄覆寫成原始代碼。
    throw new PaymentServiceError(refundRequestErrorStatusCode(result.error), {
      ...result,
      error: refundRequestErrorMessage(result.error),
      status: result.error
    });
  }
  if (result.alreadyExists) {
    return { ...result, idempotent: true };
  }
  return result;
}

async function approveRefundRequest({ authUser, requestId, body, paymentRefundRepository, storePaymentAccountRepository } = {}) {
  if (!authUser?.roles?.includes("admin")) {
    throw new PaymentServiceError(403, { error: "Admin role required" });
  }

  const refundRequest = paymentRefundRepository
    ? await paymentRefundRepository.getRefundRequestById({ requestId })
    : getRefundRequestById(requestId);
  if (!refundRequest) {
    throw new PaymentServiceError(404, { error: "Refund request not found" });
  }
  if (refundRequest.status !== "pending") {
    throw new PaymentServiceError(409, {
      error: `Refund request is already ${refundRequest.status}`,
      status: refundRequest.status,
      refundRequest
    });
  }

  // 依訂單自己的授權資料判定金流服務商。若採用用戶端提供的值，管理員傳錯服務商時，可能會對真實付款呼叫錯誤的退款 API。
  const authorization = paymentRefundRepository
    ? await paymentRefundRepository.getLatestAuthorizationForOrder({ orderId: refundRequest.orderId })
    : getLatestLinePayAuthorizationForOrder(refundRequest.orderId);
  const refundIdempotencyKey = body?.idempotencyKey || `refund-request-approval:${refundRequest.id}`;
  const refundReason = `refund_request_approved:${refundRequest.id}`;

  // 必須帶入門市專屬的 LINE Pay 帳號。缺少時會改用平台共用帳號，對其他通路收的款項退款會被 LINE Pay 拒絕。
  const refundResult = await refundLinePayPayment({
    authUser,
    paymentRefundRepository,
    storePaymentAccountRepository,
    body: {
      orderId: refundRequest.orderId,
      refundAmount: refundRequest.requestedAmount,
      idempotencyKey: refundIdempotencyKey,
      reason: refundReason,
      provider: authorization?.provider
    }
  });

  const approveInput = {
    requestId: refundRequest.id,
    resultingPaymentRefundId: refundResult.refund?.id || null,
    actorUserId: authUser.id
  };
  const approvedRequest = paymentRefundRepository
    ? await paymentRefundRepository.approveRefundRequest(approveInput)
    : approveRefundRequestInDatabase(approveInput);

  return { refundRequest: approvedRequest, refund: refundResult };
}

async function rejectRefundRequest({ authUser, requestId, body, paymentRefundRepository } = {}) {
  if (!authUser?.roles?.includes("admin")) {
    throw new PaymentServiceError(403, { error: "Admin role required" });
  }

  const refundRequest = paymentRefundRepository
    ? await paymentRefundRepository.getRefundRequestById({ requestId })
    : getRefundRequestById(requestId);
  if (!refundRequest) {
    throw new PaymentServiceError(404, { error: "Refund request not found" });
  }
  if (refundRequest.status !== "pending") {
    throw new PaymentServiceError(409, {
      error: `Refund request is already ${refundRequest.status}`,
      status: refundRequest.status,
      refundRequest
    });
  }

  const reason = typeof body?.reason === "string" ? body.reason.trim() : "";
  if (!reason) {
    throw new PaymentServiceError(400, { error: "reason is required" });
  }

  const rejectInput = {
    requestId: refundRequest.id,
    rejectionReason: reason,
    actorUserId: authUser.id
  };
  const rejectedRequest = paymentRefundRepository
    ? await paymentRefundRepository.rejectRefundRequest(rejectInput)
    : rejectRefundRequestInDatabase(rejectInput);

  return { refundRequest: rejectedRequest };
}

function refundRequestErrorStatusCode(error) {
  const statusCodes = {
    captured_payment_not_found: 404,
    order_store_mismatch: 403,
    already_fully_refunded: 409,
    refund_request_already_pending: 409,
    invalid_refund_amount: 400,
    refund_amount_exceeds_remaining_amount: 409,
    refund_reason_required: 400
  };
  return statusCodes[error] || 400;
}

function refundRequestErrorMessage(error) {
  const messages = {
    captured_payment_not_found: "No captured payment found for this order",
    order_store_mismatch: "Order does not belong to this store",
    already_fully_refunded: "This capture has no remaining refundable amount",
    refund_request_already_pending: "A refund request is already pending for this order",
    invalid_refund_amount: "requestedAmount must be a positive integer",
    refund_amount_exceeds_remaining_amount: "requestedAmount exceeds the remaining refundable amount",
    refund_reason_required: "reason is required"
  };
  return messages[error] || "Refund request failed";
}

module.exports = {
  approveRefundRequest,
  createMerchantRefundRequest,
  rejectRefundRequest
};
