-- 方案 B 為商家自行登記退款（2026-10-21）。由商家和顧客自行完成退款，後端只記錄商家回報結果，無須呼叫付款服務商。
-- refund_requests 和 payment_refunds 用於等待付款服務商回覆（pending → approved/refunded）。
-- 本表一寫入就是已發生的退款紀錄。獨立建表可保留仍在處理既有管理員審核案件的 pending/approved/rejected 流程。
-- 完整規則見 docs/payment-rules-and-flow.md 的「退款」一節。
--
-- 一筆訂單可有多筆部分退款，所有目前為 active 的退款加總不得超過 orders.final_amount。
-- 由應用程式在同一交易內鎖定訂單資料列再驗證，沿用 refundRequestService.js 的方式。
-- CHECK 約束只看本次寫入的單筆資料，無法計算該訂單其他退款。
--
-- 冪等鍵依商家區分，使用 UNIQUE (marked_by_user_id, idempotency_key)。
-- refund_requests.idempotency_key 採全域唯一，2026-10-21 的安全審查發現不同商家可能撞鍵，導致每次查詢後都須重新驗證資料歸屬。
-- 此處以唯一鍵範圍防止跨商家碰撞，見 docs/AI-security-review-log.md。

CREATE TABLE merchant_refund_marks (
  id text PRIMARY KEY,
  order_id text NOT NULL REFERENCES orders(id),
  store_id text NOT NULL REFERENCES stores(id),
  marked_by_user_id text NOT NULL REFERENCES users(id),
  amount integer NOT NULL CHECK (amount > 0),
  reason text NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  idempotency_key text NOT NULL,
  revoked_at timestamptz,
  revoked_by_user_id text REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT merchant_refund_marks_idempotency_key_unique UNIQUE (marked_by_user_id, idempotency_key),
  -- 讓資料庫獨立保證狀態與撤銷欄位一致。
  CONSTRAINT merchant_refund_marks_revoked_fields_consistent CHECK (
    (status = 'revoked') = (revoked_at IS NOT NULL)
    AND (status = 'revoked') = (revoked_by_user_id IS NOT NULL)
  ),
  -- 此 CHECK 只維護資料完整性，保證紀錄的撤銷時間在 24 小時內。
  -- 使用者當下是否仍有權撤銷，須由應用程式在請求時依目前時間驗證，因為 CHECK 約束無法引用當下的系統時間。
  CONSTRAINT merchant_refund_marks_revoked_within_window CHECK (
    revoked_at IS NULL OR revoked_at <= created_at + interval '24 hours'
  )
);

-- 新增退款標記的金額驗證與每次統計查詢都會計算訂單目前的有效退款總額。
-- 索引只涵蓋有效資料列，這些查詢便可略過已撤銷的歷史紀錄。
CREATE INDEX idx_merchant_refund_marks_order_active
  ON merchant_refund_marks(order_id)
  WHERE status = 'active';

CREATE INDEX idx_merchant_refund_marks_store ON merchant_refund_marks(store_id, status);
