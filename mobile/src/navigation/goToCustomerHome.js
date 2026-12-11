// 沒有團購資料的畫面可用「返回首頁」。這些畫面由首頁、即時地圖或訂單分頁的堆疊推入。
// 先退出沒有資料的畫面，避免它留在該分頁，再切到已回到清單的首頁分頁。
export function goToCustomerHome(navigation) {
  navigation.popToTop();
  navigation.navigate("CustomerTabs", { screen: "HomeTab" });
}
