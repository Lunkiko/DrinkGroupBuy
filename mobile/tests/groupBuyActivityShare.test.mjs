import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const sourceUrl = new URL("../src/utils/groupBuyActivityShare.js", import.meta.url);
let source = await readFile(sourceUrl, "utf8");
// formatDealFactorLabel 已由 discountPercentFormat.test.mjs 驗證。
// 在此用簡單且結果固定的替身取代，讓測試不必解析真實模組的相依關係，比照 deadlineTime.test.mjs 對無相依性工具檔案的做法。
source = source.replace(
  'import { formatDealFactorLabel } from "./discountPercentFormat";',
  'const formatDealFactorLabel = (percent) => (percent == null ? "" : `${(100 - percent) / 10}折`);'
);
const shareModule = await import(
  `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`
);

const { buildGroupBuyActivityShareMessage } = shareModule;

const deadlineAt = "2026-10-28T08:30:00.000Z";
// 來源使用 Date#getHours/getMinutes 格式化截止時間，採用本機時間，與 App 其他日期格式化相同（見 deadlineTime.js）。
// 預期標籤也用相同方式計算，避免寫死，讓測試在任何時區都能得出正確結果。
const deadlineDate = new Date(deadlineAt);
const expectedDeadlineLabel = `${String(deadlineDate.getHours()).padStart(2, "0")}:${String(deadlineDate.getMinutes()).padStart(2, "0")}`;

const baseActivity = {
  id: "activity-abc123",
  deadlineAt,
  tiers: [{ cups: 20, discountPercent: 10 }]
};

test("buildGroupBuyActivityShareMessage includes store, progress, discount, deadline, and a deep link", () => {
  const message = buildGroupBuyActivityShareMessage({
    store: { name: "青杉手作茶" },
    groupBuyActivity: baseActivity,
    progress: { currentCups: 16, nextTarget: 20, remainingCups: 4 }
  });

  assert.equal(
    message,
    `青杉手作茶正在開團 🧋\n目前 16/20 杯，再 4 杯享 9 折\n截止時間：${expectedDeadlineLabel}\n\n一起加入團購：\ndrinkgroupbuy://activity/activity-abc123`
  );
});

test("buildGroupBuyActivityShareMessage drops the discount clause once the tier is already reached", () => {
  const message = buildGroupBuyActivityShareMessage({
    store: { name: "青杉手作茶" },
    groupBuyActivity: baseActivity,
    progress: { currentCups: 20, nextTarget: 20, remainingCups: 0 }
  });

  assert.match(message, /^青杉手作茶正在開團 🧋\n目前 20\/20 杯\n/);
});

test("buildGroupBuyActivityShareMessage tolerates a missing store name and deadline", () => {
  const message = buildGroupBuyActivityShareMessage({
    store: null,
    groupBuyActivity: { id: "activity-xyz", tiers: [] },
    progress: { currentCups: 1, nextTarget: 20, remainingCups: 19 }
  });

  assert.equal(
    message,
    "店家正在開團 🧋\n目前 1/20 杯\n\n一起加入團購：\ndrinkgroupbuy://activity/activity-xyz"
  );
});
