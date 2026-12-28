// 職責：學長/班長代登記表單（代補課登記/取消、代調班）
// 供 render.js 掛按鈕事件；呼叫 Supabase RPC 時帶 p_acting_leader_db_id
'use strict';

/**
 * 2026-11-20：學長／班長「代為登記補課」可選的缺課清單。
 * 除了「還沒登記過」的缺課（unregistered_absences），也納入「補到一半」的堂次——
 * 已經到場補過、而且義工已按過「此堂課尚未補完」（目前沒有到場中），期限未過，
 * 讓學長可以直接再登記一次、改約新的補課時間（register_makeup 是 ON CONFLICT 更新
 * 同一筆登記，已補過的到場紀錄與備註都會保留）。到場中、還沒來過的登記不納入
 * （還沒來過的用「已登記補課」那區的「改預約時間」）。
 * @param {object} row  StudentRow（含 unregistered_absences、makeups）
 */
function getProxyAbsences(row) {
  const today = new Date().toLocaleDateString('sv-SE');
  const fresh = (row.unregistered_absences || []).filter(a => !(a.deadline_date && a.deadline_date < today));
  const half = (row.makeups || [])
    .filter(mk => mk.status === '待補課' && !mk.is_overdue
      && !(mk.deadline_date && mk.deadline_date < today)
      && (mk.attend_count || 0) >= 1 && !mk.has_open_attendance)
    .map(mk => ({
      session_ref:   mk.session_ref,
      session_date:  mk.session_date,
      mark:          null,
      deadline_date: mk.deadline_date,
      attend_count:  mk.attend_count,
      half_done:     true,
    }));
  return fresh.concat(half).sort((a, b) => String(a.session_date).localeCompare(String(b.session_date)));
}

/** 代登記選單／標題用的缺課文字（補到一半的標示已到幾次） */
function proxyAbsenceLabel(a) {
  return a.half_done
    ? `${a.session_date}（補到一半，已到 ${a.attend_count} 次，再登記會改約新時間）`
    : `${a.session_date}（${a.mark}）`;
}

/**
 * 讀「時／分」兩格。2026-12-28：時沒填要擋下來，不可默默存成 00 點。
 * @returns {{ slot: string, error: string }} error 有值＝不能送出
 */
function readPlannedSlot(hourVal, minuteVal) {
  const h = String(hourVal ?? '').trim();
  const m = String(minuteVal ?? '').trim() || '0';
  if (h === '') return { slot: '', error: '請填入幾點（時）。' };
  if (!/^\d{1,2}$/.test(h) || Number(h) > 23) return { slot: '', error: '「時」請填 0 到 23。' };
  if (!/^\d{1,2}$/.test(m) || Number(m) > 59) return { slot: '', error: '「分」請填 0 到 59。' };
  return { slot: `${h.padStart(2, '0')}:${m.padStart(2, '0')}`, error: '' };
}

/** 預約的日期時間是不是已經過去（跟櫃台、培訓補課同一種判斷） */
function isPastPlanned(dateStr, slot, now) {
  return new Date(`${dateStr}T${slot}:00`) < (now || new Date());
}

/** 今天（YYYY-MM-DD），日期欄最早只能選到今天 */
function todayForMin() { return new Date().toLocaleDateString('sv-SE'); }

/** 代補課表單欄位＋送出按鈕的 body HTML（不含選堂次，那段由呼叫端視情況接在前面） */
function buildProxyMakeupFieldsHtml() {
  return `
    <label style="display:block;margin-bottom:12px;font-size:16px">補課方式
      <select name="method" class="buke-select" style="display:block;width:100%;margin-top:4px">
        <option value="影音">影音</option>
        <option value="精舍培訓課程">精舍培訓課程</option>
      </select>
    </label>
    <div style="margin-bottom:12px;font-size:18px">預定補課日期
      <input type="date" name="planned_date" required class="buke-input" min="${todayForMin()}">
    </div>
    <div style="display:flex;gap:10px;margin-bottom:12px;max-width:300px">
      <label style="flex:1;font-size:18px">時
        <input type="number" name="hour" min="0" max="23" placeholder="時" class="buke-input" style="display:block;width:100%;margin-top:4px">
      </label>
      <label style="flex:1;font-size:18px">分
        <input type="number" name="minute" min="0" max="59" value="0" class="buke-input" style="display:block;width:100%;margin-top:4px">
      </label>
    </div>
    <label class="buke-check" style="margin-bottom:16px;max-width:440px">
      <input type="checkbox" name="earphone"> 要借耳機
    </label>
    <div class="proxy-msg" style="margin-bottom:10px;font-size:16px;color:var(--danger)"></div>
    <div style="display:flex;gap:10px">
      <button type="button" class="buke-btn proxy-submit">送出代登記</button>
      <button type="button" class="buke-btn-ghost proxy-cancel">取消</button>
    </div>
  `;
}

