-- ============================================================
-- 更新 2026-12-15（民國115年12月15日）：後台「立即同步」「稽核比對」按鈕的權限
--
-- 後台用管理員帳號登入（authenticated 身分），原本只開放給書籤／排程（anon）的
-- 三支函式要加開給 authenticated。函式本身不改。義工櫃台走 anon，不受影響。
-- 主檔：db/grant_rpc.sql（已同步）；db/full_setup_all_in_one.sql 已同步。
-- 使用方式：整份貼到 Supabase 的 SQL Editor 按 Run，可重複執行。
-- ============================================================

GRANT EXECUTE ON FUNCTION get_class_audit_snapshot(bigint)                  TO authenticated;
GRANT EXECUTE ON FUNCTION auto_bind_class_id(bigint, text)                  TO authenticated;
GRANT EXECUTE ON FUNCTION ingest_kiosk_attendance(text, date, jsonb, jsonb) TO authenticated;

-- 檢查（只查詢）：下方應列出 3 列，每列 grantee = authenticated
SELECT routine_name, grantee, privilege_type
FROM information_schema.routine_privileges
WHERE routine_schema = 'public'
  AND routine_name IN ('get_class_audit_snapshot', 'auto_bind_class_id', 'ingest_kiosk_attendance')
  AND grantee = 'authenticated'
ORDER BY routine_name;
