// 取消訂單後回到顧客訂單堆疊的歷史訂單頁籤。

export function getInitialOrderTab(params) {
  return params?.initialTab === "history" ? "history" : "active";
}

export function showCancelledOrderHistory(navigation) {
  navigation.reset({
    index: 0,
    routes: [{ name: "customerOrders", params: { initialTab: "history" } }]
  });
}

