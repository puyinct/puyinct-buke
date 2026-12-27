// 職責：稽核比對「把勾選的改成官方標記」的確認區——列出原標記與新標記、寫入並回報（只改標記，補課登記一律保留）
// 不負責：差異表格與勾選（panel_zen_audit.js）；判斷與寫入邏輯（domain/zenclass_audit_fix.js）。

'use strict';

(function () {
  const F = window.ZenclassAuditFix;
  const LABEL = { V: '出席', L: '遲到', LL: '靜坐遲到', A: '晚到', O: '缺席', M: '補課', ML: '靜坐補課', D: '日補', N: '夜補',
    E: '早退', W: '公假', X: '中輟', F: '放香', S1: '特殊1', S2: '特殊2', S3: '特殊3' };

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  const markText = m => m ? `${esc(m)}（${esc(LABEL[m] || m)}）` : '沒有紀錄';

  /**
   * @param cb { onCancel(), onBusy(boolean), onDone({ done, withMakeup, failed }) }
   */
  async function open(sb, el, rows, cb) {
    el.innerHTML = '<div class="buke-msg" style="background:var(--surface);border:1px solid var(--line)">核對目前資料中…</div>';
    const token = el._fixToken = {};   // 核對途中又改了勾選 → 這次的結果作廢
    let items;
    try {
      items = await F.prepare(sb, rows);
    } catch (e) {
      console.warn('[稽核修正] 核對失敗', e);
      if (el._fixToken === token) el.innerHTML = '<div class="buke-msg err">讀取補課系統資料失敗，沒有修改任何資料，請稍後再試</div>';
      return;
    }
    if (el._fixToken !== token) return;

    const ok = items.filter(x => !x.problem);
    const bad = items.filter(x => x.problem);
    const risky = ok.filter(x => x.risky).length;
    const withMakeup = ok.filter(x => x.hasMakeup).length;

    el.innerHTML = `
      <div style="border:2px solid var(--warn-tx);border-radius:var(--r-md);padding:14px 16px;margin:10px 0;background:var(--surface)">
        <div style="font-weight:600;font-size:16px;margin-bottom:8px">${ok.length ? `請確認：以下 ${ok.length} 筆會改成官方標記` : '沒有可以修改的項目'}</div>
        ${risky ? `<div class="buke-msg err">其中 ${risky} 筆會從「出席」變成「缺席」，會算缺課、需要補課，可能影響結業。</div>` : ''}
        ${ok.length ? `<div style="overflow:auto;max-height:340px"><table class="buke-table">
          <thead><tr><th>姓名</th><th>班別</th><th>日期</th><th>原本</th><th>改成</th><th>備註</th></tr></thead>
          <tbody>${ok.map(x => `<tr${x.risky ? ' style="color:var(--danger-tx)"' : ''}>
            <td>${esc(x.row.name)}</td><td>${esc(x.row.class_name)}</td><td>${esc(x.row.date)}</td>
            <td>${markText(x.row.our_mark)}</td><td><b>${markText(x.to)}</b></td>
            <td>${[x.risky ? '出席變缺席' : '', x.hasMakeup ? '已登記補課' : ''].filter(Boolean).join('、')}</td></tr>`).join('')}</tbody>
        </table></div>` : ''}
        ${bad.length ? `<div class="buke-msg" style="background:var(--warn-bg);color:var(--warn-tx)">以下 ${bad.length} 筆不會修改：
          ${bad.map(x => `${esc(x.row.name)} ${esc(x.row.date)}（${esc(x.problem)}）`).join('、')}</div>` : ''}
        ${withMakeup ? `<div style="margin:10px 0;font-size:15px">有 ${withMakeup} 筆已登記補課。這裡只改出缺勤標記，補課登記會保留；改完後會列出名單，請再到「補課／調課總覽」查看。</div>` : ''}
        <div style="display:flex;gap:10px;align-items:center;margin-top:12px">
          ${ok.length ? '<button id="zaf-go" class="buke-btn">確定修改</button>' : ''}
          <button id="zaf-cancel" class="buke-btn buke-btn-ghost">取消</button>
          <span id="zaf-msg" style="font-size:15px;color:var(--muted)"></span>
        </div>
      </div>`;
    el.scrollIntoView({ block: 'nearest' });

    el.querySelector('#zaf-cancel').addEventListener('click', () => { el.innerHTML = ''; cb.onCancel(); });
    const goEl = el.querySelector('#zaf-go');
    if (!goEl) return;
    goEl.addEventListener('click', async () => {
      const msgEl = el.querySelector('#zaf-msg');
      cb.onBusy(true);
      try {
        const res = await F.apply(sb, ok, {
          onProgress: (i, n) => { msgEl.textContent = `修改中 ${i}／${n}，請不要關閉頁面`; } });
        cb.onDone(res);
      } finally {
        cb.onBusy(false);
      }
    });
  }

  function close(el) { el._fixToken = null; el.innerHTML = ''; }

  window.PanelZenAuditFix = { open, close };
})();
