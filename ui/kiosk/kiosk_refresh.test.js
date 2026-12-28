// 職責：kiosk_refresh.js 排程規則的測試。執行：node ui/kiosk/kiosk_refresh.test.js
'use strict';
const assert = require('assert');
const { create } = require('./kiosk_refresh.js');
(async () => {
  let t = 1000, busy = false, hidden = false, next = 'ok'; const runs = [], st = [];
  const r = create({ now: () => t, isBusy: () => busy, isHidden: () => hidden, intervalMs: 60000,
    run: async o => { runs.push(o.force); return next; }, onStatus: s => st.push(s.kind) });
  await r.tick(); assert.strictEqual(runs.length, 0, '還沒登入不更新');
  r.start(); await r.tick(); assert.strictEqual(runs.length, 1, '一開始就更新');
  t += 59000; await r.tick(); assert.strictEqual(runs.length, 1);
  t += 1000; await r.tick(); assert.strictEqual(runs.length, 2, '每分鐘一次');
  // 編輯中先等，編輯完補上
  t += 60000; busy = true; await r.tick(); await r.tick(); assert.strictEqual(runs.length, 2); assert.strictEqual(st.at(-1), 'paused');
  busy = false; await r.tick(); assert.strictEqual(runs.length, 3);
  // 視窗看不到時不定時更新，但按了按鈕仍會更新；切回來馬上更新
  hidden = true; t += 60000; await r.tick(); assert.strictEqual(runs.length, 3);
  r.soon(); t += 600; await r.tick(); assert.strictEqual(runs.length, 4);
  hidden = false; t += 6000; await r.onVisible(); assert.strictEqual(runs.length, 5);
  t += 1000; await r.onVisible(); assert.strictEqual(runs.length, 5, '剛更新過就不再更新');
  // 連按多次只更新一次；force 不管忙不忙
  r.soon(); t += 300; r.soon(); t += 300; await r.tick(); assert.strictEqual(runs.length, 5); t += 300; await r.tick(); assert.strictEqual(runs.length, 6);
  busy = true; await r.nowPlease(true); assert.deepStrictEqual([runs.length, runs.at(-1)], [7, true]); busy = false;
  // 失敗：顯示失敗、下一分鐘再試；作廢：馬上再試
  next = 'fail'; await r.nowPlease(true); assert.strictEqual(st.at(-1), 'fail'); t += 1000; await r.tick(); assert.strictEqual(runs.length, 8);
  next = 'stale'; t += 60000; await r.tick(); next = 'ok'; await r.tick(); assert.strictEqual(runs.length, 10); assert.strictEqual(st.at(-1), 'ok');
  r.stop(); t += 99999; await r.tick(); assert.strictEqual(runs.length, 10, '登出後停止');
  console.log('✅ kiosk_refresh.test.js 全部通過');
})().catch(e => { console.error('❌', e); process.exit(1); });
