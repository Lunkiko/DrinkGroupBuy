import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const sourceUrl = new URL("../src/utils/deadlineTime.js", import.meta.url);
let source = await readFile(sourceUrl, "utf8");
// 此模組從 ./businessTime 匯入 getBusinessNow，但此處測試的純格式化函式並不需要它。
// 以替身取代，讓資料網址匯入不用解析真實的模組相依關係，與 distance.test.mjs 對無相依性工具檔案的做法一致。
source = source.replace('import { getBusinessNow } from "./businessTime";', "const getBusinessNow = () => new Date();");
const deadlineTimeModule = await import(
  `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`
);

const { formatPickupTimeRangeLabel, formatDateTimeInput, createDeadlineIsoFromInput } = deadlineTimeModule;

test("pickup time uses 24-hour time and keeps noon unambiguous", () => {
  const start = new Date(2026, 9, 28, 11, 21);
  const end = new Date(2026, 9, 28, 14, 21);
  assert.equal(formatPickupTimeRangeLabel(start.toISOString(), end.toISOString()), "10/28（三） 11:21–14:21");
});

test("pickup time preserves both dates across midnight in 24-hour time", () => {
  const start = new Date(2026, 9, 28, 23, 30);
  const end = new Date(2026, 9, 29, 2, 30);
  assert.equal(formatPickupTimeRangeLabel(start.toISOString(), end.toISOString()), "10/28（三） 23:30–10/29（四） 02:30");
});

test("formatPickupTimeRangeLabel shows the date once and both times, not raw ISO strings", () => {
  // 2026-08-21 是星期五。06:56 UTC 和 09:56 UTC 在 `new Date(isoString)` 使用的電腦本機時區分別為 2026-08-21 14:56 和 17:56。
  // 斷言應根據實際本機呈現結果，避免假設固定時差，與來源函式完全使用本機時間的做法一致（專案未明確處理時區）。
  const start = new Date("2026-08-21T06:56:09.000Z");
  const end = new Date("2026-08-21T09:56:09.000Z");
  const label = formatPickupTimeRangeLabel(start.toISOString(), end.toISOString());

  assert.ok(!label.includes("Z"), `expected no raw ISO marker in "${label}"`);
  assert.ok(!label.includes("T0") && !label.includes("T1") && !label.includes("T2"), `expected no raw ISO "T" separator in "${label}"`);
  assert.match(label, /^\d{2}\/\d{2}（[日一二三四五六]） \d{2}:\d{2}–\d{2}:\d{2}$/);
});

test("deadline labels use 00 at midnight and retain seconds", () => {
  for (const hours of [0, 12, 15, 23]) {
    const date = new Date(2026, 9, 28, hours, 21, 32);
    const label = formatDateTimeInput(date);
    assert.equal(label, `2026/10/28 ${String(hours).padStart(2, "0")}:21:32`);
    assert.equal(createDeadlineIsoFromInput(label), date.toISOString());
  }
});

test("legacy 12-hour deadline inputs remain readable", () => {
  assert.equal(createDeadlineIsoFromInput("2026/10/28 下午 03:21:32"), new Date(2026, 9, 28, 15, 21, 32).toISOString());
  assert.equal(createDeadlineIsoFromInput("2026/10/28 上午 12:21:32"), new Date(2026, 9, 28, 0, 21, 32).toISOString());
});

test("formatPickupTimeRangeLabel falls back to a plain join for unparseable input instead of throwing", () => {
  assert.equal(formatPickupTimeRangeLabel("not-a-date", "also-not-a-date"), "not-a-date - also-not-a-date");
});

test("formatPickupTimeRangeLabel shows both dates when the 3-hour window crosses midnight", () => {
  // 未設定打烊時間的門市，pickupStartAt 沒有最晚限制，深夜開始取餐可能讓 pickupEndAt 落在隔天。
  // 完全用本機時間的各個欄位建立開始與結束時間，避免使用固定 UTC 偏移量，讓測試在任何電腦時區都成立。
  // 來源函式也完全使用本機時間。
  const start = new Date();
  start.setHours(23, 30, 0, 0);
  const end = new Date(start.getTime() + 3 * 60 * 60 * 1000);
  assert.notEqual(start.getDate(), end.getDate(), "test setup must actually cross midnight");

  const label = formatPickupTimeRangeLabel(start.toISOString(), end.toISOString());

  const dateMatches = label.match(/\d{2}\/\d{2}（[日一二三四五六]）/g) ?? [];
  assert.equal(dateMatches.length, 2, `expected both dates in "${label}"`);
  assert.notEqual(dateMatches[0], dateMatches[1], `expected the two dates to differ in "${label}"`);
});
