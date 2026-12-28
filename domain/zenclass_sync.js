// 職責：zenclass 報到資料同步的共用核心（後台「立即同步」與義工櫃台「同步禪修班出勤資料」共用）
//   邏輯搬自已移除的 grabber/bookmarklet_quick.js 與 bookmarklet.js，行為不變：
//   取官方 class_attend_records → 略過已退班 → 組 p_class／p_records → ingest_kiosk_attendance。
//   MANUAL- 佔位班先用 class_date_infos 比對班名，呼叫 auto_bind_class_id 自動綁定真代碼。
// 不負責：畫面渲染（ui/admin/panel_zen_sync.js、ui/kiosk/kiosk_zen_sync.js）、
//   現場電腦排程同步（grabber/node_syncer/sync.js，為了相容 Windows 7 的舊 Node 另外維護一份）。
//
// ⚠️ 呼叫 zenclass 一律不帶 credentials：官方 API 的 Access-Control-Allow-Origin 是萬用字元 '*'，
//   瀏覽器規定帶憑證的跨網域請求不能搭配萬用字元，會被擋（2026-08-03 普高精舍實測）。
//   這支 API 本身不需要 cookie 就查得到資料。
// ⚠️ zenclass 不接受海外伺服器連線（Supabase 端排程已證實連不到），只能由國內網路的瀏覽器呼叫。

(function () {
'use strict';

const ZEN_DOW = ['日', '一', '二', '三', '四', '五', '六'];

const ZEN_ATTEND_INCLUDES = [
  'attendMark', 'memberId', 'aliasName', 'ctDharmaName',
  'classGroupId', 'memberGroupNum', 'attendCheckinDtTm',
  'classId', 'className', 'classStartTime', 'classEndTime', 'dayOfWeek', 'isDroppedClass',
].join(',');

/** 'YYYY-MM-DD' 是否為合法日期字串 */
function isValidDateStr(dateStr) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dateStr || ''))) return false;
  const d = new Date(dateStr + 'T00:00:00Z');
  return !isNaN(d.getTime()) && d.toISOString().slice(0, 10) === dateStr;
}

/** 'YYYY-MM-DD' → '日'..'六'。用 UTC 解析，避免瀏覽器時區把日期往前推一天 */
function weekdayOf(dateStr) {
  if (!isValidDateStr(dateStr)) throw new Error('日期格式不正確');
  return ZEN_DOW[new Date(dateStr + 'T00:00:00Z').getUTCDay()];
}

/** 台北今天的 'YYYY-MM-DD'（UTC+8 固定、無日光節約） */
function taipeiToday(now) {
  const t = new Date((now != null ? now : Date.now()) + 8 * 3600 * 1000);
  return t.toISOString().slice(0, 10);
}

/** 篩出「進行中」且上課星期等於該日星期的班 */
function pickClassesForDate(classes, dateStr) {
  const dow = weekdayOf(dateStr);
  return (classes || []).filter(c => c.status === '進行中' && c.day_of_week === dow);
}

function isManualClass(cls) {
  return String((cls && cls.class_id) || '').indexOf('MANUAL-') === 0;
}

/** 組 ingest_kiosk_attendance 的 p_class（與書籤相同） */
function buildPClass(cls) {
  return {
    class_id:     cls.class_id,
    class_name:   cls.class_name,
    level:        cls.level || null,
    day_night:    cls.day_night || null,
    day_of_week:  cls.day_of_week || null,
    start_time:   cls.start_time || null,
    end_time:     cls.end_time || null,
    period_num:   null,
    week_num:     null,
    is_cancelled: false,
  };
}

/** 官方名單 → p_records；已退班的人不寫入，避免舊生混進現有名單 */
function buildPRecords(items) {
  return (items || [])
    .filter(r => r && r.isDroppedClass !== true)
    .map(r => ({
      member_id:    r.memberId,
      name:         r.aliasName || '',
      dharma_name:  r.ctDharmaName || '',
      group_id:     r.classGroupId || '',
      group_num:    r.memberGroupNum || '',
      mark:         r.attendMark || null,
      checkin_time: r.attendCheckinDtTm || null,
      is_dropped:   false,
    }));
}

