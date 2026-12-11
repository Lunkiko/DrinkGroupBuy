// 確認只有指定訂單在具備有效品項且金額為正數時才能開始付款。

export function findRequestedPaymentContext({
  orders = [],
  paymentAuthorizations = [],
  selectedCustomerId,
  orderId
}) {
  if (!orderId) return { order: null, payment: null };

  const order = orders.find((candidate) => (
    candidate.id === orderId && candidate.customerId === selectedCustomerId
  )) ?? null;
  if (!order) return { order: null, payment: null };

  const payment = paymentAuthorizations.find((candidate) => candidate.orderId === order.id) ?? null;
  return { order, payment };
}

export function isPayableOrderContext({ order, payment }) {
  if (!order || !payment) return false;
  if (!Array.isArray(order.items) || order.items.length === 0) return false;

  const hasValidItems = order.items.every((item) => (
    Number.isInteger(Number(item.quantity))
    && Number(item.quantity) > 0
    && Number.isInteger(Number(item.subtotal))
    && Number(item.subtotal) > 0
  ));
  const amount = Number(payment.originalAmount);
  return hasValidItems && Number.isInteger(amount) && amount > 0;
}
