// 「參加此團購活動」按鈕的純判斷邏輯。保持不匯入 React Native，讓一般 Node 能直接執行單元測試（見 mobile/tests/groupBuyActivityJoinState.test.mjs）。
export function getGroupBuyActivityJoinAction(groupBuyActivity, hasExistingOrder) {
  if (hasExistingOrder) {
    return { label: "前往我的訂單", target: "customerOrders" };
  }
  if (groupBuyActivity.canJoin) {
    return { label: "選擇飲料並加入", target: "drinkSelection" };
  }
  return { label: "目前不可加入", target: null };
}
