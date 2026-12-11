import Constants from "expo-constants";
import { Platform } from "react-native";
import { mapCenter } from "../mock/mapConfig";
import { fetchWithTimeout } from "./fetchWithTimeout";

const REQUEST_TIMEOUT_MS = 2500;

export const fallbackDevLocationConfig = Object.freeze({
  version: 0,
  locationMode: "fixed",
  fixedLocation: Object.freeze({
    name: mapCenter.name,
    latitude: mapCenter.latitude,
    longitude: mapCenter.longitude
  })
});

export function isDevLocationControlEnabled() {
  return isDevelopmentBuild() && getAuthMode() === "dev";
}

export async function fetchDevLocationConfig(userId) {
  if (!isDevLocationControlEnabled() || !isValidUserId(userId)) return null;

  const query = new URLSearchParams({ userId });
  const response = await fetchWithTimeout(`${getDevConsoleBaseUrl()}/api/app/config?${query}`, {
    timeoutMs: REQUEST_TIMEOUT_MS,
    timeoutMessage: "開發控制台連線逾時"
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || `HTTP ${response.status}`);
  return normalizeLocationConfig(payload.config);
}

export async function reportAppliedDevLocation({ userId, config, locationPermission }) {
  if (!isDevLocationControlEnabled() || !isValidUserId(userId) || !config) return null;
  const response = await fetch(`${getDevConsoleBaseUrl()}/api/app/report`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      appliedVersion: config.version,
      locationMode: config.locationMode,
      locationPermission,
      user: {
        id: userId,
        displayName: userId,
        roles: ["customer"]
      }
    })
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || `HTTP ${response.status}`);
  return payload.appReport;
}

function getDevConsoleBaseUrl() {
  // EXPO_PUBLIC_DEV_CONSOLE_URL（以及 app.config.js 對應的 extra.devConsoleBaseUrl）是一個跨平台共用的覆寫值。
  // 與 apiClient.js 的 backendBaseUrl 類似，因為覆寫值會先於下方依平台決定的備用值檢查，為 Android 模擬器設定的值（10.0.2.2）也會被網頁版套用。
  const isAndroidOnlyOverride = (url) => Platform.OS !== "android" && typeof url === "string" && url.includes("10.0.2.2");
  const configuredUrl = [
    process.env.EXPO_PUBLIC_DEV_CONSOLE_URL,
    Constants.expoConfig?.extra?.devConsoleBaseUrl,
    Constants.manifest2?.extra?.expoClient?.extra?.devConsoleBaseUrl
  ].find((url) => url && !isAndroidOnlyOverride(url));
  // 開發主控台原本在連接埠 3100 獨立運作。2026-08-23 併入主要後端的 /dev-console，因此現在共用後端的主機與連接埠。
  const fallbackUrl = Platform.OS === "android"
    ? "http://10.0.2.2:3001/dev-console"
    : "http://127.0.0.1:3001/dev-console";
  return String(configuredUrl || fallbackUrl).replace(/\/$/, "");
}

function normalizeLocationConfig(input) {
  const fixedLocation = input?.fixedLocation;
  const latitude = Number(fixedLocation?.latitude);
  const longitude = Number(fixedLocation?.longitude);
  if (
    !input
    || !Number.isInteger(input.version)
    || !["fixed", "live"].includes(input.locationMode)
    || typeof fixedLocation?.name !== "string"
    || !fixedLocation.name.trim()
    || !Number.isFinite(latitude)
    || latitude < -90
    || latitude > 90
    || !Number.isFinite(longitude)
    || longitude < -180
    || longitude > 180
  ) {
    throw new Error("開發控制台回傳了無效的定位設定");
  }
  return {
    version: input.version,
    locationMode: input.locationMode,
    fixedLocation: {
      name: fixedLocation.name.trim(),
      latitude,
      longitude
    }
  };
}

function getAuthMode() {
  return process.env.EXPO_PUBLIC_AUTH_MODE
    || Constants.expoConfig?.extra?.authMode
    || Constants.manifest2?.extra?.expoClient?.extra?.authMode
    || "firebase";
}

function isDevelopmentBuild() {
  return typeof __DEV__ === "boolean" ? __DEV__ : process.env.NODE_ENV !== "production";
}

function isValidUserId(value) {
  return typeof value === "string" && /^[A-Za-z0-9._:-]{1,100}$/.test(value);
}
