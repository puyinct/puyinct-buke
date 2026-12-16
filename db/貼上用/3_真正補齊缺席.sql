-- 步驟3：真正補齊缺席（⚠ 會改資料。請先做完步驟2、確認名單沒問題，才執行這個）
-- 補完會回傳「補了幾筆」。
WITH ins AS (
  INSERT INTO attendance (member_ref, session_ref, mark, source)
  SELECT m.id, s.id, 'O', 'api'
    FROM members m
    JOIN classes c ON c.id = m.class_ref AND c.status = '進行中'
    JOIN sessions s ON s.class_ref = m.class_ref
   WHERE m.status = '在學'
     AND s.is_held = true
     AND s.date <= (now() AT TIME ZONE 'Asia/Taipei')::date
     AND EXISTS (SELECT 1 FROM attendance a2 WHERE a2.session_ref = s.id AND a2.mark IS DISTINCT FROM 'F')
     AND NOT EXISTS (SELECT 1 FROM attendance a WHERE a.member_ref = m.id AND a.session_ref = s.id)
  ON CONFLICT (member_ref, session_ref) DO NOTHING
  RETURNING 1
)
SELECT count(*) AS 補了幾筆 FROM ins;
