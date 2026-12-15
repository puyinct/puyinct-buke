// 職責：官方名單核對（退班／換班提醒）——找出「zenclass 已退班或已不在這班、補課系統卻還是在學」的學員
//   同步會略過 zenclass 標成已退班的人，但不會把補課系統裡的他改休學，他會一直被記缺課；這裡把他找出來給師父處理。
// 不負責：改成休學（由畫面呼叫既有的 setMemberStatusLocal，且必經確認）、畫面渲染（ui/admin/panel_zen_roster.js）。
// 依賴：domain/zenclass_sync.js（fetchAttendRecords、isManualClass、taipeiToday，含逾時重試）

(function () {
'use strict';

const Sync = (typeof window !== 'undefined' && window.ZenclassSync)
  || (typeof require !== 'undefined' ? require('./zenclass_sync.js') : null);

const KIND_DROPPED = 'dropped';   // 官方已退班
const KIND_MISSING = 'missing';   // 官方本班名單沒有

/**
 * 比對單一班（純函式）。
 * @param p.className
 * @param p.ourMembers     補課系統該班「在學」學員：[{ id, member_id, name }]
 * @param p.officialItems  官方該堂 class_attend_records 的 items（含已退班的人）
 * @param p.otherClassesByMember  Map(member_id → [其他班名]，僅限在學)，可省略
 * @returns null（官方名單是空的，不判定）或問題陣列 [{ member_db_id, member_id, name, class_name, kind, also_in }]
 */
function compareRoster(p) {
  const items = p.officialItems || [];
  if (!items.length) return null;
  const official = new Map();
  items.forEach(r => { if (r && r.memberId) official.set(r.memberId, r); });
  const others = p.otherClassesByMember || new Map();
  const issues = [];
  (p.ourMembers || []).forEach(m => {
    const off = official.get(m.member_id);
    if (off && off.isDroppedClass !== true) return;   // 官方在班，正常
    issues.push({
      member_db_id: m.id,
      member_id:    m.member_id,
      name:         m.name || (off && off.aliasName) || '',
      class_name:   p.className,
      kind:         off ? KIND_DROPPED : KIND_MISSING,
      also_in:      off ? [] : (others.get(m.member_id) || []),
    });
  });
  return issues;
}

/**
 * 逐班（不平行）核對。
 * @param opts { apiBase, unitId（本精舍單位代碼，必填）, classes（list_audit_classes 的結果）, today, fetchFn, onProgress(i, n, cls) }
 * @returns { issues, skipped:[{ class_name, reason }], checked }
 */
async function runRosterCheck(sb, opts) {
  const { apiBase, unitId, onProgress } = opts;
  const fetchFn = opts.fetchFn || ((url, init) => fetch(url, init));
  const today = opts.today || Sync.taipeiToday();
  const classes = (opts.classes || []).filter(c => c.status === '進行中');
  const issues = [];
  const skipped = [];
  let checked = 0;

  for (let i = 0; i < classes.length; i++) {
    const cls = classes[i];
    if (onProgress) onProgress(i + 1, classes.length, cls);
    if (Sync.isManualClass(cls)) { skipped.push({ class_name: cls.class_name, reason: '尚未綁定 zenclass 真代碼' }); continue; }

    const { data: sess, error: sErr } = await sb.from('sessions')
      .select('date').eq('class_ref', cls.class_ref).eq('is_held', true).lte('date', today)
      .order('date', { ascending: false }).limit(1);
    if (sErr) { skipped.push({ class_name: cls.class_name, reason: '讀取堂次失敗' }); continue; }
    if (!sess || !sess.length) { skipped.push({ class_name: cls.class_name, reason: '尚無已上課堂次' }); continue; }
    const date = sess[0].date;

    const { data: members, error: mErr } = await sb.from('members')
      .select('id,member_id,name').eq('class_ref', cls.class_ref).eq('status', '在學');
    if (mErr) { skipped.push({ class_name: cls.class_name, reason: '讀取名單失敗' }); continue; }

    let items;
    try {
      items = await Sync.fetchAttendRecords(fetchFn, apiBase, date, cls.class_id, unitId);
    } catch (e) {
      skipped.push({ class_name: cls.class_name, reason: Sync.friendlyError(e) });
      continue;
    }

    const first = compareRoster({ className: cls.class_name, ourMembers: members || [], officialItems: items });
    if (first === null) { skipped.push({ class_name: cls.class_name, reason: `官方 ${date} 名單是空的，這次不判定` }); continue; }
    checked++;

    // 本班沒有的人，查他在補課系統是否也在其他班在學（例如已改上別班）
    const missingIds = first.filter(x => x.kind === KIND_MISSING).map(x => x.member_id);
    let others = new Map();
    if (missingIds.length) {
      const { data: rows } = await sb.from('members')
        .select('member_id,class_ref,classes(class_name)')
        .in('member_id', missingIds).eq('status', '在學').neq('class_ref', cls.class_ref);
      (rows || []).forEach(r => {
        const name = r.classes && r.classes.class_name;
        if (!name) return;
        if (!others.has(r.member_id)) others.set(r.member_id, []);
        others.get(r.member_id).push(name);
      });
    }
    compareRoster({ className: cls.class_name, ourMembers: members || [], officialItems: items, otherClassesByMember: others })
      .forEach(x => issues.push({ ...x, official_date: date }));
  }
  return { issues, skipped, checked };
}

const ZenclassRosterCheck = { KIND_DROPPED, KIND_MISSING, compareRoster, runRosterCheck };

if (typeof window !== 'undefined') window.ZenclassRosterCheck = ZenclassRosterCheck;
if (typeof module !== 'undefined') module.exports = ZenclassRosterCheck;
})();
