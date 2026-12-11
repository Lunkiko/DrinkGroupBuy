-- 記錄訂單已收到「飲料尚未領取、取餐即將截止」的提醒。
-- 即使排程（backend/pickup/expirationService.js）約每 30 秒執行一次且有多個 App 執行個體，
-- 同一筆訂單仍最多收到一次。
--
-- NULL 表示尚未發送提醒。排程用一次 UPDATE ... WHERE pickup_reminder_sent_at IS NULL ... RETURNING 取得發送資格，藉此避免重複。
-- 欄位可為 NULL，沒有預設值或 CHECK 約束，既有資料和查詢不受影響。
ALTER TABLE orders
  ADD COLUMN pickup_reminder_sent_at timestamptz;
