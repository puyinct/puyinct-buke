// 職責：easy_date.js、easy_time.js 與學長代登記時間檢查的測試。執行：node ui/easy_inputs.test.js
'use strict';
const assert = require('assert');
const D = require('./easy_date.js');
const T = require('./easy_time.js');

assert.strictEqual(D.label('2026-12-30', '2026-12-28'), '12 月 30 日（週三）');
assert.strictEqual(D.label('2027-01-06', '2026-12-28'), '2027 年 1 月 6 日（週三）', '跨年要寫年份');
assert.strictEqual(D.label('', '2026-12-28'), '');
let c = D.monthCells(2026, 12, '2026-12-07', '2026-12-29');
assert.strictEqual(c.blanks, 2, '2026-12-01 是週二');
assert.strictEqual(c.days.length, 31);
assert.deepStrictEqual([6, 7, 29, 30].map(d => c.days[d - 1].disabled), [true, false, false, true]);
c = D.monthCells(2028, 2, '', '');
assert.strictEqual(c.days.length, 29, '閏年');
assert.ok(c.days.every(x => !x.disabled), '沒有範圍時每天都能選');

for (let H = 0; H < 24; H++) for (const mi of ['00', '10', '37']) {
  const v = `${String(H).padStart(2, '0')}:${mi}`, s = T.split(v);
  assert.strictEqual(T.join(s.ap, s.h, s.mi), v, '來回換算 ' + v);
}
assert.deepStrictEqual(T.split('19:10'), { ap: '下午', h: 7, mi: '10' });
assert.strictEqual(T.join('下午', 12, '00'), '12:00');
assert.strictEqual(T.join('上午', 12, '00'), '00:00');
assert.strictEqual(T.join('', 7, '10'), '', '沒選上午下午就不算');
assert.strictEqual(T.join('下午', 7, ''), '');
// 學長代登記：時沒填要擋，不可變成 00 點
const { readPlannedSlot: R, isPastPlanned: P } = require('./leader/actions.js');
assert.ok(R('', '0').error && R('', '0').slot === '');
assert.deepStrictEqual(R('0', ''), { slot: '00:00', error: '' }, '真的填 0 點可以');
assert.deepStrictEqual(R('9', '5'), { slot: '09:05', error: '' });
assert.ok(R('24', '0').error); assert.ok(R('10', '60').error); assert.ok(R('-1', '0').error);
const now = new Date('2026-12-28T12:30:00');
assert.deepStrictEqual([P('2026-12-28', '09:00', now), P('2026-12-28', '13:00', now), P('2026-12-29', '09:00', now)], [true, false, false]);
console.log('✅ easy_inputs.test.js 全部通過');
