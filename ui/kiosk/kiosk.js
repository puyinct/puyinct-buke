// 職責：義工櫃台頁——登入邏輯、RPC 包裝、shell 初始化、今日清單載入、現場登記流程
// 不負責：DOM 渲染細節（kiosk_render.js）

'use strict';

const KIOSK_KEY = 'buke_kiosk_staff';

// ── RPC 包裝 ─────────────────────────────────────────────────────

async function staffLoginRpc(sb, username, password) {
  const { data, error } = await sb.rpc('staff_login', { p_username: username, p_password: password });
  if (error) throw new Error(error.message);
  return data; // null = 帳密錯誤
}

async function kioskGetDay(sb, staffId, date) {
  const { data, error } = await sb.rpc('kiosk_get_day', { p_staff_id: staffId, p_date: date });
  if (error) throw new Error(error.message);
  return data || { transfers: [], makeups: [], training_makeups: [] };
}

async function kioskTransferAttend(sb, staffId, transferId) {
  const { data, error } = await sb.rpc('kiosk_transfer_attend', { p_staff_id: staffId, p_transfer_id: transferId });
  if (error) throw new Error(error.message);
  return data;
}

async function kioskMakeupAttend(sb, staffId, makeupId, machineNumber) {
  const { data, error } = await sb.rpc('kiosk_makeup_attend', {
    p_staff_id: staffId, p_makeup_id: makeupId, p_machine_number: machineNumber ?? null,
  });
  if (error) throw new Error(error.message);
  return data;
}

// 依「今日到場記錄」推算目前使用中的機台（departed_at 未填＋有選機台）
function computeMachineStatus(records) {
  return (records || [])
    .filter(r => !r.departed_at && r.machine_number != null)
    .map(r => ({ machine_number: r.machine_number, member_name: r.member_name }));
}

async function kioskMakeupComplete(sb, staffId, makeupId) {
  const { data, error } = await sb.rpc('kiosk_makeup_complete', { p_staff_id: staffId, p_makeup_id: makeupId });
  if (error) throw new Error(error.message);
  return data;
}

// 2026-11-25 新增：櫃台「今日到場紀錄」撤銷這筆（影片補課、限當天；已完成會一併還原待補課）
async function kioskUndoMakeupAttendance(sb, staffId, attendanceId) {
  const { data, error } = await sb.rpc('kiosk_undo_makeup_attendance', { p_staff_id: staffId, p_attendance_id: attendanceId });
  if (error) throw new Error(error.message);
  return data;
}

async function kioskMakeupDepart(sb, staffId, makeupId) {
  const { data, error } = await sb.rpc('kiosk_makeup_depart', { p_staff_id: staffId, p_makeup_id: makeupId });
  if (error) throw new Error(error.message);
  return data;
}

async function kioskEditMakeup(sb, staffId, makeupId, sessionRef, earphone, plannedDate, plannedSlot, note) {
  const { data, error } = await sb.rpc('kiosk_edit_makeup', {
    p_staff_id: staffId, p_makeup_id: makeupId, p_session_ref: sessionRef,
    p_earphone: earphone, p_planned_date: plannedDate, p_planned_slot: plannedSlot, p_note: note
  });
  if (error) throw new Error(error.message);
  return data;
}

async function kioskGetTodayLog(sb, staffId) {
  const { data, error } = await sb.rpc('kiosk_get_today_log', { p_staff_id: staffId });
  if (error) throw new Error(error.message);
  return data || [];
}

async function kioskLookupMember(sb, staffId, memberCode) {
  const { data, error } = await sb.rpc('kiosk_lookup_member', { p_staff_id: staffId, p_member_code: memberCode });
  if (error) throw new Error(error.message);
  return data || { found: false };
}

async function kioskRegisterMakeup(sb, staffId, memberDbId, formData) {
  const { data, error } = await sb.rpc('kiosk_register_makeup', {
    p_staff_id:     staffId,
    p_member_db_id: memberDbId,
    p_session_ref:  formData.sessionRef,
    p_earphone:     formData.earphone ?? null,
    p_planned_date: formData.plannedDate || null,
    p_planned_slot: formData.plannedSlot || null,
    p_note:         formData.note || null,
  });
  if (error) throw new Error(error.message);
  return data;
}

async function kioskTrainingMakeupComplete(sb, staffId, trainingMakeupId) {
  const { data, error } = await sb.rpc('kiosk_training_makeup_complete', { p_staff_id: staffId, p_training_makeup_id: trainingMakeupId });
  if (error) throw new Error(error.message);
  return data;
}

// 2026-07-22 培訓補課比照影片補課加上到場（選機台）／取消到場／尚未補完
async function kioskTrainingMakeupAttend(sb, staffId, trainingMakeupId, machineNumber) {
  const { data, error } = await sb.rpc('kiosk_training_makeup_attend', {
    p_staff_id: staffId, p_training_makeup_id: trainingMakeupId, p_machine_number: machineNumber ?? null,
  });
  if (error) throw new Error(error.message);
  return data;
}

async function kioskTrainingMakeupCancelAttend(sb, staffId, trainingMakeupId) {
  const { data, error } = await sb.rpc('kiosk_training_makeup_cancel_attend', { p_staff_id: staffId, p_training_makeup_id: trainingMakeupId });
  if (error) throw new Error(error.message);
  return data;
}

