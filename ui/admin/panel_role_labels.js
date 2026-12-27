// 職責：「執事稱呼」設定卡片——各精舍對「班長」「學長」的稱呼（例如「總學員長」「學員長」）。
// 放在「角色指派」頁最上面（2026-12-22 從「補課規定設定」搬過來）。
// 只改畫面上顯示的字；系統內部身分代號一律維持 '班長'／'學長'（換字由 ui/role_labels.js 負責）。
// 資料：settings 全域列（class_ref IS NULL）的 role_label_class_leader／role_label_group_leader（資料庫第 11 號）。
// 整張卡片加 data-no-role-label：不套用換字，才看得到原本的詞。
'use strict';

(function () {
  const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

  async function render(sb, el) {
    if (!el) return;
    el.innerHTML = '';
    const { data: row, error } = await sb
      .from('settings')
      .select('id, role_label_class_leader, role_label_group_leader')
      .is('class_ref', null)
      .maybeSingle();

    const head = `
      <div class="name" style="font-size:16px;font-weight:500;margin-bottom:6px">執事稱呼</div>
      <div style="font-size:13px;color:var(--muted);margin-bottom:10px">
        精舍的叫法不同時可以改，例如「總學員長」「學員長」。改了以後，登入頁、看板、點名頁、後台、學員頁上顯示的字都會跟著換；系統內部的身分不受影響。留空＝用原本的稱呼。
      </div>`;

    if (error || !row) {
      el.innerHTML = `<div class="buke-card" style="margin-bottom:16px" data-no-role-label>${head}
        <div style="font-size:14px;color:var(--warn-tx)">資料庫還沒執行第 11 號修正（<code>db/貼上用/11_執事稱呼設定.sql</code>），執行後這裡才能設定。</div></div>`;
      return;
    }

    el.innerHTML = `<div class="buke-card" style="margin-bottom:16px" data-no-role-label>${head}
      <div style="display:flex;align-items:center;gap:16px;flex-wrap:wrap">
        <label style="display:flex;align-items:center;gap:8px;font-size:15px">「班長」顯示為
          <input id="rl-class" class="buke-input" maxlength="10" value="${esc(row.role_label_class_leader || '班長')}"
                 style="width:140px;font-size:15px;padding:4px 8px;min-height:32px">
        </label>
        <label style="display:flex;align-items:center;gap:8px;font-size:15px">「學長」顯示為
          <input id="rl-group" class="buke-input" maxlength="10" value="${esc(row.role_label_group_leader || '學長')}"
                 style="width:140px;font-size:15px;padding:4px 8px;min-height:32px">
        </label>
        <button class="buke-btn" id="rl-save" style="font-size:14px">儲存稱呼</button>
        <span id="rl-msg" style="font-size:14px"></span>
      </div></div>`;

    const msg = el.querySelector('#rl-msg');
    const say = (t, color) => { msg.textContent = t; msg.style.color = color; };
    el.querySelector('#rl-save').addEventListener('click', async () => {
      const c = el.querySelector('#rl-class').value.trim() || '班長';
      const g = el.querySelector('#rl-group').value.trim() || '學長';
      if (c === g) return say('❌ 兩個稱呼不能一樣', 'var(--danger-tx)');
      const btn = el.querySelector('#rl-save');
      btn.disabled = true; say('儲存中…', 'var(--muted)');
      const { error: e2 } = await sb.from('settings')
        .update({ role_label_class_leader: c, role_label_group_leader: g })
        .eq('id', row.id);
      btn.disabled = false;
      if (e2) return say(`❌ ${e2.message}`, 'var(--danger-tx)');
      el.querySelector('#rl-class').value = c;
      el.querySelector('#rl-group').value = g;
      say('✅ 已儲存（其他電腦重新整理後生效）', 'var(--ok-tx)');
      // 這台電腦立刻換成新稱呼（改回預設時會自動重新整理一次）
      if (window.RoleLabels) window.RoleLabels.refresh();
    });
  }

  window.PanelRoleLabels = { render };
})();
