// 僅供原型使用，正式 API 規格待定。

export const mapCenter = {
  id: "nutc-sanmin-campus",
  name: "國立臺中科技大學 三民校區",
  address: "台中市北區三民路三段 129 號",
  latitude: 24.14972,
  longitude: 120.68393
};

export const mapDefaults = {
  zoom: 16
};

// 平移或縮放後，地圖視角必須靜止多久才恢復顯示門市名稱。兩個地圖畫面（手機及網頁預覽）都會在地圖移動時隱藏標籤，
// 並以這個時間判斷地圖已停止移動。
export const markerLabelSettleMs = 350;