/**
 * 開啟「代為登記補課」彈窗（bottom sheet）
 * @param {HTMLElement} formEl       相容既有呼叫保留，內部不再使用
 * @param {object}      sb           Supabase client
 * @param {number}      memberDbId   目標學員的 members.id
 * @param {number}      sessionRef   預填的缺課堂次 id
 * @param {number}      leaderDbId   登入者（學長/班長）的 members.id
 * @param {Function}    onDone       成功後回呼
 * @param {string}      [extraHtml]  接在欄位最上方的唯讀顯示（例如缺課日期）
 */
function renderProxyMakeupForm(formEl, sb, memberDbId, sessionRef, leaderDbId, onDone, extraHtml = '') {
  const sheet = window.LeaderModal.openSheet({
    title: '代為登記補課',
    bodyHtml: extraHtml + buildProxyMakeupFieldsHtml(),
    onMount(panelEl) {
      const msgEl = panelEl.querySelector('.proxy-msg');

      panelEl.querySelector('.proxy-cancel').addEventListener('click', () => sheet.close());

      panelEl.querySelector('.proxy-submit').addEventListener('click', async () => {
        const method      = panelEl.querySelector('[name=method]').value;
        const plannedDate = panelEl.querySelector('[name=planned_date]').value;
        const time        = readPlannedSlot(panelEl.querySelector('[name=hour]').value, panelEl.querySelector('[name=minute]').value);
        const earphone    = panelEl.querySelector('[name=earphone]').checked;

        const problem = !plannedDate ? '請填入預定日期。'
          : plannedDate < todayForMin() ? '預定日期已經過了，請重新選日期。'
          : time.error || (isPastPlanned(plannedDate, time.slot) ? '這個時間已經過了，請選晚一點的時間。' : '');
        if (problem) { msgEl.style.color = 'var(--danger-tx)'; msgEl.textContent = `⚠ ${problem}`; return; }

        const plannedSlot = time.slot;
        msgEl.style.color = 'var(--muted)';
        msgEl.textContent = '送出中…';

        try {
          const { error } = await sb.rpc('register_makeup', {
            p_member_db_id:        memberDbId,
            p_session_ref:         sessionRef,
            p_method:              method,
            p_earphone:            earphone,
            p_planned_date:        plannedDate,
            p_planned_slot:        plannedSlot,
            p_acting_leader_db_id: leaderDbId,
          });
          if (error) throw new Error(error.message);
          msgEl.style.color = 'var(--ok)';
          msgEl.textContent = '✓ 已登記';
          onDone && onDone();
          sheet.close();
        } catch (e) {
          msgEl.style.color = 'var(--danger)';
          msgEl.textContent = `❌ ${e.message}`;
        }
      });
    },
  });

  return sheet;
}

/**
 * 開啟「代為登記補課」彈窗，若學員有多筆未登記缺課堂次，先在彈窗最上方讓學長選一堂
 * （只有 1 筆時直接開表單，不用多選一次）
 * @param {HTMLElement} formEl     相容既有呼叫保留，內部不再使用
 * @param {object}      sb
 * @param {object}      row        StudentRow（含 unregistered_absences）
 * @param {number}      leaderDbId
 */
