-- 商家新開團時若選擇通知附近顧客，後端可用這些資料找出附近的裝置。
-- 每次開啟 App 只回報一次位置（見 mobile/src/utils/pushNotifications.js）。
-- 獨立的 location_updated_at 讓查詢能排除過期位置，因為 push_tokens.updated_at 每次重新登記權杖都會更新，即使沒有一併回傳新位置。

ALTER TABLE push_tokens ADD COLUMN latitude double precision;
ALTER TABLE push_tokens ADD COLUMN longitude double precision;
ALTER TABLE push_tokens ADD COLUMN location_updated_at timestamptz;

CREATE INDEX push_tokens_location_idx ON push_tokens (latitude, longitude) WHERE latitude IS NOT NULL;
