-- LINE Pay 多頻道帳戶（2026-10-22）。每間門市可有自己的付款服務商憑證，免用全平台共用的 LINE_PAY_CHANNEL_ID/SECRET。
-- 本遷移只新增資料表。backend/payments/linePayService.js 會在呼叫 LINE Pay 前找出門市的帳戶。
-- 長期收款方式見 docs/payment-rules-and-flow.md。
--
-- 唯一鍵為 (store_id, provider)，每間門市對每個付款服務商可有一筆。
-- 日後若要讓 'line_pay' 與 'mock_line_pay' 並存，或新增信用卡服務商，無須變更結構。
--
-- channel_secret 在本表以明文保存，目前只允許模擬帳戶。
-- 若將來要保存真實 LINE Pay 機密，須先加密欄位或改用機密管理服務。

CREATE TABLE store_payment_accounts (
  id text PRIMARY KEY,
  store_id text NOT NULL REFERENCES stores(id),
  provider text NOT NULL CHECK (provider IN ('line_pay', 'mock_line_pay')),
  channel_id text NOT NULL,
  channel_secret text NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT store_payment_accounts_store_provider_unique UNIQUE (store_id, provider)
);

-- 每次呼叫 LINE Pay 都會查詢該門市在對應付款服務商的有效帳戶。
CREATE INDEX idx_store_payment_accounts_store_active
  ON store_payment_accounts(store_id, provider)
  WHERE status = 'active';
