// 職責：稽核比對的共用核心（唯讀）——把我方整期出缺勤快照跟官方 zenclass 報到系統逐堂比對
//   邏輯與比對規則搬自已移除的 grabber/audit_bookmarklet.js，規則逐字保留；
//   2026-12-27 起另加「官方 V＝我方 D／N 視為一致」。
// 不負責：畫面渲染（ui/admin/panel_zen_audit.js）；不呼叫任何寫入資料的函式。
// 依賴：domain/zenclass_sync.js（fetchAttendRecords、friendlyError）

(function () {
'use strict';

const Sync = (typeof window !== 'undefined' && window.ZenclassSync)
  || (typeof require !== 'undefined' ? require('./zenclass_sync.js') : null);

const T_MISSING   = '缺漏';
const T_MISMATCH  = '不一致';
const T_NO_OFFIC  = '官方無此人';
const T_CONFIRMED = '已人工確認差異（略過）';
const T_FAILED    = '該日官方查詢失敗';
const LEFT_SUFFIX = '（已休學，略過）';

/**
 * 比對單一堂次（純函式）。
 * @param p.className, p.date
 * @param p.officialItems 官方 class_attend_records 的 items
 * @param p.ourMembers    我方快照該堂 members：[{ member_id, mark, source }]
 * @param p.rosterMap     Map(member_id → { status, name })
 * @returns 差異列陣列
 */
function compareSession(p) {
  const rows = [];
  const officialMap = new Map();
  (p.officialItems || []).forEach(r => {
    if (!r || r.isDroppedClass === true) return;   // 官方已退班的人不比
    officialMap.set(r.memberId, { mark: r.attendMark || '', name: r.aliasName || '' });
  });
  const ourMap = new Map();
  (p.ourMembers || []).forEach(m => ourMap.set(m.member_id, { mark: m.mark || '', source: m.source || '' }));
  const rosterMap = p.rosterMap || new Map();

  const ids = Array.from(new Set(Array.from(officialMap.keys()).concat(Array.from(ourMap.keys()))));
  ids.forEach(memberId => {
    const off = officialMap.get(memberId);
    const our = ourMap.get(memberId);
    const info = rosterMap.get(memberId) || {};
    const status = info.status || '';
    const isLeft = status === '休學';
    const base = { class_name: p.className, date: p.date, member_id: memberId, status };

    if (off && !our) {
      rows.push({ ...base, name: off.name, official_mark: off.mark, our_mark: '', source: '',
        type: isLeft ? T_MISSING + LEFT_SUFFIX : T_MISSING });
      return;
    }
    if (off && our) {
      // 官方對沒來的人通常留空；我方空白＝O，兩者都是缺席，視為一致
      const isSameAbsence = off.mark === '' && our.mark === 'O';
      // 我方 D（日補）／N（夜補），官方有時只記 V，兩者都是出席，視為一致（2026-12-27）
      const isSameAttend = off.mark === 'V' && (our.mark === 'D' || our.mark === 'N');
      if (off.mark === our.mark || isSameAbsence || isSameAttend) return;
      const isManuallyConfirmed = our.source === 'manual' && ['V', 'L', 'ML', 'M'].indexOf(our.mark) !== -1;
      rows.push({ ...base, name: off.name, official_mark: off.mark, our_mark: our.mark, source: our.source,
        type: isLeft ? T_MISMATCH + LEFT_SUFFIX : (isManuallyConfirmed ? T_CONFIRMED : T_MISMATCH) });
      return;
    }
    // 我方有、官方沒有：官方不會回姓名，用我方名冊的
    rows.push({ ...base, name: info.name || '', official_mark: '', our_mark: our.mark, source: our.source,
      type: isLeft ? T_NO_OFFIC + LEFT_SUFFIX : T_NO_OFFIC });
  });
  return rows;
}

function isLeftRow(row) { return String(row.type).indexOf('已休學，略過') !== -1; }

/** 是否為「真正要處理」的差異 */
function isActionable(row) {
  return [T_MISSING, T_MISMATCH, T_NO_OFFIC, T_FAILED].indexOf(row.type) !== -1;
}

function summarize(rows) {
  const r = rows || [];
  return {
    missing:   r.filter(x => x.type === T_MISSING).length,
    mismatch:  r.filter(x => x.type === T_MISMATCH).length,
    noOfficial: r.filter(x => x.type === T_NO_OFFIC).length,
    failed:    r.filter(x => x.type === T_FAILED).length,
    confirmed: r.filter(x => x.type === T_CONFIRMED).length,
    left:      r.filter(isLeftRow).length,
    actionable: r.filter(isActionable).length,
  };
}

/** 匯出 CSV（欄位同舊書籤；排除已休學舊生；開頭 BOM 讓 Excel 不亂碼） */
function toCsv(rows) {
  const header = ['班別', '日期', '學員編號', '姓名', '目前狀態', '官方標記', '我方標記', '我方來源', '差異類型'];
  const q = v => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
  const lines = (rows || []).filter(r => !isLeftRow(r)).map(r =>
    [r.class_name, r.date, r.member_id, r.name, r.status, r.official_mark, r.our_mark, r.source, r.type].map(q).join(','));
  return '﻿' + [header.join(',')].concat(lines).join('\n');
}

/**
 * 依序（班與班、堂與堂都不平行，避免打爆官方 API）稽核多個班。
 * @param opts { apiBase, unitId（本精舍單位代碼，必填）, classes, onProgress({ classIndex, classTotal, className, sessionIndex, sessionTotal }), fetchFn }
 * @returns { rows, skipped:[{class_name, reason}], totalSessions, classCount }
 */
async function runAudit(sb, opts) {
  const { apiBase, unitId, classes, onProgress } = opts;
  const fetchFn = opts.fetchFn || ((url, init) => fetch(url, init));
  const list = classes || [];
  const rows = [];
  const skipped = [];
  let totalSessions = 0;

  for (let ci = 0; ci < list.length; ci++) {
    const cls = list[ci];
    const progress = (si, st) => onProgress && onProgress({
      classIndex: ci + 1, classTotal: list.length, className: cls.class_name, sessionIndex: si, sessionTotal: st });
    progress(0, 0);

    if (Sync.isManualClass(cls)) { skipped.push({ class_name: cls.class_name, reason: '尚未綁定 zenclass 真代碼' }); continue; }

    const { data: snapshot, error } = await sb.rpc('get_class_audit_snapshot', { p_class_ref: cls.class_ref });
    if (error || !snapshot) {
      if (typeof console !== 'undefined') console.warn('[稽核] 取快照失敗', cls.class_name, error);
      skipped.push({ class_name: cls.class_name, reason: '讀取補課系統資料失敗，請稍後再試' });
      continue;
    }
    const sessions = snapshot.sessions || [];
    if (!sessions.length) { skipped.push({ class_name: cls.class_name, reason: '尚無已上課堂次' }); continue; }
    totalSessions += sessions.length;

    const rosterMap = new Map();
    (snapshot.roster || []).forEach(m => rosterMap.set(m.member_id, { status: m.status || '', name: m.name || '' }));

    for (let si = 0; si < sessions.length; si++) {
      const sess = sessions[si];
      progress(si + 1, sessions.length);
      let items;
      try {
        items = await Sync.fetchAttendRecords(fetchFn, apiBase, sess.date, snapshot.class_id, unitId);
      } catch (e) {
        if (typeof console !== 'undefined') console.warn('[稽核] 官方查詢失敗', cls.class_name, sess.date, e.detail || e);
        rows.push({ class_ref: cls.class_ref, class_name: cls.class_name, date: sess.date, member_id: '', name: '', status: '',
          official_mark: '', our_mark: '', source: '', type: T_FAILED,
          note: e && e.kind === 'network' ? Sync.friendlyError(e) : '' });
        continue;
      }
      compareSession({ className: cls.class_name, date: sess.date, officialItems: items,
        ourMembers: sess.members || [], rosterMap }).forEach(r => rows.push({ ...r, class_ref: cls.class_ref }));
    }
  }
  return { rows, skipped, totalSessions, classCount: list.length };
}

const ZenclassAudit = {
  TYPES: { T_MISSING, T_MISMATCH, T_NO_OFFIC, T_CONFIRMED, T_FAILED, LEFT_SUFFIX },
  compareSession, isLeftRow, isActionable, summarize, toCsv, runAudit,
};

if (typeof window !== 'undefined') window.ZenclassAudit = ZenclassAudit;
if (typeof module !== 'undefined') module.exports = ZenclassAudit;
})();
