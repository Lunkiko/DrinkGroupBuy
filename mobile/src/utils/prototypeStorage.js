// 僅供原型使用，正式 API 規格待定。
// 可用時採用瀏覽器 localStorage，讓原型資料在重新載入後仍保留。
// 這不是正式資料庫，資料不會跨裝置或使用者共用。

const STORAGE_KEY = "drinkGroupBuy.mobilePrototypeState.v1";
const RESET_PREFIX = "drinkGroupBuy.mobilePrototypeReset.";

function getLocalStorage() {
  try {
    return globalThis?.localStorage ?? null;
  } catch {
    return null;
  }
}

export function loadPrototypeState() {
  const storage = getLocalStorage();
  if (!storage) return null;

  try {
    const rawValue = storage.getItem(STORAGE_KEY);
    if (!rawValue) return null;
    return JSON.parse(rawValue);
  } catch {
    return null;
  }
}

export function savePrototypeState(state) {
  const storage = getLocalStorage();
  if (!storage) return;

  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // 原型資料儲存不得中斷 App 的畫面流程。
  }
}

export function clearPrototypeStateOnce(resetKey) {
  const storage = getLocalStorage();
  if (!storage) return;

  const markerKey = `${RESET_PREFIX}${resetKey}`;
  try {
    if (storage.getItem(markerKey)) return;
    storage.removeItem(STORAGE_KEY);
    storage.setItem(markerKey, "1");
  } catch {
    // 清除原型資料不得中斷 App 的畫面流程。
  }
}
