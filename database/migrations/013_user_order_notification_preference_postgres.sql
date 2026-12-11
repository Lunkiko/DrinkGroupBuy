-- 新增各使用者的訂單通知偏好。

ALTER TABLE users
ADD COLUMN order_notifications_enabled boolean NOT NULL DEFAULT true;