async function kioskTrainingMakeupDepart(sb, staffId, trainingMakeupId) {
  const { data, error } = await sb.rpc('kiosk_training_makeup_depart', { p_staff_id: staffId, p_training_makeup_id: trainingMakeupId });
  if (error) throw new Error(error.message);
  return data;
}

async function fetchKioskTrainingClasses(sb) {
  const { data, error } = await sb.rpc('get_training_classes');
  if (error) throw new Error(error.message);
  return data || [];
}

async function fetchKioskTrainingSessions(sb, classRef) {
  const { data, error } = await sb.rpc('get_training_sessions', { p_class_ref: classRef });
  if (error) throw new Error(error.message);
  return data || [];
}

async function fetchKioskMakeupRules(sb) {
  try {
    const { data } = await sb.rpc('get_makeup_rules');
    return data ? { time_slots: [], ...data } : { notice: '', time_slots: [] };
  } catch (_) { return { notice: '', time_slots: [] }; }
}

async function kioskRegisterTrainingMakeup(sb, staffId, memberDbId, trainingSessionRef, note, plannedDate, plannedSlot, earphone) {
  const { data, error } = await sb.rpc('kiosk_register_training_makeup', {
    p_staff_id: staffId, p_member_db_id: memberDbId,
    p_training_session_ref: trainingSessionRef, p_note: note || null,
    p_planned_date: plannedDate || null, p_planned_slot: plannedSlot || null, p_earphone: earphone ?? null,
  });
  if (error) throw new Error(error.message);
  return data;
}

async function kioskRegisterTransfer(sb, staffId, memberDbId, fromSessionRef, toClassRef, toDate, note) {
  const { data, error } = await sb.rpc('kiosk_register_transfer', {
    p_staff_id:          staffId,
    p_member_db_id:      memberDbId,
    p_from_session_ref:  fromSessionRef,
    p_to_class_ref:      toClassRef,
    p_to_date:           toDate,
    p_note:              note || null,
  });
  if (error) throw new Error(error.message);
  return data;
}

async function kioskEditTransferNote(sb, staffId, transferId, note) {
  const { data, error } = await sb.rpc('kiosk_edit_transfer_note', { p_staff_id: staffId, p_transfer_id: transferId, p_note: note });
  if (error) throw new Error(error.message);
  return data;
}

async function kioskGetAttendanceAlerts(sb, staffId) {
  const { data, error } = await sb.rpc('kiosk_get_attendance_alerts', { p_staff_id: staffId });
  if (error) throw new Error(error.message);
  return data || { overdue_attendance: [], no_show: [], transfer_no_show: [] };
}

async function kioskMakeupCancelAttend(sb, staffId, makeupId) {
  const { data, error } = await sb.rpc('kiosk_makeup_cancel_attend', { p_staff_id: staffId, p_makeup_id: makeupId });
  if (error) throw new Error(error.message);
  return data;
}

async function kioskTransferResetToRegistered(sb, staffId, transferId) {
  const { data, error } = await sb.rpc('kiosk_transfer_reset_to_registered', { p_staff_id: staffId, p_transfer_id: transferId });
  if (error) throw new Error(error.message);
  return data;
}

// 2026-07-24 新增：對應「到場提醒」調班未到警示區塊的「標未到」按鈕
async function kioskTransferMarkAbsent(sb, staffId, transferId) {
  const { data, error } = await sb.rpc('kiosk_transfer_mark_absent', { p_staff_id: staffId, p_transfer_id: transferId });
  if (error) throw new Error(error.message);
  return data;
}

async function kioskCancelMakeup(sb, staffId, makeupId) {
  const { data, error } = await sb.rpc('kiosk_cancel_makeup', { p_staff_id: staffId, p_makeup_id: makeupId });
  if (error) throw new Error(error.message);
  return data;
}

// 2026-12-21 新增：櫃台編輯／取消培訓補課
async function kioskEditTrainingMakeup(sb, staffId, trainingMakeupId, plannedDate, plannedSlot, earphone, note) {
  const { data, error } = await sb.rpc('kiosk_edit_training_makeup', {
    p_staff_id: staffId, p_training_makeup_id: trainingMakeupId,
    p_planned_date: plannedDate, p_planned_slot: plannedSlot, p_earphone: earphone, p_note: note,
  });
  if (error) throw new Error(error.message);
  return data;
}

async function kioskCancelTrainingMakeup(sb, staffId, trainingMakeupId) {
  const { data, error } = await sb.rpc('kiosk_cancel_training_makeup', { p_staff_id: staffId, p_training_makeup_id: trainingMakeupId });
  if (error) throw new Error(error.message);
  return data;
}

async function kioskCancelTransfer(sb, staffId, transferId) {
  const { data, error } = await sb.rpc('kiosk_cancel_transfer', { p_staff_id: staffId, p_transfer_id: transferId });
  if (error) throw new Error(error.message);
  return data;
}

async function kioskGetTodayRegistrations(sb, staffId) {
  const { data, error } = await sb.rpc('kiosk_get_today_registrations', { p_staff_id: staffId });
  if (error) throw new Error(error.message);
  return data || { makeups: [], transfers: [] };
}

async function kioskGetUpcomingRegistrations(sb, staffId, daysAhead) {
  const { data, error } = await sb.rpc('kiosk_get_upcoming_registrations', {
    p_staff_id: staffId, p_days_ahead: daysAhead,
  });
  if (error) throw new Error(error.message);
  return data || { transfers: [], makeups: [], training_makeups: [] };
}

