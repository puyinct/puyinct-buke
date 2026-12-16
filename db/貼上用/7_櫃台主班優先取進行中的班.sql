-- ============================================================
-- 更新 2026-12-15（民國115年12月15日）：櫃台「主班」改為優先取進行中的班
--
-- 問題：同一位學員有舊班（已結業）＋新班兩筆在學紀錄時，櫃台查詢固定取最早建立的那筆，
--       結果顯示成舊班（例：某學員顯示已結業的高級班，實際在研經班），
--       日↔夜調班、培訓補課也會記到舊班。
-- 修正：三個櫃台查詢都改成「進行中 → 準備中 → 已結業」的順序挑主班／代表班別。
--       已結業班的缺課仍照常列出可補，不受影響。
--
-- 使用方式：整份貼到 Supabase 的 SQL Editor 按 Run，可重複執行。主檔：db/rpc_06_kiosk.sql（已同步）。
-- （db/full_setup_all_in_one.sql 已同步修改）
-- ============================================================

CREATE OR REPLACE FUNCTION kiosk_lookup_member(p_staff_id bigint, p_member_code text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_member_id  text;
  v_name       text;
  v_primary    RECORD;  -- 第一筆，供頂層 member_db_id/class_name 顯示用
BEGIN
  PERFORM _kiosk_verify_staff(p_staff_id);

  v_member_id := (regexp_match(p_member_code, '\d{9}'))[1];
  IF v_member_id IS NULL THEN
    RETURN '{"found":false,"reason":"無法解析學員編號"}'::jsonb;
  END IF;

  -- 取第一筆（主班）供頂層顯示用
  -- 2026-12-15：同一人有舊班（已結業）＋新班時，原本固定取最早建立的那筆，會挑到已結業的
  -- 舊班（例：某學員櫃台顯示已結業的高級班、實際在研經班），調班／培訓也會記到舊班。
  -- 改成優先取「進行中」班，其次「準備中」，都沒有才退回已結業班（仍可補舊班缺課）。
  SELECT m.id, m.name, m.class_ref INTO v_primary
    FROM members m JOIN classes c ON c.id = m.class_ref
   WHERE m.member_id = v_member_id AND m.status = '在學'
   ORDER BY CASE c.status WHEN '進行中' THEN 0 WHEN '準備中' THEN 1 ELSE 2 END, m.id LIMIT 1;

  IF NOT FOUND THEN
    RETURN '{"found":false,"reason":"查無在學學員"}'::jsonb;
  END IF;

  RETURN jsonb_build_object(
    'found',        true,
    'member_db_id', v_primary.id,   -- 主班 member_db_id（給調班/培訓用）
    'name',         v_primary.name,
    'class_name',   (SELECT class_name FROM classes WHERE id = v_primary.class_ref),
    -- 多班缺堂（每班獨立一筆，含各班 member_db_id）
    'classes', (
      SELECT COALESCE(jsonb_agg(
        jsonb_build_object(
          'member_db_id', m.id,
          'class_ref',    m.class_ref,
          'class_name',   c.class_name,
          'absences', (
            SELECT COALESCE(jsonb_agg(
              jsonb_build_object(
                'session_ref',        a.session_ref,
                'date',               s.date,
                'week_num',           s.week_num,
                'deadline_date',      dl.deadline_date,
                -- 2026-11-20：補到一半（已到場過、且目前沒有到場中、已按過「尚未補完」）不再鎖住，
                -- 可以再勾選一次改約新日期；kiosk_register_makeup 是 ON CONFLICT 更新同一筆，
                -- 到場紀錄不會消失。還沒來過、或正在到場中的，仍維持「已登記」鎖住。
                'already_registered', (mk.status = '待補課' AND (
                    NOT EXISTS (SELECT 1 FROM makeup_attendances ma0 WHERE ma0.makeup_ref = mk.id)
                    OR EXISTS (SELECT 1 FROM makeup_attendances ma1 WHERE ma1.makeup_ref = mk.id AND ma1.departed_at IS NULL)
                )),
                'has_open_attendance', EXISTS (SELECT 1 FROM makeup_attendances ma2 WHERE ma2.makeup_ref = mk.id AND ma2.departed_at IS NULL),
                'makeup_id',          mk.id,
                'planned_date',       mk.planned_date,
                'planned_slot',       mk.planned_slot,
                'earphone',           mk.earphone,
                'note',               mk.note,
                'attend_count',       (SELECT count(*) FROM makeup_attendances ma WHERE ma.makeup_ref = mk.id)
              ) ORDER BY s.date
            ), '[]'::jsonb)
            FROM attendance a
            JOIN sessions s ON s.id = a.session_ref
            LEFT JOIN makeups mk ON mk.member_ref = a.member_ref AND mk.session_ref = a.session_ref
            CROSS JOIN LATERAL (
              -- 2026-07-21 修正：這裡一直停在舊的「週數」公式，跟 2026-07-06 重構27 已經改過的
              -- 「缺課日+40天」對不上——07-15 修調班日期誤擋今天那次，是從更早的舊版本改起，
              -- 不小心把 重構27 這個公式修正蓋掉了，一直沒被發現。改回缺課日+天數，
              -- 跟 register_makeup／kiosk_edit_makeup 等其他地方一致。
              SELECT s.date + COALESCE(st.makeup_deadline_days, 40) AS deadline_date,
                     COALESCE(st.makeup_required_marks, ARRAY['O','LL','A','E','W','X','S1','S2','S3']) AS makeup_required_marks
              FROM settings st WHERE st.class_ref IS NULL LIMIT 1
            ) dl
            WHERE a.member_ref = m.id AND a.mark = ANY (dl.makeup_required_marks)
              AND mk.status IS DISTINCT FROM '已完成'
              AND current_date <= GREATEST(dl.deadline_date, COALESCE(mk.deadline_date, '1970-01-01'::date))
          ),
          -- 本班未上堂次（供調班用）
          'upcoming', (
            SELECT COALESCE(jsonb_agg(
              jsonb_build_object('session_ref', s3.id, 'date', s3.date, 'week_num', s3.week_num) ORDER BY s3.date
            ), '[]'::jsonb)
            FROM sessions s3 WHERE s3.class_ref = m.class_ref AND s3.date >= current_date
          ),
          -- 本班同級別他班（供調班用）
          'targets', (
            SELECT COALESCE(jsonb_agg(
              jsonb_build_object(
                'class_ref',  c2.id, 'class_name', c2.class_name,
                'sessions', (
                  SELECT COALESCE(jsonb_agg(jsonb_build_object('week_num', s2.week_num, 'date', s2.date) ORDER BY s2.week_num), '[]'::jsonb)
                  FROM sessions s2 WHERE s2.class_ref = c2.id
                )
              )
            ), '[]'::jsonb)
            FROM classes c2 WHERE c2.level = c.level AND c2.status = '進行中' AND c2.id <> m.class_ref
          )
        ) ORDER BY CASE c.status WHEN '進行中' THEN 0 WHEN '準備中' THEN 1 ELSE 2 END, m.id   -- 2026-12-15：進行中的班排前面
      ), '[]'::jsonb)
      FROM members m JOIN classes c ON c.id = m.class_ref
      WHERE m.member_id = v_member_id AND m.status = '在學'
    )
  );
END;
$$;

CREATE OR REPLACE FUNCTION kiosk_lookup_member_by_name(p_staff_id bigint, p_name text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_name text := trim(p_name);
  v_ids  text[];
BEGIN
  PERFORM _kiosk_verify_staff(p_staff_id);

  IF v_name = '' THEN
    RETURN '{"found":false,"reason":"請輸入姓名"}'::jsonb;
  END IF;

  SELECT array_agg(DISTINCT m.member_id) INTO v_ids
    FROM members m WHERE m.name ILIKE v_name AND m.status = '在學';

  IF v_ids IS NULL OR array_length(v_ids, 1) = 0 THEN
    RETURN '{"found":false,"reason":"查無在學學員，請確認姓名完整正確，或改用編號查詢"}'::jsonb;
  END IF;

  -- 只有一位（不論該生是不是多班在學）：直接沿用既有編號查詢邏輯回傳完整資料，不重複寫一份
  IF array_length(v_ids, 1) = 1 THEN
    RETURN kiosk_lookup_member(p_staff_id, v_ids[1]);
  END IF;

  -- 撞名（多位不同學員同名同姓）：回傳候選人清單，每人一筆＋一個代表班別，供前端做挑人畫面
  RETURN jsonb_build_object(
    'found', false,
    'multiple', true,
    'candidates', (
      SELECT COALESCE(jsonb_agg(
        jsonb_build_object(
          'member_id',  m.member_id,
          'name',       m.name,
          'class_name', (SELECT class_name FROM classes WHERE id = m.class_ref)
        ) ORDER BY m.member_id
      ), '[]'::jsonb)
      FROM (
        -- 2026-12-15：代表班別優先取進行中的班（同 kiosk_lookup_member 主班規則）
        SELECT DISTINCT ON (m2.member_id) m2.id, m2.member_id, m2.name, m2.class_ref
        FROM members m2 JOIN classes c2 ON c2.id = m2.class_ref
        WHERE m2.member_id = ANY(v_ids) AND m2.status = '在學'
        ORDER BY m2.member_id, CASE c2.status WHEN '進行中' THEN 0 WHEN '準備中' THEN 1 ELSE 2 END, m2.id
      ) m
    )
  );
END;
$$;

CREATE OR REPLACE FUNCTION kiosk_search_members_by_name(p_staff_id bigint, p_query text, p_limit int DEFAULT 15)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_query text := trim(p_query);
  v_limit int  := LEAST(GREATEST(COALESCE(p_limit, 15), 1), 30);
BEGIN
  PERFORM _kiosk_verify_staff(p_staff_id);

  IF v_query = '' THEN
    RETURN '[]'::jsonb;
  END IF;

  RETURN (
    SELECT COALESCE(jsonb_agg(
      jsonb_build_object('member_id', y.member_id, 'name', y.name, 'class_name', y.class_name)
    ), '[]'::jsonb)
    FROM (
      SELECT x.member_id, x.name, x.class_name
      FROM (
        -- 同一人多班在學只取一筆代表班別（跟重構42 撞名清單同樣做法）
        -- 2026-12-15：代表班別優先取進行中的班（同 kiosk_lookup_member 主班規則）
        SELECT DISTINCT ON (m.member_id)
               m.member_id, m.name, c.class_name
        FROM members m JOIN classes c ON c.id = m.class_ref
        WHERE m.name ILIKE '%' || v_query || '%' AND m.status = '在學'
        ORDER BY m.member_id, CASE c.status WHEN '進行中' THEN 0 WHEN '準備中' THEN 1 ELSE 2 END, m.id
      ) x
      ORDER BY x.name
      LIMIT v_limit
    ) y
  );
END;
$$;

-- ============================================================
-- 檢查（只查詢、不更動資料）：列出這次修正前會被櫃台顯示成「舊班」的學員
-- 執行後下方會出現名單，每人一列：舊的顯示班別 → 修正後的班別
-- ============================================================
SELECT DISTINCT ON (m.member_id)
       m.name AS 姓名, m.member_id AS 編號,
       (SELECT c0.class_name FROM members m0 JOIN classes c0 ON c0.id = m0.class_ref
         WHERE m0.member_id = m.member_id AND m0.status = '在學' ORDER BY m0.id LIMIT 1) AS 修正前顯示,
       c.class_name AS 修正後顯示
FROM members m JOIN classes c ON c.id = m.class_ref
WHERE m.status = '在學'
  AND m.member_id IN (SELECT member_id FROM members WHERE status = '在學' GROUP BY member_id HAVING count(*) > 1)
ORDER BY m.member_id, CASE c.status WHEN '進行中' THEN 0 WHEN '準備中' THEN 1 ELSE 2 END, m.id;
