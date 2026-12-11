-- 商家在取餐核銷畫面原本只看到訂單 UUID，難以分辨同一團購或不同團購的訂單。
-- activity_seq 代表該門市第幾團，order_seq 代表該團第幾筆訂單。App 將兩者組成 A12-03 之類的簡短顯示碼。

ALTER TABLE group_buy_activities ADD COLUMN activity_seq integer;
ALTER TABLE orders ADD COLUMN order_seq integer;

UPDATE group_buy_activities
SET activity_seq = backfill.seq
FROM (
  SELECT id, ROW_NUMBER() OVER (PARTITION BY store_id ORDER BY created_at, id) AS seq
  FROM group_buy_activities
) backfill
WHERE group_buy_activities.id = backfill.id;

UPDATE orders
SET order_seq = backfill.seq
FROM (
  SELECT id, ROW_NUMBER() OVER (PARTITION BY activity_id ORDER BY submitted_at, id) AS seq
  FROM orders
) backfill
WHERE orders.id = backfill.id;

ALTER TABLE group_buy_activities ALTER COLUMN activity_seq SET NOT NULL;
ALTER TABLE orders ALTER COLUMN order_seq SET NOT NULL;
