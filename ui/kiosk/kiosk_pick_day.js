// 職責：義工櫃台共用的「選一天」視窗（同步出勤資料、查看其他日期都用這支）＋日期的中文寫法
// 不負責：選完之後做什麼（呼叫端處理）；日曆本身（ui/easy_date.js）、視窗本身（ui/easy_confirm.js）
//
// const day = await KioskPickDay.ask({ title, hint, value, max, okText: 日期文字 => 按鈕文字, noText })
//   → 'YYYY-MM-DD'；按「不要」回 null。value 留空＝要先選日期才能按「是」。
// 2026-12-28 新增。
'use strict';
(function () {
  /** '2026-12-28' → '12 月 28 日'；week=true 加（週一）；不是今年加年份 */
  function dayText(iso, week) {
    const [y, m, d] = String(iso || '').split('-').map(Number);
    if (!y || !m || !d) return '';
    const w = '日一二三四五六'[new Date(y, m - 1, d).getDay()];
    return `${y !== new Date().getFullYear() ? y + ' 年 ' : ''}${m} 月 ${d} 日${week ? `（週${w}）` : ''}`;
  }

  async function ask({ title, hint, value, max, okText, noText }) {
    const esc = window.EasyConfirm.esc;
    const asked = window.EasyConfirm.ask({
      title, okText: '請先選日期', noText,
      html: `<p style="margin:0 0 12px">${esc(hint)}</p><input type="date" id="kiosk-pick-day" class="buke-input" value="${esc(value)}"${max ? ` max="${esc(max)}"` : ''}>`,
    });
    const input = document.getElementById('kiosk-pick-day');
    if (!input) return null;   // 已經有別的確認視窗開著
    const ok = input.closest('.easy-confirm').querySelector('.easy-confirm-ok');
    let day = '';
    const sync = () => {
      day = input.value;
      ok.disabled = !day;
      ok.textContent = day ? okText(dayText(day)) : '請先選日期';
    };
    input.addEventListener('change', sync);
    sync();
    return await asked ? day : null;
  }

  window.KioskPickDay = { ask, dayText };
})();
