// 供 EXPO_PUBLIC_DEMO_MODE 使用的模擬資料（見 ../utils/demoMode.js）。
// 參考種子資料中的 store-001（青杉手作茶 中科店）及其實際菜單，見 database/production-reference-seed-postgres.sql。
// 讓展示內容接近真實情境。因展示模式沒有後端，識別碼和團購活動本身使用模擬值。

const now = Date.now();
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

export const demoStores = [
  {
    id: "store-001",
    name: "青杉手作茶 中科店",
    address: "台中市北區三民路三段 150 號",
    phone: "04-2233-0001",
    businessStatus: "open",
    latitude: 24.1511,
    longitude: 120.6817
  }
];

// 原始物件採用後端回應格式，會和真實的 listGroupBuyActivities() 資料列一樣交給 normalizeBackendGroupBuyActivity，
// 讓 AppStateProvider 可以共用同一條資料處理路徑。截止及取餐時間以目前時間為基準計算，確保開啟展示時活動尚未過期。
export const demoRawGroupBuyActivity = {
  id: "demo-activity-001",
  storeId: "store-001",
  store: demoStores[0],
  title: "中科辦公室揪團",
  status: "recruiting",
  startAt: new Date(now - DAY_MS).toISOString(),
  deadlineAt: new Date(now + 2 * DAY_MS).toISOString(),
  pickupStartAt: new Date(now + 2 * DAY_MS + 2 * HOUR_MS).toISOString(),
  pickupEndAt: new Date(now + 2 * DAY_MS + 5 * HOUR_MS).toISOString(),
  tiers: [
    { id: "demo-tier-1", targetCups: 20, discountPercent: 10, sortOrder: 0 },
    { id: "demo-tier-2", targetCups: 40, discountPercent: 15, sortOrder: 1 }
  ],
  authorizedCups: 23,
  participantCount: 12,
  maximumCups: 60,
  // 一般由後端依 authorizedCups 和折扣級距計算。展示模式沒有後端，因此在此手動填寫。
  // 23 杯已達到 20 杯門檻，但還未達到 40 杯門檻。
  currentTierId: "demo-tier-1",
  currentTierTargetCups: 20,
  currentTierDiscountPercent: 10,
  nextTierTargetCups: 40,
  cupsToNextTier: 17
};

// 比照 getStoreMenu() 從 GET /api/stores/:storeId/menu 取得的回應格式。
export const demoMenu = {
  store: demoStores[0],
  menuItems: [
    {
      id: "drink-001",
      name: "青山烏龍拿鐵",
      category: "milk_tea",
      description: "木質烏龍茶香，搭配濃厚鮮奶",
      basePrice: 65,
      isAvailable: true,
      customizationGroups: [
        {
          optionType: "sweetness",
          minSelections: 1,
          maxSelections: 1,
          options: [
            { id: "demo-drink-001-sweet-regular", label: "正常糖", priceDelta: 0 },
            { id: "demo-drink-001-sweet-half", label: "半糖", priceDelta: 0 },
            { id: "demo-drink-001-sweet-light", label: "微糖", priceDelta: 0 },
            { id: "demo-drink-001-sweet-none", label: "無糖", priceDelta: 0 }
          ]
        },
        {
          optionType: "ice",
          minSelections: 1,
          maxSelections: 1,
          options: [
            { id: "demo-drink-001-ice-regular", label: "正常冰", priceDelta: 0 },
            { id: "demo-drink-001-ice-less", label: "少冰", priceDelta: 0 },
            { id: "demo-drink-001-ice-light", label: "微冰", priceDelta: 0 },
            { id: "demo-drink-001-ice-none", label: "去冰", priceDelta: 0 }
          ]
        },
        {
          optionType: "size",
          minSelections: 1,
          maxSelections: 1,
          options: [
            { id: "demo-drink-001-size-medium", label: "中杯", priceDelta: 0 },
            { id: "demo-drink-001-size-large", label: "大杯", priceDelta: 10 }
          ]
        },
        {
          optionType: "topping",
          minSelections: 0,
          maxSelections: 2,
          options: [
            { id: "demo-drink-001-top-pearl", label: "珍珠", priceDelta: 10 },
            { id: "demo-drink-001-top-coconut", label: "椰果", priceDelta: 10 }
          ]
        }
      ]
    },
    {
      id: "drink-002",
      name: "四季春青茶",
      category: "tea",
      description: "清香茶韻，入口回甘",
      basePrice: 40,
      isAvailable: true,
      customizationGroups: [
        {
          optionType: "sweetness",
          minSelections: 1,
          maxSelections: 1,
          options: [
            { id: "demo-drink-002-sweet-regular", label: "正常糖", priceDelta: 0 },
            { id: "demo-drink-002-sweet-half", label: "半糖", priceDelta: 0 },
            { id: "demo-drink-002-sweet-light", label: "微糖", priceDelta: 0 },
            { id: "demo-drink-002-sweet-none", label: "無糖", priceDelta: 0 }
          ]
        },
        {
          optionType: "ice",
          minSelections: 1,
          maxSelections: 1,
          options: [
            { id: "demo-drink-002-ice-regular", label: "正常冰", priceDelta: 0 },
            { id: "demo-drink-002-ice-less", label: "少冰", priceDelta: 0 },
            { id: "demo-drink-002-ice-light", label: "微冰", priceDelta: 0 },
            { id: "demo-drink-002-ice-none", label: "去冰", priceDelta: 0 }
          ]
        }
      ]
    }
  ]
};

