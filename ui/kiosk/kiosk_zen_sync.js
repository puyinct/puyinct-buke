// 職責：義工櫃台「同步禪修班出勤資料」按鈕——先問要同步哪一天（預設今天），再把那天的 zenclass 報到資料抓進補課系統
//   一律同步該日星期符合的「進行中」班；義工不能指定單一班、不能選未來日期。
// 不負責：同步核心邏輯（domain/zenclass_sync.js）；稽核（只在後台）。

'use strict';

(function () {
  const Z = window.ZenclassSync;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  /**
   * @param opts.sb       Supabase client（櫃台是 anon 身分）
   * @param opts.onDone   同步結束後重新整理櫃台畫面
   */
  function init({ sb, onDone }) {
    const btn = document.getElementById('btn-zen-sync');
    const note = document.getElementById('zen-sync-note');
    if (!btn || !note) return;
    let running = false;

    btn.addEventListener('click', async () => {
      if (running) return;
      const today = Z.taipeiToday();
      const dateStr = await window.KioskPickDay.ask({
        title: '要同步哪一天的禪修班出勤資料？', hint: '預設是今天，要補抓別天請按「選日期」。',
        value: today, max: today, okText: day => `是，同步 ${day}`, noText: '不同步，回上一頁',
      });
      if (running || !Z.isValidDateStr(dateStr) || dateStr > today) return;
      running = true;
      btn.disabled = true;
      btn.textContent = '同步中…';
      note.textContent = '';
      let results = null;
      let errMsg = '';
      try {
        const { data, error } = await sb.rpc('list_audit_classes');
        if (error) throw error;
        const targets = Z.pickClassesForDate(data || [], dateStr);
        if (!targets.length) {
          errMsg = `${dateStr}（星期${Z.weekdayOf(dateStr)}）沒有上課的班，不需要同步。`;
        } else {
          results = await Z.syncClasses(sb, {
            apiBase: CONFIG.API_BASE || 'https://zenclass.ctcm.org.tw', unitId: CONFIG.UNIT_ID, dateStr, classes: targets,
            onProgress: (i, n, cls) => { note.textContent = `第 ${i}／${n} 班：${cls.class_name}…`; },
          });
        }
      } catch (e) {
        console.warn('[同步出勤資料] 失敗', e);
        errMsg = e && e.kind ? Z.friendlyError(e) : '讀取班別清單失敗，請稍後再試';
      } finally {
        running = false;
        note.textContent = '';
        btn.disabled = false;
        btn.textContent = '同步禪修班出勤資料';
      }
      showDialog(dateStr, results, errMsg);
      if (results && typeof onDone === 'function') onDone();
    });
  }

  function lineFor(r) {
    if (r.status === 'ok' || r.status === 'bound_ok') return `✅ ${esc(r.class_name)}：${esc(r.synced)} 筆`;
    if (r.status === 'unbound' || r.status === 'conflict') return `⚠ ${esc(r.class_name)}：這班尚未設定好，請通知師父`;
    return `❌ ${esc(r.class_name)}：${esc(r.message)}`;
  }

  function showDialog(dateStr, results, errMsg) {
    const old = document.getElementById('zen-sync-dialog');
    if (old) old.remove();
    const wrap = document.createElement('div');
    wrap.id = 'zen-sync-dialog';
    wrap.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.35);z-index:1000;display:flex;align-items:center;justify-content:center';
    const body = errMsg
      ? `<p style="margin:0">${esc(errMsg)}</p>`
      : `<ul style="margin:0;padding-left:0;list-style:none;line-height:1.9">${results.map(r => `<li>${lineFor(r)}</li>`).join('')}</ul>`;
    wrap.innerHTML = `
      <div style="background:var(--surface);border-radius:var(--r-md);padding:20px 24px;min-width:300px;max-width:90vw;font-size:16px">
        <div style="font-weight:600;color:var(--header);margin-bottom:10px">${esc(dateStr)} 禪修班出勤資料</div>
        ${body}
        <div style="text-align:right;margin-top:16px"><button class="buke-btn" id="zen-sync-close">知道了</button></div>
      </div>`;
    document.body.appendChild(wrap);
    wrap.querySelector('#zen-sync-close').addEventListener('click', () => wrap.remove());
    wrap.addEventListener('click', e => { if (e.target === wrap) wrap.remove(); });
  }

  window.KioskZenSync = { init };
})();
