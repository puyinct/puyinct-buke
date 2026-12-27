'use strict';
// 職責：補課系統自動化測試 runner ── 呼叫「測試 Supabase 專案」的 RPC，比對預期結果。
// 執行：本機雙擊 run.bat（或指令 node run.js）
// 只用 Node 內建 https 模組，不裝任何 npm 套件（比照 grabber/node_syncer/sync.js 的寫法）。
//
// ⚠️ 這支腳本只能對著「測試專案」跑，絕對不能對正式環境跑！
//    config.json 指向哪個專案由 test/config.json 決定，下面會自動擋掉正式環境的網址。
//
// 前提（第一次用，或測試專案重建過，才需要重做）：
//   1) 到測試專案的 SQL Editor 貼過 db/full_setup_all_in_one.sql（建表 + 建函式）
//   2) 到測試專案的 SQL Editor 貼過 test/seed.sql（建測試輔助 RPC；2026-12-22 起每次執行會自動呼叫 test_reseed 重建今天的資料）
//   3) test/config.json 填的是測試專案的 URL/anon key（不是正式環境的）
//
// 以後要加新測試案例：抄下面 test(...) 的寫法，複製一段改內容即可，
// 需要新的種子資料就去改 test/seed.sql 的 test_get_seed_ids()，把新欄位加進去。

const fs = require('fs');
const path = require('path');
const https = require('https');
const { URL } = require('url');

const CFG = JSON.parse(fs.readFileSync(path.join(__dirname, 'config.json'), 'utf8'));
const SUPABASE_URL = CFG.SUPABASE_URL;
const SUPABASE_ANON_KEY = CFG.SUPABASE_ANON_KEY;

// ── 安全防呆：擋掉正式環境（普宜精舍正式專案 ID 的固定字串）──────────
if (!SUPABASE_URL || SUPABASE_URL.includes('yiowkvxwvwpzebdriksu')) {
  console.error('❌ config.json 指向的不是測試專案（疑似正式環境），已中止執行！');
  console.error('   測試絕對不能跑在正式環境的 Supabase 專案上。');
  process.exit(1);
}

// ── 共用：呼叫 Supabase RPC ──────────────────────────────
function rpc(name, params) {
  return new Promise((resolve, reject) => {
    const u = new URL(SUPABASE_URL + '/rest/v1/rpc/' + name);
    const body = Buffer.from(JSON.stringify(params || {}), 'utf8');
    const req = https.request({
      hostname: u.hostname,
      path: u.pathname,
      method: 'POST',
      headers: {
        'apikey': SUPABASE_ANON_KEY,
        // 2026-12-07：新式金鑰（sb_publishable_／sb_secret_）不是 JWT，不可放 Authorization 標頭，只送 apikey
        'Content-Type': 'application/json',
        'Content-Length': body.length,
      },
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json;
        try { json = JSON.parse(text); } catch (e) { json = text; }
        if (res.statusCode >= 400) {
          reject(new Error(`RPC ${name} 回傳 ${res.statusCode}：${text}`));
        } else {
          resolve(json);
        }
      });
    });
    req.on('error', reject);
    req.setTimeout(15000, () => req.destroy(new Error('連線逾時（15 秒）')));
    req.write(body);
    req.end();
  });
}

// ── 共用：日期小工具（台北時間，跟 sync.js 同樣算法）──────────────
function todayStr() {
  const t = new Date(Date.now() + 8 * 3600 * 1000);
  const p2 = n => String(n).padStart(2, '0');
  return t.getUTCFullYear() + '-' + p2(t.getUTCMonth() + 1) + '-' + p2(t.getUTCDate());
}
function addDays(dateStr, days) {
  const d = new Date(dateStr + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  const p2 = n => String(n).padStart(2, '0');
  return d.getUTCFullYear() + '-' + p2(d.getUTCMonth() + 1) + '-' + p2(d.getUTCDate());
}

// ── 測試小工具 ──────────────────────────────
let pass = 0, fail = 0;
async function test(name, fn) {
  try {
    await fn();
    pass++;
    console.log('✅ ' + name);
  } catch (e) {
    fail++;
    console.log('❌ ' + name);
    console.log('   ' + e.message);
  }
}
function assertEqual(actual, expected, label) {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a !== e) throw new Error((label || '') + ' 預期 ' + e + '，實際拿到 ' + a);
}

