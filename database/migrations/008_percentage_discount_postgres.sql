-- 將「滿 N 杯折 X 元」的固定金額級距改成「滿 N 杯打 M 折」的百分比級距。
-- 依 2026-09-18 的產品決策，移除舊的 discount_amount 語意與遷移 003 的整團每杯無條件捨去分攤方式
-- （discount_per_cup、allocated_discount_amount、undistributed_discount_amount）。
-- 新的逐筆訂單百分比折扣算法見 docs/payment-rules-and-flow.md。
--
-- 前置條件：執行前須刪除所有 group_buy_activities 及其關聯資料（promotion_tiers、orders、activity_settlements 等），
-- 例如 TRUNCATE TABLE group_buy_activities CASCADE;。若資料仍在，舊固定金額級距會被新版程式當成折扣百分比。
-- 下方的防護會在清理未完成時中止遷移並報錯。

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM promotion_tiers LIMIT 1) THEN
    RAISE EXCEPTION 'promotion_tiers is not empty; delete all group_buy_activities before running migration 008';
  END IF;
  IF EXISTS (SELECT 1 FROM activity_settlements LIMIT 1) THEN
    RAISE EXCEPTION 'activity_settlements is not empty; delete all group_buy_activities before running migration 008';
  END IF;
END $$;

-- promotion_tiers 將固定新台幣折扣 discount_amount 改成折抵百分比 discount_percent（1 至 99）。
ALTER TABLE promotion_tiers
  DROP COLUMN discount_amount,
  ADD COLUMN discount_percent integer NOT NULL CHECK (discount_percent BETWEEN 1 AND 99);

-- activity_settlements 移除遷移 003 的整團每杯折扣分攤快照，因為每筆訂單依自己的 original_amount 計算折扣。
-- discount_amount 改名為 total_discount_amount，表示各訂單折扣加總。
-- 另外新增 discount_percent，保存實際套用的級距折抵百分比。
ALTER TABLE activity_settlements
  DROP CONSTRAINT activity_settlements_discount_total_consistent,
  DROP CONSTRAINT activity_settlements_discount_allocation_consistent,
  DROP CONSTRAINT activity_settlements_discount_per_cup_nonnegative,
  DROP CONSTRAINT activity_settlements_allocated_discount_nonnegative,
  DROP CONSTRAINT activity_settlements_undistributed_discount_nonnegative,
  DROP COLUMN discount_per_cup,
  DROP COLUMN allocated_discount_amount,
  DROP COLUMN undistributed_discount_amount;

ALTER TABLE activity_settlements
  RENAME COLUMN discount_amount TO total_discount_amount;

ALTER TABLE activity_settlements
  ADD COLUMN discount_percent integer
    CHECK (discount_percent IS NULL OR discount_percent BETWEEN 1 AND 99);
