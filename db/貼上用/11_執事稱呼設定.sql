-- ============================================================
-- 更新 2026-12-22（民國115年12月22日）：執事稱呼可在後台設定
--
-- 用途：有的精舍把「班長」叫「總學員長」、把「學長」叫「學員長」。
--   1. settings 加兩欄 role_label_class_leader（預設「班長」）、role_label_group_leader（預設「學長」）。
--   2. 新增 get_role_labels()：給各頁讀稱呼換字（學員頁、看板不用後台登入也讀得到）。
--   系統內部身分代號、權限判斷、舊資料完全不動；不改設定的精舍畫面跟原本一樣。
--   設定位置：後台「角色指派」頁最上面的「執事稱呼」（12/22 晚上從「補課規定設定」搬過去）。
-- ⚠️ 執行前請確認第 9 號（資料庫版本號）、第 10 號都已執行過。
-- 使用方式：整份貼到 Supabase 的 SQL Editor 按 Run，可重複執行。
-- （主檔：db/rpc_04a_makeup_rules.sql、db/grant_rpc.sql；
--   db/full_setup_all_in_one.sql 已包含，新安裝不用另外跑）
-- ============================================================

ALTER TABLE settings ADD COLUMN IF NOT EXISTS role_label_class_leader TEXT NOT NULL DEFAULT '班長'
  CHECK (char_length(btrim(role_label_class_leader)) BETWEEN 1 AND 10);
ALTER TABLE settings ADD COLUMN IF NOT EXISTS role_label_group_leader TEXT NOT NULL DEFAULT '學長'
  CHECK (char_length(btrim(role_label_group_leader)) BETWEEN 1 AND 10);

-- ── get_role_labels（2026-12-22 新增：各精舍對「班長」「學長」的稱呼，anon 可呼叫）──
-- 只回傳顯示用的字；系統內部身分代號一律維持 '班長'／'學長'。前端 ui/role_labels.js 讀這支換字。
CREATE OR REPLACE FUNCTION get_role_labels()
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
  SELECT jsonb_build_object(
    'class_leader', COALESCE(NULLIF(btrim((SELECT role_label_class_leader FROM settings WHERE class_ref IS NULL LIMIT 1)), ''), '班長'),
    'group_leader', COALESCE(NULLIF(btrim((SELECT role_label_group_leader FROM settings WHERE class_ref IS NULL LIMIT 1)), ''), '學長')
  );
$$;

REVOKE EXECUTE ON FUNCTION get_role_labels() FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION get_role_labels() TO anon, authenticated;

SELECT set_db_version(11) AS 目前資料庫版本號;
