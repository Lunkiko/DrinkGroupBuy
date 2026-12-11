// 檢查偏好載入、嚴格布林值驗證，以及儲存失敗後的復原。

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const source = await readFile(new URL("../src/utils/orderNotificationPreference.js", import.meta.url), "utf8");
const {
  createOrderNotificationPreferenceState,
  loadOrderNotificationPreference,
  orderNotificationPreferenceReducer,
  saveOrderNotificationPreference,
} = await import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`);

test("real mode starts loading and accepts an exact backend boolean", async () => {
  const initial = createOrderNotificationPreferenceState({ demoMode: false });
  assert.equal(initial.status, "loading");
  assert.equal(initial.orderNotificationsEnabled, true);

  const loaded = await loadOrderNotificationPreference({
    demoMode: false,
    getPreference: async () => ({ orderNotificationsEnabled: false }),
  });
  assert.deepEqual(loaded, { orderNotificationsEnabled: false, demoMode: false });
  assert.equal(
    orderNotificationPreferenceReducer(initial, { type: "LOAD_SUCCESS", ...loaded }).orderNotificationsEnabled,
    false
  );
});

test("malformed backend preference is rejected instead of coerced", async () => {
  for (const value of [undefined, null, 0, "false"]) {
    await assert.rejects(
      loadOrderNotificationPreference({
        demoMode: false,
        getPreference: async () => ({ orderNotificationsEnabled: value }),
      }),
      /invalid_order_notification_preference/
    );
  }
});

test("a rejected save keeps the last confirmed value", async () => {
  const ready = orderNotificationPreferenceReducer(
    createOrderNotificationPreferenceState({ demoMode: false }),
    { type: "LOAD_SUCCESS", orderNotificationsEnabled: false, demoMode: false }
  );
  const saving = orderNotificationPreferenceReducer(ready, {
    type: "SAVE_START",
    orderNotificationsEnabled: true,
  });
  assert.equal(saving.status, "saving");
  assert.equal(saving.orderNotificationsEnabled, false);

  await assert.rejects(
    saveOrderNotificationPreference({
      demoMode: false,
      nextEnabled: true,
      updatePreference: async () => { throw new Error("network down"); },
      registerDevice: async () => ({ status: "registered" }),
    }),
    /network down/
  );
  const failed = orderNotificationPreferenceReducer(saving, { type: "SAVE_FAILURE" });
  assert.equal(failed.status, "ready");
  assert.equal(failed.orderNotificationsEnabled, false);
  assert.equal(failed.error, "save_failed");
});

test("demo mode loads and saves locally without backend or device calls", async () => {
  let calls = 0;
  const initial = createOrderNotificationPreferenceState({ demoMode: true });
  assert.equal(initial.status, "ready");
  assert.equal(initial.demoMode, true);

  const loaded = await loadOrderNotificationPreference({
    demoMode: true,
    getPreference: async () => { calls += 1; },
  });
  const saved = await saveOrderNotificationPreference({
    demoMode: true,
    nextEnabled: false,
    updatePreference: async () => { calls += 1; },
    registerDevice: async () => { calls += 1; },
  });

  assert.equal(calls, 0);
  assert.deepEqual(loaded, { orderNotificationsEnabled: true, demoMode: true });
  assert.deepEqual(saved, {
    orderNotificationsEnabled: false,
    registrationStatus: "unsupported",
    demoMode: true,
  });
});

test("only enabling a real account registers this device and preserves permission denial", async () => {
  const calls = [];
  const enabled = await saveOrderNotificationPreference({
    demoMode: false,
    nextEnabled: true,
    updatePreference: async (value) => {
      calls.push(["update", value]);
      return { orderNotificationsEnabled: value };
    },
    registerDevice: async () => {
      calls.push(["register"]);
      return { status: "permission_denied" };
    },
  });
  assert.deepEqual(calls, [["update", true], ["register"]]);
  assert.deepEqual(enabled, {
    orderNotificationsEnabled: true,
    registrationStatus: "permission_denied",
    demoMode: false,
  });

  calls.length = 0;
  const disabled = await saveOrderNotificationPreference({
    demoMode: false,
    nextEnabled: false,
    updatePreference: async (value) => {
      calls.push(["update", value]);
      return { orderNotificationsEnabled: value };
    },
    registerDevice: async () => {
      calls.push(["register"]);
      return { status: "registered" };
    },
  });
  assert.deepEqual(calls, [["update", false]]);
  assert.equal(disabled.registrationStatus, null);
});

test("save success is the only action that changes the confirmed value", () => {
  const ready = {
    ...createOrderNotificationPreferenceState({ demoMode: false }),
    status: "ready",
    orderNotificationsEnabled: false,
  };
  const saving = orderNotificationPreferenceReducer(ready, {
    type: "SAVE_START",
    orderNotificationsEnabled: true,
  });
  const saved = orderNotificationPreferenceReducer(saving, {
    type: "SAVE_SUCCESS",
    orderNotificationsEnabled: true,
    registrationStatus: "registered",
  });
  assert.equal(saving.orderNotificationsEnabled, false);
  assert.equal(saved.orderNotificationsEnabled, true);
  assert.equal(saved.registrationStatus, "registered");
});

test("backend save confirms the on state before device registration finishes", async () => {
  const events = [];
  const result = await saveOrderNotificationPreference({
    demoMode: false,
    nextEnabled: true,
    updatePreference: async () => ({ orderNotificationsEnabled: true }),
    onPreferenceSaved: (preference) => {
      events.push(["saved", preference.orderNotificationsEnabled]);
    },
    registerDevice: async () => {
      events.push(["register"]);
      return { status: "permission_denied" };
    },
  });
  assert.deepEqual(events, [["saved", true], ["register"]]);

  const saving = orderNotificationPreferenceReducer(
    { ...createOrderNotificationPreferenceState(), status: "saving", orderNotificationsEnabled: false },
    { type: "SAVE_CONFIRMED", orderNotificationsEnabled: true, demoMode: false }
  );
  assert.equal(saving.status, "registering");
  assert.equal(saving.orderNotificationsEnabled, true);
  const registered = orderNotificationPreferenceReducer(saving, {
    type: "REGISTRATION_RESULT",
    registrationStatus: result.registrationStatus,
  });
  assert.equal(registered.status, "ready");
  assert.equal(registered.registrationStatus, "permission_denied");
});
