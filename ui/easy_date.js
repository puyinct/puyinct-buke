// 職責：把頁面上的 <input type="date"> 換成「整條可按＋放大日曆」的日期欄（適合年長者，手機與電腦同一種樣子）
// 不負責：日期規則（最早可補日、截止日、開放時段等仍由各頁自己檢查）；時間欄（easy_time.js 只管後台上課時間）
//
// 用法：載入本檔即可，之後才畫出來的日期欄也會自動套用。
//   - 原本的 input 還在（只是看不見），程式照樣讀寫 .value、聽 change 事件，不用改。
//   - min／max 以外的日子變灰、不能按（打開日曆時才讀，中途改了也算數）。
//   - 不想套用：input 加 data-native-date。日曆要浮在上面（例如頁首）：加 data-date-float。
// 2026-12-28 新增。
'use strict';
(function () {
  const WEEK = '日一二三四五六';
  const pad = n => String(n).padStart(2, '0');
  const iso = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;

  /** 今天（電腦當地時間），YYYY-MM-DD */
  function todayIso(now) { const t = now || new Date(); return iso(t.getFullYear(), t.getMonth() + 1, t.getDate()); }

  /** 'YYYY-MM-DD' → { y, m, d }；格式不對回 null */
  function parse(s) {
    const x = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || '');
    return x ? { y: Number(x[1]), m: Number(x[2]), d: Number(x[3]) } : null;
  }

  /** 顯示文字：12 月 30 日（週三）；不是今年才加年份 */
  function label(s, today) {
    const p = parse(s);
    if (!p) return '';
    const t = parse(today) || {};
    const w = WEEK[new Date(p.y, p.m - 1, p.d).getDay()];
    return `${p.y !== t.y ? p.y + ' 年 ' : ''}${p.m} 月 ${p.d} 日（週${w}）`;
  }

  /** 某個月的日曆格：{ blanks: 前面空幾格, days: [{ d, iso, disabled }] } */
  function monthCells(y, m, min, max) {
    const days = [];
    const n = new Date(y, m, 0).getDate();
    for (let d = 1; d <= n; d++) {
      const v = iso(y, m, d);
      days.push({ d, iso: v, disabled: !!((min && v < min) || (max && v > max)) });
    }
    return { blanks: new Date(y, m - 1, 1).getDay(), days };
  }

  let opened = null;   // 目前打開的那一個（同時只開一個）

  function enhance(input) {
    if (input._easyDate || input.hasAttribute('data-native-date')) return;
    input._easyDate = true;

    const box = document.createElement('span');
    box.className = 'easy-date' + (input.hasAttribute('data-date-float') ? ' easy-date-float' : '');
    input.parentNode.insertBefore(box, input);
    box.appendChild(input);
    input.classList.add('easy-date-raw');
    input.removeAttribute('style');
    input.tabIndex = -1;
    input.setAttribute('aria-hidden', 'true');

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'easy-date-btn';
    btn.setAttribute('aria-expanded', 'false');
    btn.innerHTML = '<span class="easy-date-text"></span><span class="easy-date-go">📅 選日期</span>';
    box.appendChild(btn);
    const textEl = btn.querySelector('.easy-date-text');

    const pop = document.createElement('span');
    pop.className = 'easy-date-pop';
    pop.hidden = true;
    box.appendChild(pop);

    let y, m, hint = '';
    const desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
    const get = () => desc.get.call(input);
    function sync() {
      const v = get();
      textEl.textContent = v ? label(v, todayIso()) : '還沒選日期';
      textEl.classList.toggle('empty', !v);
    }
    // 程式直接改 input.value 時（例如自動帶入上課日期），顯示文字也要跟著變
    Object.defineProperty(input, 'value', {
      configurable: true, enumerable: true, get,
      set(v) { desc.set.call(input, v); sync(); },
    });

    function pick(v) {
      const changed = v !== get();
      input.value = v;
      close();
      btn.focus();
      if (changed) {
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
      }
    }

    function draw() {
      const today = todayIso(), sel = get();
      const min = input.getAttribute('min') || '', max = input.getAttribute('max') || '';
      const { blanks, days } = monthCells(y, m, min, max);
      const canToday = !(min && today < min) && !(max && today > max);
      const prevEnd = new Date(y, m - 1, 0), nextStart = new Date(y, m, 1);
      const noPrev = min && iso(prevEnd.getFullYear(), prevEnd.getMonth() + 1, prevEnd.getDate()) < min;
      const noNext = max && iso(nextStart.getFullYear(), nextStart.getMonth() + 1, 1) > max;
      pop.innerHTML = `
        ${hint ? `<span class="easy-date-hint">${hint}</span>` : ''}
        <span class="easy-date-head">
          <button type="button" data-go="-1"${noPrev ? ' disabled' : ''}>‹ 上個月</button>
          <strong aria-live="polite">${y} 年 ${m} 月</strong>
          <button type="button" data-go="1"${noNext ? ' disabled' : ''}>下個月 ›</button>
        </span>
        <span class="easy-date-grid">
          ${Array.from(WEEK).map(w => `<span class="easy-date-w">${w}</span>`).join('')}
          ${'<span></span>'.repeat(blanks)}
          ${days.map(c => `<button type="button" data-day="${c.iso}"${c.disabled ? ' disabled' : ''}
              class="${c.iso === today ? 'today' : ''}${c.iso === sel ? ' picked' : ''}"
              aria-label="${label(c.iso, today)}${c.iso === today ? '，今天' : ''}"
              aria-pressed="${c.iso === sel}">${c.d}</button>`).join('')}
        </span>
        <span class="easy-date-foot">
          ${canToday ? '<button type="button" data-today>選今天</button>' : ''}
          ${sel && !box.classList.contains('easy-date-float') ? '<button type="button" data-clear>清除日期</button>' : ''}
          <button type="button" data-close>關閉</button>
        </span>`;
    }

    function open() {
      if (input.disabled) return;
      if (opened) opened.close();
      const today = todayIso();
      const min = input.getAttribute('min') || '', max = input.getAttribute('max') || '';
      // 從已選的日期開始；沒選就從今天，今天不能選就從最早（或最晚）能選的那個月
      const cur = get();
      const start = parse(cur && !(min && cur < min) && !(max && cur > max) ? cur : '') || parse(min && today < min ? min : max && today > max ? max : today);
      y = start.y; m = start.m;
      draw();
      pop.hidden = false;
      btn.setAttribute('aria-expanded', 'true');
      opened = { box, btn, close };
      if (pop.scrollIntoView) pop.scrollIntoView({ block: 'nearest' });
    }
    function close() {
      pop.hidden = true;
      hint = '';
      btn.setAttribute('aria-expanded', 'false');
      if (opened && opened.box === box) opened = null;
    }

    btn.addEventListener('click', e => { e.preventDefault(); if (pop.hidden) open(); else close(); });
    pop.addEventListener('click', e => {
      e.preventDefault();   // 日期欄可能包在 <label> 裡，不要再觸發 label
      e.stopPropagation();
      const b = e.target.closest('button');
      if (!b || b.disabled) return;
      if (b.dataset.day) return pick(b.dataset.day);
      if ('today' in b.dataset) return pick(todayIso());
      if ('clear' in b.dataset) return pick('');
      if ('close' in b.dataset) { close(); btn.focus(); return; }
      const dir = Number(b.dataset.go);
      m += dir;
      if (m < 1) { m = 12; y--; } else if (m > 12) { m = 1; y++; }
      draw();
      const again = pop.querySelector(`[data-go="${dir}"]`);
      if (again && !again.disabled) again.focus();
    });
    input.addEventListener('focus', () => btn.focus());   // 按到旁邊的標題文字時
    input.addEventListener('change', sync);
    // 瀏覽器原本的「日期超出範圍」提示指向看不見的欄位，改成打開日曆讓人重選
    input.addEventListener('invalid', e => {
      e.preventDefault();
      if (!pop.hidden) close();
      hint = get() ? '⚠ 原本選的日期不能用了，請重新選一天（灰色的不能選）' : '⚠ 請選一天';
      open();
    });
    sync();
  }

  function scan(root) {
    if (root.nodeType !== 1) return;
    if (root.matches('input[type="date"]')) enhance(root);
    root.querySelectorAll('input[type="date"]').forEach(enhance);
  }

  if (typeof document !== 'undefined') {
    document.addEventListener('click', e => { if (opened && !opened.box.contains(e.target)) opened.close(); });
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && opened) { const o = opened; o.close(); o.btn.focus(); }
    });
    new MutationObserver(list => list.forEach(r => r.addedNodes.forEach(scan)))
      .observe(document.documentElement, { childList: true, subtree: true });
    scan(document.documentElement);
  }
  if (typeof module !== 'undefined') module.exports = { todayIso, parse, label, monthCells };
})();
