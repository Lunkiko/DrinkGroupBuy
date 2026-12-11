-- 新增商家自助申請。這是專案第一個可在執行階段新增 merchants、stores、merchant_users 與 user_roles 資料的流程，
-- 原先這些資料只由種子資料建立。審核流程見 backend/merchants/merchantApplicationService.js。
--
-- 依產品決策，申請表只收集自由填寫的地址。管理員核准時將座標手動寫入 stores.latitude/longitude。
-- 此版本不整合地址轉座標服務。

CREATE TABLE merchant_applications (
  id text PRIMARY KEY,
  applicant_firebase_uid text NOT NULL,
  applicant_email text,
  applicant_display_name text,
  contact_phone text NOT NULL,
  store_name text NOT NULL,
  address text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  reviewed_by_user_id text REFERENCES users(id),
  reviewed_at timestamptz,
  rejection_reason text,
  resulting_merchant_id text REFERENCES merchants(id),
  resulting_store_id text REFERENCES stores(id),
  resulting_user_id text REFERENCES users(id),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL
);

CREATE INDEX idx_merchant_applications_status ON merchant_applications(status, created_at DESC);

-- 作用與 004 的 idx_refund_requests_pending_per_capture 相同。
-- 由資料庫保證同一申請人在申請待審期間無法重複送出，避免同時請求穿過先查詢再新增的檢查。
CREATE UNIQUE INDEX idx_merchant_applications_pending_per_applicant
ON merchant_applications(applicant_firebase_uid)
WHERE status = 'pending';
