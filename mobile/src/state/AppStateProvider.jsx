import { useEffect, useMemo, useRef, useState } from "react";
import * as Location from "expo-location";
import * as Updates from "expo-updates";
import { Alert, AppState, StyleSheet, View } from "react-native";
import { orders as initialOrders } from "../mock/orders";
import { paymentAuthorizations as initialPaymentAuthorizations } from "../mock/paymentAuthorizations";
import { DevBusinessTimeBanner } from "../components/DevBusinessTimeBanner";
import { useDevBusinessTime } from "../hooks/useDevBusinessTime";
import { getMinutesUntilDeadline, isDeadlineReached } from "../utils/deadlineTime";
import { getGroupBuyActivityCapacityInfo, wouldExceedGroupBuyActivityCapacity } from "../utils/groupBuyActivityProgress";
import { normalizeOrderItem, toLocalOrderItem } from "../utils/orderItems";
import { buildOrderItemsChange, rollbackAuthorizedCups } from "../utils/orderState";
import { isWithdrawalLocked } from "../utils/calculations";
import { clearPrototypeStateOnce, loadPrototypeState, savePrototypeState } from "../utils/prototypeStorage";
import {
  cancelMerchantGroupBuyActivity as cancelMerchantGroupBuyActivityApi,
  cancelOrder as cancelOrderApi,
  createOrder,
  createOrderRevision,
  getOrder,
  getProfile,
  getPickupCredential as fetchPickupCredential,
  listCustomerOrders as fetchCustomerOrders,
  listGroupBuyActivities,
  listStores,
  listMerchantStoreOrders as fetchMerchantStoreOrders,
  lookupPickupCredential as lookupPickupCredentialApi,
  markGroupBuyActivityReadyForPickup,
  redeemPickupCredential as redeemPickupCredentialApi,
  setAuthToken,
  settleGroupBuyActivityEarly as settleGroupBuyActivityEarlyApi,
  updateOrder,
  verifyAuthSession
} from "../utils/apiClient";
import { clearAuthSession, loadAuthSession } from "../utils/authSession";
import { getRouteForUser } from "../utils/authRouting";
import { signOutFirebaseUser } from "../utils/firebaseAuth";
import { registerForPushNotifications } from "../utils/pushNotifications";
import { loadCurrentUserProfile } from "../utils/userProfileHydration";
import { getBusinessNow } from "../utils/businessTime";
import { isDemoMode } from "../utils/demoMode";
import { demoRawGroupBuyActivity, demoStores } from "../mock/demoContent";
import { createDemoPickupReadyResult, lookupDemoPickupCredential, redeemDemoPickupCredential } from "../mock/demoBackend";
import { AppStateContext } from "./AppStateContext";
import { normalizeBackendGroupBuyActivity, normalizeBackendSettlement, buildLocalOrderFromBackend, buildLocalPaymentFromBackend, mergeBackendOrderList, isSameCartItemVariant, toBackendOrderItems } from "./stateHelpers";

const backendCustomerUserIds = {
  "customer-yinji": "user-customer-yinji",
  "customer-bolun": "user-customer-bolun",
  "customer-lixuan": "user-customer-lixuan",
  "customer-jingwei": "user-customer-jingwei"
};

function getStoredArray(storedState, key, legacyKey, fallback) {
  if (Array.isArray(storedState[key])) return storedState[key];
  if (legacyKey && Array.isArray(storedState[legacyKey])) return storedState[legacyKey];
  return fallback;
}

function normalizeStoredOrder(order) {
  if (!order || typeof order !== "object") return order;
  return {
    ...order,
    groupBuyActivityId: order.groupBuyActivityId ?? order.dealId ?? order.activityId
  };
}

function normalizeStoredCartItem(item) {
  if (!item || typeof item !== "object") return item;
  return {
    ...item,
    groupBuyActivityId: item.groupBuyActivityId ?? item.dealId ?? item.activityId
  };
}

