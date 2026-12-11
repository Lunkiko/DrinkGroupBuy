import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const sourceUrl = new URL("../src/utils/merchantStatistics.js", import.meta.url);
const source = await readFile(sourceUrl, "utf8");
const { calculateMerchantActivityOrderAmount, normalizeMerchantStatistics, formatQualifiedRate } = await import(
  `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`
);

const valid = () => ({
  totalRevenue: 351,
  orderCount: 4,
  discountGivenTotal: 104,
  settledActivityCount: 3,
  qualifiedActivityCount: 2,
  qualifiedRate: 2 / 3,
  topDrinks: [{ name: "烏龍拿鐵", cups: 5 }, { name: "紅茶", cups: 3 }],
  weeklyTrend: [{ weekStart: "2026-09-07", orderCount: 4, revenue: 351, discountAmount: 104 }],
});

test("normalizeMerchantStatistics keeps a valid summary and drops unknown fields", () => {
  assert.deepEqual(normalizeMerchantStatistics({ ...valid(), extra: "x" }), { ...valid(), weeklyTrendUnavailable: false });
});

test("normalizeMerchantStatistics accepts a store with no data yet", () => {
  const empty = {
    totalRevenue: 0, orderCount: 0, discountGivenTotal: 0, settledActivityCount: 0,
    qualifiedActivityCount: 0, qualifiedRate: null, topDrinks: [], weeklyTrend: [],
  };
  assert.deepEqual(normalizeMerchantStatistics(empty), { ...empty, weeklyTrendUnavailable: false });
});

test("normalizeMerchantStatistics treats a missing weeklyTrend as no trend data yet, not a failed load", () => {
  // 舊版後端回應（欄位加入之前）完全沒有 weeklyTrend。這不應清除其他有效的營收、訂單、折扣及達標率數字。
  // 畫面只需略過圖表，比照 weeklyTrend: [] 確實沒有資料的情況。
  const { weeklyTrend, ...withoutWeeklyTrend } = valid();
  assert.deepEqual(normalizeMerchantStatistics(withoutWeeklyTrend), { ...valid(), weeklyTrend: [], weeklyTrendUnavailable: false });
});

test("normalizeMerchantStatistics treats weeklyTrend: null as the backend's trend query having failed, not as an empty store", () => {
  // getStoreWeeklyTrend 的 SQL 查詢成功時一律以零填補每週資料，因此空結果只能代表查詢拋錯（server.js 的 `.catch(() => null)`）。
  // 仍須顯示其他門市數字，只有趨勢圖表應標示為無法取得。
  assert.deepEqual(normalizeMerchantStatistics({ ...valid(), weeklyTrend: null }), {
    ...valid(),
    weeklyTrend: [],
    weeklyTrendUnavailable: true,
  });
});

test("normalizeMerchantStatistics rejects anything that would render as NaN, negative or nonsense", () => {
  assert.equal(normalizeMerchantStatistics(undefined), null);
  assert.equal(normalizeMerchantStatistics(null), null);
  assert.equal(normalizeMerchantStatistics("351"), null);
  assert.equal(normalizeMerchantStatistics({}), null);

  const broken = (change) => normalizeMerchantStatistics({ ...valid(), ...change });
  assert.equal(broken({ totalRevenue: -1 }), null);
  assert.equal(broken({ totalRevenue: "351" }), null);
  assert.equal(broken({ orderCount: 4.5 }), null);
  assert.equal(broken({ discountGivenTotal: NaN }), null);
  assert.equal(broken({ settledActivityCount: undefined }), null);
  assert.equal(broken({ qualifiedActivityCount: 4, settledActivityCount: 3 }), null);
  assert.equal(broken({ qualifiedRate: 1.5 }), null);
  assert.equal(broken({ qualifiedRate: "0.5" }), null);
  assert.equal(broken({ qualifiedRate: undefined }), null);
  assert.equal(broken({ topDrinks: undefined }), null);
  assert.equal(broken({ topDrinks: "紅茶" }), null);
  assert.equal(broken({ topDrinks: [{ name: "", cups: 2 }] }), null);
  assert.equal(broken({ topDrinks: [{ name: "紅茶", cups: 0 }] }), null);
  assert.equal(broken({ topDrinks: [{ name: "紅茶", cups: "2" }] }), null);
  assert.equal(broken({ topDrinks: [null] }), null);

  assert.equal(broken({ weeklyTrend: "x" }), null);
  assert.equal(broken({ weeklyTrend: [{ weekStart: "", orderCount: 1, revenue: 1, discountAmount: 0 }] }), null);
  assert.equal(broken({ weeklyTrend: [{ orderCount: 1, revenue: 1, discountAmount: 0 }] }), null);
  assert.equal(broken({ weeklyTrend: [{ weekStart: "2026-09-07", orderCount: -1, revenue: 1, discountAmount: 0 }] }), null);
  assert.equal(broken({ weeklyTrend: [{ weekStart: "2026-09-07", orderCount: 1, revenue: "1", discountAmount: 0 }] }), null);
});

test("formatQualifiedRate rounds to a whole percent and explains a missing rate", () => {
  assert.equal(formatQualifiedRate(2 / 3), "67%");
  assert.equal(formatQualifiedRate(1), "100%");
  assert.equal(formatQualifiedRate(0), "0%");
  assert.equal(formatQualifiedRate(0.125), "13%");
  assert.equal(formatQualifiedRate(null), "尚無資料");
});

test("merchant activity amount counts authorized and captured orders only", () => {
  const orders = [
    { paymentStatus: "authorized", originalAmount: 455 },
    { paymentStatus: "captured", originalAmount: 788, captureAmount: 700 },
    { paymentStatus: "pending", originalAmount: 1500 },
    { paymentStatus: "failed", originalAmount: 158 },
    { paymentStatus: "authorization_voided", originalAmount: 99 },
    { paymentStatus: "refunded", originalAmount: 65 },
  ];

  assert.equal(calculateMerchantActivityOrderAmount?.(orders), 1155);
});
