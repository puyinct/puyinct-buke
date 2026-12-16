'use strict';
// node ui/admin/db_version_check.test.js
const assert = require('assert');
const V = require('./db_version_check.js');
const REQ = require('../../config/db_required.js');

assert.strictEqual(V.buildMessage(9, REQ), null, '剛好 → 不提醒');
assert.strictEqual(V.buildMessage(12, REQ), null, '資料庫比較新 → 不提醒');
const m1 = V.buildMessage(8, REQ);
assert.ok(m1.indexOf('缺第 9 號修正') !== -1 && m1.indexOf('9_資料庫版本號.sql') !== -1, '差一號');
const m2 = V.buildMessage(6, REQ);
assert.ok(m2.indexOf('缺第 7～9 號修正') !== -1 && m2.indexOf('7_櫃台主班優先取進行中的班.sql') !== -1, '差多號列出檔名');
const m3 = V.buildMessage(null, REQ);
assert.ok(m3.indexOf('無法確認資料庫版本') === 2, '讀不到版本');
assert.strictEqual(V.buildMessage(null, null), null, '沒載入設定 → 不提醒');
assert.ok(V.buildMessage(1, { REQUIRED: 2, FILES: { 2: '<b>x' } }).indexOf('&lt;b&gt;x') !== -1, '檔名跳脫');
// 每個需要的號碼都要有檔名
for (let n = 1; n <= REQ.REQUIRED; n++) assert.ok(REQ.FILES[n], '缺檔名 ' + n);
console.log('✅ db_version_check.test.js 全部通過');
