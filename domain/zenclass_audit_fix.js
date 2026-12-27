// 職責：稽核比對的「把勾選的改成官方標記」核心——判斷哪些列能改、排序、寫入前核對現況、逐筆寫入
//   寫入一律走後台既有的 admin_edit_attendance_mark／admin_add_attendance_mark（會留 attendance_edit_log）。
// 不負責：畫面（ui/admin/panel_zen_audit.js、panel_zen_audit_fix.js）；比對規則（domain/zenclass_audit.js）。
// 依賴：domain/zenclass_audit.js（TYPES）

(function () {
'use strict';

const Audit = (typeof window !== 'undefined' && window.ZenclassAudit)
  || (typeof require !== 'undefined' ? require('./zenclass_audit.js') : null);

const VALID_MARKS  = ['V', 'L', 'ML', 'M', 'A', 'O', 'LL', 'E', 'D', 'N', 'W', 'X', 'F', 'S1', 'S2', 'S3'];
const ATTEND_MARKS = ['V', 'L', 'ML', 'M', 'D', 'N'];   // 算出席；其餘（F 放香除外）算缺席、需補課
const CHUNK = 20;   // 每次查幾位學員（每人整期約 20 堂，避免超過單次 1000 筆上限）

/** 要改成什麼：官方空白＝缺席（O），與同步規則相同 */
function targetMark(row) { return row.official_mark || 'O'; }

/** 這一列能不能改成官方標記（官方無此人、查詢失敗、已略過的都不行） */
function canFix(row) {
  const T = Audit.TYPES;
  return (row.type === T.T_MISMATCH || row.type === T.T_MISSING)
    && row.class_ref != null && !!row.member_id && VALID_MARKS.indexOf(targetMark(row)) !== -1;
}

/** 改了會從「出席」變成「缺席」→ 全選時不自動勾，並用紅字提醒 */
function isRisky(row) {
  const to = targetMark(row);
  return ATTEND_MARKS.indexOf(row.our_mark) !== -1 && ATTEND_MARKS.indexOf(to) === -1 && to !== 'F';
}

function rowKey(row) { return [row.class_ref, row.date, row.member_id].join('|'); }

/** 排序（不改原陣列）。mode='name'：人名 → 學員編號 → 日期；其他：維持稽核原順序（班別、日期） */
function sortRows(rows, mode) {
  const list = (rows || []).slice();
  if (mode !== 'name') return list;
  const cmp = (a, b) => String(a || '').localeCompare(String(b || ''), 'zh-Hant');
  return list.sort((a, b) =>
    (a.name ? 0 : 1) - (b.name ? 0 : 1)   // 沒有姓名的（官方查詢失敗）排最後
    || cmp(a.name, b.name) || cmp(a.member_id, b.member_id) || cmp(a.date, b.date) || cmp(a.class_name, b.class_name));
}

async function must(query) {
  const { data, error } = await query;
  if (error) throw error;
  return data || [];
}

/**
 * 寫入前的核對（唯讀）：找出每列對應的紀錄、有沒有補課登記、現況是否仍跟稽核時一樣。
 * @returns [{ row, to, risky, memberRef, sessionRef, attendanceId, hasMakeup, problem }]，problem 有值＝不能改
 */
async function prepare(sb, rows) {
  const byClass = new Map();
  rows.forEach(r => { if (!byClass.has(r.class_ref)) byClass.set(r.class_ref, []); byClass.get(r.class_ref).push(r); });
  const found = new Map();

  for (const [classRef, list] of byClass) {
    const dates = Array.from(new Set(list.map(r => r.date)));
    const sessions = await must(sb.from('sessions').select('id,date').eq('class_ref', classRef).in('date', dates));
    const sessByDate = new Map(sessions.map(s => [s.date, s.id]));
    const sessIds = sessions.map(s => s.id);
    const ids = Array.from(new Set(list.map(r => r.member_id)));

    for (let i = 0; i < ids.length; i += CHUNK) {
      const part = ids.slice(i, i + CHUNK);
      const members = await must(sb.from('members').select('id,member_id').eq('class_ref', classRef).in('member_id', part));
      const memIds = members.map(m => m.id);
      const has = memIds.length && sessIds.length;
      const atts = has ? await must(sb.from('attendance').select('id,member_ref,session_ref,mark').in('member_ref', memIds).in('session_ref', sessIds)) : [];
      const mks  = has ? await must(sb.from('makeups').select('id,member_ref,session_ref').in('member_ref', memIds).in('session_ref', sessIds)) : [];
      const pair = x => x.member_ref + '|' + x.session_ref;
      const attBy = new Map(atts.map(a => [pair(a), a]));
      const mkSet = new Set(mks.map(pair));
      const memBy = new Map(members.map(m => [m.member_id, m.id]));

      list.filter(r => part.indexOf(r.member_id) !== -1).forEach(r => {
        const memberRef = memBy.get(r.member_id), sessionRef = sessByDate.get(r.date);
        const key = memberRef + '|' + sessionRef;
        const att = attBy.get(key);
        let problem = '';
        if (!memberRef) problem = '補課系統這班的名單沒有這位學員，請先用「立即同步」補抓那一天';
        else if (!sessionRef) problem = '補課系統沒有這一堂';
        else if ((att ? att.mark || '' : '') !== (r.our_mark || '')) problem = '稽核之後這筆已經被改過，請重新稽核';
        found.set(r, { row: r, to: targetMark(r), risky: isRisky(r), memberRef, sessionRef,
          attendanceId: att ? att.id : null, hasMakeup: mkSet.has(key), problem });
      });
    }
  }
  return rows.map(r => found.get(r));
}

/**
 * 逐筆寫入；一筆失敗不影響其他筆。
 * ⚠️ 只改標記，補課登記一律保留（2026-12-27 星星：一次改多筆時連帶刪除太危險，刪了無法復原）。
 * @param opts { onProgress(i, total) }
 * @returns { done:[row], withMakeup:[row]（改成功、且有補課登記的）, failed:[{ row, message }] }
 */
async function apply(sb, items, opts) {
  const { onProgress } = opts || {};
  const done = [], withMakeup = [], failed = [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (onProgress) onProgress(i + 1, items.length);
    try {
      const { error } = it.attendanceId
        ? await sb.rpc('admin_edit_attendance_mark', { p_attendance_id: it.attendanceId, p_new_mark: it.to, p_delete_makeup: false })
        : await sb.rpc('admin_add_attendance_mark', { p_member_ref: it.memberRef, p_session_ref: it.sessionRef, p_new_mark: it.to, p_delete_makeup: false });
      if (error) throw error;
      done.push(it.row);
      if (it.hasMakeup) withMakeup.push(it.row);
    } catch (e) {
      if (typeof console !== 'undefined') console.warn('[稽核修正] 寫入失敗', it.row.date, e);
      failed.push({ row: it.row, message: '寫入失敗，請稍後再試' });
    }
  }
  return { done, withMakeup, failed };
}

const ZenclassAuditFix = { targetMark, canFix, isRisky, rowKey, sortRows, prepare, apply };
if (typeof window !== 'undefined') window.ZenclassAuditFix = ZenclassAuditFix;
if (typeof module !== 'undefined') module.exports = ZenclassAuditFix;
})();
