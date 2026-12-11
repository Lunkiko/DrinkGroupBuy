// 檢查商家菜單分類標籤能完整顯示在同一行的版面設定。

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const screenSource = await readFile(
  new URL("../src/screens/MerchantMenuManagementScreen.jsx", import.meta.url),
  "utf8"
);

test("merchant menu category labels stay on one visible line", () => {
  assert.match(screenSource, /numberOfLines=\{1\}[\s\S]*?maxFontSizeMultiplier=\{maxFontSizeMultiplier\}[\s\S]*?categoryFilterText/);
});
