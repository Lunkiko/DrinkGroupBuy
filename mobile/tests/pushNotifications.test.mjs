// 用替身取代裝置權限和 Expo 註冊，驗證推播設定的各種結果。

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const source = await readFile(new URL("../src/utils/pushNotifications.js", import.meta.url), "utf8");
const start = source.indexOf("export async function registerForPushNotifications(");
assert.notEqual(start, -1, "registerForPushNotifications must exist");
const functionSource = source.slice(start);

async function loadRegister({ pushSupported = true, projectId = "eas-project" } = {}) {
  const moduleSource = `
const pushSupported = ${JSON.stringify(pushSupported)};
const Constants = { expoConfig: { extra: { eas: { projectId: ${JSON.stringify(projectId)} } } } };
const Notifications = globalThis.__pushNotificationTest.notifications;
const Location = globalThis.__pushNotificationTest.location;
const Platform = { OS: "android" };
const registerPushToken = (...args) => globalThis.__pushNotificationTest.registerPushToken(...args);
${functionSource}
`;
  return import(`data:text/javascript;base64,${Buffer.from(moduleSource).toString("base64")}#${Math.random()}`);
}

function setHarness(overrides = {}) {
  const calls = [];
  globalThis.__pushNotificationTest = {
    notifications: {
      AndroidImportance: { DEFAULT: 3 },
      getPermissionsAsync: async () => ({ status: "granted" }),
      requestPermissionsAsync: async () => ({ status: "granted" }),
      setNotificationChannelAsync: async (...args) => { calls.push(["channel", ...args]); },
      getExpoPushTokenAsync: async () => ({ data: "ExponentPushToken[test]" }),
      ...overrides.notifications,
    },
    location: {
      Accuracy: { Balanced: 3 },
      getForegroundPermissionsAsync: async () => ({ status: "denied" }),
      getCurrentPositionAsync: async () => ({ coords: { latitude: 24.1511, longitude: 120.6817 } }),
      ...overrides.location,
    },
    registerPushToken: async (...args) => { calls.push(["register", ...args]); },
  };
  return calls;
}

test("push registration identifies unsupported and unconfigured builds", async () => {
  setHarness();
  assert.deepEqual(await (await loadRegister({ pushSupported: false })).registerForPushNotifications(), { status: "unsupported" });
  assert.deepEqual(await (await loadRegister({ projectId: null })).registerForPushNotifications(), { status: "not_configured" });
});

test("push registration reports Android permission denial", async () => {
  setHarness({
    notifications: {
      getPermissionsAsync: async () => ({ status: "denied" }),
      requestPermissionsAsync: async () => ({ status: "denied" }),
    },
  });
  assert.deepEqual(await (await loadRegister()).registerForPushNotifications(), { status: "permission_denied" });
});

test("push registration creates the channel and registers the Expo token without a position when location permission isn't granted", async () => {
  const calls = setHarness();
  assert.deepEqual(await (await loadRegister()).registerForPushNotifications(), { status: "registered" });
  assert.deepEqual(calls, [
    ["channel", "default", { name: "default", importance: 3 }],
    ["register", "ExponentPushToken[test]", "android", undefined],
  ]);
});

test("push registration includes the current position when location permission is already granted", async () => {
  const calls = setHarness({
    location: { getForegroundPermissionsAsync: async () => ({ status: "granted" }) },
  });
  assert.deepEqual(await (await loadRegister()).registerForPushNotifications(), { status: "registered" });
  assert.deepEqual(calls[1], [
    "register",
    "ExponentPushToken[test]",
    "android",
    { latitude: 24.1511, longitude: 120.6817 },
  ]);
});

test("push registration never throws when the position lookup itself fails", async () => {
  const calls = setHarness({
    location: {
      getForegroundPermissionsAsync: async () => ({ status: "granted" }),
      getCurrentPositionAsync: async () => { throw new Error("native failure"); },
    },
  });
  assert.deepEqual(await (await loadRegister()).registerForPushNotifications(), { status: "registered" });
  assert.deepEqual(calls[1], ["register", "ExponentPushToken[test]", "android", undefined]);
});

test("push registration converts unexpected failures into a result", async () => {
  setHarness({
    notifications: {
      getPermissionsAsync: async () => { throw new Error("native failure"); },
    },
  });
  assert.deepEqual(await (await loadRegister()).registerForPushNotifications(), { status: "failed" });
});
