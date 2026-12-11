// 檢查狀態標籤在擁擠的列中仍能清楚閱讀的版面規則。

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const tonePillSource = await readFile(
  new URL("../src/components/TonePill.jsx", import.meta.url),
  "utf8"
);

test("status pills keep their full label width in crowded rows", () => {
  assert.match(tonePillSource, /<Text\s+numberOfLines=\{1\}/);
  assert.match(tonePillSource, /pill:\s*\{[\s\S]*?flexShrink:\s*0/);
});