// selectRole 的 userId 參數沿用 App 既有的預設原型顧客 ID（AppStateProvider 的 selectedCustomerId 初始值和 logout() 重設值），
// 讓購物車和訂單的本機儲存鍵可沿用既有分區。
export const demoCustomerUserId = "customer-yinji";

export const demoUserProfile = {
  id: "demo-customer-yinji",
  displayName: "展示用顧客",
  email: "demo@example.com",
  roles: ["customer"]
};

// 比照 GET /api/customers/me/savings 的回應格式（見 ../utils/customerSavings.js）。
export const demoCustomerSavings = {
  totalSavedAmount: 420,
  savedOrderCount: 6,
  savedCupCount: 9
};

// 商家端的展示登入。storeId 與 demoStores[0]／demoRawGroupBuyActivity.storeId 相同，讓商家儀表板、菜單及統計畫面都顯示同一家展示門市。
export const demoMerchantStoreId = "store-001";

export const demoMerchantUserProfile = {
  id: "demo-merchant-001",
  displayName: "展示用店家帳號",
  email: "demo-merchant@example.com",
  roles: ["merchant"]
};

// 以週一為一週的起點，涵蓋到本週為止的 13 週，比照 merchantStatisticsRepository.js 的 getStoreWeeklyTrendPostgres。
// 依目前時間產生日期，讓展示在任何時候執行都能顯示近期趨勢。
const WEEK_MS = 7 * DAY_MS;
function startOfWeek(timestamp) {
  const date = new Date(timestamp);
  date.setHours(0, 0, 0, 0);
  const mondayOffset = (date.getDay() + 6) % 7;
  date.setDate(date.getDate() - mondayOffset);
  return date;
}
const AVERAGE_ORDER_VALUE = 62;
const thisWeekStart = startOfWeek(now).getTime();
const weeklyOrderCounts = [8, 10, 9, 12, 11, 13, 10, 14, 12, 15, 13, 16, 14];
export const demoMerchantWeeklyTrend = weeklyOrderCounts.map((orderCount, index) => {
  const weekStart = new Date(thisWeekStart - (weeklyOrderCounts.length - 1 - index) * WEEK_MS);
  const revenue = orderCount * AVERAGE_ORDER_VALUE;
  return {
    weekStart: weekStart.toISOString().slice(0, 10),
    orderCount,
    revenue,
    discountAmount: Math.round(revenue * 0.08)
  };
});

const demoMerchantOrderCount = weeklyOrderCounts.reduce((sum, count) => sum + count, 0);
const demoMerchantRevenue = demoMerchantWeeklyTrend.reduce((sum, week) => sum + week.revenue, 0);
const demoMerchantDiscount = demoMerchantWeeklyTrend.reduce((sum, week) => sum + week.discountAmount, 0);

// 比照 getMerchantStoreStatistics() 的回應格式（merchantStatisticsRepository.js 的 getStoreStatisticsPostgres）。
// 展示沒有退款流程，因此省略真實營收使用的退款調整。
export const demoMerchantStatistics = {
  totalRevenue: demoMerchantRevenue,
  orderCount: demoMerchantOrderCount,
  discountGivenTotal: demoMerchantDiscount,
  settledActivityCount: 9,
  qualifiedActivityCount: 7,
  qualifiedRate: 7 / 9,
  topDrinks: [
    { name: "青山烏龍拿鐵", cups: 86 },
    { name: "四季春青茶", cups: 54 }
  ],
  weeklyTrend: demoMerchantWeeklyTrend
};
