// 職責：zenclass_roster_check.js 的單元測試（Node 原生 assert，不需額外套件）
// 執行：node domain/zenclass_roster_check.test.js

'use strict';

const assert = require('assert');
const R = require('./zenclass_roster_check');

(async function main() {
  // ── compareRoster ───────────────────────────────────────
  const ours = [
    { id: 1, member_id: 'A', name: '在班' },
    { id: 2, member_id: 'B', name: '退班' },
    { id: 3, member_id: 'C', name: '換班' },
  ];
  const official = [
    { memberId: 'A', isDroppedClass: false },
    { memberId: 'B', isDroppedClass: true },
    { memberId: 'Z', isDroppedClass: false },   // 官方有、我方沒有 → 不在這個功能範圍
  ];
  const others = new Map([['C', ['二夜初級班']]]);
  const res = R.compareRoster({ className: '二日初級班', ourMembers: ours, officialItems: official, otherClassesByMember: others });
  assert.deepStrictEqual(res.map(x => [x.member_id, x.kind]), [['B', 'dropped'], ['C', 'missing']]);
  assert.deepStrictEqual(res[1].also_in, ['二夜初級班']);
  assert.strictEqual(res[0].member_db_id, 2);
  assert.strictEqual(R.compareRoster({ className: 'x', ourMembers: ours, officialItems: [] }), null, '官方 0 人不判定');
  assert.deepStrictEqual(R.compareRoster({ className: 'x', ourMembers: [], officialItems: official }), []);

  // ── runRosterCheck：假的 sb（支援 from().select().eq()...）與 fetch ──
  const db = {
    sessions: [
      { class_ref: 1, date: '2026-12-08', is_held: true },
      { class_ref: 1, date: '2026-12-01', is_held: true },
      { class_ref: 1, date: '2026-12-22', is_held: true },   // 未來，不取
      { class_ref: 2, date: '2026-12-09', is_held: true },
      { class_ref: 4, date: '2026-12-10', is_held: true },
    ],
    members: [
      { id: 11, member_id: 'A', name: '甲', class_ref: 1, status: '在學' },
      { id: 12, member_id: 'B', name: '乙', class_ref: 1, status: '在學' },
      { id: 13, member_id: 'C', name: '丙', class_ref: 1, status: '在學' },
      { id: 14, member_id: 'D', name: '丁', class_ref: 1, status: '休學' },
      { id: 21, member_id: 'C', name: '丙', class_ref: 2, status: '在學', classes: { class_name: '二夜班' } },
      { id: 41, member_id: 'E', name: '戊', class_ref: 4, status: '在學' },
    ],
  };
  function from(table) {
    let rows = db[table].slice();
    const q = {
      select() { return q; },
      eq(k, v) { rows = rows.filter(r => r[k] === v); return q; },
      neq(k, v) { rows = rows.filter(r => r[k] !== v); return q; },
      lte(k, v) { rows = rows.filter(r => r[k] <= v); return q; },
      in(k, vs) { rows = rows.filter(r => vs.indexOf(r[k]) !== -1); return q; },
      order(k, o) { rows.sort((a, b) => (a[k] < b[k] ? -1 : 1) * (o && o.ascending === false ? -1 : 1)); return q; },
      limit(n) { rows = rows.slice(0, n); return q; },
      then(res) { return Promise.resolve({ data: rows, error: null }).then(res); },
    };
    return q;
  }
  const sb = { from, rpc: () => { throw new Error('不應呼叫 rpc'); } };
  const urls = [];
  const fetchFn = async (url) => {
    urls.push(url);
    if (url.indexOf('classId=CLS1') !== -1) return { status: 200, json: async () => ({ errCode: 200, items: [
      { memberId: 'A' }, { memberId: 'B', isDroppedClass: true }, { memberId: 'D', isDroppedClass: true }] }) };
    if (url.indexOf('classId=CLS2') !== -1) return { status: 200, json: async () => ({ errCode: 200, items: [] }) };
    if (url.indexOf('classId=CLS4') !== -1) return { status: 200, json: async () => ({ errCode: 500 }) };
    return { status: 200, json: async () => ({ errCode: 200, items: [] }) };
  };
  const classes = [
    { class_ref: 1, class_name: '一班', class_id: 'CLS1', status: '進行中' },
    { class_ref: 2, class_name: '二班', class_id: 'CLS2', status: '進行中' },
    { class_ref: 3, class_name: '三班', class_id: 'MANUAL-3', status: '進行中' },
    { class_ref: 4, class_name: '四班', class_id: 'CLS4', status: '進行中' },
    { class_ref: 5, class_name: '五班', class_id: 'CLS5', status: '進行中' },
  ];
  const out = await R.runRosterCheck(sb, { apiBase: 'https://zen.example', unitId: 'UNIT01011', classes, today: '2026-12-15', fetchFn });
  assert.deepStrictEqual(out.issues.map(x => [x.member_id, x.kind, x.official_date]), [['B', 'dropped', '2026-12-08'], ['C', 'missing', '2026-12-08']]);
  assert.deepStrictEqual(out.issues[1].also_in, ['二夜班'], '換班者顯示也在哪一班');
  assert.ok(!out.issues.some(x => x.member_id === 'D'), '休學者不列');
  assert.ok(urls.some(u => u.indexOf('classDate=2026-12-08') !== -1), '取今天以前最近一堂，不取未來');
  assert.deepStrictEqual(out.skipped.map(s => s.class_name), ['二班', '三班', '四班', '五班']);
  assert.ok(out.skipped[0].reason.indexOf('名單是空的') !== -1);
  assert.ok(out.skipped[3].reason.indexOf('尚無已上課堂次') !== -1);
  assert.strictEqual(out.checked, 1);
  assert.ok(urls.length && urls.every(u => u.indexOf('unitId=UNIT01011') !== -1), '查官方名單一律帶本精舍 unitId');

  console.log('✅ zenclass_roster_check.test.js 全部通過');
})().catch(e => { console.error('❌', e); process.exit(1); });
