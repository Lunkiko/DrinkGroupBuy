import { createContext, useContext } from "react";

// App 的共用業務狀態（團購活動、訂單、付款、購物車）、會修改狀態的操作，以及目前角色與工作階段。
// 這些資料原本都由 AppNavigator 舊版手寫的 `screenProps` 當作平層屬性傳入。
// 現在由 AppStateProvider.jsx 提供，畫面改用 useAppState() 讀取，省去解構屬性。
export const AppStateContext = createContext(null);

export function useAppState() {
  const value = useContext(AppStateContext);
  if (!value) throw new Error("useAppState must be used inside AppStateProvider");
  return value;
}
