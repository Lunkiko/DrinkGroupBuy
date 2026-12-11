-- 每日打烊時間用 24 小時制 "HH:MM" 表示。NULL 代表全天營業或尚未設定。
-- 商家設定取餐開始時間時，整段 3 小時取餐時段（backend/pickup/pickupWindow.js）須在打烊前結束。
ALTER TABLE stores
  ADD COLUMN pickup_closing_time text
  CHECK (pickup_closing_time IS NULL OR pickup_closing_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');
