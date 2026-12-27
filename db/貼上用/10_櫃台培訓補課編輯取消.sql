-- ============================================================
-- 更新 2026-12-21（民國115年12月21日）：義工櫃台可以編輯、取消培訓補課
--
-- 用途：櫃台「今日培訓補課」與「未來預約補課」的培訓補課，新增「編輯」「取消登記」按鈕。
--   1. kiosk_edit_training_makeup：改預約日期、時間、耳機、備註（不能換堂次）；
--      已完成、或學員正在到場中，不能改。新時間一樣檢查「不能是過去」與「開放補課時段」。
--   2. kiosk_cancel_training_makeup：只有「待補課」且從沒到場過的才能取消。
--   3. kiosk_get_upcoming_registrations：培訓補課多帶耳機、備註，編輯框才有原值。
-- ⚠️ 執行前請確認第 9 號（資料庫版本號）已執行過。
-- 使用方式：整份貼到 Supabase 的 SQL Editor 按 Run，可重複執行。
-- （主檔：db/rpc_07_training.sql、db/rpc_06_kiosk.sql、db/grant_rpc.sql；
--   db/full_setup_all_in_one.sql 已包含，新安裝不用另外跑）
-- ============================================================

-- ── kiosk_edit_training_makeup（2026-12-21 新增：櫃台編輯培訓補課）────────
-- 只改預約日期、時間、耳機、備註；不能換堂次（要換請取消後重新登記）。
-- 已完成不能改；正在到場中（按了出席還沒結案）也先不能改，避免改到一半。
CREATE OR REPLACE FUNCTION kiosk_edit_training_makeup(
  p_staff_id           bigint,
  p_training_makeup_id bigint,
  p_planned_date       date DEFAULT NULL,
  p_planned_slot       text DEFAULT NULL,
  p_earphone           bool DEFAULT NULL,
  p_note               text DEFAULT NULL
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE v_status text;
BEGIN
  PERFORM _kiosk_verify_staff(p_staff_id);

  SELECT status INTO v_status FROM training_makeups WHERE id = p_training_makeup_id;
  IF v_status IS NULL THEN
    RAISE EXCEPTION '查無此培訓補課登記';
  END IF;
  IF v_status <> '待補課' THEN
    RAISE EXCEPTION '此筆培訓補課已完成，無法編輯';
  END IF;
  IF EXISTS (
    SELECT 1 FROM training_makeup_attendances
     WHERE training_makeup_ref = p_training_makeup_id AND departed_at IS NULL
  ) THEN
    RAISE EXCEPTION '學員目前到場中，請先按「此堂課尚未補完」或「補課完成」再編輯';
  END IF;

  PERFORM _validate_training_timing(p_planned_date, p_planned_slot);

  UPDATE training_makeups SET
    planned_date = p_planned_date,
    planned_slot = p_planned_slot,
    earphone     = p_earphone,
    note         = NULLIF(btrim(COALESCE(p_note, '')), '')
  WHERE id = p_training_makeup_id;

  RETURN '{"ok":true}'::jsonb;
END;
$$;

-- ── kiosk_cancel_training_makeup（2026-12-21 新增：櫃台取消培訓補課登記）───
-- 比照 kiosk_cancel_makeup：只有「待補課」且從沒到場過的才能取消，其餘請洽後台。
CREATE OR REPLACE FUNCTION kiosk_cancel_training_makeup(p_staff_id bigint, p_training_makeup_id bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE v_status text;
BEGIN
  PERFORM _kiosk_verify_staff(p_staff_id);

  SELECT status INTO v_status FROM training_makeups WHERE id = p_training_makeup_id;
  IF v_status IS NULL THEN
    RAISE EXCEPTION '查無此培訓補課登記';
  END IF;
  IF v_status <> '待補課' THEN
    RAISE EXCEPTION '此筆培訓補課已完成，不能取消';
  END IF;
  IF EXISTS (
    SELECT 1 FROM training_makeup_attendances WHERE training_makeup_ref = p_training_makeup_id
  ) THEN
    RAISE EXCEPTION '已有到場紀錄，請洽後台處理';
  END IF;

  DELETE FROM training_makeups WHERE id = p_training_makeup_id;

  RETURN '{"ok":true}'::jsonb;
END;
$$;

CREATE OR REPLACE FUNCTION kiosk_get_upcoming_registrations(p_staff_id bigint, p_days_ahead int DEFAULT 7)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_today date := (now() AT TIME ZONE 'Asia/Taipei')::date;
BEGIN
  PERFORM _kiosk_verify_staff(p_staff_id);

  RETURN jsonb_build_object(
    'transfers', (
      SELECT COALESCE(jsonb_agg(
        jsonb_build_object(
          'transfer_id',     t.id,
          'member_name',     m.name,
          'from_class_name', fc.class_name,
          'to_class_name',   tc.class_name,
          'to_date',         t.to_date,
          'note',            t.note
        ) ORDER BY t.to_date, m.name
      ), '[]'::jsonb)
      FROM transfers t
      JOIN members  m  ON m.id  = t.member_ref
      JOIN sessions s  ON s.id  = t.from_session_ref
      JOIN classes  fc ON fc.id = s.class_ref
      JOIN classes  tc ON tc.id = t.to_class_ref
      WHERE t.status = '已登記'
        AND t.to_date >= v_today
        AND t.to_date <= v_today + p_days_ahead
    ),
    'makeups', (
      SELECT COALESCE(jsonb_agg(
        jsonb_build_object(
          'makeup_id',    mk.id,
          'member_name',  m.name,
          'member_id',    m.member_id,
          'class_name',   c.class_name,
          'session_ref',  mk.session_ref,
          'session_date', s.date,
          'planned_date', mk.planned_date,
          'planned_slot', mk.planned_slot,
          'earphone',     mk.earphone,
          'note',         mk.note,
          'type',         '補課'
        ) ORDER BY mk.planned_date, mk.planned_slot, m.name
      ), '[]'::jsonb)
      FROM makeups mk
      JOIN members m  ON m.id  = mk.member_ref
      JOIN classes c  ON c.id  = m.class_ref
      JOIN sessions s ON s.id  = mk.session_ref
      WHERE mk.status = '待補課'
        AND mk.planned_date >= v_today
        AND mk.planned_date <= v_today + p_days_ahead
    ),
    'training_makeups', (
      SELECT COALESCE(jsonb_agg(
        jsonb_build_object(
          'training_makeup_id', tm.id,
          'member_name',        m.name,
          'class_name',         tc.name,
          'session_date',       ts.session_date,
          'planned_date',       tm.planned_date,
          'planned_slot',       tm.planned_slot,
          'earphone',           tm.earphone,
          'note',               tm.note,
          'type',                '培訓補課'
        ) ORDER BY tm.planned_date, tm.planned_slot, m.name
      ), '[]'::jsonb)
      FROM training_makeups tm
      JOIN training_sessions ts ON ts.id = tm.training_session_ref
      JOIN training_classes  tc ON tc.id = ts.class_ref
      JOIN members           m  ON m.id  = tm.member_ref
      WHERE tm.status = '待補課'
        AND tm.planned_date >= v_today
        AND tm.planned_date <= v_today + p_days_ahead
    )
  );
END;
$$;
REVOKE EXECUTE ON FUNCTION kiosk_get_upcoming_registrations(bigint, int) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION kiosk_get_upcoming_registrations(bigint, int) TO anon;

REVOKE EXECUTE ON FUNCTION kiosk_edit_training_makeup(bigint, bigint, date, text, bool, text)  FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION kiosk_cancel_training_makeup(bigint, bigint)                         FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION kiosk_edit_training_makeup(bigint, bigint, date, text, bool, text)  TO anon;
GRANT  EXECUTE ON FUNCTION kiosk_cancel_training_makeup(bigint, bigint)                         TO anon;

SELECT set_db_version(10) AS 目前資料庫版本號;
