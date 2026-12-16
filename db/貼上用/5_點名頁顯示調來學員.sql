-- 2026-12-01 點名頁顯示「今天調來的學員」：貼到 Supabase SQL Editor 執行（可重複執行）
-- 內容 = get_today_rollcall 完整定義（多回傳 transfers_in）；簽章沒變，權限不用重設
-- 主檔：db/rpc_rollcall.sql

CREATE OR REPLACE FUNCTION get_today_rollcall(p_member_db_id bigint)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_member_id text;
  v_class_ref bigint;
  v_class     RECORD;
  v_today     date := (now() AT TIME ZONE 'Asia/Taipei')::date;
  v_session   RECORD;
  v_result    jsonb;
BEGIN
  SELECT member_id, class_ref INTO v_member_id, v_class_ref
  FROM members WHERE id = p_member_db_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION '查無學員（id=%）', p_member_db_id;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM assignments
    WHERE member_id = v_member_id AND class_ref = v_class_ref AND role = '點名'
  ) THEN
    RAISE EXCEPTION '此學員（id=%）未被指派為點名', p_member_db_id;
  END IF;

  SELECT class_name INTO v_class FROM classes WHERE id = v_class_ref;

  SELECT id, is_held INTO v_session
  FROM sessions WHERE class_ref = v_class_ref AND date = v_today;

  SELECT jsonb_build_object(
    'class_name',   v_class.class_name,
    'session_date', v_today,
    'has_session',  FOUND,
    'is_held',      COALESCE(v_session.is_held, false),
    'members', (
      SELECT COALESCE(jsonb_agg(
        jsonb_build_object(
          'id',          m.id,
          'member_id',   m.member_id,
          'name',        m.name,
          'dharma_name', m.dharma_name,
          'group_id',    m.group_id,
          'group_num',   m.group_num,
          'mark', (
            SELECT a.mark FROM attendance a
            WHERE a.member_ref = m.id AND a.session_ref = v_session.id
          )
        ) ORDER BY m.group_id, m.group_num, m.name
      ), '[]'::jsonb)
      FROM members m
      WHERE m.class_ref = v_class_ref AND m.status = '在學'
    ),
    -- 全班補課完成清單（不分組別），依完成日期新到舊排序，供點名的人對照紙本紀錄
    'makeup_completions', (
      SELECT COALESCE(jsonb_agg(
        jsonb_build_object(
          'member_name',    m2.name,
          'session_date',   s2.date,
          'completed_date', mk.completed_date,
          'mark',           a2.mark
        ) ORDER BY mk.completed_date DESC NULLS LAST, s2.date DESC
      ), '[]'::jsonb)
      FROM makeups mk
      JOIN members  m2 ON m2.id = mk.member_ref
      JOIN sessions s2 ON s2.id = mk.session_ref
      JOIN attendance a2 ON a2.member_ref = mk.member_ref AND a2.session_ref = mk.session_ref
      WHERE m2.class_ref = v_class_ref
        AND m2.status = '在學'
        AND mk.status = '已完成'
        AND a2.mark IN ('M', 'ML')
    ),
    -- 今天從別班調來本班上課的學員（日夜補）。獨立一個 key，不併入 members，
    -- 避免影響報到／未到人數統計
    -- ⚠️ 同一段子查詢也寫在 get_class_view（db/rpc_views.sql，班長看板），改一邊要記得改另一邊。
    'transfers_in', (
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
    )
  ) INTO v_result;

  RETURN v_result;
END;
$$;
