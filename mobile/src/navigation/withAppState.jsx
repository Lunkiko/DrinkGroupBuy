import { useAppState } from "../state/AppStateContext";

// 各畫面沿用舊版手寫導覽器的屬性介面 { navigation, route, appState, actions, currentRole, currentUserProfile, selectedCustomerId, selectedAuthUserId, selectedMerchantStoreId, memberAction }。
// react-navigation 只會提供 `navigation`／`route`。此包裝元件讓其餘屬性照原樣傳入，
// 畫面檔只需把 navigation.go/replace/back(...) 的呼叫改成 react-navigation 的 API。
// `memberAction` 保留原本「點會員圖示回到角色選擇並保留工作階段」的捷徑，與不帶 actions 的 logout() 行為不同。
export function withAppState(ScreenComponent) {
  function Wrapped(props) {
    const { appState, actions, currentRole, currentUserProfile, selectedCustomerId, selectedAuthUserId, selectedMerchantStoreId, goToRoleSelect } = useAppState();
    return (
      <ScreenComponent
        {...props}
        appState={appState}
        actions={actions}
        currentRole={currentRole}
        currentUserProfile={currentUserProfile}
        selectedCustomerId={selectedCustomerId}
        selectedAuthUserId={selectedAuthUserId}
        selectedMerchantStoreId={selectedMerchantStoreId}
        memberAction={goToRoleSelect}
      />
    );
  }
  Wrapped.displayName = `withAppState(${ScreenComponent.displayName || ScreenComponent.name || "Screen"})`;
  return Wrapped;
}
