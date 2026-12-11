// 檢查可接受的團購深層連結格式，並拒絕無關連結。

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const sourceUrl = new URL("../src/navigation/linking.js", import.meta.url);
const source = await readFile(sourceUrl, "utf8");
const linkingModule = await import(
  `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`
);

const { parseActivityDeepLink } = linkingModule;

test("parseActivityDeepLink accepts scheme://activity/{id}", () => {
  assert.deepEqual(parseActivityDeepLink("drinkgroupbuy://activity/activity-abc123"), {
    activityId: "activity-abc123",
  });
});

test("parseActivityDeepLink accepts scheme:activity/{id} (no //)", () => {
  assert.deepEqual(parseActivityDeepLink("drinkgroupbuy:activity/activity-abc123"), {
    activityId: "activity-abc123",
  });
});

test("parseActivityDeepLink rejects a different scheme, path, or a missing id", () => {
  assert.equal(parseActivityDeepLink("https://example.com/activity/activity-abc123"), null);
  assert.equal(parseActivityDeepLink("drinkgroupbuy://payment/result?orderId=order-1"), null);
  assert.equal(parseActivityDeepLink("drinkgroupbuy://activity/"), null);
  assert.equal(parseActivityDeepLink(null), null);
  assert.equal(parseActivityDeepLink(""), null);
  assert.equal(parseActivityDeepLink("not a url"), null);
});
