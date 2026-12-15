// 職責：zenclass_sync.js 的單元測試（Node 原生 assert，不需額外套件）
// 執行：node domain/zenclass_sync.test.js

'use strict';

const assert = require('assert');
const Z = require('./zenclass_sync');

(async function main() {
  // ── 日期與星期 ───────────────────────────────────────────
  assert.strictEqual(Z.weekdayOf('2026-12-15'), '二');
  assert.strictEqual(Z.weekdayOf('2026-12-13'), '日', '週日要回「日」');
  assert.strictEqual(Z.weekdayOf('2026-12-19'), '六');
  assert.strictEqual(Z.isValidDateStr('2026-02-30'), false, '不存在的日期');
  assert.strictEqual(Z.isValidDateStr('2026/12/15'), false, '格式錯誤');
  assert.throws(() => Z.weekdayOf('abc'));
  // 台北今天：UTC 2026-12-15 17:00 = 台北 12-16 01:00
  assert.strictEqual(Z.taipeiToday(Date.UTC(2026, 11, 15, 17, 0)), '2026-12-16');
  assert.strictEqual(Z.taipeiToday(Date.UTC(2026, 11, 15, 15, 59)), '2026-12-15');

  // ── 挑班 ─────────────────────────────────────────────────
  const classes = [
    { class_ref: 1, class_name: '二夜初級班', status: '進行中', day_of_week: '二', class_id: 'CLS1' },
    { class_ref: 2, class_name: '二日初級班', status: '進行中', day_of_week: '二', class_id: 'MANUAL-1' },
    { class_ref: 3, class_name: '三夜中級班', status: '進行中', day_of_week: '三', class_id: 'CLS3' },
    { class_ref: 4, class_name: '二夜高級班', status: '已結業', day_of_week: '二', class_id: 'CLS4' },
  ];
  assert.deepStrictEqual(Z.pickClassesForDate(classes, '2026-12-15').map(c => c.class_ref), [1, 2]);
  assert.deepStrictEqual(Z.pickClassesForDate(classes, '2026-12-13'), [], '週日沒班 → 空陣列');
  assert.strictEqual(Z.isManualClass(classes[1]), true);
  assert.strictEqual(Z.isManualClass(classes[0]), false);

  // ── 組資料 ───────────────────────────────────────────────
  const items = [
    { memberId: 'A1', aliasName: '王一', attendMark: 'V', isDroppedClass: false, classGroupId: '男1組' },
    { memberId: 'A2', aliasName: '退班', attendMark: '', isDroppedClass: true },
    { memberId: 'A3', aliasName: '', attendMark: null },
  ];
  const recs = Z.buildPRecords(items);
  assert.deepStrictEqual(recs.map(r => r.member_id), ['A1', 'A3'], '已退班者不寫入');
  assert.strictEqual(recs[0].group_id, '男1組');
  assert.strictEqual(recs[1].mark, null);
  const pc = Z.buildPClass(classes[0]);
  assert.strictEqual(pc.class_id, 'CLS1');
  assert.strictEqual(pc.is_cancelled, false);

  // ── 錯誤訊息 ─────────────────────────────────────────────
  assert.ok(Z.friendlyError(new TypeError('Failed to fetch')).indexOf('連不到 zenclass') === 0);
  assert.strictEqual(Z.friendlyError(Z.zenError('official', '官方查詢失敗（代碼 500）')), '官方查詢失敗（代碼 500）');
  assert.strictEqual(Z.friendlyError(new Error('duplicate key value violates')), '發生錯誤，請稍後再試', '原始錯誤不外露');

  // ── syncClasses：假的 fetch 與 sb ─────────────────────────
  const calls = [];
  function fakeFetch(map) {
    return async (url) => {
      calls.push(url);
      if (/credentials/.test(url)) throw new Error('不應帶 credentials');
      for (const key of Object.keys(map)) {
        if (url.indexOf(key) !== -1) {
          const v = map[key];
          if (v === 'NETWORK') throw new TypeError('Failed to fetch');
          return { status: 200, json: async () => v };
        }
      }
      return { status: 200, json: async () => ({ errCode: 200, items: [] }) };
    };
  }
  function fakeSb(opts) {
    const rpcCalls = [];
    return {
      rpcCalls,
      rpc: async (fn, params) => {
        rpcCalls.push({ fn, params });
        if (fn === 'auto_bind_class_id') return { data: opts.bind || { ok: true }, error: null };
        if (fn === 'ingest_kiosk_attendance') {
          if (opts.ingestFail) return { data: null, error: { message: 'boom' } };
          return { data: { synced: params.p_records.length }, error: null };
        }
        return { data: null, error: null };
      },
    };
  }
  const base = { apiBase: 'https://zen.example', unitId: 'UNIT01071', dateStr: '2026-12-15' };

  // 1) 正常：一班一般、一班 MANUAL 綁定成功
  let sb = fakeSb({});
  let res = await Z.syncClasses(sb, { ...base, classes: classes.slice(0, 2), fetchFn: fakeFetch({
    'classId=CLS1': { errCode: 200, items },
    'class_date_infos': { errCode: 200, items: [{ className: '二日初級班', classId: 'CLS2' }] },
    'classId=CLS2': { errCode: 200, items: [items[0]] },
  }) });
  assert.deepStrictEqual(res.map(r => [r.status, r.synced]), [['ok', 2], ['bound_ok', 1]]);
  assert.ok(sb.rpcCalls.some(c => c.fn === 'auto_bind_class_id' && c.params.p_class_id === 'CLS2'));
  assert.ok(calls.every(u => u.indexOf('https://zen.example/meditation/api/kiosk/') === 0));

  // 2) MANUAL 比對不到 → unbound；綁定衝突 → conflict
  res = await Z.syncClasses(fakeSb({}), { ...base, classes: [classes[1]], fetchFn: fakeFetch({
    'class_date_infos': { errCode: 200, items: [{ className: '別的班', classId: 'X' }] } }) });
  assert.strictEqual(res[0].status, 'unbound');
  res = await Z.syncClasses(fakeSb({ bind: { ok: false, reason: 'conflict' } }), { ...base, classes: [classes[1]], fetchFn: fakeFetch({
    'class_date_infos': { errCode: 200, items: [{ className: '二日初級班', classId: 'CLS2' }] } }) });
  assert.strictEqual(res[0].status, 'conflict');

  // 3) 一班官方失敗、一班網路失敗、一班寫入失敗：各自 error，不中斷
  const three = [classes[0], { ...classes[0], class_ref: 9, class_name: '網路班', class_id: 'NET' },
    { ...classes[0], class_ref: 10, class_name: '正常班', class_id: 'OK' }];
  res = await Z.syncClasses(fakeSb({}), { ...base, classes: three, fetchFn: fakeFetch({
    'classId=CLS1': { errCode: 500 }, 'classId=NET': 'NETWORK', 'classId=OK': { errCode: 200, items } }) });
  assert.deepStrictEqual(res.map(r => r.status), ['error', 'error', 'ok']);
  assert.strictEqual(res[0].message, '官方查詢失敗（代碼 500）');
  assert.ok(res[1].message.indexOf('國內網路') !== -1);
  res = await Z.syncClasses(fakeSb({ ingestFail: true }), { ...base, classes: [classes[0]], fetchFn: fakeFetch({
    'classId=CLS1': { errCode: 200, items } }) });
  assert.strictEqual(res[0].status, 'error');
  assert.strictEqual(res[0].message, '寫入補課系統失敗，請稍後再試');

  // 4) 沒有班 → 空結果；日期錯誤 → 丟錯
  assert.deepStrictEqual(await Z.syncClasses(fakeSb({}), { ...base, classes: [], fetchFn: fakeFetch({}) }), []);
  await assert.rejects(Z.syncClasses(fakeSb({}), { ...base, dateStr: '2026-13-01', classes: [], fetchFn: fakeFetch({}) }));

  // 5) 官方 0 人：照樣呼叫 ingest，寫入 0 筆
  res = await Z.syncClasses(fakeSb({}), { ...base, classes: [classes[0]], fetchFn: fakeFetch({ 'classId=CLS1': { errCode: 200, items: [] } }) });
  assert.deepStrictEqual([res[0].status, res[0].synced], ['ok', 0]);

  // 5b) 官方名單網址一律帶本精舍 unitId（沒帶時官方預設當普宜，其他精舍查到 0 筆）
  const seen = [];
  await Z.syncClasses(fakeSb({}), { ...base, unitId: 'UNIT01011', classes: [classes[0]],
    fetchFn: async (url) => { seen.push(url); return { status: 200, json: async () => ({ errCode: 200, items: [] }) }; } });
  assert.ok(seen.some(u => u.indexOf('class_attend_records') !== -1 && u.indexOf('unitId=UNIT01011') !== -1), '名單查詢帶 unitId');
  await assert.rejects(Z.fetchAttendRecords(async () => { throw new Error('不應連線'); }, 'https://zen.example', '2026-12-15', 'CLS1'),
    e => e.message.indexOf('UNIT_ID') !== -1, '缺 unitId 直接擋下');

  // 6) 連線卡住 → 逾時後自動重試一次；重試成功就照常
  let n = 0;
  const flaky = async (url, init) => {
    n++;
    if (n === 1) return new Promise((_, rej) => { if (init && init.signal) init.signal.addEventListener('abort', () => rej(new Error('aborted'))); });
    return { status: 200, json: async () => ({ errCode: 200, items: [{ memberId: 'Q1' }] }) };
  };
  const items2 = await Z.zenFetchJson(flaky, 'https://zen.example/x', { timeoutMs: 50 });
  assert.strictEqual(n, 2, '第一次卡住要重試一次');
  assert.strictEqual(items2.length, 1);
  // 兩次都卡住 → network 錯誤
  const hang = () => new Promise(() => {});
  await assert.rejects(Z.zenFetchJson(hang, 'https://zen.example/x', { timeoutMs: 30 }), e => e.kind === 'network');
  // 兩次都斷線 → network 錯誤，白話訊息
  let calls2 = 0;
  await assert.rejects(Z.zenFetchJson(async () => { calls2++; throw new TypeError('Failed to fetch'); }, 'u', { timeoutMs: 50 }),
    e => e.kind === 'network' && e.message.indexOf('國內網路') !== -1);
  assert.strictEqual(calls2, 2);

  console.log('✅ zenclass_sync.test.js 全部通過');
})().catch(e => { console.error('❌', e); process.exit(1); });