// ── 今天日期（台北時間） ──────────────────────────────────────────
function todayStr() {
  return new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Taipei' });
}

// ── 主程式 ───────────────────────────────────────────────────────
(async function () {
  if (typeof CONFIG === 'undefined') return;
  document.title = `${CONFIG.TEMPLE_NAME}課務系統　義工櫃台`;
  const titleEl = document.querySelector('.title');
  if (titleEl) titleEl.textContent = `${CONFIG.TEMPLE_NAME}課務系統　義工櫃台`;
  const sb = window.supabase.createClient(CONFIG.SUPABASE_URL, CONFIG.SUPABASE_ANON_KEY,
    { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
  const { renderTransfers, renderMakeups, renderMakeupRegisterForm, renderTransferRegisterForm } = window.KioskRender;

  const loginSection  = document.getElementById('login-section');
  const dashSection   = document.getElementById('dashboard-section');
  const staffNameEl   = document.getElementById('staff-name');
  const loginErrEl    = document.getElementById('login-err');
  let viewDate        = todayStr();   // 上面三張卡片看的是哪一天（平常就是今天）
  const sectionLabels = document.getElementById('kiosk-section-labels');

  let staff = null;
  try { staff = JSON.parse(sessionStorage.getItem(KIOSK_KEY)); } catch (_) {}

  // ── 未來預約補課／調班：兩區塊各自獨立的天數狀態（預設 7 天） ────
  let upcomingTransfersDays = 7;
  let upcomingMakeupsDays   = 7;
  let showClosedMakeups = false; // 2026-11-25：是否顯示「今天來過、已結案」的補課卡片

  // ── 更新機制（2026-12-28）─────────────────────────────────────
  // 任何按鈕做完 → 全部卡片一起更新；另外每分鐘自動更新一次（排程規則在 kiosk_refresh.js）。
  // 新增按鈕時，呼叫 RPC 的函式一律包在 act() 裡，不要自己挑幾塊更新，才不會又漏掉連動。
  const LOADING = '<p style="color:var(--muted);font-size:14px">載入中…</p>';
  const LIST_IDS = ['kiosk-attendance-alerts', 'kiosk-transfers', 'kiosk-makeups', 'kiosk-training-makeups',
    'kiosk-upcoming-transfers', 'kiosk-upcoming-makeups', 'kiosk-today-log', 'kiosk-today-registrations'];
  const TOUCH_PAUSE_MS = 60000;   // 清單裡剛選過機台等欄位，一分鐘內先不重畫，免得選到一半被清掉
  let acting = 0;                 // 正在送出的按鈕數
  let reqSeq = 0;                 // 每次抓資料的編號；途中有人按按鈕就作廢，免得舊資料蓋掉新狀態
  let lastDrawn = {};             // 各區塊上次畫的資料，內容一樣就不重畫（畫面不跳動）
  let lastTouch = 0;
  let knownToday = todayStr();

  const inLists = el => LIST_IDS.some(id => document.getElementById(id)?.contains(el));
  function isEditing() {
    return LIST_IDS.some(id => {
      const box = document.getElementById(id);
      return box && Array.from(box.querySelectorAll('.mk-edit-area, .tr-edit-area, [id^="tmk-edit-"], [id^="kup-mk-"][id$="-edit"]'))
        .some(a => a.childElementCount > 0);
    });
  }
  const isBusy = () => acting > 0 || isEditing() || !!document.querySelector('.easy-confirm')
    || Date.now() - lastTouch < TOUCH_PAUSE_MS;
  ['focusin', 'input', 'change'].forEach(type => dashSection.addEventListener(type, e => {
    if (e.target.matches('select, input, textarea') && inLists(e.target)) lastTouch = Date.now();
  }));

  /** 包住「會改資料」的動作：做的時候暫停更新，成功後全部卡片一起更新。
   *  force＝動作本身就在編輯表單裡（存好了，表單可以收掉） */
  const act = (fn, force) => async (...args) => {
    acting++; reqSeq++;
    try {
      const r = await fn(...args);
      lastDrawn = {}; lastTouch = 0;
      refresher.soon(force);
      return r;
    } finally { acting--; }
  };

  // 平常不顯示更新時間（會被誤會成「出勤資料上次同步的時間」），更新不了時才出現紅色提醒
  const refreshNote = document.getElementById('kiosk-refresh-note');
  const hhmm = t => new Date(t).toLocaleTimeString('zh-TW', { hour12: false, hour: '2-digit', minute: '2-digit' });
  let lastError = '';
  function showRefreshStatus({ kind, lastOk }) {
    const failed = kind === 'fail';
    refreshNote.hidden = !failed;
    if (!failed) { refreshNote.textContent = ''; return; }
    const offline = !navigator.onLine || /fetch|network/i.test(lastError);
    refreshNote.textContent = `⚠ ${offline ? '網路斷線' : '系統暫時沒有回應'}，`
      + (lastOk ? `畫面停在 ${hhmm(lastOk)} 的資料，` : '')
      + (offline ? '連上後會自動更新' : '稍後會自動再試');
  }
  const refresher = window.KioskRefresh.create({ run: refreshAll, isBusy, onStatus: showRefreshStatus });

  /** 抓全部區塊的資料並重畫。回傳值意義見 kiosk_refresh.js */
  async function refreshAll({ force }) {
    const seq = ++reqSeq;
    const date = viewDate;
    const id = staff.staff_id;
    const get = p => p.then(data => ({ data }), error => ({ error }));
    const sameDays = upcomingTransfersDays === upcomingMakeupsDays;
    const upT = get(kioskGetUpcomingRegistrations(sb, id, upcomingTransfersDays));
    const [day, log, alerts, regs, upTransfers, upMakeups] = await Promise.all([
      get(kioskGetDay(sb, id, date)), get(kioskGetTodayLog(sb, id)),
      get(kioskGetAttendanceAlerts(sb, id)), get(kioskGetTodayRegistrations(sb, id)),
      upT, sameDays ? upT : get(kioskGetUpcomingRegistrations(sb, id, upcomingMakeupsDays)),
    ]);
    if (seq !== reqSeq || !staff) return 'stale';
    if (!force && isBusy()) return 'busy';

    // 抓不到的區塊保留原畫面；第一次就失敗（還在「載入中」）才顯示錯誤
    const draw = (name, elIds, parts, extraKey, fn) => {
      const bad = parts.find(p => p.error);
      if (bad) {
        elIds.forEach(elId => {
          const el = document.getElementById(elId);
          if (el && !lastDrawn[name] && el.innerHTML.includes('載入中')) el.innerHTML = `<p class="buke-msg err">❌ ${bad.error.message}</p>`;
        });
        return;
      }
      const key = JSON.stringify([extraKey, parts.map(p => p.data)]);
      if (!force && lastDrawn[name] === key) return;
      fn(...parts.map(p => p.data));
      lastDrawn[name] = key;
    };
    draw('day', ['kiosk-transfers', 'kiosk-makeups', 'kiosk-training-makeups'], [day, log], [date, todayStr(), showClosedMakeups], (d, l) => drawDay(date, d, l));
    draw('alerts', ['kiosk-attendance-alerts'], [alerts], '', drawAlerts);
    draw('regs', ['kiosk-today-registrations'], [regs], '', drawRegistrations);
    draw('upT', ['kiosk-upcoming-transfers'], [upTransfers], upcomingTransfersDays, drawUpcomingTransfers);
    draw('upM', ['kiosk-upcoming-makeups'], [upMakeups], upcomingMakeupsDays, drawUpcomingMakeups);
    const bad = [day, log, alerts, regs, upTransfers, upMakeups].find(p => p.error);
    lastError = bad ? String(bad.error.message || bad.error) : '';
    return bad ? 'fail' : 'ok';
  }

  /** 換日期、剛登入：先顯示載入中，再整頁重抓 */
  function reloadWithLoading() {
    ['kiosk-transfers', 'kiosk-makeups', 'kiosk-training-makeups'].forEach(id => { document.getElementById(id).innerHTML = LOADING; });
    lastDrawn = {}; lastTouch = 0; reqSeq++;
    return refresher.nowPlease(true);
  }

  // ── 看哪一天 ──────────────────────────────────────────────────
  // 平常固定今天；頁面最下面「查看其他日期」才會換，換了上方會有黃色提醒與「回到今天」
  const { dayText } = window.KioskPickDay;
  const dayWord = () => viewDate === todayStr() ? '今日' : dayText(viewDate);
  function drawDayTitles() {
    const other = viewDate !== todayStr();
    document.getElementById('kiosk-today').textContent = `今天 ${dayText(todayStr(), true)}`;
    document.getElementById('kiosk-title-transfers').textContent = `${dayWord()}${other ? '的' : ''}日↔夜間調班補課`;
    document.getElementById('kiosk-title-makeups').textContent = `${dayWord()}補課`;
    document.getElementById('kiosk-title-training').textContent = `${dayWord()}培訓補課`;
    document.getElementById('kiosk-other-day').hidden = !other;
    document.getElementById('kiosk-other-day-text').textContent = other ? `您正在看 ${dayText(viewDate, true)} 的名單` : '';
  }
  function showDay(date) {
    viewDate = date;
    drawDayTitles();
    return reloadWithLoading();
  }
  /** 換日期會重畫清單，編輯到一半要先問 */
  const okToLeaveEdit = async () => !isEditing() || window.EasyConfirm.ask({
    title: '要放棄正在編輯的內容嗎？', html: '換日期後，還沒儲存的修改會不見。',
    okText: '是，換日期', noText: '不要，繼續編輯',
  });
  document.getElementById('btn-other-day').addEventListener('click', async () => {
    if (!await okToLeaveEdit()) return;
    const day = await window.KioskPickDay.ask({
      title: '要看哪一天的名單？', hint: '可以查過去的補課，也可以補按漏掉的到場紀錄。',
      value: '', okText: d => `看 ${d} 的名單`, noText: '不看，回上一頁',
    });
    if (!day || !staff) return;
    showDay(day);
    document.getElementById('kiosk-title-transfers').closest('.kiosk-section').scrollIntoView({ block: 'center' });
  });
  document.getElementById('btn-back-today').addEventListener('click', async () => {
    if (!await okToLeaveEdit()) return;
    showDay(todayStr());
    window.scrollTo(0, 0);
  });

  /** 櫃台電腦整晚沒關：隔天自動換成當天（義工正在看別的日期就不動） */
  function rollToNewDay() {
    const today = todayStr();
    if (!staff || today === knownToday || isBusy()) return;
    const wasOnToday = viewDate === knownToday;
    knownToday = today;
    if (wasOnToday) showDay(today); else drawDayTitles();
  }

  setInterval(() => { rollToNewDay(); refresher.tick(); }, 1000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresher.onVisible(); });

  // ── 未來預約補課／調班 ──────────────────────────────────────────
  function drawUpcomingTransfers(data) {
    window.KioskUpcomingRender.renderUpcomingTransfers(document.getElementById('kiosk-upcoming-transfers'), data.transfers, upcomingTransfersDays,
      act(transferId => kioskCancelTransfer(sb, staff.staff_id, transferId)));
  }

  function drawUpcomingMakeups(data) {
    window.KioskUpcomingRender.renderUpcomingMakeups(
      document.getElementById('kiosk-upcoming-makeups'), data.makeups, data.training_makeups, upcomingMakeupsDays,
      // 2026-08-13：這裡是義工找「不是今天」補課登記最直覺的地方，所以有編輯入口
      act((makeupId, sessionRef, earphone, plannedDate, plannedSlot, note) =>
        kioskEditMakeup(sb, staff.staff_id, makeupId, sessionRef, earphone, plannedDate, plannedSlot, note), true),
      // 2026-12-21：培訓補課列的編輯／取消登記
      {
        onEdit: act((trainingMakeupId, plannedDate, plannedSlot, earphone, note) =>
          kioskEditTrainingMakeup(sb, staff.staff_id, trainingMakeupId, plannedDate, plannedSlot, earphone, note), true),
        onCancel: act(trainingMakeupId => kioskCancelTrainingMakeup(sb, staff.staff_id, trainingMakeupId)),
      },
      act(makeupId => kioskCancelMakeup(sb, staff.staff_id, makeupId))
    );
  }

  /** 只換其中一塊的天數（7／14／30 天） */
  async function loadUpcoming(name, elId, days, drawFn) {
    const el = document.getElementById(elId);
    el.innerHTML = LOADING;
    lastDrawn[name] = null;
    try {
      const data = await kioskGetUpcomingRegistrations(sb, staff.staff_id, days());
      drawFn(data);
    } catch (err) {
      el.innerHTML = `<p class="buke-msg err">❌ ${err.message}</p>`;
    }
  }
  const loadUpcomingTransfers = () => loadUpcoming('upT', 'kiosk-upcoming-transfers', () => upcomingTransfersDays, drawUpcomingTransfers);
  const loadUpcomingMakeups   = () => loadUpcoming('upM', 'kiosk-upcoming-makeups', () => upcomingMakeupsDays, drawUpcomingMakeups);

  // ── 登入狀態切換 ─────────────────────────────────────────────
  function showDashboard() {
    loginSection.style.display  = 'none';
    dashSection.style.display   = 'block';
    staffNameEl.textContent     = staff.display_name || staff.role;
    knownToday                  = todayStr();
    ['kiosk-upcoming-transfers', 'kiosk-upcoming-makeups'].forEach(id => { document.getElementById(id).innerHTML = LOADING; });
    refresher.start();
    showDay(knownToday);
  }

  function showLogin() {
    refresher.stop();
    loginSection.style.display  = 'block';
    dashSection.style.display   = 'none';
  }

  // 2026-12-15：「同步…禪修班出勤資料」按鈕（只綁一次，避免登出再登入重複綁定）
  if (window.KioskZenSync) {
    window.KioskZenSync.init({ sb, onDone: () => { lastDrawn = {}; refresher.soon(); } });
  }


  // ── 登入表單 ─────────────────────────────────────────────────
  document.getElementById('login-form').addEventListener('submit', async e => {
    e.preventDefault();
    const btn  = e.target.querySelector('[type="submit"]');
    const user = e.target.querySelector('[name="username"]').value.trim();
    const pass = e.target.querySelector('[name="password"]').value;
    loginErrEl.textContent = '';
    btn.disabled = true; btn.textContent = '登入中…';
    try {
      const result = await staffLoginRpc(sb, user, pass);
      if (!result) {
        loginErrEl.textContent = '帳號或密碼錯誤，請重試。';
        btn.disabled = false; btn.textContent = '登入';
        return;
      }
      staff = result;
      sessionStorage.setItem(KIOSK_KEY, JSON.stringify(staff));
      showDashboard();
    } catch (err) {
      loginErrEl.textContent = `登入失敗：${err.message}`;
      btn.disabled = false; btn.textContent = '登入';
    }
  });

  // ── 登出 ─────────────────────────────────────────────────────
  document.getElementById('btn-logout').addEventListener('click', () => {
    sessionStorage.removeItem(KIOSK_KEY);
    staff = null;
    showLogin();
  });

  // ── 日期切換 ─────────────────────────────────────────────────

  // ── 今日到場記錄：每列「撤銷這筆」 ──────────────────────────────
  // 若原本已完成會改回待補課，卡片要重新出現在今日補課清單（由 act 的整頁更新處理）
  const todayLogCallbacks = {
    onUndo: act(attendanceId => kioskUndoMakeupAttendance(sb, staff.staff_id, attendanceId)),
  };

  // ── 到場提醒（B） ─────────────────────────────────────────────
  function drawAlerts(alerts) {
    window.KioskAlerts.renderAttendanceAlerts(alerts, {
      onDepart:   act(makeupId => kioskMakeupDepart(sb, staff.staff_id, makeupId)),
      onComplete: act(makeupId => kioskMakeupComplete(sb, staff.staff_id, makeupId)),
      onEdit: act((makeupId, sessionRef, earphone, plannedDate, plannedSlot, note) =>
        kioskEditMakeup(sb, staff.staff_id, makeupId, sessionRef, earphone, plannedDate, plannedSlot, note), true),
      onCancelReg: act(makeupId => kioskCancelMakeup(sb, staff.staff_id, makeupId)),
      lookupMember: memberCode => kioskLookupMember(sb, staff.staff_id, memberCode),
      onTransferMarkAbsent: act(transferId => kioskTransferMarkAbsent(sb, staff.staff_id, transferId)),
      onTransferCancel:     act(transferId => kioskCancelTransfer(sb, staff.staff_id, transferId)),
    });
  }

  // ── 今日登記清單（G） ─────────────────────────────────────────
  function drawRegistrations(regs) {
    window.KioskAlerts.renderTodayRegistrations(regs, {
      onCancelMakeup:   act(makeupId => kioskCancelMakeup(sb, staff.staff_id, makeupId)),
      onCancelTransfer: act(transferId => kioskCancelTransfer(sb, staff.staff_id, transferId)),
    });
  }

  // ── 今日調班／今日補課／今日培訓補課／今日到場記錄 ───────────────
  function drawDay(date, day, todayLogRecords) {
    const today = todayStr();
    drawDayTitles();
    const allMakeups = (day.makeups || []).map(m => ({
      ...m,
      is_overdue: m.deadline_date != null && today > m.deadline_date,
    }));
    // 2026-11-25：來過、已按「此堂課尚未補完」結案（有到場紀錄、目前沒有到場中）的卡片，
    // 預設從今日補課清單隱藏（通常當天不會再來）；義工可按清單下方「顯示」按鈕看回來。
    // 紀錄本身不受影響，仍在「今日到場紀錄」，且可在那邊「撤銷這筆」。
    const isClosedToday = m => (m.attend_count || 0) >= 1 && !m.has_open_attendance;
    const hiddenClosedCount = allMakeups.filter(isClosedToday).length;
    const makeups = showClosedMakeups ? allMakeups : allMakeups.filter(m => !isClosedToday(m));
    const machineStatus = computeMachineStatus(todayLogRecords);
    const machineCount = day.video_machine_count ?? (CONFIG.VIDEO_MACHINE_COUNT || 5);
    renderTransfers(day.transfers, {
      onAttend:   act(transferId => kioskTransferAttend(sb, staff.staff_id, transferId)),
      onEditNote: act((transferId, note) => kioskEditTransferNote(sb, staff.staff_id, transferId, note), true),
      onReset:    act(transferId => kioskTransferResetToRegistered(sb, staff.staff_id, transferId)),
      onCancel:   act(transferId => kioskCancelTransfer(sb, staff.staff_id, transferId)),
    }, dayWord());
    renderMakeups(makeups, {
      onAttend: act(async (makeupId, machineNumber) => {
        const result = await kioskMakeupAttend(sb, staff.staff_id, makeupId, machineNumber);
        if (result && result.warning) alert(result.warning); // 甲案：還有更早缺課的提醒
      }),
      onDepart:   act(makeupId => kioskMakeupDepart(sb, staff.staff_id, makeupId)),
      onComplete: act(makeupId => kioskMakeupComplete(sb, staff.staff_id, makeupId)),
      onEdit: act((makeupId, sessionRef, earphone, plannedDate, plannedSlot, note) =>
        kioskEditMakeup(sb, staff.staff_id, makeupId, sessionRef, earphone, plannedDate, plannedSlot, note), true),
      lookupMember: memberCode => kioskLookupMember(sb, staff.staff_id, memberCode),
      onCancelAttend: act(makeupId => kioskMakeupCancelAttend(sb, staff.staff_id, makeupId)),
      onCancelReg:    act(makeupId => kioskCancelMakeup(sb, staff.staff_id, makeupId)),
    }, machineStatus, machineCount, dayWord());
    if (hiddenClosedCount > 0 || showClosedMakeups) {
      const mkEl = document.getElementById('kiosk-makeups');
      if (mkEl) {
        const note = document.createElement('p');
        note.style.cssText = 'font-size:13px;color:var(--muted);margin:8px 0 0';
        note.innerHTML = showClosedMakeups
          ? '目前連「來過、已按尚未補完」的人也一起顯示。 <button type="button" class="buke-btn buke-btn-ghost" id="mk-toggle-closed" style="font-size:12px;padding:3px 10px;min-height:28px">收起已處理的人</button>'
          : `另有 ${hiddenClosedCount} 位來過、已按「尚未補完」的人已隱藏${date === today ? '（紀錄在下方今日到場記錄）' : ''}。 <button type="button" class="buke-btn buke-btn-ghost" id="mk-toggle-closed" style="font-size:12px;padding:3px 10px;min-height:28px">顯示</button>`;
        mkEl.appendChild(note);
        note.querySelector('#mk-toggle-closed').addEventListener('click', () => {
          showClosedMakeups = !showClosedMakeups;
          reqSeq++;
          refresher.nowPlease(true);
        });
      }
    }
    // 今日清單本身沒帶 planned_date（就是畫面選的這天），補上給編輯表單當預設值
    const trainingToday = (day.training_makeups || []).map(t => ({ ...t, planned_date: t.planned_date || date }));
    renderTrainingMakeupsToday(trainingToday, {
      onAttend: act(async (trainingMakeupId, machineNumber) => {
        const result = await kioskTrainingMakeupAttend(sb, staff.staff_id, trainingMakeupId, machineNumber);
        if (result && result.warning) alert(result.warning); // 甲案：還有更早培訓補課登記的提醒
      }),
      onCancelAttend: act(trainingMakeupId => kioskTrainingMakeupCancelAttend(sb, staff.staff_id, trainingMakeupId)),
      onDepart:       act(trainingMakeupId => kioskTrainingMakeupDepart(sb, staff.staff_id, trainingMakeupId)),
      onComplete:     act(trainingMakeupId => kioskTrainingMakeupComplete(sb, staff.staff_id, trainingMakeupId)),
      onEdit: act((trainingMakeupId, plannedDate, plannedSlot, earphone, note) =>
        kioskEditTrainingMakeup(sb, staff.staff_id, trainingMakeupId, plannedDate, plannedSlot, earphone, note), true),
      onCancelReg: act(trainingMakeupId => kioskCancelTrainingMakeup(sb, staff.staff_id, trainingMakeupId)),
    }, machineStatus, machineCount, dayWord());
    KioskRender.renderTodayLog(todayLogRecords, todayLogCallbacks);
  }

  // ── 現場查詢學員（補課） ──────────────────────────────────────
  {
    const form      = document.getElementById('mk-lookup-form');
    const inputEl   = document.getElementById('mk-lookup-input');
    const suggestEl = document.getElementById('mk-lookup-suggest');
    const msgEl     = document.getElementById('mk-lookup-msg');
    const resultEl  = document.getElementById('mk-lookup-result');

    function onFoundMakeup(result) {
      renderMakeupRegisterForm(
        'mk-lookup-result',
        result,
        result.classes || [],
        todayStr(),
        act(formData => kioskRegisterMakeup(sb, staff.staff_id, formData.memberDbId, formData)),
        () => {
          resultEl.innerHTML = '';
          inputEl.value = '';
          suggestEl.innerHTML = '';
          msgEl.textContent = '✅ 已登記，清單已更新。可繼續輸入下一位學員。';
          msgEl.style.color = 'var(--ok-tx)';
        },
        // 2026-08-13 新增：查詢結果裡「已登記」的缺課旁邊編輯按鈕，接到既有 kioskEditMakeup
        act((makeupId, sessionRef, earphone, plannedDate, plannedSlot, note) =>
          kioskEditMakeup(sb, staff.staff_id, makeupId, sessionRef, earphone, plannedDate, plannedSlot, note))
      );
    }

    form.addEventListener('submit', async e => {
      e.preventDefault();
      const value = inputEl.value.trim();
      const btn   = e.target.querySelector('[type="submit"]');
      btn.disabled = true; btn.textContent = '查詢中…';
      try {
        await window.KioskNameSearch.kioskSmartLookup(sb, staff.staff_id, value, {
          resultEl, msgEl, onFound: onFoundMakeup,
        });
      } catch (err) {
        msgEl.textContent = `❌ ${err.message}`; msgEl.style.color = 'var(--danger-tx)';
      }
      btn.disabled = false; btn.textContent = '查詢';
    });

    window.KioskNameSearch.attachLiveNameSearch(sb, () => staff.staff_id, {
      inputEl, suggestEl, resultEl, msgEl, onFound: onFoundMakeup,
    });
  }

  // ── 現場查詢學員（調班） ──────────────────────────────────────
  {
    const form      = document.getElementById('tr-lookup-form');
    const inputEl   = document.getElementById('tr-lookup-input');
    const suggestEl = document.getElementById('tr-lookup-suggest');
    const msgEl     = document.getElementById('tr-lookup-msg');
    const resultEl  = document.getElementById('tr-lookup-result');

    function onFoundTransfer(result) {
      renderTransferRegisterForm(
        'tr-lookup-result',
        result,
        result.classes || [],
        act(async (memberDbId, fromSessionRef, toClassRef, toDate, note) => {
          await kioskRegisterTransfer(sb, staff.staff_id, memberDbId, fromSessionRef, toClassRef, toDate, note);
          resultEl.innerHTML = '';
          inputEl.value = '';
          suggestEl.innerHTML = '';
          msgEl.textContent = '✅ 已登記，清單已更新。可繼續輸入下一位學員。';
          msgEl.style.color = 'var(--ok-tx)';
        })
      );
    }

    form.addEventListener('submit', async e => {
      e.preventDefault();
      const value = inputEl.value.trim();
      const btn   = e.target.querySelector('[type="submit"]');
      btn.disabled = true; btn.textContent = '查詢中…';
      try {
        await window.KioskNameSearch.kioskSmartLookup(sb, staff.staff_id, value, {
          resultEl, msgEl, onFound: onFoundTransfer,
        });
      } catch (err) {
        msgEl.textContent = `❌ ${err.message}`; msgEl.style.color = 'var(--danger-tx)';
      }
      btn.disabled = false; btn.textContent = '查詢';
    });

    window.KioskNameSearch.attachLiveNameSearch(sb, () => staff.staff_id, {
      inputEl, suggestEl, resultEl, msgEl, onFound: onFoundTransfer,
    });
  }

  // ── 現場查詢學員（培訓補課） ─────────────────────────────────
  {
    const form      = document.getElementById('training-lookup-form');
    const inputEl   = document.getElementById('training-lookup-input');
    const suggestEl = document.getElementById('training-lookup-suggest');
    const msgEl     = document.getElementById('training-lookup-msg');
    const resultEl  = document.getElementById('training-lookup-result');

    async function onFoundTraining(member) {
      const [classes, rules] = await Promise.all([
        fetchKioskTrainingClasses(sb),
        fetchKioskMakeupRules(sb),
      ]);
      window.KioskTrainingRender.renderTrainingRegisterForm(
        'training-lookup-result', member, classes, rules,
        (classRef) => fetchKioskTrainingSessions(sb, classRef),
        act(async (trainingSessionRef, note, plannedDate, plannedSlot, earphone) => {
          await kioskRegisterTrainingMakeup(sb, staff.staff_id, member.member_db_id, trainingSessionRef, note, plannedDate, plannedSlot, earphone);
          resultEl.innerHTML = '';
          inputEl.value = '';
          suggestEl.innerHTML = '';
          msgEl.textContent = '✅ 培訓補課已登記，清單已更新。可繼續輸入下一位學員。';
          msgEl.style.color = 'var(--ok-tx)';
        })
      );
    }

    form.addEventListener('submit', async e => {
      e.preventDefault();
      const value = inputEl.value.trim();
      const btn   = e.target.querySelector('[type="submit"]');
      btn.disabled = true; btn.textContent = '查詢中…';
      try {
        await window.KioskNameSearch.kioskSmartLookup(sb, staff.staff_id, value, {
          resultEl, msgEl, onFound: onFoundTraining,
        });
      } catch (err) {
        msgEl.textContent = `❌ ${err.message}`; msgEl.style.color = 'var(--danger-tx)';
      }
      btn.disabled = false; btn.textContent = '查詢';
    });

    window.KioskNameSearch.attachLiveNameSearch(sb, () => staff.staff_id, {
      inputEl, suggestEl, resultEl, msgEl, onFound: onFoundTraining,
    });
  }

  // ── 現場登記／預約分頁切換（同時只開一個，選中變深色） ──────────
  document.querySelectorAll('[data-tab-panel]').forEach(btn => {
    btn.addEventListener('click', () => {
      const alreadyActive = btn.classList.contains('active');
      document.querySelectorAll('[data-tab-panel]').forEach(b => b.classList.remove('active'));
      document.querySelectorAll('.kiosk-regpanel').forEach(p => { p.style.display = 'none'; });
      if (!alreadyActive) {
        btn.classList.add('active');
        document.getElementById(btn.dataset.tabPanel).style.display = 'block';
      }
    });
  });

  // ── 未來預約補課／調班：天數切換 pill（兩區塊各自獨立） ──────────
  document.querySelectorAll('[data-daypills]').forEach(group => {
    group.querySelectorAll('.kiosk-daypill').forEach(btn => {
      btn.addEventListener('click', () => {
        if (btn.classList.contains('active')) return;
        group.querySelectorAll('.kiosk-daypill').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        const days = Number(btn.dataset.days);
        if (group.dataset.daypills === 'upcoming-transfers') {
          upcomingTransfersDays = days;
          loadUpcomingTransfers();
        } else if (group.dataset.daypills === 'upcoming-makeups') {
          upcomingMakeupsDays = days;
          loadUpcomingMakeups();
        }
      });
    });
  });

  // 所有函式與按鈕都準備好了才進入畫面
  if (staff) { showDashboard(); } else { showLogin(); }

  // ── 今日調班／今日補課／今日登記清單：標題點擊收合展開（登記多時避免畫面太長）──
  // 只切換內容 div 的 display，資料重新整理時只會換 innerHTML，收合狀態不受影響
  document.querySelectorAll('[data-collapse-target]').forEach(header => {
    header.addEventListener('click', () => {
      const target = document.getElementById(header.dataset.collapseTarget);
      if (!target) return;
      const collapsing = target.style.display !== 'none';
      target.style.display = collapsing ? 'none' : '';
      header.classList.toggle('collapsed', collapsing);
    });
  });
})();

if (typeof window !== 'undefined') {
  window.KioskLogic = {
    kioskGetDay, kioskTransferAttend, kioskMakeupAttend, kioskMakeupComplete,
    kioskMakeupDepart, kioskEditMakeup, kioskGetTodayLog,
    kioskLookupMember, kioskRegisterMakeup, kioskRegisterTransfer, kioskEditTransferNote,
    fetchKioskTrainingClasses, fetchKioskTrainingSessions, kioskRegisterTrainingMakeup,
    kioskTrainingMakeupComplete, kioskTrainingMakeupAttend, kioskTrainingMakeupCancelAttend,
    kioskTrainingMakeupDepart,
    kioskGetAttendanceAlerts, kioskMakeupCancelAttend, kioskTransferResetToRegistered,
    kioskCancelMakeup, kioskCancelTransfer, kioskGetTodayRegistrations,
    kioskGetUpcomingRegistrations, kioskUndoMakeupAttendance,
  };
}