// ── 主流程 ──────────────────────────────
(async () => {
  console.log('=== 補課系統自動化測試 ===');
  console.log('對象專案：' + SUPABASE_URL);
  console.log('');

  let seed = null;

  await test('連線 + 重建今天的種子資料（test_reseed）', async () => {
    // 2026-12-22：每次先把假資料重建成「今天」，不用再每天手動重貼 test/seed.sql
    try {
      seed = await rpc('test_reseed', {});
    } catch (e) {
      if (/test_reseed|PGRST202|404/.test(e.message)) {
        throw new Error('測試專案還沒有 test_reseed，請到 puyi-buke-test 的 SQL Editor 貼一次 test/seed.sql（之後就不用再貼）');
      }
      throw e;
    }
    if (!seed || !seed.staff_id) {
      throw new Error('找不到 test_staff，請先到測試專案 SQL Editor 貼過 test/seed.sql');
    }
    if (!seed.member_甲_id || !seed.session_absent_id || !seed.session_today_id) {
      throw new Error('種子資料不完整，請重新貼一次 test/seed.sql（可重複執行）');
    }
  });

  // 只有種子資料就緒才繼續跑後面的測試，避免連鎖噴一堆看不懂的錯誤
  if (seed && seed.staff_id) {

    await test('kiosk_lookup_member：補課期限＝缺課日＋40天（不是舊的週數公式）', async () => {
      const r = await rpc('kiosk_lookup_member', {
        p_staff_id: seed.staff_id,
        p_member_code: seed.member_甲_code,
      });
      if (!r.found) throw new Error('查無測試學員甲，種子資料可能沒建好');
      const cls = (r.classes || []).find(c => c.class_ref === seed.class_id);
      if (!cls) throw new Error('回傳資料裡找不到測試班（class_ref 對不上）');
      const absence = (cls.absences || [])[0];
      if (!absence) throw new Error('回傳資料裡沒有缺課紀錄（可能已經過期，或種子資料日期需要調整）');
      const expected = addDays(seed.absence_date, 40);
      assertEqual(absence.deadline_date, expected, '補課截止日');
    });

    await test('ingest_kiosk_attendance：刷卡同步不能覆蓋既有 group_id', async () => {
      const before = await rpc('test_get_member_group', { p_member_id: '900000001' });
      if (before !== '男1組') throw new Error('種子資料的 group_id 不是預期的「男1組」，可能被之前跑過的測試污染，重貼一次 seed.sql 再試');

      await rpc('ingest_kiosk_attendance', {
        p_unit_id: 'TESTUNIT',
        p_date: todayStr(),
        p_class: {
          class_id: 'TEST-CLASS-01', class_name: '測試班', level: '中',
          day_night: '夜', day_of_week: '三', start_time: '19:00', end_time: '21:00',
          period_num: 1, week_num: 2, is_cancelled: false,
        },
        p_records: [{
          member_id: '900000001', name: '測試甲', dharma_name: '傳測',
          group_id: '刷卡系統給的錯誤組別',  // 故意給一個跟種子資料不同的值，驗證不會被寫進去
          group_num: '1-1', mark: 'V', checkin_time: null, is_dropped: false,
        }],
      });

      const after = await rpc('test_get_member_group', { p_member_id: '900000001' });
      assertEqual(after, before, 'group_id 不應該被刷卡同步覆蓋');
    });

    // ── 2026-11-25 櫃台「撤銷這筆」kiosk_undo_makeup_attendance ─────────────
    const S = () => seed.staff_id;
    const newMakeup = () => rpc('test_reset_makeup', { p_member_db_id: seed.member_甲_id, p_session_ref: seed.session_absent_id });
    const state = (mkId) => rpc('test_get_makeup_state', { p_makeup_id: mkId });
    const attend = (mkId) => rpc('kiosk_makeup_attend', { p_staff_id: S(), p_makeup_id: mkId, p_machine_number: null });
    const undo = (attId, staffId) => rpc('kiosk_undo_makeup_attendance', { p_staff_id: (staffId != null ? staffId : S()), p_attendance_id: attId });
    async function latestAttendanceId(mkId) {
      const log = await rpc('kiosk_get_today_log', { p_staff_id: S() });
      const rows = (log || []).filter(r => r.makeup_id === mkId);
      if (!rows.length) throw new Error('今日到場紀錄找不到這筆補課（kiosk_get_today_log 可能沒回傳 makeup_id／attendance_id）');
      return rows[rows.length - 1].attendance_id;
    }
    async function expectError(promise, keyword) {
      try { await promise; } catch (e) {
        if (keyword && !e.message.includes(keyword)) throw new Error('錯誤訊息不對：' + e.message);
        return;
      }
      throw new Error('預期要被擋下，結果卻成功了');
    }

    await test('撤銷：kiosk_get_today_log 影片補課列有 attendance_id／makeup_id', async () => {
      const mk = await newMakeup();
      await attend(mk);
      const attId = await latestAttendanceId(mk);
      if (!attId) throw new Error('attendance_id 是空的');
      await undo(attId);
    });

    await test('撤銷：到場→補課完成→撤銷，補課回待補課、出勤 M→O、到場紀錄刪除', async () => {
      const mk = await newMakeup();
      await attend(mk);
      await rpc('kiosk_makeup_complete', { p_staff_id: S(), p_makeup_id: mk });
      const mid = await state(mk);
      assertEqual([mid.status, mid.mark], ['已完成', 'M'], '完成後');
      await undo(await latestAttendanceId(mk));
      const s = await state(mk);
      assertEqual([s.status, s.completed_date, s.mark, s.attendance_count], ['待補課', null, 'O', 0], '撤銷後');
    });

    await test('撤銷：只到場未結案，撤銷後到場紀錄刪除、狀態維持待補課', async () => {
      const mk = await newMakeup();
      await attend(mk);
      await undo(await latestAttendanceId(mk));
      const s = await state(mk);
      assertEqual([s.status, s.mark, s.attendance_count], ['待補課', 'O', 0], '撤銷後');
    });

    await test('撤銷：「尚未補完」結案後撤銷，到場紀錄刪除、狀態維持待補課', async () => {
      const mk = await newMakeup();
      await attend(mk);
      await rpc('kiosk_makeup_depart', { p_staff_id: S(), p_makeup_id: mk });
      await undo(await latestAttendanceId(mk));
      const s = await state(mk);
      assertEqual([s.status, s.mark, s.attendance_count], ['待補課', 'O', 0], '撤銷後');
    });

    await test('撤銷：同一堂來兩次（尚未補完＋補課完成），只撤銷最後一筆，前一次保留', async () => {
      const mk = await newMakeup();
      await attend(mk);
      await rpc('kiosk_makeup_depart', { p_staff_id: S(), p_makeup_id: mk });
      await attend(mk);
      await rpc('kiosk_makeup_complete', { p_staff_id: S(), p_makeup_id: mk });
      await undo(await latestAttendanceId(mk));
      const s = await state(mk);
      assertEqual([s.status, s.mark, s.attendance_count], ['待補課', 'O', 1], '撤銷後');
    });

    await test('撤銷：同一堂來兩次，撤銷較早那筆（尚未補完），已完成要保留', async () => {
      const mk = await newMakeup();
      await attend(mk);
      await rpc('kiosk_makeup_depart', { p_staff_id: S(), p_makeup_id: mk });
      const log = await rpc('kiosk_get_today_log', { p_staff_id: S() });
      const firstId = (log || []).filter(r => r.makeup_id === mk)[0].attendance_id;
      await attend(mk);
      await rpc('kiosk_makeup_complete', { p_staff_id: S(), p_makeup_id: mk });
      await undo(firstId);
      const s = await state(mk);
      assertEqual([s.status, s.mark, s.attendance_count], ['已完成', 'M', 1], '撤銷較早那筆後');
    });

    await test('撤銷：非今天的到場紀錄要被擋', async () => {
      const mk = await newMakeup();
      await attend(mk);
      const attId = await latestAttendanceId(mk);
      await rpc('test_shift_attendance_days', { p_attendance_id: attId, p_days: 1 });
      await expectError(undo(attId), '只能撤銷今天');
      const s = await state(mk);
      assertEqual(s.attendance_count, 1, '被擋後到場紀錄應該還在');
    });

    await test('撤銷：不存在的 id、無效義工都要被擋', async () => {
      await expectError(undo(999999999999), '找不到這筆到場紀錄');
      const mk = await newMakeup();
      await attend(mk);
      const attId = await latestAttendanceId(mk);
      await expectError(undo(attId, 999999999999), '義工身分無效');
      const s = await state(mk);
      assertEqual(s.attendance_count, 1, '被擋後到場紀錄應該還在');
      await undo(attId); // 收尾
    });

    // ── 2026-12-01 點名頁「今天調來的學員」get_today_rollcall.transfers_in ─────────────
    const rollcall = () => rpc('get_today_rollcall', { p_member_db_id: seed.member_甲_id });
    const moveTransfer = (code, days) => rpc('test_set_transfer_day', { p_member_id: code, p_offset_days: days });
    const transfersIn = (r) => {
      if (!Array.isArray(r.transfers_in)) throw new Error('回傳沒有 transfers_in（可能還沒貼 5_點名頁顯示調來學員.sql）');
      return r.transfers_in;
    };

    await test('點名頁：點名者看得到今天調來的學員', async () => {
      const row = transfersIn(await rollcall()).find(t => t.member_name === '測試丙');
      if (!row) throw new Error('transfers_in 找不到「測試丙」（種子資料日期可能過期，重貼 seed.sql 再試）');
      assertEqual(
        [row.dharma_name, row.from_class_name, row.status, row.attended_at, row.late_mark],
        ['傳調', '測試日班', '已登記', null, null], '調來學員欄位');
    });

    await test('點名頁：昨天／明天調來的學員不會出現', async () => {
      // 先重設成昨天／明天並確認各有 1 筆，避免「根本沒資料」也算通過
      assertEqual(await moveTransfer('900000004', -1), 1, '昨天調班筆數');
      assertEqual(await moveTransfer('900000005', 1), 1, '明天調班筆數');
      assertEqual(transfersIn(await rollcall()).map(t => t.member_name), ['測試丙'], '今天調來名單');
    });

    await test('點名頁：調來的學員不會混進 members，報到人數不變', async () => {
      const ATTENDED = ['V', 'L', 'LL', 'A', 'M', 'ML', 'D', 'N', 'E']; // 同 ui/leader/rollcall.js
      const summary = (r) => [r.members.map(m => m.name).sort(), r.members.filter(m => ATTENDED.includes(m.mark)).length];
      const withTransfer = await rollcall();
      assertEqual(transfersIn(withTransfer).length, 1, '有人調來時的筆數');
      let without;
      try {
        await moveTransfer('900000003', 5);
        without = await rollcall();
      } finally {
        await moveTransfer('900000003', 0); // 還原
      }
      assertEqual(without.transfers_in, [], '沒人調來時應該是空陣列');
      assertEqual(summary(withTransfer), summary(without), '名單與報到人數');
      assertEqual(summary(withTransfer)[0], ['測試甲', '測試乙'].sort(), '本班名單');
    });

    // ── 2026-12-02 班長看板「今天調來的學員」get_class_view.transfers_in ─────────────
    // 沿用上面點名頁的種子資料（丙今天、丁昨天、戊明天調來測試班），班長是測試乙
    const classView = () => rpc('get_class_view', { p_member_db_id: seed.member_乙_id });
    const classTransfersIn = (r) => {
      if (!Array.isArray(r.transfers_in)) throw new Error('回傳沒有 transfers_in（可能還沒貼 6_班長看板顯示調來學員.sql，或測試乙還沒指派班長→重貼 seed.sql）');
      return r.transfers_in;
    };

    await test('班長看板：班長看得到今天調來的學員', async () => {
      const row = classTransfersIn(await classView()).find(t => t.member_name === '測試丙');
      if (!row) throw new Error('transfers_in 找不到「測試丙」（種子資料日期可能過期，重貼 seed.sql 再試）');
      assertEqual(
        [row.dharma_name, row.from_class_name, row.status, row.attended_at, row.late_mark],
        ['傳調', '測試日班', '已登記', null, null], '調來學員欄位');
    });

    await test('班長看板：昨天／明天調來的學員不會出現', async () => {
      assertEqual(await moveTransfer('900000004', -1), 1, '昨天調班筆數');
      assertEqual(await moveTransfer('900000005', 1), 1, '明天調班筆數');
      assertEqual(classTransfersIn(await classView()).map(t => t.member_name), ['測試丙'], '今天調來名單');
    });

    await test('班長看板：members 內容與人數不因調來學員改變', async () => {
      const withTransfer = await classView();
      assertEqual(classTransfersIn(withTransfer).length, 1, '有人調來時的筆數');
      let without;
      try {
        await moveTransfer('900000003', 5);
        without = await classView();
      } finally {
        await moveTransfer('900000003', 0); // 還原
      }
      assertEqual(without.transfers_in, [], '沒人調來時應該是空陣列');
      assertEqual(withTransfer.members, without.members, 'members 內容');
      assertEqual([withTransfer.class_name, withTransfer.total_sessions], [without.class_name, without.total_sessions], '班名與總堂數');
      assertEqual(withTransfer.members.map(m => m.name).sort(), ['測試甲', '測試乙'].sort(), '本班名單');
    });

  }

  console.log('');
  console.log('=== 結果：' + pass + ' 過、' + fail + ' 沒過 ===');
  if (fail > 0) {
    console.log('（有測試沒過，先不要把對應的 SQL 貼到正式環境，回報給 Claude 一起看）');
  }
  process.exit(fail > 0 ? 1 : 0);
})().catch(e => {
  console.error('測試腳本本身出錯：', e);
  process.exit(1);
});
