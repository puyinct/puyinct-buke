// 職責：後台登入後比對「資料庫版本號」與這一版網站需要的號碼，資料庫較舊時在頁首顯示黃色提醒。
// 依賴：config/db_required.js（window.DB_REQUIRED）、資料庫函式 get_db_version()（9 號修正）。
// 不負責：執行任何 SQL；檢查失敗一律只顯示提醒，不擋任何功能。
'use strict';
(function (root) {
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  /** 純函式：決定要顯示什麼。have=null 代表讀不到版本號。回傳 null 代表不用提醒。 */
  function buildMessage(have, req) {
    const need = req && req.REQUIRED;
    if (!need) return null;
    if (have == null) {
      return `⚠ 無法確認資料庫版本，可能缺第 ${need} 號修正（${esc(req.FILES && req.FILES[need] || '')}）。`
        + '請聯絡系統開發人員。熟悉操作者請先確認之前的修正都已執行，再到 Supabase 的 SQL Editor 執行 '
        + `<code>db/貼上用/</code> 的第 ${need} 號檔案。`;
    }
    if (have >= need) return null;
    const from = have + 1;
    const range = from === need ? `第 ${need} 號` : `第 ${from}～${need} 號`;
    const names = [];
    for (let n = from; n <= need; n++) if (req.FILES && req.FILES[n]) names.push(esc(req.FILES[n]));
    return `⚠ 資料庫需要更新（缺${range}修正），請聯絡系統開發人員。`
      + `熟悉操作者可在 Supabase 的 SQL Editor 依序執行 <code>db/貼上用/</code> 的${range}檔案`
      + (names.length ? `：${names.join('、')}` : '') + '。';
  }

  async function check(sb, bannerEl) {
    const req = root && root.DB_REQUIRED;
    if (!bannerEl || !req) return;
    let have = null;
    try {
      const { data, error } = await sb.rpc('get_db_version');
      if (!error && typeof data === 'number') have = data;
    } catch (e) { /* 讀不到就當 null */ }
    const msg = buildMessage(have, req);
    if (!msg) { bannerEl.innerHTML = ''; bannerEl.style.display = 'none'; return; }
    bannerEl.innerHTML = `<div style="background:#fff8e1;border:1px solid #f0d58c;color:#6b4e00;padding:10px 16px;
      border-radius:6px;margin-bottom:12px;font-size:15px;line-height:1.6">${msg}</div>`;
    bannerEl.style.display = '';
  }

  const api = { buildMessage, check };
  if (typeof module !== 'undefined') module.exports = api;
  if (root) root.DbVersionCheck = api;
})(typeof window !== 'undefined' ? window : null);
