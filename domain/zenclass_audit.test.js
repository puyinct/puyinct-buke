// 職責：zenclass_audit.js 的單元測試（Node 原生 assert，不需額外套件）
// 執行：node domain/zenclass_audit.test.js

'use strict';

const assert = require('assert');
const A = require('./zenclass_audit');
const { T_MISSING, T_MISMATCH, T_NO_OFFIC, T_CONFIRMED, T_FAILED } = A.TYPES;

(async function main() {
  const roster = new Map([
    ['M1', { status: '在學', name: '甲' }],
    ['M2', { status: '在學', name: '乙' }],
    ['M3', { status: '休學', name: '丙' }],
    ['M4', { status: '在學', name: '丁' }],
    ['M5', { status: '在學', name: '戊' }],
    ['M6', { status: '在學', name: '己' }],
  ]);
  const official = [
    { memberId: 'M1', attendMark: 'V', aliasName: '甲' },   // 一致
    { memberId: 'M2', attendMark: '', aliasName: '乙' },    // 官方空白＝我方 O → 一致
    { memberId: 'M3', attendMark: 'V', aliasName: '丙' },   // 休學、我方沒有 → 缺漏（略過）
    { memberId: 'M4', attendMark: 'A', aliasName: '丁' },   // 我方人工 V → 已人工確認
    { memberId: 'M5', attendMark: 'V', aliasName: '戊' },   // 我方沒有 → 缺漏
    { memberId: 'MX', attendMark: 'V', aliasName: '退', isDroppedClass: true }, // 官方退班 → 不比
    { memberId: 'M7', attendMark: 'L', aliasName: '庚' },   // 我方 V → 不一致
  ];
  const ours = [
    { member_id: 'M1', mark: 'V', source: 'kiosk' },
    { member_id: 'M2', mark: 'O', source: 'kiosk' },
    { member_id: 'M4', mark: 'V', source: 'manual' },
    { member_id: 'M6', mark: 'V', source: 'kiosk' },        // 官方沒有 → 官方無此人，姓名用名冊
    { member_id: 'M7', mark: 'V', source: 'kiosk' },
  ];
  const rows = A.compareSession({ className: '二夜初級班', date: '2026-12-08', officialItems: official, ourMembers: ours, rosterMap: roster });
  const byId = Object.fromEntries(rows.map(r => [r.member_id, r]));
  assert.strictEqual(byId.M1, undefined, '完全一致不列');
  assert.strictEqual(byId.M2, undefined, '官方空白＝我方 O 視為一致');
  assert.strictEqual(byId.MX, undefined, '官方退班不比');
  assert.strictEqual(byId.M3.type, T_MISSING + '（已休學，略過）');
  assert.strictEqual(byId.M4.type, T_CONFIRMED);
  assert.strictEqual(byId.M5.type, T_MISSING);
  assert.strictEqual(byId.M6.type, T_NO_OFFIC);
  assert.strictEqual(byId.M6.name, '己', '官方無此人時姓名用我方名冊');
  assert.strictEqual(byId.M7.type, T_MISMATCH);
  assert.deepStrictEqual([byId.M7.official_mark, byId.M7.our_mark], ['L', 'V']);

  // 人工確認只限 V/L/ML/M；manual 的 A 仍算不一致
  const r2 = A.compareSession({ className: 'x', date: 'd', officialItems: [{ memberId: 'M1', attendMark: 'V' }],
    ourMembers: [{ member_id: 'M1', mark: 'A', source: 'manual' }], rosterMap: roster });
  assert.strictEqual(r2[0].type, T_MISMATCH);

  // 官方 V、我方 D（日補）／N（夜補）都是出席 → 不列；官方空白、缺席或其他標記仍要列
  const pair = (off, our) => A.compareSession({ className: 'x', date: 'd', officialItems: [{ memberId: 'M1', attendMark: off }],
    ourMembers: [{ member_id: 'M1', mark: our, source: 'manual' }], rosterMap: roster }).map(r => r.type);
  assert.deepStrictEqual([pair('V', 'D'), pair('V', 'N')], [[], []], '日夜補＝官方 V');
  assert.deepStrictEqual([pair('', 'D'), pair('A', 'N'), pair('V', 'O')], [[T_MISMATCH], [T_MISMATCH], [T_MISMATCH]]);

  // 官方 0 人、我方也 0 人
  assert.deepStrictEqual(A.compareSession({ className: 'x', date: 'd', officialItems: [], ourMembers: [], rosterMap: roster }), []);

  // 摘要與可處理判斷
  const s = A.summarize(rows);
  assert.deepStrictEqual([s.missing, s.mismatch, s.noOfficial, s.confirmed, s.left, s.actionable], [1, 1, 1, 1, 1, 3]);
  assert.strictEqual(A.isActionable({ type: T_FAILED }), true);
  assert.strictEqual(A.isActionable({ type: T_CONFIRMED }), false);

  // CSV：BOM、排除休學、雙引號跳脫
  const csv = A.toCsv(rows.concat([{ class_name: '班"A"', date: 'd', member_id: 'Z', name: '名', status: '', official_mark: '', our_mark: '', source: '', type: T_MISMATCH }]));
  assert.strictEqual(csv.charCodeAt(0), 0xFEFF);
  assert.ok(csv.indexOf('"班別","日期"') === -1 && csv.indexOf('班別,日期,學員編號') === 1, '標題列');
  assert.ok(csv.indexOf('丙') === -1, '已休學不進 CSV');
  assert.ok(csv.indexOf('"班""A"""') !== -1, '雙引號跳脫');

  // runAudit：MANUAL 跳過、無堂次跳過、快照失敗跳過、某堂官方失敗記一列
  const sbCalls = [];
  const sb = { rpc: async (fn, p) => {
    sbCalls.push(fn);
    if (fn !== 'get_class_audit_snapshot') throw new Error('稽核不應呼叫其他函式：' + fn);
    if (p.p_class_ref === 2) return { data: { class_id: 'C2', sessions: [], roster: [] }, error: null };
    if (p.p_class_ref === 3) return { data: null, error: { message: 'x' } };
    return { data: { class_id: 'C1', roster: [{ member_id: 'M1', status: '在學', name: '甲' }],
      sessions: [{ date: '2026-12-01', members: [{ member_id: 'M1', mark: 'V', source: 'kiosk' }] },
                 { date: '2026-12-08', members: [{ member_id: 'M1', mark: 'V', source: 'kiosk' }] }] }, error: null };
  } };
  const auditUrls = [];
  const fetchFn = async (url) => {
    auditUrls.push(url);
    if (url.indexOf('2026-12-08') !== -1) return { status: 200, json: async () => ({ errCode: 500 }) };
    return { status: 200, json: async () => ({ errCode: 200, items: [{ memberId: 'M1', attendMark: 'V' }] }) };
  };
  const progress = [];
  const out = await A.runAudit(sb, { apiBase: 'https://zen.example', unitId: 'UNIT01011', fetchFn, onProgress: p => progress.push(p),
    classes: [{ class_ref: 1, class_name: '甲班', class_id: 'C1' }, { class_ref: 2, class_name: '乙班', class_id: 'C2' },
              { class_ref: 3, class_name: '丙班', class_id: 'C3' }, { class_ref: 4, class_name: '丁班', class_id: 'MANUAL-9' }] });
  assert.strictEqual(out.totalSessions, 2);
  assert.deepStrictEqual(out.rows.map(r => r.type), [T_FAILED]);
  assert.deepStrictEqual(out.skipped.map(s2 => s2.class_name), ['乙班', '丙班', '丁班']);
  assert.ok(sbCalls.every(f => f === 'get_class_audit_snapshot'), '稽核唯讀');
  assert.ok(progress.some(p => p.sessionIndex === 2 && p.sessionTotal === 2));
  assert.ok(auditUrls.length && auditUrls.every(u => u.indexOf('unitId=UNIT01011') !== -1), '查官方名單一律帶本精舍 unitId');
  // 沒給 unitId：該堂記為官方查詢失敗，不會默默當成普宜去查
  const noUnit = await A.runAudit(sb, { apiBase: 'https://zen.example', fetchFn,
    classes: [{ class_ref: 1, class_name: '甲班', class_id: 'C1' }] });
  assert.ok(noUnit.rows.length === 2 && noUnit.rows.every(r => r.type === T_FAILED), '缺 unitId 不可查');

  console.log('✅ zenclass_audit.test.js 全部通過');
})().catch(e => { console.error('❌', e); process.exit(1); });
