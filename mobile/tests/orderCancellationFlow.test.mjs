// 檢查取消訂單後會更新狀態，並返回訂單的歷史頁籤。

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const providerSource = await readFile(
  new URL("../src/state/AppStateProvider.jsx", import.meta.url),
  "utf8"
);
const cancelStart = providerSource.indexOf("    async cancelOrder(orderId) {");
const cancelEnd = providerSource.indexOf(
  "    async markOrdersReadyForPickupForGroupBuyActivity(",
  cancelStart
);
assert.notEqual(cancelStart, -1, "cancelOrder action must exist");
assert.notEqual(cancelEnd, -1, "cancelOrder action must have a stable end marker");

function createCancelAction({
  demo = false,
  backendOrder,
  mergeBackendOrderList,
  setOrders = () => {},
  setPaymentAuthorizations = () => {},
  setGroupBuyActivities = () => {},
  orders = [],
  groupBuyActivities = [],
  withdrawalLocked = false
}) {
  const createActions = new Function(
    "isDemoMode",
    "cancelOrderApi",
    "mergeBackendOrderList",
    "selectedCustomerId",
    "setOrders",
    "setPaymentAuthorizations",
    "setGroupBuyActivities",
    "orders",
    "groupBuyActivities",
    "isWithdrawalLocked",
    "rollbackAuthorizedCups",
    `return ({${providerSource.slice(cancelStart, cancelEnd)}});`
  );
  return createActions(
    () => demo,
    async () => backendOrder,
    mergeBackendOrderList,
    "customer-1",
    setOrders,
    setPaymentAuthorizations,
    setGroupBuyActivities,
    orders,
    groupBuyActivities,
    () => withdrawalLocked,
    (activity, order) => ({ ...activity, currentCups: activity.currentCups - order.quantity })
  ).cancelOrder;
}

test("successful backend cancellation synchronizes the authoritative order and payment result", async () => {
  const backendOrder = {
    id: "order-1",
    status: "cancelled",
    paymentStatus: "authorization_voided"
  };
  const mergeCalls = [];
  const cancelOrder = createCancelAction({
    backendOrder,
    mergeBackendOrderList: (...args) => mergeCalls.push(args)
  });

  assert.equal(await cancelOrder("order-1"), backendOrder);
  assert.equal(mergeCalls.length, 1);
  assert.deepEqual(mergeCalls[0][0], [backendOrder]);
  assert.equal(mergeCalls[0][1], "customer-1");
  assert.deepEqual([...mergeCalls[0][5]], ["order-1"]);
});

test("demo cancellation stays local and does not require a backend-shaped order", async () => {
  let orders = [{ id: "order-1", status: "active", paymentStatus: "authorized" }];
  let mergeCount = 0;
  const cancelOrder = createCancelAction({
    demo: true,
    mergeBackendOrderList: () => { mergeCount += 1; },
    setOrders: (update) => { orders = update(orders); }
  });

  await cancelOrder("order-1");

  assert.equal(mergeCount, 0);
  assert.equal(orders[0].status, "cancelled");
  assert.equal(orders[0].lifecycleBucket, "history");
});

test("demo cancellation of an authorized order voids payment and returns its cups", async () => {
  let orders = [{ id: "order-1", groupBuyActivityId: "activity-1", quantity: 2, paymentStatus: "authorized" }];
  let activities = [{ id: "activity-1", currentCups: 41, targetCups: 40, status: "confirmed" }];
  const cancelOrder = createCancelAction({
    demo: true,
    orders,
    groupBuyActivities: activities,
    setOrders: (update) => { orders = update(orders); },
    setGroupBuyActivities: (update) => { activities = update(activities); }
  });

  await cancelOrder("order-1");

  assert.equal(orders[0].paymentStatus, "authorization_voided");
  assert.equal(activities[0].currentCups, 39);
  assert.equal(activities[0].status, "recruiting");
});

test("demo cancellation is rejected during the withdrawal lock", async () => {
  const cancelOrder = createCancelAction({
    demo: true,
    withdrawalLocked: true,
    orders: [{ id: "order-1", paymentStatus: "authorized" }],
    setOrders: () => assert.fail("locked order must not change")
  });

  await assert.rejects(cancelOrder("order-1"), /不能退出團購/);
});

test("cancelled order navigation resets the Orders stack to the history list", async () => {
  const navigationSourceUrl = new URL(
    "../src/navigation/orderCancellationNavigation.js",
    import.meta.url
  );
  let navigationSource;
  try {
    navigationSource = await readFile(navigationSourceUrl, "utf8");
  } catch {
    assert.fail("order cancellation navigation helper must exist");
  }
  const navigationModule = await import(
    `data:text/javascript;base64,${Buffer.from(navigationSource).toString("base64")}`
  );
  const resets = [];

  navigationModule.showCancelledOrderHistory({
    reset: (state) => resets.push(state)
  });

  assert.deepEqual(resets, [{
    index: 0,
    routes: [{ name: "customerOrders", params: { initialTab: "history" } }]
  }]);
  assert.equal(navigationModule.getInitialOrderTab({ initialTab: "history" }), "history");
  assert.equal(navigationModule.getInitialOrderTab(), "active");
  assert.equal(navigationModule.getInitialOrderTab({ initialTab: "unknown" }), "active");
});

test("CustomerOrdersScreen opens the requested tab and resets only after cancellation succeeds", async () => {
  const screenSource = await readFile(
    new URL("../src/screens/CustomerOrdersScreen.jsx", import.meta.url),
    "utf8"
  );
  assert.match(
    screenSource,
    /import \{ getInitialOrderTab, showCancelledOrderHistory \} from "\.\.\/navigation\/orderCancellationNavigation";/
  );
  assert.match(screenSource, /useState\(\(\) => getInitialOrderTab\(route\.params\)\)/);

  const cancelButtonStart = screenSource.indexOf('label={cancelBusy ? "退出中…" : "退出團購"}');
  const cancelButtonEnd = screenSource.indexOf("            />", cancelButtonStart);
  assert.notEqual(cancelButtonStart, -1, "cancel button must exist");
  assert.notEqual(cancelButtonEnd, -1, "cancel button must have a stable end marker");
  const cancelButtonSource = screenSource.slice(cancelButtonStart, cancelButtonEnd);
  const cancelCall = cancelButtonSource.indexOf("await actions.cancelOrder(order.id);");
  const historyReset = cancelButtonSource.indexOf("setTimeout(() => showCancelledOrderHistory(navigation), 300);");
  assert.ok(cancelCall >= 0, "cancel handler must await the backend action");
  assert.ok(historyReset > cancelCall, "history reset must run only after cancellation succeeds");
});

