# DrinkGroupBuy

DrinkGroupBuy 是 Android-first 的手搖飲團購系統。行動端使用 React Native 與 Expo，後端使用 Node.js HTTP API，主要資料庫為 PostgreSQL。正式登入方向是 Firebase Authentication 與 Google 登入；付款流程整合 LINE Pay 分離式請款，開發與測試時請使用 sandbox 或 mock。

## 專案結構

- `mobile/`：React Native + Expo App
- `backend/`：Node.js API、認證、訂單、團購、付款與後台功能
- `database/`：PostgreSQL schema、migration 與開發用假資料
- `scripts/`：測試、資料庫與本機開發所需的 JavaScript 工具

## 需求

- Node.js 24
- npm
- PostgreSQL 16（需要執行真實資料庫測試時）
- Android Studio／Expo 開發環境（需要執行 Android App 時）

## 安裝

```powershell
npm ci
npm --prefix mobile ci
Copy-Item .env.example .env
Copy-Item mobile/.env.example mobile/.env
```

環境範例只包含 placeholder。請自行填入本機 Firebase、PostgreSQL 與 LINE Pay sandbox 設定，不要提交真實密碼、service account 或金鑰。

## 執行

啟動 Backend：

```powershell
npm start
```

啟動 Expo Web 預覽：

```powershell
npm run mobile:web
```

啟動 Android：

```powershell
npm run mobile:android
```

## 測試

```powershell
npm test
npm run check:sql-safety
npm run test:db
```

`npm run test:db` 使用一次性 PostgreSQL schema，不應連到正式資料庫。公開版本不包含部署憑證、正式環境設定、內部進度或 AI 開發工具資料。

