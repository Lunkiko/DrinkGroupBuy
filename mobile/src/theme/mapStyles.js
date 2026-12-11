import { darkMapColors as c } from "./tokens";

// 隱藏 Google 自帶的商家圖示和名稱（餐廳、商店等），讓地圖只顯示 App 的門市。
// 兩種地圖都會讀取樣式陣列，因此將規則放在陣列內。原生地圖的 `showsPointsOfInterest` 屬性在 Android 無效，
// 原先手機仍會顯示那些圖示，網頁預覽則會隱藏。將此規則保留在各陣列的最後一項，使它也能覆蓋深色地圖的 poi 色彩規則。
const HIDE_POI_LABELS = { featureType: "poi", elementType: "labels", stylers: [{ visibility: "off" }] };

// Google Maps 夜間樣式套用 App 的深色配色（值位於 tokens.js 的 `darkMapColors`）。
// react-native-maps（`customMapStyle`）和 Maps JavaScript API（`styles`）可共用同一個陣列。
export const DARK_MAP_STYLE = [
  { elementType: "geometry", stylers: [{ color: c.land }] },
  { elementType: "labels.text.fill", stylers: [{ color: c.labelText }] },
  { elementType: "labels.text.stroke", stylers: [{ color: c.labelStroke }] },
  { featureType: "administrative", elementType: "geometry", stylers: [{ color: c.boundary }] },
  { featureType: "administrative.locality", elementType: "labels.text.fill", stylers: [{ color: c.locality }] },
  { featureType: "poi", elementType: "labels.text.fill", stylers: [{ color: c.labelText }] },
  { featureType: "poi.park", elementType: "geometry", stylers: [{ color: c.park }] },
  { featureType: "poi.park", elementType: "labels.text.fill", stylers: [{ color: c.parkText }] },
  { featureType: "road", elementType: "geometry", stylers: [{ color: c.road }] },
  { featureType: "road", elementType: "geometry.stroke", stylers: [{ color: c.labelStroke }] },
  { featureType: "road", elementType: "labels.text.fill", stylers: [{ color: c.labelText }] },
  { featureType: "road.highway", elementType: "geometry", stylers: [{ color: c.highway }] },
  { featureType: "road.highway", elementType: "geometry.stroke", stylers: [{ color: c.land }] },
  { featureType: "road.highway", elementType: "labels.text.fill", stylers: [{ color: c.highwayText }] },
  { featureType: "transit", elementType: "geometry", stylers: [{ color: c.transit }] },
  { featureType: "transit.station", elementType: "labels.text.fill", stylers: [{ color: c.labelText }] },
  { featureType: "water", elementType: "geometry", stylers: [{ color: c.water }] },
  { featureType: "water", elementType: "labels.text.fill", stylers: [{ color: c.waterText }] },
  HIDE_POI_LABELS
];

// 預設的淺色地圖採用 Google 標準樣式，並套用上方的興趣點（POI）規則。
// 保持為單一常數，避免每次渲染都向地圖傳入新的陣列。
export const LIGHT_MAP_STYLE = [HIDE_POI_LABELS];
