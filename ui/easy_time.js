// 職責：把 <input type="time" data-easy-time> 換成「上午／下午、時、分」三個選單（後台上課時間用）
// 不負責：補課預約的時間選單（櫃台、學員、學長頁各自的「時：分」選單維持原樣）
//
// 原本的 input 還在（看不見），程式照樣讀 .value（24 小時制 HH:MM）。
// 只選了一部分時 .value 是空的，並在 input 標 data-incomplete，儲存前要檢查，才不會默默存成沒填。
// 2026-12-28 新增。
'use strict';
(function () {
  const pad = n => String(n).padStart(2, '0');

  /** '19:10' → { ap:'下午', h:7, mi:'10' }；空或格式不對 → 全空 */
  function split(v) {
    const x = /^(\d{2}):(\d{2})/.exec(v || '');
    if (!x) return { ap: '', h: '', mi: '' };
    const H = Number(x[1]);
    return { ap: H < 12 ? '上午' : '下午', h: H % 12 === 0 ? 12 : H % 12, mi: x[2] };
  }
  /** 反過來組成 HH:MM；三個沒選齊回 '' */
  function join(ap, h, mi) {
    if (!ap || h === '' || mi === '') return '';
    const base = Number(h) % 12;
    return `${pad(ap === '下午' ? base + 12 : base)}:${mi}`;
  }

  function enhance(input) {
    if (input._easyTime) return;
    input._easyTime = true;
    const now = split(input.value);
    const mins = Array.from({ length: 12 }, (_, i) => pad(i * 5));
    if (now.mi && !mins.includes(now.mi)) { mins.push(now.mi); mins.sort(); }   // 原本存的特別分鐘數要保留
    const opt = (v, t, cur) => `<option value="${v}"${String(v) === String(cur) ? ' selected' : ''}>${t}</option>`;

    const box = document.createElement('span');
    box.className = 'easy-time';
    box.innerHTML = `
      <select class="buke-select" aria-label="上午或下午">${opt('', '上午／下午', now.ap)}${opt('上午', '上午', now.ap)}${opt('下午', '下午', now.ap)}</select>
      <select class="buke-select" aria-label="時">${opt('', '時', now.h)}${Array.from({ length: 12 }, (_, i) => opt(i + 1, i + 1, now.h)).join('')}</select><span>點</span>
      <select class="buke-select" aria-label="分">${opt('', '分', now.mi)}${mins.map(x => opt(x, x, now.mi)).join('')}</select><span>分</span>
      <span class="easy-time-note" aria-live="polite"></span>`;
    input.parentNode.insertBefore(box, input.nextSibling);
    input.hidden = true;
    const [ap, h, mi] = box.querySelectorAll('select');
    const note = box.querySelector('.easy-time-note');

    function update() {
      const v = join(ap.value, h.value, mi.value);
      const some = !!(ap.value || h.value || mi.value);
      input.value = v;
      if (some && !v) input.dataset.incomplete = '1'; else delete input.dataset.incomplete;
      note.textContent = v ? `（24 小時制 ${v}）` : some ? '還沒選完' : '';
    }
    [ap, h, mi].forEach(s => s.addEventListener('change', update));
    update();
  }

  function scan(root) {
    if (root.nodeType !== 1) return;
    if (root.matches('input[type="time"][data-easy-time]')) enhance(root);
    root.querySelectorAll('input[type="time"][data-easy-time]').forEach(enhance);
  }
  if (typeof document !== 'undefined') {
    new MutationObserver(list => list.forEach(r => r.addedNodes.forEach(scan)))
      .observe(document.documentElement, { childList: true, subtree: true });
    scan(document.documentElement);
  }
  if (typeof module !== 'undefined') module.exports = { split, join };
})();
