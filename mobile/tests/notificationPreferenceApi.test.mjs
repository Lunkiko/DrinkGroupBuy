// 以替身取代請求，驗證需通過身分驗證的通知偏好 API 規格。

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const source = await readFile(new URL("../src/utils/apiClient.js", import.meta.url), "utf8");
const start = source.indexOf("export async function getNotificationPreferences(");
const end = source.indexOf("export async function registerPushToken(", start);
assert.notEqual(start, -1, "getNotificationPreferences must exist");
assert.notEqual(end, -1, "notification preference functions must precede registerPushToken");
const moduleSource = `
const backendBaseUrl = "http://backend.test";
function withAuthHeaders(headers = {}) { return { ...headers, Authorization: "Bearer test-token" }; }
function describeApiError() { return null; }
${source.slice(start, end)}
`;
const { getNotificationPreferences, updateNotificationPreferences } = await import(
  `data:text/javascript;base64,${Buffer.from(moduleSource).toString("base64")}`
);

test("getNotificationPreferences reads the authenticated account preference", async (t) => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    calls.push({ url, options });
    return { ok: true, status: 200, json: async () => ({ orderNotificationsEnabled: false }) };
  });

  assert.deepEqual(await getNotificationPreferences(), { orderNotificationsEnabled: false });
  assert.deepEqual(calls, [{
    url: "http://backend.test/api/notification-preferences",
    options: { headers: { Authorization: "Bearer test-token" } },
  }]);
});

test("updateNotificationPreferences sends only the exact boolean field", async (t) => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    calls.push({ url, options });
    return { ok: true, status: 200, json: async () => ({ orderNotificationsEnabled: false }) };
  });

  assert.deepEqual(await updateNotificationPreferences(false), { orderNotificationsEnabled: false });
  assert.equal(calls[0].url, "http://backend.test/api/notification-preferences");
  assert.equal(calls[0].options.method, "PATCH");
  assert.deepEqual(calls[0].options.headers, {
    "Content-Type": "application/json",
    Authorization: "Bearer test-token",
  });
  assert.equal(calls[0].options.body, JSON.stringify({ orderNotificationsEnabled: false }));
});

test("notification preference API errors retain status and payload", async (t) => {
  t.mock.method(globalThis, "fetch", async () => ({
    ok: false,
    status: 503,
    json: async () => ({ error: "server_error" }),
  }));

  await assert.rejects(getNotificationPreferences(), (error) => {
    assert.equal(error.status, 503);
    assert.deepEqual(error.payload, { error: "server_error" });
    return true;
  });
});
