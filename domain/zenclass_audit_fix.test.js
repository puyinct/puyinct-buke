// 職責：zenclass_audit_fix.js 的單元測試
// 執行：node domain/zenclass_audit_fix.test.js
'use strict';
const assert = require('assert');
const F = require('./zenclass_audit_fix');
const { T_MISSING, T_MISMATCH, T_NO_OFFIC, T_CONFIRMED, T_FAILED, LEFT_SUFFIX } = require('./zenclass_audit').TYPES;

const row = (o) => ({ class_ref: 1, class_name: '甲班', date: '2026-12-01', member_id: 'M1', name: '甲', official_mark: 'V', our_mark: 'O', type: T_MISMATCH, ...o });

(async function main() {
  // 能不能改
  assert.strictEqual(F.canFix(row()), true);
  assert.strictEqual(F.canFix(row({ type: T_MISSING, our_mark: '' })), true);
  [T_NO_OFFIC, T_CONFIRMED, T_FAILED, T_MISMATCH + LEFT_SUFFIX].forEach(type => assert.strictEqual(F.canFix(row({ type })), false, type));
  assert.strictEqual(F.canFix(row({ official_mark: '怪' })), false, '不認得的官方標記不寫');

  // 出席 → 缺席 要警告
  assert.strictEqual(F.isRisky(row({ our_mark: 'V', official_mark: 'E' })), true, 'V→E');
  assert.strictEqual(F.isRisky(row({ our_mark: 'D', official_mark: '' })), true, 'D→空白（缺席）');
  assert.strictEqual(F.isRisky(row({ our_mark: 'O', official_mark: 'V' })), false);
  assert.strictEqual(F.isRisky(row({ our_mark: 'V', official_mark: 'L' })), false);
  assert.strictEqual(F.targetMark(row({ official_mark: '' })), 'O');

  // 依人名：同一人放在一起、再依日期；沒姓名的排最後；不改原陣列
  const src = [row({ name: '', member_id: '' }), row({ name: '王', member_id: 'B', date: '2026-12-08' }), row({ name: '丁', member_id: 'A' }), row({ name: '王', member_id: 'B' })];
  const sorted = F.sortRows(src, 'name');
  assert.strictEqual(sorted[3].name, '');
  const wang = sorted.map((r, i) => r.name === '王' ? i : -1).filter(i => i >= 0);
  assert.strictEqual(wang[1] - wang[0], 1);
  assert.ok(sorted[wang[0]].date < sorted[wang[1]].date);
  assert.deepStrictEqual(F.sortRows(src, 'class'), src);

  // prepare：現況被改過、沒名單、沒堂次都擋下；補課登記有標出
  const db = {
    sessions: [{ id: 10, class_ref: 1, date: '2026-12-01' }, { id: 11, class_ref: 1, date: '2026-12-08' }],
    members: [{ id: 100, class_ref: 1, member_id: 'M1' }, { id: 101, class_ref: 1, member_id: 'M2' }],
    attendance: [{ id: 1000, member_ref: 100, session_ref: 10, mark: 'O' }, { id: 1001, member_ref: 100, session_ref: 11, mark: 'V' }],
    makeups: [{ id: 5, member_ref: 100, session_ref: 10 }],
  };
  const calls = [];
  const sb = {
    from: t => { let rs = db[t]; const q = { select: () => q, eq: (c, v) => { rs = rs.filter(r => r[c] === v); return q; },
      in: (c, v) => { rs = rs.filter(r => v.includes(r[c])); return q; }, then: (ok, no) => Promise.resolve({ data: rs, error: null }).then(ok, no) }; return q; },
    rpc: async (fn, p) => { calls.push([fn, p]); return { error: p.p_member_ref === 101 ? { message: 'x' } : null }; },
  };
  const rows = [row(), row({ date: '2026-12-08' }), row({ member_id: 'M9' }), row({ date: '2026-12-15' }), row({ member_id: 'M2', type: T_MISSING, our_mark: '' })];
  const items = await F.prepare(sb, rows);
  assert.deepStrictEqual(items.map(x => !!x.problem), [false, true, true, true, false]);
  assert.strictEqual(items[0].hasMakeup, true);
  assert.strictEqual(items[4].attendanceId, null);

  // apply：已有紀錄走 edit、沒紀錄走 add；一筆失敗不影響其他；補課登記一律不刪
  const res = await F.apply(sb, items.filter(x => !x.problem), { deleteMakeup: true });   // 就算誤傳也不可刪
  assert.deepStrictEqual(calls, [
    ['admin_edit_attendance_mark', { p_attendance_id: 1000, p_new_mark: 'V', p_delete_makeup: false }],
    ['admin_add_attendance_mark', { p_member_ref: 101, p_session_ref: 10, p_new_mark: 'V', p_delete_makeup: false }]]);
  assert.strictEqual(res.done.length, 1); assert.strictEqual(res.failed.length, 1);
  assert.deepStrictEqual(res.withMakeup, [rows[0]], '有補課登記的要回報名單');

  console.log('✅ zenclass_audit_fix.test.js 全部通過');
})().catch(e => { console.error('❌', e); process.exit(1); });
