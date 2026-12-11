// 將待處理的 LINE Pay 付款資訊保留在記憶體，供重新導向和訂單編輯流程使用。

const pendingLinePayPayments = new Map();

function savePendingLinePayPayment(payment) {
  pendingLinePayPayments.set(payment.orderId, payment);
  if (payment.transactionId) {
    pendingLinePayPayments.set(payment.transactionId, payment);
  }
}

function findPendingLinePayPayment({ orderId, transactionId }) {
  return (transactionId && pendingLinePayPayments.get(transactionId))
    || (orderId && pendingLinePayPayments.get(orderId))
    || null;
}

function deletePendingLinePayPayment({ orderId, transactionId }) {
  if (orderId) pendingLinePayPayments.delete(orderId);
  if (transactionId) pendingLinePayPayments.delete(transactionId);
}

function clearPendingLinePayAuthorizationsForOrderUpdate(orderId, authorizations = []) {
  if (orderId) pendingLinePayPayments.delete(orderId);
  for (const authorization of authorizations) {
    if (authorization.providerAuthorizationId) {
      pendingLinePayPayments.delete(authorization.providerAuthorizationId);
    }
  }
}

module.exports = {
  clearPendingLinePayAuthorizationsForOrderUpdate,
  deletePendingLinePayPayment,
  findPendingLinePayPayment,
  savePendingLinePayPayment
};
