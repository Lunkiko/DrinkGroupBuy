// 以記憶體中的資料模擬展示模式可操作的兩項商家寫入流程（建立團購活動、新增或編輯菜單品項）。
// 資料存在模組層級的可變狀態，因此不受目前掛載的元件影響，也會在整個頁面重新載入時重設，
// 生命週期和展示模式的其他資料相同（見 ../utils/demoMode.js）。資料不會持久儲存，也不會送往真實後端。
import { demoMenu, demoRawGroupBuyActivity } from "./demoContent";

let nextDemoId = 1;
function createDemoId(prefix) {
  nextDemoId += 1;
  return `${prefix}-${Date.now()}-${nextDemoId}`;
}

const demoMenuItems = demoMenu.menuItems.map((item) => ({ ...item }));

export function getDemoMerchantMenu() {
  return { store: demoMenu.store, menuItems: demoMenuItems };
}

export function createDemoMenuItem(input) {
  const item = {
    id: createDemoId("demo-menu-item"),
    ...input
  };
  demoMenuItems.push(item);
  return item;
}

export function updateDemoMenuItem(menuItemId, input) {
  const index = demoMenuItems.findIndex((item) => item.id === menuItemId);
  if (index === -1) {
    const error = new Error("Menu item not found");
    error.status = 404;
    throw error;
  }
  const updated = { ...demoMenuItems[index], ...input, id: menuItemId };
  demoMenuItems[index] = updated;
  return updated;
}

let demoPickupClosingTime = null;

export function getDemoStoreSettings() {
  return { storeId: demoMenu.store.id, pickupClosingTime: demoPickupClosingTime };
}

export function updateDemoStoreSettings(input) {
  demoPickupClosingTime = input.pickupClosingTime;
  return { storeId: demoMenu.store.id, pickupClosingTime: demoPickupClosingTime };
}

// 回傳與 createGroupBuyActivity() 相同的原始後端回應格式。
// 呼叫端（AppStateProvider 的 addMerchantGroupBuyActivityFromApi）會如同處理真實回應一樣，
// 將它交給 normalizeBackendGroupBuyActivity。
export function createDemoGroupBuyActivity(input) {
  const pickupStartAt = new Date(input.pickupStartAt);
  const pickupEndAt = new Date(pickupStartAt.getTime() + 3 * 60 * 60 * 1000);
  return {
    id: createDemoId("demo-activity"),
    storeId: input.storeId,
    store: demoRawGroupBuyActivity.store,
    title: input.title,
    status: "recruiting",
    startAt: input.startAt,
    deadlineAt: input.deadlineAt,
    pickupStartAt: input.pickupStartAt,
    pickupEndAt: pickupEndAt.toISOString(),
    tiers: input.tiers.map((tier, index) => ({
      id: createDemoId("demo-tier"),
      targetCups: tier.targetCups,
      discountPercent: tier.discountPercent,
      sortOrder: index
    })),
    authorizedCups: 0,
    participantCount: 0,
    maximumCups: input.tiers[input.tiers.length - 1]?.targetCups ?? 0,
    currentTierId: null,
    currentTierTargetCups: null,
    currentTierDiscountPercent: 0,
    nextTierTargetCups: input.tiers[0]?.targetCups ?? null,
    cupsToNextTier: input.tiers[0]?.targetCups ?? 0
  };
}

// 依取餐碼保存 { orderId, orderSnapshot, groupBuyActivity, status }。
// 商家標記可取餐時由 createDemoPickupReadyResult 寫入，取餐核銷查詢或兌換時讀取。
const demoPickupCredentials = new Map();
const demoActivityCapturedOrderIds = new Map();

function createDemoPickupCode() {
  let code;
  do {
    code = String(100000 + Math.floor(Math.random() * 900000));
  } while (demoPickupCredentials.has(code));
  return code;
}

// 比照 markGroupBuyActivityReadyForPickup() 的 { status, credentials } 格式。
// `orders` 和 `groupBuyActivity` 從參數傳入，因為兩者存在 AppStateProvider 的 React 狀態中。
export function createDemoPickupReadyResult(orders, groupBuyActivity, orderId) {
  demoActivityCapturedOrderIds.set(groupBuyActivity.id, new Set(orders
    .filter((order) => order.groupBuyActivityId === groupBuyActivity.id && order.paymentStatus === "captured" && order.status !== "cancelled")
    .map((order) => order.id)));
  const targetOrders = orderId
    ? orders.filter((order) => order.id === orderId && order.groupBuyActivityId === groupBuyActivity.id && order.paymentStatus === "captured" && order.pickupStatus === "not_ready")
    : orders.filter((order) => order.groupBuyActivityId === groupBuyActivity.id && order.paymentStatus === "captured" && order.pickupStatus === "not_ready");
  const credentials = targetOrders.map((order) => {
    const code = createDemoPickupCode();
    demoPickupCredentials.set(code, { orderId: order.id, orderSnapshot: order, groupBuyActivity, status: "active" });
    return { orderId: order.id, code, status: "active" };
  });
  return { status: "ready_for_pickup", credentials };
}

// 真實查詢端點會將取餐憑證包成 { credential }。
export function lookupDemoPickupCredential(code) {
  const entry = demoPickupCredentials.get(code);
  if (!entry) {
    const error = new Error("找不到這組取餐碼，請確認後再試一次。");
    error.status = 404;
    throw error;
  }
  const { orderSnapshot, groupBuyActivity, status } = entry;
  return { credential: {
    orderId: entry.orderId,
    pickupCode: code,
    customerDisplayName: orderSnapshot.customerDisplayName || orderSnapshot.customerId || "顧客",
    activity: { id: groupBuyActivity.id, title: groupBuyActivity.title },
    totalCups: orderSnapshot.quantity ?? (orderSnapshot.items ?? []).reduce((sum, item) => sum + Number(item.quantity ?? 0), 0),
    finalAmount: orderSnapshot.captureAmount ?? orderSnapshot.finalAmount ?? orderSnapshot.subtotal,
    items: orderSnapshot.items ?? [],
    status
  } };
}

// 比照 redeemPickupCredential() 回傳的 { credential, activityCompleted } 格式。
export function redeemDemoPickupCredential(code) {
  const entry = demoPickupCredentials.get(code);
  if (!entry) {
    const error = new Error("找不到這組取餐碼，請確認後再試一次。");
    error.status = 404;
    throw error;
  }
  if (entry.status === "redeemed") {
    const error = new Error("這組取餐碼已經核銷過了。");
    error.status = 409;
    throw error;
  }
  entry.status = "redeemed";
  return {
    credential: {
      orderId: entry.orderId,
      orderStatus: "completed",
      pickupStatus: "picked_up",
      activity: { id: entry.groupBuyActivity.id }
    },
    activityCompleted: [...(demoActivityCapturedOrderIds.get(entry.groupBuyActivity.id) ?? [])]
      .every((orderId) => [...demoPickupCredentials.values()].some((credential) => (
        credential.groupBuyActivity.id === entry.groupBuyActivity.id
        && credential.orderId === orderId
        && credential.status === "redeemed"
      )))
  };
}
