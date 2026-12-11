// 追蹤訂單清單的載入狀態，並提供重新整理目前身分與範圍內訂單的操作。

import { useCallback, useEffect, useRef, useState } from "react";

export function useOrderListSync(syncOrders, scope, identityKey) {
  const [syncStatus, setSyncStatus] = useState("idle");
  const syncOrdersRef = useRef(syncOrders);
  syncOrdersRef.current = syncOrders;

  const refreshOrders = useCallback(async () => {
    setSyncStatus("loading");
    try {
      await syncOrdersRef.current(scope);
      setSyncStatus("ready");
    } catch {
      setSyncStatus("error");
    }
  }, [identityKey, scope]);

  useEffect(() => {
    refreshOrders();
  }, [refreshOrders]);

  return { syncStatus, refreshOrders };
}
