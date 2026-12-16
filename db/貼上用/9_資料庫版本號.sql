-- ============================================================
-- 更新 2026-12-15（民國115年12月15日）：資料庫版本號
--
-- 用途：記錄這個資料庫「已經執行到第幾號修正檔」。後台打開時會比對網站需要的號碼，
--       資料庫比較舊就在頁首顯示黃色提醒，避免各精舍自動更新網站後，漏了資料庫修正。
-- 規則：之後每一支 db/貼上用/ 修正檔，最後都要加一行 SELECT set_db_version(該檔號碼);
--       號碼只會往上調，重複執行舊的修正檔不會讓號碼倒退。
-- ⚠️ 執行前請確認第 1～8 號都已執行過（或是用 12/15 之後的 full_setup 安裝），
--    本檔會把號碼直接設為 9。
-- 使用方式：整份貼到 Supabase 的 SQL Editor 按 Run，可重複執行。
-- （db/full_setup_all_in_one.sql 已包含，新安裝不用另外跑）
-- ============================================================

CREATE TABLE IF NOT EXISTS app_db_version (
  id         int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  version    int NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO app_db_version (id, version) VALUES (1, 0) ON CONFLICT (id) DO NOTHING;
ALTER TABLE app_db_version ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app_db_version FROM anon, authenticated;

CREATE OR REPLACE FUNCTION get_db_version()
RETURNS int
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT version FROM app_db_version WHERE id = 1;
$$;

CREATE OR REPLACE FUNCTION set_db_version(p_version int)
RETURNS int
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE app_db_version
     SET version = GREATEST(version, p_version), updated_at = now()
   WHERE id = 1
  RETURNING version;
$$;

REVOKE ALL ON FUNCTION get_db_version()     FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION set_db_version(int)  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION get_db_version() TO authenticated;

SELECT set_db_version(9) AS 目前資料庫版本號;