// App 的共用業務狀態（團購活動、訂單、付款授權、購物車）、角色、工作階段及修改它們的操作，都原樣從舊版 AppNavigator.js 移到這裡。
// 只移除了導覽堆疊部分，各操作的邏輯維持原樣。RootNavigator 讀取 currentRole／showingRoleSelect 選擇根畫面，
// 取代舊版 `navigation.selectRole`／`navigation.logout` 直接重設手寫 `stack` 的做法。單純呼叫 `navigationRef.reset()` 在此行不通，
// 因為 react-navigation 的根層 Stack.Navigator 每次只註冊角色選擇、CustomerTabs、MerchantTabs 其中一個分支，
// 因此 reset() 只能指定目前已掛載分支的路由。
export function AppStateProvider({ children }) {
  const businessTime = useDevBusinessTime();
  const [sessionRestoreStatus, setSessionRestoreStatus] = useState("checking");
  const [currentRole, setCurrentRole] = useState(null);
  // 會員圖示的「返回角色選擇」捷徑（goToRoleSelect）要顯示角色選擇畫面並保留 currentRole 和工作階段，與登出不同。
  // 這個值為 true 時，RootNavigator 會顯示角色選擇分支，不受 currentRole 影響。
  const [showingRoleSelect, setShowingRoleSelect] = useState(false);
  const [currentUserProfile, setCurrentUserProfile] = useState(null);
  const [selectedCustomerId, setSelectedCustomerId] = useState("customer-yinji");
  const [selectedAuthUserId, setSelectedAuthUserId] = useState(null);
  const [selectedMerchantStoreId, setSelectedMerchantStoreId] = useState("store-001");
  // 展示模式沒有後端可供同步，因此直接填入初始資料。下方會略過 syncStores 和 syncGroupBuyActivities，見 syncBackendState 副作用。
  const [stores, setStores] = useState(() => (isDemoMode() ? demoStores : []));
  const [storeSyncStatus, setStoreSyncStatus] = useState("idle");
  const [groupBuyActivities, setGroupBuyActivities] = useState(() => (
    isDemoMode() ? [normalizeBackendGroupBuyActivity(demoRawGroupBuyActivity)] : []
  ));
  const [groupBuyActivitySyncStatus, setGroupBuyActivitySyncStatus] = useState("idle");
  const [orders, setOrders] = useState(initialOrders);
  const [paymentAuthorizations, setPaymentAuthorizations] = useState(initialPaymentAuthorizations);
  // 僅供原型使用，正式 API 規格待定。可用時會將購物車內容儲存在本機。
  const [cartItems, setCartItems] = useState([]);
  const [storageLoaded, setStorageLoaded] = useState(false);

  useEffect(() => {
    // Updates.isEnabled 在網頁、開發版和 Expo Go 中為 false，這些環境無需檢查更新。
    if (!Updates.isEnabled) return;
    Updates.checkForUpdateAsync()
      .then((result) => {
        if (!result.isAvailable) return;
        Alert.alert(
          "有新版本可用",
          "偵測到新版本，是否要立即更新？",
          [
            { text: "稍後", style: "cancel" },
            {
              text: "立即更新",
              onPress: () => {
                Updates.fetchUpdateAsync()
                  .then(() => Updates.reloadAsync())
                  .catch((error) => {
                    Alert.alert("更新失敗", error.message || "請稍後再試一次。");
                  });
              }
            }
          ]
        );
      })
      .catch(() => {
        // 無網路或更新檢查本身失敗時，App 仍可繼續使用既有套件，因此不跳出通知打擾使用者。
      });
  }, []);

  useEffect(() => {
    // 展示模式一律從 demoContent.js 重新開始，既不讀取也不寫入這個真實原型的儲存鍵。
    // 日後在同一個瀏覽器或裝置執行非展示模式時，不會讀到殘留的模擬訂單；再次執行展示模式也不會沿用真實模式儲存的資料。
    if (isDemoMode()) {
      setStorageLoaded(true);
      return;
    }
    clearPrototypeStateOnce("2026-07-29-clear-all-group-buys-orders-cart");
    const storedState = loadPrototypeState();
    if (storedState) {
      setGroupBuyActivities(getStoredArray(storedState, "groupBuyActivities", "deals", []));
      setOrders(getStoredArray(storedState, "orders", null, initialOrders).map(normalizeStoredOrder));
      setPaymentAuthorizations(getStoredArray(storedState, "paymentAuthorizations", "paymentReports", initialPaymentAuthorizations));
      setCartItems(getStoredArray(storedState, "cartItems", null, []).map(normalizeStoredCartItem));
    }
    setStorageLoaded(true);
  }, []);

  useEffect(() => {
    if (!storageLoaded || isDemoMode()) return;
    savePrototypeState({
      groupBuyActivities,
      orders,
      paymentAuthorizations,
      cartItems
    });
  }, [cartItems, groupBuyActivities, orders, paymentAuthorizations, storageLoaded]);

  useEffect(() => {
    if (!storageLoaded) return undefined;

    function lockExpiredOrders() {
      const now = getBusinessNow();
      const expiredGroupBuyActivityIds = new Set(
        groupBuyActivities
          .filter((groupBuyActivity) => isDeadlineReached(groupBuyActivity, now))
          .map((groupBuyActivity) => groupBuyActivity.id)
      );

      setGroupBuyActivities((items) => {
        let didChange = false;
        const nextItems = items.map((groupBuyActivity) => {
          const minutesUntilDeadline = getMinutesUntilDeadline(groupBuyActivity, now);
          if (minutesUntilDeadline == null) return groupBuyActivity;

          const expired = minutesUntilDeadline <= 0;
          const nextStatus = expired && ["recruiting", "confirmed"].includes(groupBuyActivity.status)
            ? "ordering"
            : groupBuyActivity.status;
          const nextCanJoin = expired ? false : groupBuyActivity.canJoin;
          const nextRemainingTimeText = expired ? "已截止" : `剩 ${minutesUntilDeadline} 分鐘`;

          if (
            groupBuyActivity.minutesUntilDeadline === minutesUntilDeadline
            && groupBuyActivity.status === nextStatus
            && groupBuyActivity.canJoin === nextCanJoin
            && groupBuyActivity.remainingTimeText === nextRemainingTimeText
          ) {
            return groupBuyActivity;
          }

          didChange = true;
          return {
            ...groupBuyActivity,
            minutesUntilDeadline,
            remainingTimeText: nextRemainingTimeText,
            canJoin: nextCanJoin,
            status: nextStatus
          };
        });

        return didChange ? nextItems : items;
      });

      if (expiredGroupBuyActivityIds.size === 0) return;
      setOrders((items) => items.map((order) => (
        expiredGroupBuyActivityIds.has(order.groupBuyActivityId)
          && !["cancelled", "completed", "locked"].includes(order.status)
          ? {
              ...order,
              status: "locked",
              lockedReason: "activity_deadline_reached",
              ...(isDemoMode() ? { availableActions: [] } : {})
            }
          : order
      )));
    }

    lockExpiredOrders();
    const intervalId = setInterval(lockExpiredOrders, 30000);
    return () => clearInterval(intervalId);
  }, [businessTime.snapshot.version, groupBuyActivities, storageLoaded]);

  // 設定 RootNavigator 要呈現的根畫面，與舊版 `setStack([{ name, params: {} }])` 重設手寫堆疊的作用相同。
  // 第 4 個位置參數 `params` 只提供下方的 selectedCustomerId／selectedMerchantStoreId／selectedAuthUserId，沿用舊行為。
  // 畫面從共用狀態讀取這些值，與新路由的 `route.params` 無關。
  function selectRole(role, params = {}, userProfile = null) {
    setCurrentRole(role);
    setShowingRoleSelect(false);
    setCurrentUserProfile(userProfile);
    setSelectedAuthUserId(params.authUserId || null);
    if (role === "merchant" && params.storeId) {
      setSelectedMerchantStoreId(params.storeId);
    }
    if (role === "customer" && params.userId) {
      setSelectedCustomerId(params.userId);
    }
    if (role === "customer") {
      // 顧客登入時就請求系統定位權限。若先前已允許或拒絕，便不再顯示系統對話框，通常只有安裝後首次請求才會出現。
      // LiveMapScreen 掛載時仍會自行檢查權限和取得位置，此處只是把提示提前。
      Location.requestForegroundPermissionsAsync().catch(() => {});
      // 目前只有顧客事件（團購達標、可取餐）會發送推播，因此只有顧客登入時會註冊裝置權杖。
      // 這個操作不會拋出錯誤，原因見 registerForPushNotifications。
      registerForPushNotifications();
    }
  }

  function logout() {
    setAuthToken(null);
    clearAuthSession().catch(() => {});
    signOutFirebaseUser().catch(() => {});
    setCurrentRole(null);
    setShowingRoleSelect(false);
    setCurrentUserProfile(null);
    setSelectedAuthUserId(null);
    setSelectedCustomerId("customer-yinji");
    setSelectedMerchantStoreId("store-001");
    // 購物車、訂單和付款紀錄會依少數寫死的 customerId 分區在本機快取（見 ../utils/authRouting.js 的 backendCustomerToPrototypeCustomer）。
    // 否則第一個帳號登出後，第二個真實帳號在同一裝置登入時可能落在同一分區，看到前一個帳號的購物車及訂單紀錄。
    setOrders(initialOrders);
    setCartItems([]);
    setPaymentAuthorizations(initialPaymentAuthorizations);
  }

  // 各畫面標題列的會員圖示捷徑會返回角色選擇畫面，同時保留 currentRole、工作階段和購物車狀態，與 logout() 不同。
  // 這沿用先前為此用途呼叫的 `navigation.replace("roleSelect")` 行為。
  function goToRoleSelect() {
    setShowingRoleSelect(true);
  }

  useEffect(() => {
    let active = true;
    (async () => {
      const session = await loadAuthSession();
      if (!session) {
        if (active) setSessionRestoreStatus("done");
        return;
      }
      setAuthToken(session.token);
      try {
        // 向後端重新驗證，並根據最新的使用者資料重新判定路由。
        // 儲存工作階段後，伺服器上的角色或門市指派可能已變更，權杖本身也可能過期，因此不能信任快取。
        const { user } = await verifyAuthSession();
        if (!active) return;
        const userProfile = await loadCurrentUserProfile(user, getProfile);
        if (!active) return;
        const route = getRouteForUser(userProfile);
        selectRole(route.role, route.params, userProfile);
      } catch (error) {
        setAuthToken(null);
        if (error?.status === 401) {
          await clearAuthSession();
        }
        // 其他錯誤（例如沒有網路）會保留已儲存的工作階段，以便下次啟動時重試，這次則先顯示一般登入畫面。
      } finally {
        if (active) setSessionRestoreStatus("done");
      }
    })();
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- selectRole／logout 的行為穩定（每次渲染各定義一次，只透過當次重新建立的閉包讀取狀態。舊版導覽的 useMemo([]) 也只執行此副作用一次）。
  }, []);

  const actions = useMemo(() => ({
    async syncStores() {
      setStoreSyncStatus("loading");
      try {
        const backendStores = await listStores();
        setStores(backendStores);
        setStoreSyncStatus("ready");
        return backendStores;
      } catch (error) {
        setStoreSyncStatus("error");
        throw error;
      }
    },
    async syncGroupBuyActivities() {
      setGroupBuyActivitySyncStatus("loading");
      try {
        const backendActivities = await listGroupBuyActivities();
        setGroupBuyActivities((current) => backendActivities.map((activity) => (
          normalizeBackendGroupBuyActivity(
            activity,
            current.find((candidate) => candidate.id === activity.id)
          )
        )));
        setGroupBuyActivitySyncStatus("ready");
        return backendActivities;
      } catch (error) {
        setGroupBuyActivitySyncStatus("error");
        throw error;
      }
    },
    addToCart(cartItem) {
      setCartItems((items) => {
        const candidate = { ...cartItem, customerId: selectedCustomerId };
        // 客製化選項完全相同時才將數量合併到既有品項。同款飲料若分別選「半糖」與「微糖」，須各自保留一列。
        const existingIndex = items.findIndex((item) => isSameCartItemVariant(item, candidate));
        if (existingIndex !== -1) {
          const existing = items[existingIndex];
          const quantity = existing.quantity + candidate.quantity;
          const next = [...items];
          next[existingIndex] = { ...existing, quantity, subtotal: existing.unitPrice * quantity };
          return next;
        }
        return [
          ...items,
          { ...candidate, id: `cart-item-${Date.now()}-${items.length + 1}` }
        ];
      });
    },
    updateCartItemQuantity(cartItemId, quantity) {
      setCartItems((items) => {
        if (quantity <= 0) return items.filter((item) => item.id !== cartItemId);
        return items.map((item) => (
          item.id === cartItemId ? { ...item, quantity, subtotal: item.unitPrice * quantity } : item
        ));
      });
    },
    removeCartItem(cartItemId) {
      setCartItems((items) => items.filter((item) => item.id !== cartItemId));
    },
    async submitCart(groupBuyActivityId, fallbackPurchasePreference = "decline_original_price") {
      const submittedItems = cartItems.filter((item) => item.groupBuyActivityId === groupBuyActivityId && item.customerId === selectedCustomerId);
      if (submittedItems.length === 0) return null;

      const existingOrder = orders.find((order) => (
        order.customerId === selectedCustomerId
        && order.groupBuyActivityId === groupBuyActivityId
        && !["cancelled", "completed"].includes(order.status)
      ));
      const quantity = submittedItems.reduce((sum, item) => sum + item.quantity, 0);
      const subtotal = submittedItems.reduce((sum, item) => sum + item.subtotal, 0);
      const firstItem = submittedItems[0];
      const orderItems = submittedItems.map((item) => normalizeOrderItem(item));
      // order_revisions 與待付款訂單的 PATCH 都會整批替換訂單品項，契約與建立新訂單相同。
      // 購物車只保留本次編輯新選的品項（見 DrinkSelectionScreen 的 editOrderId 流程）。
      // 因此須合併原訂單品項，避免「修改訂單」時遺失原有品項。
      const existingOrderItems = existingOrder ? (existingOrder.items ?? []).map((item) => normalizeOrderItem(item)) : [];
      const finalOrderItems = existingOrder ? [...existingOrderItems, ...orderItems] : orderItems;
      const finalSubtotal = existingOrder ? finalOrderItems.reduce((sum, item) => sum + item.subtotal, 0) : subtotal;
      const finalQuantity = existingOrder ? finalOrderItems.reduce((sum, item) => sum + item.quantity, 0) : quantity;
      const finalFirstItem = finalOrderItems[0] ?? firstItem;
      const backendItems = toBackendOrderItems(finalOrderItems);

      const groupBuyActivity = groupBuyActivities.find((item) => item.id === groupBuyActivityId);
      // 已授權的既有訂單已計入團購活動的授權杯數，因此只有購物車新增的杯數（quantity）會增加用量。
      // 待處理訂單和全新訂單尚未計入，授權後會加入合併後的總杯數（finalQuantity）。
      // 這與後端對兩種情況都依完整的合併品項清單重算容量一致。
      const capacityCheckQuantity = existingOrder && existingOrder.paymentStatus !== "pending"
        ? quantity
        : finalQuantity;
      if (groupBuyActivity && wouldExceedGroupBuyActivityCapacity(groupBuyActivity, capacityCheckQuantity)) {
        return {
          error: "capacity_exceeded",
          message: `此團購最多 ${getGroupBuyActivityCapacityInfo(groupBuyActivity).maximumCups} 杯，已無法再加入 ${capacityCheckQuantity} 杯。`
        };
      }

      if (existingOrder) {
        if (existingOrder.paymentStatus !== "pending") {
          let revision;
          if (isDemoMode()) {
            revision = { id: `demo-revision-${Date.now()}`, originalAmount: finalSubtotal, totalCups: finalQuantity };
          } else {
            try {
              revision = await createOrderRevision(existingOrder.id, {
                fallbackPurchasePreference,
                items: backendItems
              });
            } catch (error) {
              return {
                error: "backend_order_revision_failed",
                message: error.message,
                orderId: existingOrder.id
              };
            }
          }

          setOrders((items) => items.map((order) => (
            order.id === existingOrder.id
              ? {
                  ...order,
                  pendingRevisionId: revision.id,
                  pendingRevisionAmount: revision.originalAmount ?? finalSubtotal,
                  pendingRevisionItems: finalOrderItems,
                  pendingRevisionTotalCups: revision.totalCups ?? finalQuantity,
                  reauthorizationReason: "order_amount_changed"
                }
              : order
          )));
          setPaymentAuthorizations((items) => items.map((report) => (
            report.orderId === existingOrder.id
              ? {
                  ...report,
                  pendingRevisionId: revision.id,
                  revisionAmount: revision.originalAmount ?? finalSubtotal,
                  revisionItems: finalOrderItems,
                  status: "pending",
                  paymentStatus: "pending",
                  authorizationStatus: "pending",
                  originalAmount: revision.originalAmount ?? finalSubtotal,
                  authorizedAmount: 0,
                  finalAmount: null,
                  captureAmount: null,
                  releasedAmount: null,
                  discountStatus: "not_yet_qualified",
                  note: "Order revision requires replacement LINE Pay authorization."
                }
              : report
          )));
          return {
            orderId: existingOrder.id,
            orderRevisionId: revision.id,
            revisionAmount: revision.originalAmount ?? finalSubtotal,
            revisionItems: finalOrderItems
          };
        }

        let backendOrder;
        if (isDemoMode()) {
          backendOrder = {
            status: "submitted",
            paymentStatus: "pending",
            authorizationStatus: "pending",
            merchantAcceptanceStatus: "pending",
            pickupStatus: "not_ready"
          };
        } else {
          try {
            backendOrder = await updateOrder(existingOrder.id, {
              fallbackPurchasePreference,
              items: backendItems
            });
          } catch (error) {
            return {
              error: "backend_order_update_failed",
              message: error.message
            };
          }
        }

        setOrders((items) => items.map((order) => (
          order.id === existingOrder.id
            ? {
                ...order,
                status: backendOrder.status,
                itemName: finalOrderItems.length > 1 ? `${finalFirstItem.itemName} 等 ${finalOrderItems.length} 項` : finalFirstItem.itemName,
                items: finalOrderItems,
                quantity: finalQuantity,
                sweetness: finalFirstItem.sweetness,
                ice: finalFirstItem.ice,
                toppings: finalFirstItem.toppings,
                subtotal: finalSubtotal,
                originalAmount: finalSubtotal,
                authorizedAmount: 0,
                finalAmount: null,
                captureAmount: null,
                releasedAmount: null,
                fallbackPurchasePreference,
                paymentStatus: backendOrder.paymentStatus,
                authorizationStatus: backendOrder.authorizationStatus,
                merchantAcceptanceStatus: backendOrder.merchantAcceptanceStatus,
                pickupStatus: backendOrder.pickupStatus,
                pendingRevisionId: null,
                pendingRevisionAmount: null,
                pendingRevisionItems: null,
                pendingRevisionTotalCups: null,
                reauthorizationReason: null
              }
            : order
        )));
        setPaymentAuthorizations((items) => items.map((report) => (
          report.orderId === existingOrder.id
            ? {
                ...report,
                originalAmount: finalSubtotal,
                authorizedAmount: 0,
                finalAmount: null,
                captureAmount: null,
                releasedAmount: null,
                status: "pending",
                paymentStatus: backendOrder.paymentStatus,
                authorizationStatus: backendOrder.authorizationStatus,
                discountStatus: "not_yet_qualified",
                pendingRevisionId: null,
                revisionAmount: null,
                revisionItems: null,
                note: "Pending order updated from cart. Reauthorization required."
              }
            : report
        )));
        // 剛送出的品項已成為該訂單的品項，因為上方 PATCH 完整替換了訂單品項清單。
        // 若把它們留在購物車，顧客在授權前回到購物車再次送出時，會重複合併相同杯數。
        // 依照 await 前記下的確切品項 ID 篩除，避免用 activity+customer 誤刪請求處理期間新加入購物車的品項。
        const submittedItemIds = submittedItems.map((item) => item.id);
        setCartItems((items) => items.filter((item) => !submittedItemIds.includes(item.id)));
        return existingOrder.id;
      }

      // 展示模式不會連線到真實後端，因此在這裡產生虛構 ID，代替原本由 createOrder() 指派的值。
      let orderId;
      if (isDemoMode()) {
        orderId = `demo-order-${Date.now()}`;
      } else {
        let backendOrder;
        try {
          backendOrder = await createOrder({
            activityId: groupBuyActivityId,
            customerUserId: backendCustomerUserIds[selectedCustomerId] ?? selectedCustomerId,
            fallbackPurchasePreference,
            items: backendItems
          });
        } catch (error) {
          return {
            error: "backend_order_create_failed",
            message: error.message
          };
        }
        orderId = backendOrder.id;
      }

      const newOrder = {
        id: orderId,
        customerId: selectedCustomerId,
        groupBuyActivityId,
        customerSurname: "測",
        // availableActions 原本由後端回傳，「退出團購」按鈕靠它判斷能不能按。
        ...(isDemoMode() ? { availableActions: ["edit", "cancel", "pay"] } : {}),
        itemName: submittedItems.length > 1 ? `${firstItem.itemName} 等 ${submittedItems.length} 項` : firstItem.itemName,
        items: orderItems,
        quantity,
        sweetness: firstItem.sweetness,
        ice: firstItem.ice,
        toppings: firstItem.toppings,
        subtotal,
        originalAmount: subtotal,
        authorizedAmount: 0,
        finalAmount: null,
        captureAmount: null,
        releasedAmount: null,
        fallbackPurchasePreference,
        status: "submitted",
        paymentStatus: "pending",
        authorizationStatus: "pending",
        merchantAcceptanceStatus: "pending",
        pickupStatus: "not_ready"
      };

      setOrders((items) => [...items, newOrder]);
      setPaymentAuthorizations((items) => [
        ...items,
        {
          orderId,
          originalAmount: subtotal,
          authorizedAmount: 0,
          finalAmount: null,
          captureAmount: null,
          releasedAmount: null,
          recipientName: firstItem.storeName,
          qrCodeLabel: "Line Pay QR code",
          status: "pending",
          paymentStatus: "pending",
          authorizationStatus: "pending",
          discountStatus: "not_yet_qualified",
          note: "Line Pay authorization prototype."
        }
      ]);
      // 剛送出的品項已成為新訂單的品項。若把它們留在購物車，顧客在授權前回到購物車再次送出時，
      // 會重複合併相同杯數（見上方更新待處理訂單分支中的相同清除步驟）。
      // 依照 await 前記下的確切品項 ID 篩除，避免用 activity+customer 誤刪請求處理期間新加入購物車的品項。
      const submittedItemIds = submittedItems.map((item) => item.id);
      setCartItems((items) => items.filter((item) => !submittedItemIds.includes(item.id)));
      return orderId;
    },
    async updateOrderItems(orderId, nextItems) {
      const orderToUpdate = orders.find((order) => order.id === orderId);
      if (!orderToUpdate) return;

      const nextOrderItems = nextItems.map((item) => normalizeOrderItem(item));
      if (orderToUpdate.paymentStatus !== "pending") {
        if (nextOrderItems.length === 0) return;

        const revisionAmount = nextOrderItems.reduce((sum, item) => sum + item.subtotal, 0);
        const revisionCups = nextOrderItems.reduce((sum, item) => sum + item.quantity, 0);
        let revision;
        if (isDemoMode()) {
          revision = { id: `demo-revision-${Date.now()}`, originalAmount: revisionAmount, totalCups: revisionCups };
        } else {
          try {
            revision = await createOrderRevision(orderId, {
              fallbackPurchasePreference: orderToUpdate.fallbackPurchasePreference ?? "decline_original_price",
              items: toBackendOrderItems(nextOrderItems)
            });
          } catch (error) {
            setOrders((items) => items.map((order) => (
              order.id === orderId
                ? {
                    ...order,
                    revisionError: error.message
                  }
                : order
            )));
            return;
          }
        }

        setOrders((items) => items.map((order) => (
          order.id === orderId
            ? {
                ...order,
                pendingRevisionId: revision.id,
                pendingRevisionAmount: revision.originalAmount ?? revisionAmount,
                pendingRevisionItems: nextOrderItems,
                pendingRevisionTotalCups: revision.totalCups ?? revisionCups,
                reauthorizationReason: "order_amount_changed",
                revisionError: null
              }
            : order
        )));
        setPaymentAuthorizations((items) => items.map((report) => (
          report.orderId === orderId
            ? {
                ...report,
                pendingRevisionId: revision.id,
                revisionAmount: revision.originalAmount ?? revisionAmount,
                revisionItems: nextOrderItems,
                originalAmount: revision.originalAmount ?? revisionAmount,
                authorizedAmount: 0,
                finalAmount: null,
                captureAmount: null,
                releasedAmount: null,
                status: "pending",
                paymentStatus: "pending",
                authorizationStatus: "pending",
                discountStatus: "not_yet_qualified",
                note: "Order revision requires replacement LINE Pay authorization."
              }
            : report
        )));
        return revision;
      }

      const change = buildOrderItemsChange({ order: orderToUpdate, nextItems });

      setOrders((items) => items.map((order) => (
        order.id === orderId
          ? {
              ...order,
              ...change.orderPatch
            }
          : order
      )));
      setPaymentAuthorizations((items) => items.map((report) => (
        report.orderId === orderId
          ? {
              ...report,
              ...change.paymentPatch
            }
          : report
      )));
      if (change.wasCounted) {
        setGroupBuyActivities((items) => items.map((groupBuyActivity) => (
          groupBuyActivity.id === orderToUpdate.groupBuyActivityId
            ? rollbackAuthorizedCups(groupBuyActivity, orderToUpdate)
            : groupBuyActivity
        )));
      }
    },
    addItemToOrder(orderId, orderItem) {
      const orderToUpdate = orders.find((order) => order.id === orderId);
      if (!orderToUpdate) return;
      const change = buildOrderItemsChange({
        order: orderToUpdate,
        nextItems: [...(orderToUpdate.items ?? []), normalizeOrderItem(orderItem)]
      });

      setOrders((items) => items.map((order) => (
        order.id === orderId
          ? {
              ...order,
              ...change.orderPatch
            }
          : order
      )));
      setPaymentAuthorizations((items) => items.map((report) => (
        report.orderId === orderId
          ? {
              ...report,
              ...change.paymentPatch
            }
          : report
      )));
      if (change.wasCounted) {
        setGroupBuyActivities((items) => items.map((groupBuyActivity) => (
          groupBuyActivity.id === orderToUpdate.groupBuyActivityId
            ? rollbackAuthorizedCups(groupBuyActivity, orderToUpdate)
            : groupBuyActivity
        )));
      }
    },
    // `knownOrder` 供在同一個事件迴圈週期剛建立訂單的呼叫端使用。
    // 這裡的 `orders` 是上次渲染的快照，還沒包含這筆訂單。
    authorizeLinePayPayment(orderId, providerReference = "linepay-auth") {
      // 只有展示模式的「確認付款」會呼叫此操作。
      const currentOrder = orders.find((order) => order.id === orderId);
      if (!currentOrder) return;
      const hasRevision = Boolean(currentOrder.pendingRevisionId);
      // 已完成付款且沒有待付款的修改時不重複處理，避免活動杯數重複增加。
      if (currentOrder.paymentStatus !== "pending" && !hasRevision) return;
      const revisionPatch = hasRevision
        ? {
            items: currentOrder.pendingRevisionItems,
            quantity: currentOrder.pendingRevisionTotalCups,
            subtotal: currentOrder.pendingRevisionAmount,
            originalAmount: currentOrder.pendingRevisionAmount,
            pendingRevisionId: null,
            pendingRevisionAmount: null,
            pendingRevisionItems: null,
            pendingRevisionTotalCups: null
          }
        : {};
      const orderToAuthorize = { ...currentOrder, ...revisionPatch };
      const isFirstAuthorization = currentOrder.paymentStatus === "pending";
      const addedCups = orderToAuthorize.quantity - (isFirstAuthorization ? 0 : currentOrder.quantity);
      const groupBuyActivityToAuthorize = orderToAuthorize ? groupBuyActivities.find((groupBuyActivity) => groupBuyActivity.id === orderToAuthorize.groupBuyActivityId) : null;
      const willQualify = Boolean(
        orderToAuthorize &&
        groupBuyActivityToAuthorize &&
        groupBuyActivityToAuthorize.currentCups + addedCups >= groupBuyActivityToAuthorize.targetCups
      );
      setPaymentAuthorizations((items) => items.map((report) => (
        report.orderId === orderId
          ? {
              ...report,
              status: "authorized",
              paymentStatus: "authorized",
              authorizationStatus: "authorized",
              authorizedAmount: report.originalAmount,
              discountStatus: willQualify ? "qualified" : "not_yet_qualified",
              provider: "line_pay",
              providerReference
            }
          : report
      )));
      setOrders((items) => items.map((order) => (
        order.id === orderId
          ? {
              ...order,
              ...revisionPatch,
              paymentStatus: "authorized",
              authorizationStatus: "authorized",
              authorizedAmount: orderToAuthorize.originalAmount ?? orderToAuthorize.subtotal,
              merchantAcceptanceStatus: "accepted",
              reauthorizationReason: null
            }
          : order
      )));
      if (isFirstAuthorization || hasRevision) {
        setGroupBuyActivities((items) => items.map((groupBuyActivity) => {
          if (groupBuyActivity.id !== orderToAuthorize.groupBuyActivityId) return groupBuyActivity;
          const maximumCups = getGroupBuyActivityCapacityInfo(groupBuyActivity).maximumCups;
          const nextCups = Math.max(0, Math.min(maximumCups, groupBuyActivity.currentCups + addedCups));
          return {
            ...groupBuyActivity,
            currentCups: nextCups,
            participantCount: groupBuyActivity.participantCount + (isFirstAuthorization ? 1 : 0),
            status: nextCups >= groupBuyActivity.targetCups ? "confirmed" : groupBuyActivity.status,
            canJoin: nextCups < maximumCups
          };
        }));
        setCartItems((items) => items.filter((item) => (
          item.groupBuyActivityId !== orderToAuthorize.groupBuyActivityId || item.customerId !== selectedCustomerId
        )));
      }
    },
    captureQualifiedPayment(orderId, captureAmount, providerReference = "linepay-capture") {
      setPaymentAuthorizations((items) => items.map((report) => (
        report.orderId === orderId
          ? {
              ...report,
              status: "captured",
              paymentStatus: "captured",
              authorizationStatus: "captured",
              finalAmount: captureAmount,
              captureAmount,
              releasedAmount: Math.max(0, report.authorizedAmount - captureAmount),
              provider: "line_pay",
              providerReference
            }
          : report
      )));
      setOrders((items) => items.map((order) => (
        order.id === orderId
          ? {
              ...order,
              paymentStatus: "captured",
              authorizationStatus: "captured",
              finalAmount: captureAmount,
              captureAmount,
              releasedAmount: Math.max(0, order.authorizedAmount - captureAmount),
              merchantAcceptanceStatus: "accepted",
              pickupStatus: order.pickupStatus === "preparing" ? "not_ready" : order.pickupStatus
            }
          : order
      )));
    },
    async syncOrderFromBackend(orderId) {
      // 只要設定 route.params.orderId，CustomerOrdersScreen 就會一律呼叫此操作，顯示取餐碼時還會持續輪詢。
      // 展示訂單沒有真實後端資料可取，否則每次網路請求都會回傳 401。
      if (isDemoMode()) return null;
      const backendOrder = await getOrder(orderId);
      let pickupCredential = null;
      if (["ready", "picked_up"].includes(backendOrder.pickupStatus)) {
        try {
          pickupCredential = await fetchPickupCredential(orderId);
        } catch {
          pickupCredential = undefined;
        }
      }

      const authorization = backendOrder.latestLinePayAuthorization;
      const capture = backendOrder.latestPaymentCapture;
      const authorizedAmount = authorization?.authorizedAmount ?? backendOrder.originalAmount;
      const backendActivities = await listGroupBuyActivities();
      const backendActivity = backendActivities.find((activity) => activity.id === backendOrder.activityId);
      const pendingRevision = backendOrder.pendingRevision ?? null;
      const pendingRevisionItems = pendingRevision?.items?.map(toLocalOrderItem) ?? null;

      setOrders((items) => {
        const existingOrder = items.find((order) => order.id === orderId);
        const syncedOrderBase = buildLocalOrderFromBackend({
          backendOrder,
          existingOrder,
          selectedCustomerId,
          authorizedAmount,
          pendingRevision,
          pendingRevisionItems
        });
        const syncedOrder = pickupCredential === undefined
          ? syncedOrderBase
          : { ...syncedOrderBase, pickupCredential };
        return existingOrder
          ? items.map((order) => (order.id === orderId ? syncedOrder : order))
          : [...items, syncedOrder];
      });
      setPaymentAuthorizations((items) => {
        const existingPayment = items.find((report) => report.orderId === orderId);
        const syncedPayment = buildLocalPaymentFromBackend({
          backendOrder,
          existingPayment,
          backendActivity,
          authorization,
          capture,
          authorizedAmount,
          pendingRevision,
          pendingRevisionItems
        });
        return existingPayment
          ? items.map((report) => (report.orderId === orderId ? syncedPayment : report))
          : [...items, syncedPayment];
      });
      if (backendActivity) {
        setGroupBuyActivities((items) => items.map((groupBuyActivity) => (
          groupBuyActivity.id === backendActivity.id
            ? normalizeBackendGroupBuyActivity(backendActivity, groupBuyActivity)
            : groupBuyActivity
        )));
      }
      if (["authorized", "captured"].includes(backendOrder.paymentStatus)) {
        setCartItems((items) => items.filter((item) => (
          item.groupBuyActivityId !== backendOrder.activityId || item.customerId !== selectedCustomerId
        )));
      }

      return { order: backendOrder, activity: backendActivity };
    },
    async syncCustomerOrderList(scope = "active") {
      // CustomerOrdersScreen 切換頁籤時的同步。展示訂單只存在本機狀態（見上方 submitCart），真實後端沒有資料可合併。
      // 否則收到空資料或 401 回應後，會覆蓋展示訂單清單。
      if (isDemoMode()) return { orders: [] };
      const result = await fetchCustomerOrders({ scope, limit: 100 });
      const replacedOrderIds = new Set(orders
        .filter((order) => order.customerId === selectedCustomerId
          && (!order.lifecycleBucket || order.lifecycleBucket === scope))
        .map((order) => order.id));
      mergeBackendOrderList(
        result.orders,
        selectedCustomerId,
        setOrders,
        setPaymentAuthorizations,
        setGroupBuyActivities,
        replacedOrderIds
      );
      return result;
    },
    async syncMerchantOrderList(scope = "active") {
      // MerchantDashboardScreen 掛載或切換頁籤時會透過 useOrderListSync 直接呼叫此操作，跳過上方 syncBackendState 副作用的展示模式檢查。
      // 因此這裡也要檢查，避免送出會回傳 401 的真實請求。
      if (isDemoMode()) return { orders: [] };
      const result = await fetchMerchantStoreOrders(selectedMerchantStoreId, { scope, limit: 100 });
      const storeActivityIds = new Set(groupBuyActivities
        .filter((activity) => activity.storeId === selectedMerchantStoreId)
        .map((activity) => activity.id));
      const replacedOrderIds = new Set(orders
        .filter((order) => storeActivityIds.has(order.groupBuyActivityId)
          && (!order.lifecycleBucket || order.lifecycleBucket === scope))
        .map((order) => order.id));
      mergeBackendOrderList(
        result.orders,
        null,
        setOrders,
        setPaymentAuthorizations,
        setGroupBuyActivities,
        replacedOrderIds
      );
      return result;
    },
    async cancelOrder(orderId) {
      if (isDemoMode()) {
        const target = orders.find((item) => item.id === orderId);
        const wasCounted = target?.paymentStatus === "authorized";
        const activity = groupBuyActivities.find((item) => item.id === target?.groupBuyActivityId);
        if (wasCounted && isWithdrawalLocked(activity)) {
          throw new Error(`截止前 ${activity?.withdrawalLockMinutes ?? 30} 分鐘訂單已鎖定，不能退出團購。`);
        }
        const order = { id: orderId, status: "cancelled" };
        setOrders((current) => current.map((item) => item.id === orderId
          ? {
              ...item,
              status: "cancelled",
              pickupStatus: "cancelled",
              lifecycleBucket: "history",
              availableActions: [],
              ...(wasCounted ? { paymentStatus: "authorization_voided", authorizationStatus: "authorization_voided" } : {})
            }
          : item));
        if (wasCounted) {
          setPaymentAuthorizations((items) => items.map((report) => (
            report.orderId === orderId
              ? { ...report, status: "authorization_voided", paymentStatus: "authorization_voided", authorizationStatus: "authorization_voided", authorizedAmount: 0 }
              : report
          )));
          setGroupBuyActivities((items) => items.map((groupBuyActivity) => {
            if (groupBuyActivity.id !== target.groupBuyActivityId) return groupBuyActivity;
            const rolledBack = rollbackAuthorizedCups(groupBuyActivity, target);
            return {
              ...rolledBack,
              status: rolledBack.currentCups >= rolledBack.targetCups ? "confirmed" : "recruiting",
              canJoin: true
            };
          }));
        }
        return order;
      }

      const order = await cancelOrderApi(orderId, {
        reason: "customer_withdrawal",
        idempotencyKey: `customer-cancel-${orderId}`
      });
      mergeBackendOrderList(
        [order],
        selectedCustomerId,
        setOrders,
        setPaymentAuthorizations,
        setGroupBuyActivities,
        new Set([orderId])
      );
      return order;
    },
    async markOrdersReadyForPickupForGroupBuyActivity(groupBuyActivityId, orderId) {
      const result = isDemoMode()
        ? createDemoPickupReadyResult(orders, groupBuyActivities.find((activity) => activity.id === groupBuyActivityId), orderId)
        : await markGroupBuyActivityReadyForPickup(groupBuyActivityId, orderId);
      const credentialByOrderId = new Map(
        (result.credentials || []).map((credential) => [credential.orderId, credential])
      );

      setOrders((items) => items.map((order) => {
        const pickupCredential = credentialByOrderId.get(order.id);
        return pickupCredential
          ? {
              ...order,
              pickupStatus: "ready",
              pickupCredential
            }
          : order;
      }));
      setGroupBuyActivities((items) => items.map((groupBuyActivity) => (
        groupBuyActivity.id === groupBuyActivityId
          ? { ...groupBuyActivity, status: result.status }
          : groupBuyActivity
      )));
      return result;
    },
    lookupPickupCredential(pickupCode) {
      if (isDemoMode()) return lookupDemoPickupCredential(pickupCode);
      return lookupPickupCredentialApi(pickupCode);
    },
    async redeemPickupCredential(pickupCode) {
      const result = isDemoMode() ? redeemDemoPickupCredential(pickupCode) : await redeemPickupCredentialApi(pickupCode);
      const credential = result.credential;

      setOrders((items) => items.map((order) => (
        order.id === credential.orderId
          ? {
              ...order,
              status: credential.orderStatus,
              pickupStatus: credential.pickupStatus,
              pickupCredential: credential
            }
          : order
      )));
      if (result.activityCompleted) {
        setGroupBuyActivities((items) => items.map((groupBuyActivity) => (
          groupBuyActivity.id === credential.activity.id
            ? { ...groupBuyActivity, status: "completed" }
            : groupBuyActivity
        )));
      }
      return result;
    },
    addMerchantGroupBuyActivityFromApi(activity) {
      const newGroupBuyActivity = normalizeBackendGroupBuyActivity(activity);
      setGroupBuyActivities((items) => [
        newGroupBuyActivity,
        ...items.filter((item) => item.id !== newGroupBuyActivity.id)
      ]);
      return newGroupBuyActivity.id;
    },
    cancelMerchantGroupBuyActivityFromApi(activity, cancelledOrderIds) {
      const cancelledOrderIdSet = new Set(cancelledOrderIds || []);
      setGroupBuyActivities((items) => items.map((groupBuyActivity) => (
        groupBuyActivity.id === activity.id
          ? {
              ...groupBuyActivity,
              status: activity.status,
              canJoin: activity.status === "recruiting",
              cancellationReason: activity.cancellationReason
            }
            : groupBuyActivity
      )));
      setOrders((items) => items.map((order) => (
        cancelledOrderIdSet.has(order.id)
          ? {
              ...order,
              status: "cancelled",
              pickupStatus: "cancelled",
              merchantAcceptanceStatus: "cancelled",
              cancellationReason: activity.cancellationReason
            }
          : order
      )));
    },
    async cancelMerchantGroupBuyActivity(groupBuyActivityId, reason) {
      let result;
      if (isDemoMode()) {
        const activity = groupBuyActivities.find((item) => item.id === groupBuyActivityId);
        // 比照真實端點的規則（listEligibleOrders），取消活動時只會一併取消尚未請款的訂單。
        // 已付款訂單維持原狀，並另外走退款流程，展示模式未涵蓋該流程。
        const cancelledOrderIds = orders
          .filter((order) => order.groupBuyActivityId === groupBuyActivityId && !["captured", "refunded"].includes(order.paymentStatus))
          .map((order) => order.id);
        result = {
          activity: { ...activity, status: "cancelled", cancellationReason: reason },
          cancelledOrderIds
        };
      } else {
        result = await cancelMerchantGroupBuyActivityApi(groupBuyActivityId, { reason });
      }
      actionsRef.current.cancelMerchantGroupBuyActivityFromApi(result.activity, result.cancelledOrderIds);
      return result;
    },
    settleMerchantGroupBuyActivityFromApi(activity, settlement) {
      setGroupBuyActivities((items) => items.map((groupBuyActivity) => (
        groupBuyActivity.id === activity.id
          ? {
              ...groupBuyActivity,
              status: activity.status,
              canJoin: activity.status === "recruiting",
              settlement: normalizeBackendSettlement(settlement)
            }
          : groupBuyActivity
      )));
    },
    async settleMerchantGroupBuyActivityEarly(groupBuyActivityId) {
      let result;
      if (isDemoMode()) {
        const activity = groupBuyActivities.find((item) => item.id === groupBuyActivityId);
        const qualifiedTier = activity.tiers.find((tier) => tier.id === activity.currentTierId) ?? null;
        result = {
          activity: { ...activity, status: "ordering" },
          settlement: {
            id: `demo-settlement-${groupBuyActivityId}`,
            activityId: groupBuyActivityId,
            outcome: "qualified",
            authorizedCups: activity.currentCups,
            appliedTierId: qualifiedTier?.id ?? null,
            totalDiscountAmount: 0,
            discountPercent: qualifiedTier?.discountPercent ?? null,
            settledAt: new Date().toISOString(),
            reason: "merchant_early_settlement"
          }
        };
      } else {
        result = await settleGroupBuyActivityEarlyApi(groupBuyActivityId);
      }
      // 某些 HTTP 2xx 回應仍會帶有 .error，例如 settlement_retry_pending（202）和 activity_already_settled（由 sendSettlementResult 回傳 200）。
      // fetch 會正常完成而不拋錯，因此要比照下方處理拋出的 API 錯誤來顯示。
      if (result?.error) {
        const error = new Error(result.error);
        error.payload = result;
        throw error;
      }
      actionsRef.current.settleMerchantGroupBuyActivityFromApi(result.activity, result.settlement);
      if (isDemoMode()) {
        // 成團後收回修改與退出權限。
        setOrders((items) => items.map((order) => (
          order.groupBuyActivityId === groupBuyActivityId ? { ...order, availableActions: [] } : order
        )));
      } else {
        // 結算時才扣款，不重抓的話製作清單仍是扣款前的訂單（顯示 0 筆）。重抓失敗不影響成團結果。
        actionsRef.current.syncMerchantOrderList("active").catch(() => {});
      }
      return result;
    },
    refreshBusinessTime: businessTime.refresh,
    // ProfileScreen 自行擷取及儲存 displayAlias+avatarKey（見 useProfileSettings）。currentUserProfile 只會在登入時設定一次，
    // 若不在這裡更新，即使顧客已編輯個人資料，首頁會員卡片仍會顯示登入時的 displayName／首字。
    updateCurrentUserProfileDisplay({ displayAlias, avatarKey }) {
      setCurrentUserProfile((profile) => (profile ? { ...profile, displayAlias, avatarKey } : profile));
    }
  }), [cartItems, groupBuyActivities, orders, selectedCustomerId, selectedMerchantStoreId, businessTime.refresh]);
  const actionsRef = useRef(actions);
  actionsRef.current = actions;

  useEffect(() => {
    if (!storageLoaded || !currentRole || isDemoMode()) return undefined;

    function syncBackendState() {
      actionsRef.current.syncStores().catch(() => {});
      actionsRef.current.syncGroupBuyActivities().catch(() => {});
      if (currentRole === "customer") actionsRef.current.syncCustomerOrderList("active").catch(() => {});
      if (currentRole === "merchant") actionsRef.current.syncMerchantOrderList("active").catch(() => {});
    }

    syncBackendState();
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") syncBackendState();
    });
    return () => subscription.remove();
  }, [currentRole, selectedCustomerId, selectedMerchantStoreId, storageLoaded]);

  const appState = {
    groupBuyActivities,
    groupBuyActivitySyncStatus,
    orders,
    paymentAuthorizations,
    cartItems,
    stores,
    storeSyncStatus
  };

  const value = {
    sessionRestoreStatus,
    currentRole,
    showingRoleSelect,
    currentUserProfile,
    selectedCustomerId,
    selectedAuthUserId,
    selectedMerchantStoreId,
    appState,
    actions,
    selectRole,
    logout,
    goToRoleSelect
  };

  return (
    <AppStateContext.Provider value={value}>
      <View style={styles.container}>
        <DevBusinessTimeBanner businessTime={businessTime} />
        <View style={styles.content}>{children}</View>
      </View>
    </AppStateContext.Provider>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1
  },
  content: {
    flex: 1
  }
});
