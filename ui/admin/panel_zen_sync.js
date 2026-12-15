// 職責：後台「立即同步」——從 zenclass 官方抓報到資料寫進補課系統（取代原本的同步書籤）
//   預設同步「今天」星期符合的進行中班；可改選過去日期、或指定一班補抓。
// 不負責：同步核心邏輯（domain/zenclass_sync.js）、現場電腦排程同步（grabber/node_syncer）。
// ⚠️ 手動同步刻意不更新右上「自動排程同步」標籤，避免掩蓋排程壞掉（移交手冊常見問題有寫）。

'use strict';

(function () {
  const Z = window.ZenclassSync;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  const STATUS_LABEL = {
    ok:       '✅ 完成',
    bound_ok: '✅ 首次綁定並同步',
    unbound:  '⚠ 未綁定',
    conflict: '⚠ 代碼衝突',
    error:    '❌ 失敗',
  };

  let _classes = [];
  let _running = false;

  async function loadZenSyncPanel(sb, container) {
    const today = Z.taipeiToday();
    container.innerHTML = `
      <p style="color:var(--muted);font-size:15px;margin:0 0 14px">
        從 zenclass 官方報到系統把出缺勤抓進補課系統。每天的自動排程照常進行，這裡是排程漏跑或要補抓時用。
        需在國內網路使用。
      </p>
      <div class="buke-toolbar" style="display:flex;gap:12px;align-items:center;flex-wrap:wrap;margin-bottom:14px">
        <label>日期 <input type="date" id="zs-date" class="buke-input" value="${today}" max="${today}" style="width:170px"></label>
        <label>班別 <select id="zs-class" class="buke-select" style="min-width:240px"></select></label>
        <button id="zs-run" class="buke-btn">開始同步</button>
      </div>
      <div id="zs-progress" style="font-size:15px;color:var(--muted);min-height:22px"></div>
      <div id="zs-result"></div>`;

    const dateEl = container.querySelector('#zs-date');
    const classEl = container.querySelector('#zs-class');
    const runEl = container.querySelector('#zs-run');

    try {
      const { data, error } = await sb.rpc('list_audit_classes');
      if (error) throw error;
      _classes = data || [];
    } catch (e) {
      console.warn('[立即同步] 取班別失敗', e);
      container.querySelector('#zs-result').innerHTML = '<div class="buke-msg err">讀取班別清單失敗，請重新整理頁面再試</div>';
      runEl.disabled = true;
      return;
    }

    function refreshClassOptions() {
      const dateStr = dateEl.value;
      let matched = [];
      try { matched = Z.pickClassesForDate(_classes, dateStr); } catch (_) { /* 日期不合法時下拉只留單班選項 */ }
      const dow = Z.isValidDateStr(dateStr) ? Z.weekdayOf(dateStr) : '';
      const allLabel = matched.length
        ? `該日（星期${dow}）所有上課的班：${matched.map(c => c.class_name).join('、')}`
        : `該日（星期${dow}）沒有上課的班`;
      classEl.innerHTML = `<option value="">${esc(allLabel)}</option>`
        + _classes.map(c => `<option value="${esc(c.class_ref)}">只同步：${esc(c.class_name)}（星期${esc(c.day_of_week || '?')}）</option>`).join('');
    }
    dateEl.addEventListener('change', refreshClassOptions);
    refreshClassOptions();

    runEl.addEventListener('click', async () => {
      if (_running) return;
      const dateStr = dateEl.value;
      const resultEl = container.querySelector('#zs-result');
      const progEl = container.querySelector('#zs-progress');
      if (!Z.isValidDateStr(dateStr)) { resultEl.innerHTML = '<div class="buke-msg err">請選擇正確的日期</div>'; return; }
      if (dateStr > Z.taipeiToday()) { resultEl.innerHTML = '<div class="buke-msg err">未來日期還沒有報到資料</div>'; return; }

      const pickRef = classEl.value;
      // 指定一班時不檢查星期（比照原本完整版書籤，用於補抓特殊日期）
      const targets = pickRef
        ? _classes.filter(c => String(c.class_ref) === pickRef)
        : Z.pickClassesForDate(_classes, dateStr);
      if (!targets.length) { resultEl.innerHTML = '<div class="buke-empty">這天沒有需要同步的班。</div>'; return; }

      _running = true;
      runEl.disabled = true; dateEl.disabled = true; classEl.disabled = true;
      runEl.textContent = '同步中…';
      resultEl.innerHTML = '';
      try {
        const results = await Z.syncClasses(sb, {
          apiBase: CONFIG.API_BASE || 'https://zenclass.ctcm.org.tw', unitId: CONFIG.UNIT_ID, dateStr, classes: targets,
          onProgress: (i, n, cls) => { progEl.textContent = `第 ${i}／${n} 班：${cls.class_name}…`; },
        });
        progEl.textContent = '';
        renderResults(resultEl, dateStr, results);
      } catch (e) {
        console.warn('[立即同步] 失敗', e);
        progEl.textContent = '';
        resultEl.innerHTML = `<div class="buke-msg err">${esc(Z.friendlyError(e))}</div>`;
      } finally {
        _running = false;
        runEl.disabled = false; dateEl.disabled = false; classEl.disabled = false;
        runEl.textContent = '開始同步';
      }
    });
  }

  function renderResults(el, dateStr, results) {
    const okCount = results.filter(r => r.status === 'ok' || r.status === 'bound_ok').length;
    const needFix = results.some(r => r.status === 'unbound' || r.status === 'conflict');
    el.innerHTML = `
      <div class="buke-msg" style="background:var(--ok-bg);color:var(--ok-tx)">
        ${esc(dateStr)} 同步結束：${okCount}／${results.length} 班完成
      </div>
      <table class="buke-table" style="margin-top:10px">
        <thead><tr><th>班別</th><th>結果</th><th style="text-align:right">筆數</th><th>說明</th></tr></thead>
        <tbody>
          ${results.map(r => `<tr>
            <td>${esc(r.class_name)}</td>
            <td>${esc(STATUS_LABEL[r.status] || r.status)}</td>
            <td style="text-align:right">${r.status === 'ok' || r.status === 'bound_ok' ? esc(r.synced) : ''}</td>
            <td>${esc(r.message)}</td>
          </tr>`).join('')}
        </tbody>
      </table>
      ${needFix ? '<p style="margin-top:10px"><a href="#" id="zs-goto-classes">前往「班別設定」綁定真代碼 →</a></p>' : ''}`;
    const link = el.querySelector('#zs-goto-classes');
    if (link) link.addEventListener('click', e => { e.preventDefault(); window.AdminSwitchPanel && window.AdminSwitchPanel('classes'); });
  }

  window.PanelZenSync = { loadZenSyncPanel };
})();
