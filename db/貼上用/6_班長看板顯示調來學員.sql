-- 2026-12-02 班長看板顯示「今天調來的學員」：貼到 Supabase SQL Editor 執行（可重複執行）
-- 內容 = get_class_view 完整定義（多回傳 transfers_in）；簽章沒變，權限不用重設
-- 主檔：db/rpc_views.sql

CREATE OR REPLACE FUNCTION get_class_view(p_member_db_id bigint)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_member_id text;
  v_class_ref bigint;
  v_role      text;
  v_today     date := (now() AT TIME ZONE 'Asia/Taipei')::date;
BEGIN
  SELECT member_id, class_ref INTO v_member_id, v_class_ref
  FROM members WHERE id = p_member_db_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION '查無學員（id=%）', p_member_db_id;
  END IF;

  SELECT role INTO v_role
  FROM assignments
  WHERE member_id = v_member_id AND class_ref = v_class_ref;

  IF v_role IS NULL OR v_role <> '班長' THEN
    RAISE EXCEPTION '此學員（id=%）未被指派為班長', p_member_db_id;
  END IF;

  -- 2026-12-02 多回傳 transfers_in（今天調來本班的學員），供班長看板顯示。
  -- ⚠️ 子查詢與 get_today_rollcall（db/rpc_rollcall.sql）的 transfers_in 完全相同，改一邊要記得改另一邊。
  -- 不改 _members_with_marks（get_group_view 學長看板也共用）。
  RETURN _members_with_marks(v_class_ref, NULL)
    || jsonb_build_object('transfers_in', (
      SELECT COALESCE(jsonb_agg(
        jsonb_build_object(
          'member_name',     m3.name,
          'dharma_name',     m3.dharma_name,
          'from_class_name', c3.class_name,
          'status',          t.status,
          'attended_at',     t.attended_at,
          'late_mark',       t.late_mark
        ) ORDER BY (t.status = '已登記') DESC, t.attended_at, m3.name
      ), '[]'::jsonb)
      FROM transfers t
      JOIN members  m3 ON m3.id = t.member_ref
      JOIN sessions s3 ON s3.id = t.from_session_ref
      JOIN classes  c3 ON c3.id = s3.class_ref
      WHERE t.to_class_ref = v_class_ref
        AND t.to_date = v_today
    ));
END;
$$;
