// 職責：全系統共用的「畫面正中央」確認視窗（背景變暗、兩個大按鈕，按鈕寫清楚按下去會怎樣）
// 不負責：按下之後要做的事（由呼叫端的 onOk 處理）
//
// 用法：await EasyConfirm.ask({ title, html, okText, noText, onOk })  → 按了「是」且完成回 true，否則 false
//   - onOk 可省略；有給的話會等它做完才關，失敗時把原因留在視窗裡、可以再按一次。
//   - ⚠️ html 直接當網頁內容顯示，帶入姓名等資料時呼叫端要先用 EasyConfirm.esc() 處理。
// 2026-12-28 新增（起因：原本的確認框擠在畫面一角，「確定／取消」讓人分不清是取消登記還是不要取消）。
'use strict';
(function () {
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  let busyNow = false;   // 同時只開一個

  function ask({ title, html, okText, noText, onOk }) {
    if (busyNow) return Promise.resolve(false);
    busyNow = true;
    return new Promise(resolve => {
      const back = document.activeElement;
      const wrap = document.createElement('div');
      wrap.className = 'easy-confirm';
      wrap.innerHTML = `
        <div class="easy-confirm-box" role="alertdialog" aria-modal="true" aria-labelledby="easy-confirm-title">
          <div class="easy-confirm-title" id="easy-confirm-title">${esc(title)}</div>
          ${html ? `<div class="easy-confirm-detail">${html}</div>` : ''}
          <div class="easy-confirm-msg" aria-live="polite"></div>
          <button type="button" class="easy-confirm-ok">${esc(okText || '是，確定')}</button>
          <button type="button" class="easy-confirm-no">${esc(noText || '不要，回上一頁')}</button>
        </div>`;
      const ok = wrap.querySelector('.easy-confirm-ok');
      const no = wrap.querySelector('.easy-confirm-no');
      const msg = wrap.querySelector('.easy-confirm-msg');

      function done(result) {
        document.removeEventListener('keydown', onKey, true);
        wrap.remove();
        busyNow = false;
        if (back && back.isConnected && back.focus) back.focus();
        resolve(result);
      }
      function onKey(e) {
        if (e.key === 'Escape' && wrap.querySelector('.easy-date-pop:not([hidden])')) return;   // 先關日曆，視窗留著
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (!no.disabled) done(false); }
        if (e.key === 'Tab') {   // 焦點只在這個視窗裡的按鈕之間
          e.preventDefault();
          const all = Array.from(wrap.querySelectorAll('button')).filter(b => !b.disabled && b.offsetParent !== null);
          const i = all.indexOf(document.activeElement);
          const next = all[(i + (e.shiftKey ? -1 : 1) + all.length) % all.length] || no;
          next.focus();
        }
      }
      no.addEventListener('click', () => done(false));
      ok.addEventListener('click', async () => {
        if (!onOk) return done(true);
        ok.disabled = no.disabled = true;
        msg.className = 'easy-confirm-msg';
        msg.textContent = '處理中…';
        try {
          await onOk();
          done(true);
        } catch (e) {
          msg.className = 'easy-confirm-msg err';
          msg.textContent = `❌ ${e && e.message ? e.message : '沒有成功，請再試一次'}`;
          ok.disabled = no.disabled = false;
        }
      });
      document.addEventListener('keydown', onKey, true);
      document.body.appendChild(wrap);
      no.focus();   // 預設停在「不要」，誤按 Enter 不會真的執行
    });
  }

  window.EasyConfirm = { ask, esc };
})();
