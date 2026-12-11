-- 儲存 Expo 推播權杖，讓後端能透過 Expo 推播服務通知顧客成團或飲料已可取餐。
--
-- 用 UNIQUE(expo_push_token) 識別推播目標。權杖對應實體裝置上的 App 安裝。
-- 若同一裝置改由另一位使用者登入，寫入時會改綁 user_id，避免殘留的舊紀錄把通知送給錯的人。

CREATE TABLE push_tokens (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id),
  expo_push_token text NOT NULL,
  platform text NOT NULL CHECK (platform IN ('ios', 'android')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (expo_push_token)
);

CREATE INDEX push_tokens_user_id_idx ON push_tokens (user_id);