// ── 錯誤分類：畫面只顯示白話訊息，原始錯誤留在 err.detail 給主控台 ──
function zenError(kind, message, detail) {
  const e = new Error(message);
  e.kind = kind;
  e.detail = detail;
  return e;
}

/** 任何錯誤 → 白話訊息 */
function friendlyError(err) {
  if (!err) return '發生未知錯誤，請稍後再試';
  if (err.kind) return err.message;
  const msg = String(err.message || err);
  if (err.name === 'TypeError' || /Failed to fetch|NetworkError|Load failed|network/i.test(msg)) {
    return '連不到 zenclass 官方系統，請確認在國內網路，或稍後再試';
  }
  return '發生錯誤，請稍後再試';
}

const ZEN_FETCH_TIMEOUT_MS = 20000;   // 單次等官方回應的上限
const ZEN_FETCH_RETRIES    = 1;       // 連線失敗／逾時自動重試次數

/** 呼叫一次，超過時間就放棄（2026-12-15 上線實測：官方偶爾第一次連線會拖一分多鐘才失敗） */
function fetchWithTimeout(fetchFn, url, ms) {
  let timer;
  const ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => { if (ctrl) ctrl.abort(); reject(new Error('timeout')); }, ms);
  });
  const req = Promise.resolve().then(() => fetchFn(url, ctrl ? { signal: ctrl.signal } : undefined));
  return Promise.race([req, timeout]).finally(() => clearTimeout(timer));
}

async function zenFetchJson(fetchFn, url, opts) {
  const timeoutMs = (opts && opts.timeoutMs) || ZEN_FETCH_TIMEOUT_MS;
  const retries = (opts && opts.retries != null) ? opts.retries : ZEN_FETCH_RETRIES;
  let res;
  for (let attempt = 0; ; attempt++) {
    try {
      res = await fetchWithTimeout(fetchFn, url, timeoutMs);   // 不帶 credentials（見檔頭說明）
      break;
    } catch (e) {
      if (attempt >= retries) {
        throw zenError('network', '連不到 zenclass 官方系統，請確認在國內網路，或稍後再試', e);
      }
      if (typeof console !== 'undefined') console.warn('[zenclass] 連線失敗，自動重試', e);
    }
  }
  let json;
  try {
    json = await res.json();
  } catch (e) {
    throw zenError('official', `官方回傳格式異常（HTTP ${res.status}）`, e);
  }
  if (!json || json.errCode !== 200) {
    throw zenError('official', `官方查詢失敗（代碼 ${json && json.errCode != null ? json.errCode : res.status}）`, json);
  }
  return json.items || [];
}

/** 取官方某班某日的報到名單
 *  ⚠️ 一定要帶 unitId（本精舍單位代碼）：官方沒帶 unitId 時預設當成普宜（UNIT01071），
 *  其他精舍的班會查到 0 筆（2026-12-15 普印實測發現）。 */
async function fetchAttendRecords(fetchFn, apiBase, dateStr, classId, unitId) {
  if (!unitId) throw zenError('official', '缺少精舍單位代碼（UNIT_ID），請檢查 config/config.js');
  const url = `${apiBase}/meditation/api/kiosk/class_attend_records`
    + `?classDate=${encodeURIComponent(dateStr)}&classId=${encodeURIComponent(classId)}`
    + `&unitId=${encodeURIComponent(unitId)}`
    + `&includes=${encodeURIComponent(ZEN_ATTEND_INCLUDES)}`;
  return zenFetchJson(fetchFn, url);
}

/** 取官方某日本單位的班表（自動綁定 MANUAL 佔位班用） */
function fetchDateInfos(fetchFn, apiBase, unitId, dateStr) {
  const url = `${apiBase}/meditation/api/kiosk/class_date_infos`
    + `?unitId=${encodeURIComponent(unitId)}&classDate=${encodeURIComponent(dateStr)}`;
  return zenFetchJson(fetchFn, url);
}

