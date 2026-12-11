// 供 RoleSelectScreen（新登入）與 AppNavigator（恢復已儲存的工作階段）共用。
// 兩者都需要將後端使用者資料轉成相同的 {role, params}，以決定登入後的目的地。
const backendCustomerToPrototypeCustomer = {
  "user-customer-yinji": "customer-yinji",
  "user-customer-bolun": "customer-bolun",
  "user-customer-lixuan": "customer-lixuan",
  "user-customer-jingwei": "customer-jingwei"
};

export function getRouteForUser(user) {
  if (user.roles.includes("merchant")) {
    return {
      role: "merchant",
      params: {
        storeId: user.merchantStores?.[0]?.id ?? "store-001",
        authUserId: user.id
      }
    };
  }
  if (user.roles.includes("customer")) {
    return {
      role: "customer",
      params: {
        userId: backendCustomerToPrototypeCustomer[user.id] ?? "customer-yinji",
        authUserId: user.id
      }
    };
  }
  if (user.roles.includes("admin")) {
    throw new Error("管理員身份不在手機 App 裡，請改用電腦瀏覽器開啟 /admin 網頁後台登入");
  }
  throw new Error("這個帳號沒有可進入 App 的有效身份");
}
