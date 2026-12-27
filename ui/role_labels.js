// 職責：依後台設定，把畫面上的「班長」「學長」換成各精舍自己的稱呼（例如「總學員長」「學員長」）。
// 不負責：資料庫內部的身分代號（一律維持 '班長'／'學長'，下拉選單送回的值也不改）。
//
// 用法：各頁在 config.js 之後載入本檔即可，不用另外呼叫。
//   - 稱呼來源：資料庫 get_role_labels()（settings 全域列 role_label_class_leader／role_label_group_leader）。
//   - 先套用瀏覽器記住的上次稱呼（避免閃一下舊字），再向資料庫讀最新的。
//   - 稱呼是預設值（班長／學長）時什麼都不做，畫面跟原本完全一樣。
//   - 不想被換字的區塊（例如後台設定稱呼的那一格、資料庫修正檔檔名）加 data-no-role-label。
// 對外：window.RoleLabels = { get(), label(code), toCode(text), refresh() }
// 2026-12-22 新增。
'use strict';
(function () {
  const DEFAULTS = { class_leader: '班長', group_leader: '學長' };
  const STORE_KEY = 'buke_role_labels_v1';
  const RE = /班長|學長/g;
  const ATTRS = ['placeholder', 'title', 'aria-label'];
  const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'TEXTAREA', 'NOSCRIPT', 'TITLE']);  // 分頁標題另由 fixTitle 處理

  let labels = { ...DEFAULTS };
  let observer = null;
  // 記住「我們寫進去的內容」，同一個內容不再換第二次
  // （稱呼本身含「班長」兩字時，例如「總班長」，才不會變成「總總班長」）
  const writtenText = new WeakMap();
  const writtenAttr = new WeakMap();

  function clean(v, fallback) {
    const s = String(v ?? '').trim();
    return s || fallback;
  }
  function normalize(obj) {
    return {
      class_leader: clean(obj && obj.class_leader, DEFAULTS.class_leader),
      group_leader: clean(obj && obj.group_leader, DEFAULTS.group_leader),
    };
  }
  function isDefault(l) {
    return l.class_leader === DEFAULTS.class_leader && l.group_leader === DEFAULTS.group_leader;
  }
  function replaceText(s) {
    return s.replace(RE, m => (m === '班長' ? labels.class_leader : labels.group_leader));
  }
  function skipped(el) {
    return !el || (el.closest && el.closest('[data-no-role-label]'));
  }

  function fixTextNode(node) {
    const v = node.nodeValue;
    if (!v || writtenText.get(node) === v) return;
    if (!v.includes('班長') && !v.includes('學長')) return;
    const p = node.parentElement;
    if (!p || SKIP_TAGS.has(p.tagName) || skipped(p)) return;
    const nv = replaceText(v);
    writtenText.set(node, nv);
    if (nv !== v) node.nodeValue = nv;
  }
  function fixAttrs(el) {
    if (skipped(el)) return;
    let memo = writtenAttr.get(el);
    for (const a of ATTRS) {
      const v = el.getAttribute(a);
      if (!v || (memo && memo[a] === v)) continue;
      if (!v.includes('班長') && !v.includes('學長')) continue;
      const nv = replaceText(v);
      if (!memo) { memo = {}; writtenAttr.set(el, memo); }
      memo[a] = nv;
      if (nv !== v) el.setAttribute(a, nv);
    }
  }
  function walk(root) {
    if (!root) return;
    if (root.nodeType === Node.TEXT_NODE) { fixTextNode(root); return; }
    if (root.nodeType !== Node.ELEMENT_NODE && root.nodeType !== Node.DOCUMENT_NODE) return;
    if (root.nodeType === Node.ELEMENT_NODE) {
      if (SKIP_TAGS.has(root.tagName) || skipped(root)) return;
      fixAttrs(root);
    }
    const tw = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    let n = tw.nextNode();
    while (n) {
      if (n.nodeType === Node.TEXT_NODE) fixTextNode(n); else fixAttrs(n);
      n = tw.nextNode();
    }
  }
  let lastTitle = null;
  function fixTitle() {
    const cur = document.title;
    if (!cur || cur === lastTitle) return;
    if (!cur.includes('班長') && !cur.includes('學長')) return;
    lastTitle = replaceText(cur);
    if (lastTitle !== cur) document.title = lastTitle;
  }

  function start() {
    if (isDefault(labels)) { stop(); return; }
    walk(document.body || document.documentElement);
    fixTitle();
    if (observer) return;
    observer = new MutationObserver(muts => {
      for (const m of muts) {
        if (m.type === 'characterData') fixTextNode(m.target);
        else if (m.type === 'attributes') fixAttrs(m.target);
        else m.addedNodes.forEach(walk);
      }
      fixTitle();
    });
    observer.observe(document.documentElement, {
      childList: true, subtree: true, characterData: true,
      attributes: true, attributeFilter: ATTRS,
    });
  }
  function stop() {
    if (observer) { observer.disconnect(); observer = null; }
  }

  function setLabels(l, save) {
    const next = normalize(l);
    const changed = next.class_leader !== labels.class_leader || next.group_leader !== labels.group_leader;
    labels = next;
    if (save) {
      try { localStorage.setItem(STORE_KEY, JSON.stringify(labels)); } catch (e) { /* 瀏覽器不讓存就算了 */ }
    }
    return changed;
  }

  async function refresh() {
    if (typeof CONFIG === 'undefined' || !CONFIG.SUPABASE_URL || !CONFIG.SUPABASE_ANON_KEY) return labels;
    try {
      const res = await fetch(`${CONFIG.SUPABASE_URL}/rest/v1/rpc/get_role_labels`, {
        method: 'POST',
        headers: {
          apikey: CONFIG.SUPABASE_ANON_KEY,
          Authorization: `Bearer ${CONFIG.SUPABASE_ANON_KEY}`,
          'Content-Type': 'application/json',
        },
        body: '{}',
      });
      if (!res.ok) return labels;            // 資料庫還沒執行第 11 號：維持預設，不影響使用
      const data = await res.json();
      const changed = setLabels(data, true);
      // 從自訂稱呼改回預設：已換過的字還原不了，重新整理一次
      if (changed && isDefault(labels) && observer) { location.reload(); return labels; }
      if (changed || !isDefault(labels)) start();
    } catch (e) { /* 連不上就維持現狀 */ }
    return labels;
  }

  // 1) 先用上次記住的稱呼，畫面一出來就是對的字
  try {
    const cached = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
    if (cached) setLabels(cached, false);
  } catch (e) { /* 沒有或壞掉就用預設 */ }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start, { once: true });
  } else {
    start();
  }
  // 2) 再向資料庫讀最新的
  refresh();

  window.RoleLabels = {
    get: () => ({ ...labels }),
    /** 內部代號 → 顯示稱呼：label('班長') → '總學員長' */
    label: code => (code === '班長' ? labels.class_leader : code === '學長' ? labels.group_leader : code),
    /** 一段文字裡認出身分（匯入名冊用）：新舊寫法都認，回傳 '班長'／'學長'／null；同時出現以班長為準 */
    toCode: text => {
      const t = String(text || '');
      const words = [
        ['班長', labels.class_leader], ['學長', labels.group_leader],
      ];
      // 先比自訂稱呼（較長的先比，例如「總學員長」要先於「學員長」），再比舊寫法
      const custom = words.filter(([c, w]) => w !== c).sort((a, b) => b[1].length - a[1].length);
      for (const [code, w] of custom) if (t.includes(w)) return code;
      if (t.includes('班長')) return '班長';
      if (t.includes('學長')) return '學長';
      return null;
    },
    refresh,
  };
})();
