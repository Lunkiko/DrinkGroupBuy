// 每個畫面會透過 <MobileScreen>／<Section> 繪製自己的標題，因此這裡每個原生堆疊都隱藏 react-navigation 的標題。
// 同一堆疊中推入或退出畫面時，使用平台的原生轉場，本來就不在 JS 執行緒上執行，所以可省略自訂插值器。
// 只有底部頁籤切換（CustomerTabs.jsx／MerchantTabs.jsx）使用自訂插值器，讓頁籤左右滑動。
export const stackScreenOptions = { headerShown: false };
