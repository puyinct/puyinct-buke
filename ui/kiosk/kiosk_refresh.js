// 職責：義工櫃台「什麼時候該重新抓資料」的排程——每分鐘一次、按完按鈕後馬上一次、忙的時候先等
// 不負責：抓什麼、怎麼畫（kiosk.js 的 refreshAll）；判斷忙不忙（由呼叫端的 isBusy 提供）
//
// create({ run, isBusy, onStatus, intervalMs, now, isHidden }) →
//   run({ force }) 回傳 'ok'｜'fail'｜'busy'（抓完才發現有人在編輯）｜'stale'（抓的途中有人按了按鈕，結果作廢）
//   soon(force)  按完按鈕後呼叫：0.6 秒後更新（讓「✅ 已記錄」看得到），連按多次只更新一次
//   force＝true  不管有沒有人在編輯都更新（編輯剛存好、換日期）
// 2026-12-28 新增（原本櫃台完全不會自動更新，學員手機登記的補課要按 F5 才看得到）。
'use strict';
(function () {
  const AFTER_ACTION_MS = 600;

  function create(opts) {
    const { run, isBusy, onStatus } = opts;
    const interval = opts.intervalMs || 60000;
    const now = opts.now || Date.now;
    const isHidden = opts.isHidden || (() => document.hidden);
    let enabled = false, running = false;
    let nextAt = 0;               // 下次定時更新
    let pendingAt = null, pendingForce = false;
    let lastOk = null, failed = false;

    const status = kind => onStatus && onStatus({ kind, lastOk });

    async function tick() {
      if (!enabled || running) return;
      const t = now();
      const pend = pendingAt !== null && t >= pendingAt;
      if (!pend && (isHidden() || t < nextAt)) return;
      const force = pend && pendingForce;
      if (!force && isBusy()) { status(failed ? 'fail' : 'paused'); return; }   // 留著，忙完下一次 tick 再做

      pendingAt = null; pendingForce = false;
      running = true;
      let result = 'fail';
      try { result = await run({ force }); } catch (e) { result = 'fail'; }
      running = false;
      if (!enabled) return;
      if (result === 'ok') { lastOk = now(); failed = false; nextAt = lastOk + interval; status('ok'); }
      else if (result === 'fail') { failed = true; nextAt = now() + interval; status('fail'); }
      else { nextAt = now(); if (result === 'busy') status(failed ? 'fail' : 'paused'); }   // busy／stale：盡快再試
    }

    function request(delay, force) {
      const at = now() + delay;
      pendingAt = pendingAt === null || force ? at : Math.max(pendingAt, at);
      pendingForce = pendingForce || !!force;
      if (!delay) return tick();
    }

    return {
      start() { enabled = true; failed = false; lastOk = null; nextAt = 0; },
      stop() { enabled = false; pendingAt = null; pendingForce = false; },
      tick,
      soon(force) { request(AFTER_ACTION_MS, force); },
      nowPlease(force) { return request(0, force); },
      /** 從別的視窗切回來：距離上次更新超過 5 秒才更新 */
      onVisible() { if (enabled && (lastOk === null || now() - lastOk > 5000)) nextAt = 0; return tick(); },
    };
  }

  if (typeof window !== 'undefined') window.KioskRefresh = { create };
  if (typeof module !== 'undefined') module.exports = { create };
})();
