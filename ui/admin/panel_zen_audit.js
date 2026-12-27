// 職責：後台「稽核比對」——勾選班別，逐堂比對我方出缺勤與 zenclass 官方，畫面列出差異（可依人名排序）、可下載 CSV
//   取代原本的稽核書籤；比對規則在 domain/zenclass_audit.js。
// 不負責：把勾選的差異改成官方標記（panel_zen_audit_fix.js、domain/zenclass_audit_fix.js）；本檔不直接寫入資料。

'use strict';

(function () {
  const Z = window.ZenclassSync;
  const A = window.ZenclassAudit;
  const F = window.ZenclassAuditFix;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  let _running = false;
  let _last = null;          // 最後一次稽核結果 { rows, skipped, totalSessions, classCount, classNames }
  let _showSkipped = false;  // 是否顯示「略過」的項目
  let _sortMode = 'class';   // 排序：class＝班別、日期；name＝人名
  let _picked = new Set();   // 勾選要修改的列（rowKey）

  async function loadZenAuditPanel(sb, container) {
    container.innerHTML = `
      <p style="color:var(--muted);font-size:15px;margin:0 0 14px">
        把補課系統的整期出缺勤，跟 zenclass 官方報到紀錄逐堂比對，列出不一樣的地方，需在國內網路使用。
        稽核本身不會改資料；要修改時，勾選後按「把勾選的改成官方標記」，確認後才會寫入。
        一班約 20 堂、每堂問官方一次，多班時需要幾分鐘。
      </p>
      <div id="za-classes" style="margin-bottom:12px"><p class="buke-empty">載入中…</p></div>
      <div style="display:flex;gap:10px;align-items:center;margin-bottom:10px">
        <button id="za-run" class="buke-btn">開始稽核</button>
        <span id="za-progress" style="font-size:15px;color:var(--muted)"></span>
      </div>
      <div id="za-result"></div>`;

    const listEl = container.querySelector('#za-classes');
    const runEl = container.querySelector('#za-run');
    let classes = [];
    try {
      const { data, error } = await sb.rpc('list_audit_classes');
      if (error) throw error;
      classes = (data || []).filter(c => c.status !== '已結業');
    } catch (e) {
      console.warn('[稽核比對] 取班別失敗', e);
      listEl.innerHTML = '<div class="buke-msg err">讀取班別清單失敗，請重新整理頁面再試</div>';
      runEl.disabled = true;
      return;
    }
    if (!classes.length) {
      listEl.innerHTML = '<div class="buke-empty">目前沒有可稽核的班別。</div>';
      runEl.disabled = true;
      return;
    }
    listEl.innerHTML = `
      <div style="margin-bottom:6px;font-size:15px">
        選擇班別：
        <a href="#" id="za-all">全選</a>　<a href="#" id="za-none">全不選</a>
      </div>
      <div style="display:flex;flex-wrap:wrap;gap:6px 18px">
        ${classes.map(c => `<label style="font-size:15px;display:flex;align-items:center;gap:5px">
          <input type="checkbox" class="za-cb" value="${esc(c.class_ref)}"> ${esc(c.class_name)}
          ${Z.isManualClass(c) ? '<span style="color:var(--warn-tx);font-size:13px">（未綁定）</span>' : ''}
        </label>`).join('')}
      </div>`;
    const cbs = () => Array.from(listEl.querySelectorAll('.za-cb'));
    listEl.querySelector('#za-all').addEventListener('click', e => { e.preventDefault(); cbs().forEach(cb => { cb.checked = true; }); });
    listEl.querySelector('#za-none').addEventListener('click', e => { e.preventDefault(); cbs().forEach(cb => { cb.checked = false; }); });

    runEl.addEventListener('click', async () => {
      if (_running) return;
      const picked = new Set(cbs().filter(cb => cb.checked).map(cb => cb.value));
      const targets = classes.filter(c => picked.has(String(c.class_ref)));
      const resultEl = container.querySelector('#za-result');
      const progEl = container.querySelector('#za-progress');
      if (!targets.length) { resultEl.innerHTML = '<div class="buke-msg err">請至少勾選一個班別</div>'; return; }

      _running = true;
      runEl.disabled = true; runEl.textContent = '稽核中…';
      cbs().forEach(cb => { cb.disabled = true; });
      resultEl.innerHTML = '';
      try {
        const out = await A.runAudit(sb, {
          apiBase: CONFIG.API_BASE || 'https://zenclass.ctcm.org.tw', unitId: CONFIG.UNIT_ID, classes: targets,
          onProgress: p => {
            progEl.textContent = `班別 ${p.classIndex}／${p.classTotal}：${p.className}`
              + (p.sessionTotal ? `　第 ${p.sessionIndex}／${p.sessionTotal} 堂` : '　準備中…');
          },
        });
        _last = { ...out, makeupRows: [], classNames: targets.map(c => c.class_name) };
        _showSkipped = false;
        _picked = new Set();
        progEl.textContent = '';
        renderResult(sb, resultEl);
      } catch (e) {
        console.warn('[稽核比對] 失敗', e);
        progEl.textContent = '';
        resultEl.innerHTML = `<div class="buke-msg err">${esc(Z.friendlyError(e))}</div>`;
      } finally {
        _running = false;
        runEl.disabled = false; runEl.textContent = '開始稽核';
        cbs().forEach(cb => { cb.disabled = false; });
      }
    });
  }

  function renderResult(sb, el, notice) {
    const { rows, skipped, totalSessions, classCount } = _last;
    const s = A.summarize(rows);
    const allNetworkFailed = totalSessions > 0 && s.failed === totalSessions;
    const shown = F.sortRows(_showSkipped ? rows : rows.filter(A.isActionable), _sortMode);
    const fixable = shown.filter(F.canFix);
    const safe = fixable.filter(r => !F.isRisky(r));
    const riskyCount = fixable.length - safe.length;
    const csvRows = rows.filter(r => !A.isLeftRow(r));

    const summary = rows.length === 0
      ? '🎉 完全吻合'
      : `要處理：缺漏 ${s.missing} 筆、不一致 ${s.mismatch} 筆、官方無此人 ${s.noOfficial} 筆`
        + (s.failed ? `、官方查詢失敗 ${s.failed} 堂` : '')
        + `。略過（不算異常）：已人工確認 ${s.confirmed} 筆、已休學舊生 ${s.left} 筆。`;

    el.innerHTML = `
      ${notice || ''}
      ${_last.makeupRows.length ? `<div class="buke-msg" style="background:var(--warn-bg);color:var(--warn-tx)">
        已修改的項目中，以下 ${_last.makeupRows.length} 筆原本有補課登記（已保留），請到「補課／調課總覽」逐筆查看，不需要的再從那裡刪除：
        <ul style="margin:6px 0 0;padding-left:22px">${_last.makeupRows.map(r => `<li>${esc(r.name)}　${esc(r.class_name)}　${esc(r.date)}</li>`).join('')}</ul></div>` : ''}
      <div class="buke-msg" style="background:${s.actionable ? 'var(--warn-bg)' : 'var(--ok-bg)'};color:${s.actionable ? 'var(--warn-tx)' : 'var(--ok-tx)'}">
        稽核完成：共查 ${classCount} 班、${totalSessions} 堂。${esc(summary)}
      </div>
      ${allNetworkFailed ? '<div class="buke-msg err">每一堂都查不到官方資料，可能連不到 zenclass 官方系統，請確認在國內網路，或稍後再試。</div>' : ''}
      ${skipped.length ? `<div class="buke-msg" style="background:var(--surface);border:1px solid var(--line)">
        以下班別未稽核：${skipped.map(x => `${esc(x.class_name)}（${esc(x.reason)}）`).join('、')}</div>` : ''}
      ${rows.length ? `
        <div style="display:flex;flex-wrap:wrap;gap:8px 14px;align-items:center;margin:12px 0 8px">
          <label style="font-size:15px">排序方式：
            <select id="za-sort" class="buke-select" style="font-size:15px;padding:4px 8px;min-height:36px">
              <option value="class"${_sortMode === 'class' ? ' selected' : ''}>班別、日期</option>
              <option value="name"${_sortMode === 'name' ? ' selected' : ''}>人名</option>
            </select>
          </label>
          <label style="font-size:15px;display:flex;align-items:center;gap:5px">
            <input type="checkbox" id="za-show-skipped" ${_showSkipped ? 'checked' : ''}> 顯示略過的項目
          </label>
          ${csvRows.length ? '<button id="za-csv" class="buke-btn buke-btn-ghost">下載 CSV</button>' : ''}
          <span style="color:var(--muted);font-size:14px">目前顯示 ${shown.length} 筆</span>
        </div>
        ${fixable.length ? `<div style="display:flex;flex-wrap:wrap;gap:8px 14px;align-items:center;margin:0 0 8px">
          <button id="za-fix" class="buke-btn">把勾選的改成官方標記</button>
          <span id="za-picked" style="font-size:15px"></span>
          ${riskyCount ? `<span style="font-size:14px;color:var(--danger-tx)">紅字 ${riskyCount} 筆改了會從出席變成缺席，「全選」不會勾到，要改請自行勾選。</span>` : ''}
        </div>` : ''}
        <div id="za-fix-area"></div>
        ${shown.length ? `<div style="overflow-x:auto"><table class="buke-table">
          <thead><tr><th>${safe.length ? '<label style="white-space:nowrap"><input type="checkbox" id="za-pick-all"> 全選</label>' : ''}</th><th>班別</th><th>日期</th><th>學員編號</th><th>姓名</th><th>目前狀態</th>
            <th>官方標記</th><th>我方標記</th><th>我方來源</th><th>差異類型</th></tr></thead>
          <tbody>${shown.map(r => `<tr${F.canFix(r) && F.isRisky(r) ? ' style="color:var(--danger-tx)"' : ''}>
            <td>${F.canFix(r) ? `<input type="checkbox" class="za-pick" value="${esc(F.rowKey(r))}"${_picked.has(F.rowKey(r)) ? ' checked' : ''}>` : ''}</td>
            <td>${esc(r.class_name)}</td><td>${esc(r.date)}</td><td>${esc(r.member_id)}</td><td>${esc(r.name)}</td>
            <td>${esc(r.status)}</td><td>${esc(r.official_mark)}</td><td>${esc(r.our_mark)}</td>
            <td>${esc(r.source)}</td><td>${esc(r.type)}</td></tr>`).join('')}</tbody>
        </table></div>` : '<div class="buke-empty">沒有需要處理的差異。</div>'}` : ''}`;

    const showCb = el.querySelector('#za-show-skipped');
    if (showCb) showCb.addEventListener('change', () => { _showSkipped = showCb.checked; renderResult(sb, el); });
    const sortEl = el.querySelector('#za-sort');
    if (sortEl) sortEl.addEventListener('change', () => { _sortMode = sortEl.value; renderResult(sb, el); });
    if (fixable.length) wirePick(sb, el, fixable, safe);
    const csvBtn = el.querySelector('#za-csv');
    if (csvBtn) csvBtn.addEventListener('click', downloadCsv);
  }

  /** 勾選與「把勾選的改成官方標記」 */
  function wirePick(sb, el, fixable, safe) {
    const areaEl = el.querySelector('#za-fix-area');
    const fixEl = el.querySelector('#za-fix');
    const allEl = el.querySelector('#za-pick-all');
    const picks = Array.from(el.querySelectorAll('.za-pick'));
    const safeKeys = new Set(safe.map(F.rowKey));
    const refresh = () => {
      const n = picks.filter(cb => cb.checked).length;
      el.querySelector('#za-picked').textContent = `已勾選 ${n} 筆`;
      fixEl.disabled = n === 0;
      if (allEl) allEl.checked = picks.filter(cb => safeKeys.has(cb.value)).every(cb => cb.checked);
    };
    const changed = () => {
      _picked = new Set(picks.filter(cb => cb.checked).map(cb => cb.value));
      window.PanelZenAuditFix.close(areaEl);   // 勾選變了，先前的確認內容作廢
      refresh();
    };
    picks.forEach(cb => cb.addEventListener('change', changed));
    if (allEl) allEl.addEventListener('change', () => {
      // 全選只勾「不會變成缺席」的；取消全選則全部取消
      picks.forEach(cb => { if (!allEl.checked) cb.checked = false; else if (safeKeys.has(cb.value)) cb.checked = true; });
      changed();
    });
    fixEl.addEventListener('click', () => {
      if (_running) return;
      window.PanelZenAuditFix.open(sb, areaEl, fixable.filter(r => _picked.has(F.rowKey(r))), {
        onCancel: () => {},
        onBusy: busy => {
          _running = busy;
          const runEl = document.querySelector('#za-run');
          if (runEl) runEl.disabled = busy;
          el.querySelectorAll('input,button,select').forEach(x => { x.disabled = busy; });
          if (!busy && fixEl.isConnected) refresh();
        },
        onDone: ({ done, withMakeup, failed }) => {
          _last.makeupRows = _last.makeupRows.concat(withMakeup);   // 留到下次稽核，換排序也不會不見
          const doneSet = new Set(done);
          _last.rows = _last.rows.filter(r => !doneSet.has(r));
          _picked = new Set(failed.map(x => F.rowKey(x.row)));
          renderResult(sb, el, `<div class="buke-msg" style="background:var(--ok-bg);color:var(--ok-tx)">已把 ${done.length} 筆改成官方標記。</div>`
            + (failed.length ? `<div class="buke-msg err">有 ${failed.length} 筆沒有改成功，仍保留勾選，請稍後再試：${failed.map(x => esc(`${x.row.name} ${x.row.date}`)).join('、')}</div>` : ''));
        },
      });
    });
    refresh();
  }

  function downloadCsv() {
    if (!_last) return;
    const blob = new Blob([A.toCsv(F.sortRows(_last.rows, _sortMode))], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const label = _last.classNames.length === 1 ? _last.classNames[0] : `${_last.classNames.length}班`;
    a.href = url;
    a.download = `稽核比對_${label}_${Z.taipeiToday()}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  window.PanelZenAudit = { loadZenAuditPanel };
})();