function renderProxyMakeupPicker(formEl, sb, row, leaderDbId) {
  const absences = getProxyAbsences(row);
  if (!absences.length) return;

  if (absences.length === 1) {
    const dateHtml = `<div style="margin-bottom:14px;font-size:16px">缺課日期：${proxyAbsenceLabel(absences[0])}</div>`;
    renderProxyMakeupForm(formEl, sb, row.id, absences[0].session_ref, leaderDbId, null, dateHtml);
    return;
  }

  const opts = absences.map(a =>
    `<option value="${a.session_ref}">${proxyAbsenceLabel(a)}</option>`
  ).join('');

  const bodyHtml = `
    <label style="display:block;margin-bottom:14px;font-size:16px">選擇缺課堂次
      <select name="pick_session" class="buke-select" style="display:block;width:100%;margin-top:4px">${opts}</select>
    </label>
    ${buildProxyMakeupFieldsHtml()}
  `;

  let sessionRef = parseInt(absences[0].session_ref, 10);

  const sheet = window.LeaderModal.openSheet({
    title: '代為登記補課',
    bodyHtml,
    onMount(panelEl) {
      const msgEl = panelEl.querySelector('.proxy-msg');

      panelEl.querySelector('[name=pick_session]').addEventListener('change', (e) => {
        sessionRef = parseInt(e.target.value, 10);
      });

      panelEl.querySelector('.proxy-cancel').addEventListener('click', () => sheet.close());

      panelEl.querySelector('.proxy-submit').addEventListener('click', async () => {
        const method      = panelEl.querySelector('[name=method]').value;
        const plannedDate = panelEl.querySelector('[name=planned_date]').value;
        const time        = readPlannedSlot(panelEl.querySelector('[name=hour]').value, panelEl.querySelector('[name=minute]').value);
        const earphone    = panelEl.querySelector('[name=earphone]').checked;

        const problem = !plannedDate ? '請填入預定日期。'
          : plannedDate < todayForMin() ? '預定日期已經過了，請重新選日期。'
          : time.error || (isPastPlanned(plannedDate, time.slot) ? '這個時間已經過了，請選晚一點的時間。' : '');
        if (problem) { msgEl.style.color = 'var(--danger-tx)'; msgEl.textContent = `⚠ ${problem}`; return; }

        const plannedSlot = time.slot;
        msgEl.style.color = 'var(--muted)';
        msgEl.textContent = '送出中…';

        try {
          const { error } = await sb.rpc('register_makeup', {
            p_member_db_id:        row.id,
            p_session_ref:         sessionRef,
            p_method:              method,
            p_earphone:            earphone,
            p_planned_date:        plannedDate,
            p_planned_slot:        plannedSlot,
            p_acting_leader_db_id: leaderDbId,
          });
          if (error) throw new Error(error.message);
          msgEl.style.color = 'var(--ok)';
          msgEl.textContent = '✓ 已登記';
          sheet.close();
        } catch (e) {
          msgEl.style.color = 'var(--danger)';
          msgEl.textContent = `❌ ${e.message}`;
        }
      });
    },
  });

  return sheet;
}

/**
 * 開啟「改預約補課時間」彈窗（bottom sheet），2026-08-13 新增。
 * 用途：學長/班長改一筆「已登記、未逾期」補課的預約日期/時段/耳機/備註——
 * 跟代登記（renderProxyMakeupPicker）不同，這支不能選堂次，堂次已經固定，
 * 只是把既有登記的時間改掉，呼叫的是 leader_edit_makeup_time（非 register_makeup）。
 * @param {object} sb          Supabase client
 * @param {object} mk          該筆補課（含 makeup_id/planned_date/planned_slot/earphone/note）
 * @param {string} studentName 顯示用學員姓名
 * @param {number} leaderDbId  登入者（學長/班長）的 members.id
 * @param {Function} onDone    成功後回呼（重新整理看板用）
 */
