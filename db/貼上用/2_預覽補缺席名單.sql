-- 步驟2：預覽（只查看，不會改任何資料）
-- 會列出：哪個班、哪位學員、將補幾堂缺席。確認名單合理再做步驟3。
SELECT c.class_name AS 班別, m.name AS 姓名, count(*) AS 將補缺席堂數
  FROM members m
  JOIN classes c ON c.id = m.class_ref AND c.status = '進行中'
  JOIN sessions s ON s.class_ref = m.class_ref
 WHERE m.status = '在學'
   AND s.is_held = true
   AND s.date <= (now() AT TIME ZONE 'Asia/Taipei')::date
   AND EXISTS (SELECT 1 FROM attendance a2 WHERE a2.session_ref = s.id AND a2.mark IS DISTINCT FROM 'F')
   AND NOT EXISTS (SELECT 1 FROM attendance a WHERE a.member_ref = m.id AND a.session_ref = s.id)
 GROUP BY c.class_name, m.name
 ORDER BY c.class_name, count(*) DESC, m.name;
