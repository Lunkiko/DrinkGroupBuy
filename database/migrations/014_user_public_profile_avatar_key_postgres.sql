-- 在顧客公開個人資料新增頭像鍵值。

ALTER TABLE user_public_profiles
RENAME COLUMN avatar_color TO avatar_key;
