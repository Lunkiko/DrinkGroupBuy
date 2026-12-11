"use strict";

// 一次性產生靜態杯形地圖標記圖片（mobile/src/assets/mapPins/*.png）。
// react-native-maps 的自訂標記內容會先把 View 擷取為點陣圖。在部分 Android／Fabric 裝置上，不論 tracksViewChanges 如何設定，
// 這種做法都會顯示空白，詳見 LiveMapScreen.native.jsx。預先產生圖片並透過 Marker 的 `image` 屬性傳入，就可以略過擷取步驟。
// 下方的尺寸和色彩手動取自 MapOverlayParts.jsx 的 MapCupPin 和 theme/tokens.js（淺色與深色主題的 colors.accent／colors.page）。
// 來源有變更時，請重新執行 `node scripts/generate-map-cup-pins.js`。

const path = require("node:path");
const sharp = require("sharp");

const THEMES = {
  light: { accent: "#2563EB", page: "#FFFFFF" },
  dark: { accent: "#60A5FA", page: "#0B1220" }
};

const VARIANTS = {
  idle: { pin: 28, pinH: 40, face: 28, tail: 12, tailBottom: 4 },
  selected: { pin: 34, pinH: 47, face: 34, tail: 14, tailBottom: 5 }
};

// 內部元素（吸管、杯蓋、杯身、反光）沿用 MapOverlayParts.jsx 中明寫的像素值。
// 該檔只有 cupPin／cupPinTail／cupPinFace 在 "Selected" 狀態下有不同尺寸。
function buildSvg({ accent, page }, { pin, pinH, face, tail, tailBottom }) {
  const tailCx = pin / 2;
  const tailCy = pinH - tailBottom - tail / 2;
  const faceR = face / 2 - 1; // 描邊寬度為 2，中心對準方框邊緣，比照 React Native 的 border-box。
  const lidW = 15;
  const lidX = (face - lidW) / 2;
  const bodyW = 11;
  const bodyH = 13;
  const bodyX = (face - bodyW) / 2;
  const bodyFreeV = face - (bodyH + 9); // 加 9 等同於 cupBody 的 marginTop。
  const bodyY = bodyFreeV / 2 + 9;
  const hlW = 4;
  const hlH = 6;
  const hlX = bodyX + (bodyW - hlW) / 2;
  const hlY = bodyY + (bodyH - hlH) / 2;
  const strawCx = 15 + 3;
  const strawCy = 4 + 1;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${pin}" height="${pinH}" viewBox="0 0 ${pin} ${pinH}">
    <rect x="${tailCx - tail / 2}" y="${tailCy - tail / 2}" width="${tail}" height="${tail}"
      fill="${page}" stroke="${accent}" stroke-width="2"
      transform="rotate(45 ${tailCx} ${tailCy})" />
    <circle cx="${pin / 2}" cy="${face / 2}" r="${faceR}" fill="${page}" stroke="${accent}" stroke-width="2" />
    <rect x="15" y="4" width="6" height="2" rx="1" fill="${accent}"
      transform="rotate(-18 ${strawCx} ${strawCy})" />
    <rect x="${lidX}" y="9" width="${lidW}" height="2" rx="1" fill="${accent}" />
    <rect x="${bodyX}" y="${bodyY}" width="${bodyW}" height="${bodyH}" rx="2" fill="${accent}" />
    <rect x="${hlX}" y="${hlY}" width="${hlW}" height="${hlH}" rx="2" fill="${page}" />
  </svg>`;
}

async function main() {
  const outDir = path.join(__dirname, "..", "src", "assets", "mapPins");
  for (const [themeName, theme] of Object.entries(THEMES)) {
    for (const [variantName, variant] of Object.entries(VARIANTS)) {
      const svg = buildSvg(theme, variant);
      const name = `cupPin-${themeName}-${variantName}`;
      // 提供 @1x／@2x／@3x，讓 React Native 自動選用對應螢幕像素密度的圖片，與其他 React Native 靜態圖片資源相同。
      for (const density of [1, 2, 3]) {
        const suffix = density === 1 ? "" : `@${density}x`;
        const outPath = path.join(outDir, `${name}${suffix}.png`);
        await sharp(Buffer.from(svg), { density: 72 * density })
          .resize(variant.pin * density, variant.pinH * density)
          .png()
          .toFile(outPath);
        console.log(`Wrote ${outPath}`);
      }
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
