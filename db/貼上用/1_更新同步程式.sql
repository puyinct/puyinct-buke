-- 步驟1：更新同步程式（整個檔案全選複製，貼到 Supabase SQL Editor，按 Run）
-- 成功會顯示 Success；訊息裡會說「已更新」或「已經改過了」。

DO $$
DECLARE
  d  text;
  d2 text;
  decl_old text := 'v_synced      int := 0;';
  decl_new text := E'v_synced      int := 0;\n  v_inserted    boolean := false;';
  ret_old  text := 'RETURNING id INTO v_member_ref;';
  ret_new  text := E'RETURNING id, (xmax = 0) INTO v_member_ref, v_inserted;\n\n'
    || E'    -- 3a-2. 中途加入：新學員補「已上過、且已有人出缺勤資料」堂次的缺席（O）\n'
    || E'    IF v_inserted THEN\n'
    || E'      INSERT INTO attendance (member_ref, session_ref, mark, source)\n'
    || E'      SELECT v_member_ref, s.id, ''O'', ''api''\n'
    || E'        FROM sessions s\n'
    || E'       WHERE s.class_ref = v_class_ref\n'
    || E'         AND s.is_held = true\n'
    || E'         AND s.date <= (now() AT TIME ZONE ''Asia/Taipei'')::date\n'
    || E'         AND s.id <> v_session_ref\n'
    || E'         AND EXISTS (SELECT 1 FROM attendance a2\n'
    || E'                      WHERE a2.session_ref = s.id AND a2.mark IS DISTINCT FROM ''F'')\n'
    || E'      ON CONFLICT (member_ref, session_ref) DO NOTHING;\n'
    || E'    END IF;';
BEGIN
  SELECT pg_get_functiondef('ingest_kiosk_attendance(text,date,jsonb,jsonb)'::regprocedure) INTO d;
  IF position('v_inserted' in d) > 0 THEN
    RAISE NOTICE '已經改過了（含新學員補缺席），不需要再改。';
    RETURN;
  END IF;
  IF (length(d) - length(replace(d, decl_old, ''))) <> length(decl_old)
     OR (length(d) - length(replace(d, ret_old, ''))) <> length(ret_old) THEN
    RAISE EXCEPTION '找不到（或找到多處）要修改的位置，資料庫裡的函式內容跟預期不同，沒有做任何修改。請把函式內容給普宜精舍檢查。';
  END IF;
  d2 := replace(replace(d, decl_old, decl_new), ret_old, ret_new);
  EXECUTE d2;
  RAISE NOTICE '已更新：同步到新學員時，會自動補加入前已上過堂次的缺席。';
END $$;
