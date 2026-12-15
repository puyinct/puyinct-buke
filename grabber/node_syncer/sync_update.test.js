'use strict';
// 職責：sync.js 自動更新的單元測試（node grabber/node_syncer/sync_update.test.js）
// 不連網：用假的下載函式與暫存資料夾測「什麼情況可以換、什麼情況不能換」。
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const S = require('./sync.js');

(async () => {
  const real = fs.readFileSync(path.join(__dirname, 'sync.js'), 'utf8');
  const newer = real.replace("'use strict';", "'use strict';\n// 新版測試註解");

  // checkNewSource 純函式
  assert.strictEqual(S.checkNewSource(newer, real).ok, true, '完整新版可以換');
  assert.strictEqual(S.checkNewSource(real, real).same, true, '內容相同不換');
  assert.strictEqual(S.checkNewSource(real.replace(/\n/g, '\r\n'), real).same, true, '只差換行也算相同');
  assert.strictEqual(S.checkNewSource(newer.slice(0, newer.length - 200), real).ok, false, '下載到一半不換');
  assert.strictEqual(S.checkNewSource('<html>404: Not Found</html>', real).ok, false, '錯誤網頁不換');
  const broken = newer.replace('async function main() {', 'async function main() {{');
  const r1 = S.checkNewSource(broken, real);
  assert.ok(!r1.ok && r1.reason.indexOf('語法錯誤') === 0, '語法錯誤不換');
  const noUnit = newer.split('unitId').join('unitXX');
  assert.ok(S.checkNewSource(noUnit, real).reason.indexOf('unitId') !== -1, '缺必要片段不換');
  assert.strictEqual(S.updateUrl('puyinct/puyinct-buke'),
    'https://raw.githubusercontent.com/puyinct/puyinct-buke/main/grabber/node_syncer/sync.js');

  // selfUpdate：在暫存資料夾放一份 sync.js 模擬
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'syncupd-'));
  const file = path.join(dir, 'sync.js');
  const logs = [];
  const say = m => logs.push(m);
  const ok = text => async () => ({ status: 200, text });
  const reset = () => { fs.writeFileSync(file, real, 'utf8'); try { fs.unlinkSync(file + '.bak'); } catch (e) {} logs.length = 0; };

  reset();
  assert.strictEqual(await S.selfUpdate({ repo: '', file, get: ok(newer), log: say }), 'skip', '沒設 GITHUB_REPO 不檢查');
  assert.strictEqual(logs.length, 0);

  assert.strictEqual(await S.selfUpdate({ repo: 'a/b c', file, get: ok(newer), log: say }), 'bad-config');

  reset();
  assert.strictEqual(await S.selfUpdate({ repo: 'a/b', file, get: ok(real), log: say }), 'same');
  assert.strictEqual(logs.length, 0, '相同版本不記錄');
  assert.ok(!fs.existsSync(file + '.bak'));

  reset();
  assert.strictEqual(await S.selfUpdate({ repo: 'a/b', file, get: ok(newer), log: say }), 'updated');
  assert.strictEqual(fs.readFileSync(file, 'utf8'), newer, '換成新版');
  assert.strictEqual(fs.readFileSync(file + '.bak', 'utf8'), real, '舊版有備份');
  assert.ok(!fs.existsSync(file + '.new'), '暫存檔已清掉');
  assert.ok(logs[0].indexOf('已更新同步程式') === 0);

  for (const [name, get] of [
    ['斷線', async () => { throw new Error('連線逾時'); }],
    ['404', async () => ({ status: 404, text: '404: Not Found' })],
    ['不完整', ok(newer.slice(0, 3000))],
    ['語法錯', ok(broken)],
  ]) {
    reset();
    assert.strictEqual(await S.selfUpdate({ repo: 'a/b', file, get, log: say }), 'failed', name);
    assert.strictEqual(fs.readFileSync(file, 'utf8'), real, name + '：保留舊版');
    assert.ok(!fs.existsSync(file + '.new') && !fs.existsSync(file + '.bak'), name + '：沒留下雜檔');
    assert.ok(logs[0].indexOf('檢查更新失敗，沿用目前版本') === 0, name + '：有記錄');
  }
  fs.rmSync ? fs.rmSync(dir, { recursive: true, force: true }) : null;
  console.log('✅ sync_update.test.js 全部通過');
})().catch(e => { console.error('❌', e); process.exit(1); });
