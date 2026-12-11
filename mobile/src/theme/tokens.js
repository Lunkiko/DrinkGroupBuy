// 揪飲 JOIN 品牌藍橘配色的設計值取自標誌提案，取代 2026-09-24 的紫色與水藍方向。
// 規則與原因見 docs/ui-style-guide.md。本檔只儲存設計值。
// 請勿在此加入 import，因為 mobile/ 未採 ES 模組套件格式，mobile/tests 會將原始碼讀成 data URL 後匯入。

export const colors = {
  page: "#FFFFFF", // 頁面與卡片的背景。
  recess: "#EAF4FF", // 凹槽區域，包括珍珠托盤、未選取按鈕、頭像及次要面板（"soft blue"）。
  text: "#172554", // 主要文字、實心珍珠及取餐碼面板（"deep navy"）。
  textSecondary: "#4A5F8A", // 次要文字（"slate blue"），僅用於 page 或 recess。
  accent: "#2563EB", // 可點按元素的實心底色（文字用 onAccent）與 2px 描邊（"brand blue"）。
  locationRing: "#FFFFFF", // 顧客在地圖上位置圓點的白色外圈。
  accentInk: "#1D4ED8", // 連結及已選取標籤的文字。
  progress: "#F9B819", // 首頁活動進度條的暖色填色。
  progressTrack: "#FFF1C4", // 暖色進度區塊後方的淺色軌道。
  warmInk: "#C2410C", // 藍圖中進行中團購卡片的橘色強調色。
  linePayInk: "#00852F", // 淺色卡片上的 LINE Pay 字樣標誌。
  onAccent: "#FFFFFF", // 強調色底色上的文字。
  onDark: "#EAF4FF", // 以 `text` 為底色的面板上的文字（取餐碼）。
  lineDecor: "#BFDBFE", // 顧客畫面的裝飾性卡片邊框（"light blue"），不承載狀態資訊。
  lineRow: "#D6E2F3", // 清單列之間的 1px 分隔線，不承載狀態資訊。
  lineInput: "#6F86B0" // 未選取的輸入欄位邊框，在 `page` 底色上的對比必須達到 3:1。
};

// 狀態膠囊標籤的顏色。每種色調都有在標籤內繪製的 `mark`，且一律顯示標籤文字，讓狀態可透過顏色之外的方式辨識。
export const tones = {
  info: { bg: "#CFE3FF", fg: "#172554", mark: "dots" }, // 進行中、招募中、已下單但尚未請款。
  success: { bg: "#D2EFB8", fg: "#1F4A12", mark: "check" }, // 已完成、已鎖定、已付款。
  warning: { bg: "#FFEBB0", fg: "#6B4200", mark: "bang" }, // 需留意。
  danger: { bg: "#FBD5DE", fg: "#9E1F3A", mark: "cross" }, // 失敗、已拒絕、已逾期。
  neutral: { bg: "#E4E8EE", fg: "#3F4855", mark: "dash" }, // 已結束、已取消、不適用。
  estimate: { bg: "#E4D6F6", fg: "#4B2A7A", mark: "dots" } // 仍可能變動的折扣。
};

// 深色主題（2026-09-25）。沿用上方 `colors`／`tones` 的鍵和值用途，畫面無需判斷目前主題。
// 頁面使用近黑的深藍色，文字使用近白的淺藍色，強調色（按鈕及描邊）改為搭配深色文字的淺藍色。
// 取餐碼改為淺色面板配深色數字（`onDark` 是以 `text` 填色的面板上的數字顏色）。
export const darkColors = {
  page: "#0B1220",
  recess: "#13264A",
  text: "#EAF2FF",
  textSecondary: "#A5B8D9",
  accent: "#60A5FA",
  locationRing: "#FFFFFF",
  accentInk: "#BFDBFE",
  progress: "#F9B819",
  progressTrack: "#3A2C14",
  warmInk: "#FDBA74",
  linePayInk: "#80E5A2",
  onAccent: "#0B1220",
  onDark: "#172554",
  lineDecor: "#1E3F7A",
  lineRow: "#1E2C47",
  lineInput: "#6F86AD"
};

export const darkTones = {
  info: { bg: "#1E3A8A", fg: "#DBEAFE", mark: "dots" },
  success: { bg: "#25421B", fg: "#D2EFB8", mark: "check" },
  warning: { bg: "#4D3B0C", fg: "#FFEBB0", mark: "bang" },
  danger: { bg: "#552030", fg: "#FBD5DE", mark: "cross" },
  neutral: { bg: "#2D323C", fg: "#E4E8EE", mark: "dash" },
  estimate: { bg: "#37275E", fg: "#E4D6F6", mark: "dots" }
};

// 深色 Google Maps 樣式使用的非介面色彩，包括陸地、道路和水域等。
// 集中放在此檔以保留完整的深色配色，再由 theme/mapStyles.js 組成樣式陣列。
export const darkMapColors = {
  land: "#0F1A2E",
  labelText: darkColors.textSecondary,
  labelStroke: darkColors.page,
  boundary: "#2A3A5C",
  locality: darkColors.accentInk,
  park: "#12302E",
  parkText: "#6B9B96",
  road: "#1A2742",
  highway: "#2A3A5C",
  highwayText: "#CBD9F2",
  transit: "#1B2A47",
  water: "#0B2536",
  waterText: "#4E7A96"
};

// 兩種主題的 Google 多色登入標誌都保留白底。
export const brandColors = { googleLogoBackground: "#FFFFFF" };

export const radii = { xs: 8, sm: 14, md: 20, lg: 28, pill: 999 };

// 4 的倍數。
export const spacing = { s4: 4, s8: 8, s12: 12, s16: 16, s20: 20, s24: 24, s32: 32 };

export const sizes = {
  stroke: 2, // App 唯一的描邊粗細（商家清單分隔線為 1px）。
  tap: 44, // 可點按元素的最小高度。
  buttonHeight: 52,
  buttonRadius: 26
};

// 在取餐碼、珍珠數字和膠囊形標籤上設為 `maxFontSizeMultiplier`，避免較大的系統字級破壞版面配置。
export const maxFontSizeMultiplier = 1.1;

// 各裝置的中文系統字型不同，只有 400 和 700 字重能穩定區分。
export const typeScale = {
  pearlNumber: { fontSize: 32, lineHeight: 36, fontWeight: "700" },
  amount: { fontSize: 28, lineHeight: 32, fontWeight: "700" }, // 訂單總額、應付金額。
  pickupCode: { fontSize: 52, lineHeight: 60, fontWeight: "700" },
  screenTitle: { fontSize: 24, lineHeight: 32, fontWeight: "700" },
  sectionTitle: { fontSize: 17, lineHeight: 24, fontWeight: "700" },
  price: { fontSize: 18, lineHeight: 24, fontWeight: "700" },
  loginAction: { fontSize: 20, lineHeight: 28, fontWeight: "700" },
  button: { fontSize: 16, lineHeight: 22, fontWeight: "700" },
  body: { fontSize: 15, lineHeight: 23, fontWeight: "400" },
  bodyDense: { fontSize: 14, lineHeight: 20, fontWeight: "400" }, // 商家畫面。
  label: { fontSize: 12, lineHeight: 16, fontWeight: "700" },
  caption: { fontSize: 12, lineHeight: 17, fontWeight: "400" }
};