function renderEditMakeupTimeSheet(sb, mk, studentName, leaderDbId, onDone) {
  const [ph0, pm0] = (mk.planned_slot || '').split(':');

  const bodyHtml = `
    <div style="margin-bottom:12px;font-size:18px">預定補課日期
      <input type="date" name="planned_date" class="buke-input" min="${todayForMin()}" value="${mk.planned_date || ''}">
    </div>
    <div style="display:flex;gap:10px;margin-bottom:12px;max-width:300px">
      <label style="flex:1;font-size:18px">時
        <input type="number" name="hour" min="0" max="23" class="buke-input" style="display:block;width:100%;margin-top:4px" value="${ph0 || ''}">
      </label>
      <label style="flex:1;font-size:18px">分
        <input type="number" name="minute" min="0" max="59" class="buke-input" style="display:block;width:100%;margin-top:4px" value="${pm0 || '0'}">
      </label>
    </div>
    <label class="buke-check" style="margin-bottom:16px;max-width:440px">
      <input type="checkbox" name="earphone"${mk.earphone ? ' checked' : ''}> 要借耳機
    </label>
    <label style="display:block;margin-bottom:16px;font-size:16px">備註
      <input type="text" name="note" class="buke-input" style="display:block;width:100%;margin-top:4px" value="${mk.note || ''}">
    </label>
    <div class="proxy-msg" style="margin-bottom:10px;font-size:16px;color:var(--danger)"></div>
    <div style="display:flex;gap:10px">
      <button type="button" class="buke-btn proxy-submit">儲存</button>
      <button type="button" class="buke-btn-ghost proxy-cancel">取消</button>
    </div>
  `;

  const sheet = window.LeaderModal.openSheet({
    title: '改預約補課時間',
    subtitle: `學員：${studentName}　缺課日期：${mk.session_date || ''}`,
    bodyHtml,
    onMount(panelEl) {
      const msgEl = panelEl.querySelector('.proxy-msg');
      panelEl.querySelector('.proxy-cancel').addEventListener('click', () => sheet.close());

      panelEl.querySelector('.proxy-submit').addEventListener('click', async () => {
        const plannedDate = panelEl.querySelector('[name=planned_date]').value;
        const time        = readPlannedSlot(panelEl.querySelector('[name=hour]').value, panelEl.querySelector('[name=minute]').value);
        const earphone    = panelEl.querySelector('[name=earphone]').checked;
        const note        = panelEl.querySelector('[name=note]').value.trim() || null;

        const problem = !plannedDate ? '請填入預定日期。'
          : plannedDate < todayForMin() ? '預定日期已經過了，請重新選日期。'
          : time.error || (isPastPlanned(plannedDate, time.slot) ? '這個時間已經過了，請選晚一點的時間。' : '');
        if (problem) { msgEl.style.color = 'var(--danger-tx)'; msgEl.textContent = `⚠ ${problem}`; return; }

        const plannedSlot = time.slot;
        msgEl.style.color = 'var(--muted)';
        msgEl.textContent = '送出中…';

        try {
          const { error } = await sb.rpc('leader_edit_makeup_time', {
            p_acting_leader_db_id: leaderDbId,
            p_makeup_id:           mk.makeup_id,
            p_planned_date:        plannedDate,
            p_planned_slot:        plannedSlot,
            p_earphone:            earphone,
            p_note:                note,
          });
          if (error) throw new Error(error.message);
          // 直接改掉呼叫端傳進來的 mk（物件參照共用），卡片文字才能不用整頁重查就更新
          mk.planned_date = plannedDate; mk.planned_slot = plannedSlot;
          mk.earphone     = earphone;    mk.note         = note;
          msgEl.style.color = 'var(--ok)';
          msgEl.textContent = '✓ 已儲存';
          onDone && onDone();
          sheet.close();
        } catch (e) {
          msgEl.style.color = 'var(--danger)';
          msgEl.textContent = `❌ ${e.message}`;
        }
      });
    },
  });

  return sheet;
}

/**
 * 代取消補課
 */
async function actingCancelMakeup(sessionRef, targetMemberDbId, leaderDbId, sb) {
  const { error } = await sb.rpc('cancel_makeup', {
    p_member_db_id:        targetMemberDbId,
    p_session_ref:         sessionRef,
    p_acting_leader_db_id: leaderDbId,
  });
  if (error) throw new Error(error.message);
}

/**
 * 在 formEl 內插入代調班表單
 */
