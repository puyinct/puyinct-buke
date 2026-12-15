// 職責：後台「名單核對」——列出 zenclass 已退班或已不在這班、補課系統卻還是在學的學員，可設為休學；
//   以及登入後台時在背景核對一次、有問題才顯示頁首提醒條。
// 不負責：核對邏輯（domain/zenclass_roster_check.js）；改休學沿用 AdminData.setMemberStatusLocal。

'use strict';

(function () {
  const Z = window.ZenclassSync;
  const RC = window.ZenclassRosterCheck;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function apiBase() { return CONFIG.API_BASE || 'https://zenclass.ctcm.org.tw'; }

  async function check(sb, onProgress) {
    const { data, error } = await sb.rpc('list_audit_classes');
    if (error) throw error;
    return RC.runRosterCheck(sb, { apiBase: apiBase(), unitId: CONFIG.UNIT_ID, classes: data || [], onProgress });
  }

  function describe(x) {
    if (x.kind === RC.KIND_DROPPED) return { label: '官方已退班', note: `官方 ${x.official_date} 名單標為已退班` };
    const also = (x.also_in || []).length ? `；補課系統也在：${x.also_in.join('、')}` : '';
    return { label: '官方本班名單沒有', note: `官方 ${x.official_date} 本班名單查無此人（可能換班或已刪除）${also}` };
  }

  let _running = false;

  async function loadZenRosterPanel(sb, container) {
    container.innerHTML = `
      <p style="color:var(--muted);font-size:15px;margin:0 0 14px">
        逐班查 zenclass 最近一堂的名單，找出「官方已退班、或官方這班已經沒有他，補課系統卻還是在學」的學員。
        這些人若不處理，會一直被記缺課，混進結業風險與需要關懷名單。需在國內網路使用。
      </p>
      <div style="display:flex;gap:10px;align-items:center;margin-bottom:12px">
        <button id="zr-run" class="buke-btn">開始核對</button>
        <span id="zr-progress" style="font-size:15px;color:var(--muted)"></span>
      </div>
      <div id="zr-result"></div>`;
    const runEl = container.querySelector('#zr-run');
    runEl.addEventListener('click', () => run(sb, container));
    run(sb, container);   // 打開就先核對一次
  }

  async function run(sb, container) {
    if (_running) return;
    const runEl = container.querySelector('#zr-run');
    const progEl = container.querySelector('#zr-progress');
    const resEl = container.querySelector('#zr-result');
    _running = true;
    runEl.disabled = true; runEl.textContent = '核對中…';
    resEl.innerHTML = '';
    try {
      const out = await check(sb, (i, n, cls) => { progEl.textContent = `第 ${i}／${n} 班：${cls.class_name}…`; });
      progEl.textContent = '';
      render(sb, resEl, out);
      updateBanner(out.issues.length);
    } catch (e) {
      console.warn('[名單核對] 失敗', e);
      progEl.textContent = '';
      resEl.innerHTML = `<div class="buke-msg err">${esc(Z.friendlyError(e))}</div>`;
    } finally {
      _running = false;
      runEl.disabled = false; runEl.textContent = '開始核對';
    }
  }

  function render(sb, el, out) {
    const { issues, skipped, checked } = out;
    el.innerHTML = `
      <div class="buke-msg" style="background:${issues.length ? 'var(--warn-bg)' : 'var(--ok-bg)'};color:${issues.length ? 'var(--warn-tx)' : 'var(--ok-tx)'}">
        核對完成：共核對 ${checked} 班。${issues.length ? `有 ${issues.length} 位需要處理。` : '🎉 沒有需要處理的學員。'}
      </div>
      ${skipped.length ? `<div class="buke-msg" style="background:var(--surface);border:1px solid var(--line)">
        這次沒有核對：${skipped.map(s => `${esc(s.class_name)}（${esc(s.reason)}）`).join('、')}</div>` : ''}
      ${issues.length ? `
        <div style="margin:12px 0 8px"><button id="zr-all" class="buke-btn buke-btn-ghost">全部設為休學</button></div>
        <div style="overflow-x:auto"><table class="buke-table">
          <thead><tr><th>班別</th><th>姓名</th><th>學員編號</th><th>情況</th><th>說明</th><th></th></tr></thead>
          <tbody>${issues.map((x, i) => {
            const d = describe(x);
            return `<tr data-i="${i}">
              <td>${esc(x.class_name)}</td><td>${esc(x.name)}</td><td>${esc(x.member_id)}</td>
              <td>${esc(d.label)}</td><td style="font-size:14px">${esc(d.note)}</td>
              <td class="zr-act"><button class="buke-btn buke-btn-ghost zr-one" data-i="${i}" style="font-size:14px;padding:4px 10px">設為休學</button></td>
            </tr>`;
          }).join('')}</tbody>
        </table></div>` : ''}`;

    const done = new Set();
    async function setOne(i) {
      const x = issues[i];
      await window.AdminData.setMemberStatusLocal(sb, x.member_db_id, '休學');
      done.add(i);
      const cell = el.querySelector(`tr[data-i="${i}"] .zr-act`);
      if (cell) cell.innerHTML = '<span style="color:var(--ok-tx)">已設為休學</span>';
    }
    el.querySelectorAll('.zr-one').forEach(btn => btn.addEventListener('click', async () => {
      const x = issues[Number(btn.dataset.i)];
      if (!confirm(`確定把「${x.class_name}」的 ${x.name}（${x.member_id}）設為休學嗎？\n設為休學後不再算缺課；之後可到「休學管理」改回在學。`)) return;
      btn.disabled = true;
      try { await setOne(Number(btn.dataset.i)); updateBanner(issues.length - done.size); }
      catch (e) { console.warn('[名單核對] 設休學失敗', e); btn.disabled = false; alert('設為休學失敗，請稍後再試'); }
    }));
    const allBtn = el.querySelector('#zr-all');
    if (allBtn) allBtn.addEventListener('click', async () => {
      const left = issues.map((_, i) => i).filter(i => !done.has(i));
      if (!left.length) return;
      if (!confirm(`確定把列表中 ${left.length} 位學員全部設為休學嗎？\n設為休學後不再算缺課；之後可到「休學管理」改回在學。`)) return;
      allBtn.disabled = true;
      let fail = 0;
      for (const i of left) { try { await setOne(i); } catch (e) { fail++; console.warn('[名單核對] 設休學失敗', e); } }
      updateBanner(issues.length - done.size);
      if (fail) { alert(`有 ${fail} 位設定失敗，請稍後再試`); allBtn.disabled = false; }
    });
  }

  // ── 頁首提醒條 ─────────────────────────────────────────────
  function updateBanner(count) {
    const banner = document.getElementById('roster-warn-banner');
    if (!banner) return;
    if (!count) { banner.innerHTML = ''; banner.style.display = 'none'; return; }
    banner.innerHTML = `
      <div style="background:#fff3cd;border:1px solid #f0d78c;color:#7a5b00;padding:10px 16px;border-radius:6px;margin-bottom:12px;font-size:15px">
        ⚠ 有 ${count} 位學員在 zenclass 已退班或不在原班，補課系統仍為在學（會一直被算缺課）。
        <a href="#" id="roster-warn-link" style="color:#7a5b00;text-decoration:underline">前往處理 →</a>
      </div>`;
    banner.style.display = '';
    document.getElementById('roster-warn-link').addEventListener('click', e => {
      e.preventDefault();
      window.AdminSwitchPanel && window.AdminSwitchPanel('zen-roster');
    });
  }

  /** 登入後台時在背景核對一次；連不到 zenclass 或出錯都安靜略過，不打擾 */
  async function backgroundCheck(sb) {
    try {
      const out = await check(sb);
      updateBanner(out.issues.length);
    } catch (e) { /* 靜默失敗，不影響主流程 */ }
  }

  window.PanelZenRoster = { loadZenRosterPanel, backgroundCheck };
})();
