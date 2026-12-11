-- 015 的 activity_seq 與 order_seq 原本在既有的 FOR UPDATE 資料列鎖內用 COUNT(*) 計算。
-- COUNT 會掃描同一門市的所有歷史團購，或同一團的所有既有訂單，讓持鎖與排隊時間隨筆數增加。
-- 熱門團購截止前湧入訂單時影響最大。改在父資料列上保存計數器後，可用一次 O(1) 的原子 UPDATE 發出下個序號。

ALTER TABLE stores ADD COLUMN next_activity_seq integer NOT NULL DEFAULT 1;
ALTER TABLE group_buy_activities ADD COLUMN next_order_seq integer NOT NULL DEFAULT 1;

UPDATE stores
SET next_activity_seq = backfill.next_seq
FROM (
  SELECT store_id, COALESCE(MAX(activity_seq), 0) + 1 AS next_seq
  FROM group_buy_activities
  GROUP BY store_id
) backfill
WHERE stores.id = backfill.store_id;

UPDATE group_buy_activities
SET next_order_seq = backfill.next_seq
FROM (
  SELECT activity_id, COALESCE(MAX(order_seq), 0) + 1 AS next_seq
  FROM orders
  GROUP BY activity_id
) backfill
WHERE group_buy_activities.id = backfill.activity_id;