async function renderProxyTransferForm(formEl, sb, row, leaderDbId, onDone) {
  formEl.innerHTML = '<span style="font-size:0.9em">載入日↔夜間調班補課資料中…</span>';

  let tview;
  try {
    const { data, error } = await sb.rpc('get_transfer_view', { p_member_db_id: row.id });
    if (error) throw new Error(error.message);
    tview = data;
  } catch (e) {
    formEl.innerHTML = `<span style="color:var(--danger)">❌ ${e.message}</span>`;
    return;
  }

  const upcoming = (tview && tview.upcoming) || [];
  const targets  = (tview && tview.targets)  || [];

  if (!upcoming.length) {
    formEl.innerHTML = '<span style="font-size:0.9em;color:var(--muted)">此學員無未上堂次可調。</span>';
    return;
  }

  const fromOpts = upcoming.map(s =>
    `<option value="${s.session_ref}" data-week="${s.week_num}">${s.date}（第${s.week_num}堂）</option>`
  ).join('');
  const toOpts = targets.map(c =>
    `<option value="${c.class_ref}">${c.class_name}（${c.day_of_week}${c.day_night}）</option>`
  ).join('');

  // 目標班堂數對照表：class_ref → Map(week_num → date)，日期只能從該班實際堂次挑，不開放亂填
  const targetSessionMap = new Map(
    targets.map(c => [
      c.class_ref,
      new Map((c.sessions || []).map(s => [s.week_num, s.date]))
    ])
  );

  formEl.innerHTML = `
    <div style="padding:6px 0">
      <label style="display:block;margin-bottom:6px">要調的課
        <select name="from_session" style="margin-left:8px">${fromOpts}</select>
      </label>
      <label style="display:block;margin-bottom:6px">調去的班別
        <select name="to_class" style="margin-left:8px">${toOpts}</select>
      </label>
      <label style="display:block;margin-bottom:8px">去上課日期
        <select name="to_date" style="margin-left:8px"></select>
      </label>
      <button type="button" class="buke-btn primary proxy-tfr-submit" style="background:#1B4332">送出代日↔夜間調班補課</button>
      <span class="proxy-tfr-msg" style="margin-left:8px;font-size:0.9em;color:var(--danger)"></span>
    </div>
  `;

  const fromSel   = formEl.querySelector('[name=from_session]');
  const toClassSel = formEl.querySelector('[name=to_class]');
  const toDateSel  = formEl.querySelector('[name=to_date]');

  // 依「調去的班別」重新列出該班所有堂次日期；若跟原堂次週數對得上，預選那一堂
  function refillDateOptions() {
    const classRef = Number(toClassSel.value);
    const sessMap  = targetSessionMap.get(classRef);
    if (!sessMap || !sessMap.size) {
      toDateSel.innerHTML = '<option value="">目標班無可調堂次</option>';
      return;
    }
    const weekNum = Number(fromSel.options[fromSel.selectedIndex]?.dataset.week);
    toDateSel.innerHTML = [...sessMap.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([wk, date]) =>
        `<option value="${date}"${wk === weekNum ? ' selected' : ''}>${date}（第${wk}堂）</option>`
      ).join('');
  }
  refillDateOptions();
  fromSel.addEventListener('change', refillDateOptions);
  toClassSel.addEventListener('change', refillDateOptions);

  formEl.querySelector('.proxy-tfr-submit').addEventListener('click', async () => {
    const fromSession = parseInt(fromSel.value, 10);
    const toClass     = parseInt(toClassSel.value, 10);
    const toDate      = toDateSel.value;
    const msgEl       = formEl.querySelector('.proxy-tfr-msg');

    if (!toDate) { msgEl.textContent = '請選擇日↔夜間調班補課日期。'; return; }
    msgEl.textContent = '送出中…';

    try {
      const { error } = await sb.rpc('register_transfer', {
        p_member_db_id:        row.id,
        p_from_session_ref:    fromSession,
        p_to_class_ref:        toClass,
        p_to_date:             toDate,
        p_acting_leader_db_id: leaderDbId,
      });
      if (error) throw new Error(error.message);
      msgEl.style.color = 'var(--ok)';
      msgEl.textContent = '✓ 已登記';
      onDone && onDone();
    } catch (e) {
      msgEl.style.color = 'var(--danger)';
      msgEl.textContent = `❌ ${e.message}`;
    }
  });
}

if (typeof window !== 'undefined') {
  window.LeaderActions = {
    renderProxyMakeupForm,
    renderProxyMakeupPicker,
    getProxyAbsences,
    renderEditMakeupTimeSheet,
    actingCancelMakeup,
    renderProxyTransferForm,
  };
}
if (typeof module !== 'undefined') {
  module.exports = {
    readPlannedSlot,
    isPastPlanned,
    renderProxyMakeupForm,
    renderProxyMakeupPicker,
    getProxyAbsences,
    renderEditMakeupTimeSheet,
    actingCancelMakeup,
    renderProxyTransferForm,
  };
}