/** 同步一班（班別已有真代碼），回傳寫入筆數 */
async function syncOneClass(sb, fetchFn, { apiBase, unitId, dateStr }, cls) {
  const items = await fetchAttendRecords(fetchFn, apiBase, dateStr, cls.class_id, unitId);
  const { data, error } = await sb.rpc('ingest_kiosk_attendance', {
    p_unit_id: unitId,
    p_date:    dateStr,
    p_class:   buildPClass(cls),
    p_records: buildPRecords(items),
  });
  if (error) throw zenError('db', '寫入補課系統失敗，請稍後再試', error);
  return (data && data.synced) || 0;
}

/**
 * 依序（不平行，避免打爆官方 API）同步多個班；一班失敗不中斷整輪。
 * @param sb Supabase client
 * @param opts { apiBase, unitId, dateStr, classes, onProgress(i, total, cls), fetchFn }
 * @returns [{ class_ref, class_name, status, synced, message }]
 *   status：ok／bound_ok（首次綁定並同步）／unbound（比對不到真代碼）／conflict（真代碼被別班占用）／error
 */
async function syncClasses(sb, opts) {
  const { apiBase, unitId, dateStr, classes, onProgress } = opts;
  const fetchFn = opts.fetchFn || ((url, init) => fetch(url, init));
  if (!isValidDateStr(dateStr)) throw zenError('input', '日期格式不正確');
  const list = classes || [];
  const ctx = { apiBase, unitId, dateStr };
  const results = [];

  // 有 MANUAL 佔位班才查一次當日班表，供比對班名
  let dateInfos = null;
  async function getDateInfos() {
    if (dateInfos) return dateInfos;
    try { dateInfos = await fetchDateInfos(fetchFn, apiBase, unitId, dateStr); }
    catch (e) { dateInfos = []; if (typeof console !== 'undefined') console.warn('[zenclass] 取當日班表失敗', e.detail || e); }
    return dateInfos;
  }

  for (let i = 0; i < list.length; i++) {
    const cls = { ...list[i] };
    if (onProgress) onProgress(i + 1, list.length, cls);
    const base = { class_ref: cls.class_ref, class_name: cls.class_name };
    try {
      if (isManualClass(cls)) {
        const infos = await getDateInfos();
        const match = infos.find(it => it.className === cls.class_name);
        if (!match) {
          results.push({ ...base, status: 'unbound', synced: 0, message: '尚未綁定 zenclass 真代碼，這天的官方班表也比對不到同名的班' });
          continue;
        }
        const { data: bind, error: bindErr } = await sb.rpc('auto_bind_class_id', {
          p_class_ref: cls.class_ref,
          p_class_id:  match.classId,
        });
        if (bindErr) throw zenError('db', '自動綁定真代碼失敗，請稍後再試', bindErr);
        if (!bind || !bind.ok) {
          if (bind && bind.reason === 'conflict') {
            results.push({ ...base, status: 'conflict', synced: 0, message: '官方真代碼已被另一個班使用，需要到班別設定處理合併' });
          } else {
            results.push({ ...base, status: 'unbound', synced: 0, message: '尚未綁定 zenclass 真代碼' });
          }
          continue;
        }
        cls.class_id = match.classId;
        const synced = await syncOneClass(sb, fetchFn, ctx, cls);
        results.push({ ...base, status: 'bound_ok', synced, message: '首次綁定真代碼成功並同步' });
        continue;
      }
      const synced = await syncOneClass(sb, fetchFn, ctx, cls);
      results.push({ ...base, status: 'ok', synced, message: '' });
    } catch (e) {
      if (typeof console !== 'undefined') console.warn('[zenclass] 同步失敗', cls.class_name, e.detail || e);
      results.push({ ...base, status: 'error', synced: 0, message: friendlyError(e) });
    }
  }
  return results;
}

const ZenclassSync = {
  ZEN_DOW, ZEN_ATTEND_INCLUDES,
  isValidDateStr, weekdayOf, taipeiToday, pickClassesForDate, isManualClass,
  buildPClass, buildPRecords, friendlyError, zenError, zenFetchJson, fetchWithTimeout,
  fetchAttendRecords, fetchDateInfos, syncClasses,
};

if (typeof window !== 'undefined') window.ZenclassSync = ZenclassSync;
if (typeof module !== 'undefined') module.exports = ZenclassSync;
})();
