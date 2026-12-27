// 職責：後台「匯入資料」面板（合併原「匯入名冊」＋「匯入上課紀錄」）
// 依上傳檔案內容自動判斷：純名冊（無日期欄）只建 members；上課紀錄式（有日期欄）額外建 sessions/attendance。
// 執事欄（學長/班長/點名）有值時一併寫入 assignments。
// 依賴：SheetJS（window.XLSX）、window.AdminData（admin.js）

'use strict';

(function () {
  const { fetchClasses, compareClassSchedule } = window.AdminData;

  const BATCH = 50;

  // ── 表頭關鍵字比對（依序比對，一欄命中第一個符合的關鍵字就定案）─────────
  const HEADER_KEYWORDS = [
    { keyword: '學員編號', field: 'member_id' },
    { keyword: '編號',     field: 'member_id' },
    { keyword: '姓名',     field: 'name' },
    { keyword: '法名',     field: 'dharma_name' },
    { keyword: '性別',     field: 'gender' },
    { keyword: '組別',     field: 'group_id' },
    { keyword: '組號',     field: 'group_num' },
    { keyword: '執事',     field: 'role' },
    { keyword: '職司',     field: 'role' },
    { keyword: '幹部',     field: 'role' },
    { keyword: '職稱',     field: 'role' },
    { keyword: '角色',     field: 'role' },
  ];

  function buildColMap(headerRow) {
    const colMap = {}; // field → colIndex
    let hits = 0;
    (headerRow || []).forEach((cell, i) => {
      const h = String(cell ?? '').trim();
      for (const { keyword, field } of HEADER_KEYWORDS) {
        if (h.includes(keyword) && !(field in colMap)) {
          colMap[field] = i;
          hits++;
          break;
        }
      }
    });
    return { colMap, hits };
  }

  /** 偵測表頭在第幾列：hits0>=2 → 名冊式（第1列表頭）；否則 hits1>=2 → 上課紀錄式（第2列表頭）；都不成立回 null */
  function detectHeader(rows) {
    const { colMap: colMap0, hits: hits0 } = buildColMap(rows[0]);
    if (hits0 >= 2) return { headerRowIdx: 0, colMap: colMap0, dataStartIdx: 1 };
    if (rows.length >= 2) {
      const { colMap: colMap1, hits: hits1 } = buildColMap(rows[1]);
      if (hits1 >= 2) return { headerRowIdx: 1, colMap: colMap1, dataStartIdx: 2 };
    }
    return null;
  }

  /** 從表頭列找日期欄（MM/DD） */
  function detectDateCols(headerRow) {
    const dateCols = [];
    (headerRow || []).forEach((h, i) => {
      const s = String(h ?? '').trim();
      if (/^\d{1,2}\/\d{1,2}$/.test(s)) dateCols.push({ colIndex: i, mmdd: s });
    });
    return dateCols;
  }

  function readRows(file) {
    return new Promise((resolve, reject) => {
      if (!window.XLSX) { reject(new Error('SheetJS 尚未載入，請稍候再試。')); return; }
      const reader = new FileReader();
      reader.onload = e => {
        try {
          // ⚠️ 2026-07-16 踩雷修正：原本用 readAsBinaryString + {type:'binary'}，
          // 這個組合會讓瀏覽器把檔案位元組跑過一次字串解碼，中文姓名／法號在
          // 某些情況下會被「雙重 UTF-8 編碼」壞掉存進資料庫（2026-07-02 匯入
          // 的 147 筆姓名／法號因此變亂碼，事後才發現，見
          // db/fix_學員姓名法號雙重編碼亂碼_20260716.sql 的修復紀錄）。
          // 改用 readAsArrayBuffer + {type:'array'}：直接讀原始位元組，不經過
          // 任何字串解碼，SheetJS 官方文件也建議用這個組合讀檔，才不會有編碼風險。
          const wb    = XLSX.read(e.target.result, { type: 'array' });
          const sheet = wb.Sheets[wb.SheetNames[0]];
          resolve(XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' }));
        } catch (err) { reject(new Error(`解析失敗：${err.message}`)); }
      };
      reader.onerror = () => reject(new Error('檔案讀取失敗'));
      reader.readAsArrayBuffer(file);
    });
  }

  const F = (colMap, field, row) =>
    colMap[field] !== undefined ? String(row[colMap[field]] ?? '').trim() : '';

  /** 組別加性別：男1組／女1組。已經是這個格式（以「組」結尾）就不重複加；沒有性別資料則保留原始值 */
  function combineGroupId(gender, rawGroupId) {
    const g = (rawGroupId || '').trim();
    if (!g) return '';
    if (/組$/.test(g)) return g;
    if (gender === '男' || gender === '女') return `${gender}${g}組`;
    return g;
  }

  /** 解讀「執事／職司」欄：回傳 { base: '班長'|'學長'|null, rollcall: boolean }
   *  - 一格可以寫兩個執事，中間用「/」「、」「,」或空白分隔都可以（例如「學長/點名」），
   *    程式用「文字包含」判斷，不依賴分隔符號。
   *  - 班長與學長只能擇一（同時出現以班長為準）；「點名」是另外兼任，可以疊加。 */
  function parseRoleText(text) {
    const t = String(text || '');
    return {
      // 2026-12-22：新舊寫法都認（例如精舍設定成「總學員長」「學員長」時，填這兩個詞或原本的班長／學長都可以）
      base: window.RoleLabels ? window.RoleLabels.toCode(t)
                              : (t.includes('班長') ? '班長' : (t.includes('學長') ? '學長' : null)),
      rollcall: t.includes('點名'),
    };
  }

  function buildParsed(rows, header, dateColsRaw, year) {
    const { colMap, dataStartIdx } = header;
    // 跨年處理：日期欄依表頭由左到右排列，月份比前一欄小（例如 12/30 之後接 01/06）
    // 代表已經跨到隔年，年份自動 +1。使用者填的年份＝第一堂所在的年份。
    let curYear = year, prevMonth = 0;
    const dateCols = dateColsRaw.map(({ colIndex, mmdd }) => {
      const [mNum] = mmdd.split('/').map(Number);
      if (prevMonth && mNum < prevMonth) curYear += 1;
      prevMonth = mNum;
      const [mm, dd] = mmdd.split('/').map(n => String(n).padStart(2, '0'));
      return { colIndex, dateStr: `${curYear}-${mm}-${dd}` };
    });

    const dataRows = rows.slice(dataStartIdx);
    const members = [];
    for (const row of dataRows) {
      const name = F(colMap, 'name', row);
      if (name.includes('範例')) continue;
      const memberId = F(colMap, 'member_id', row);
      if (!memberId && !name) continue;

      const marks = {};
      for (const { colIndex, dateStr } of dateCols) {
        marks[dateStr] = String(row[colIndex] ?? '').trim();
      }

      members.push({
        member_id:   memberId,
        name,
        dharma_name: F(colMap, 'dharma_name', row),
        gender:      F(colMap, 'gender', row),
        group_id:    F(colMap, 'group_id', row),
        group_num:   F(colMap, 'group_num', row),
        role:        F(colMap, 'role', row),
        marks,
      });
    }

    // 'F' = 停課／颱風假專用代碼（全班同一天都寫 F）：這天不算「已上課」，不建任何出缺勤紀錄，
    // 避免被誤判成整班缺席、產生一堆假的補課義務。跟真正無法辨識的代碼分開判斷。
    const heldDates = dateCols
      .filter(({ dateStr }) => members.some(m => m.marks[dateStr] !== '' && m.marks[dateStr] !== 'F'))
      .map(({ dateStr }) => dateStr)
      .sort();

    const allDates = dateCols.map(({ dateStr }) => dateStr).sort();

    const cancelledDates = dateCols
      .filter(({ dateStr }) => members.some(m => m.marks[dateStr] === 'F'))
      .map(({ dateStr }) => dateStr)
      .sort();

    return {
      members,
      heldDates,
      allDates,
      cancelledDates,
      attendCount: members.length * heldDates.length,
      hasDateCols: dateCols.length > 0,
    };
  }

  // ── 面板主體 ──────────────────────────────────────────────────────────────

  async function loadImportPanel(sb, container) {
    container.innerHTML = '<p class="buke-empty">載入中…</p>';
    try {
      const classes  = await fetchClasses(sb);
      const eligible = classes.filter(c => c.status !== '已結業').sort(compareClassSchedule);
      renderShell(sb, container, eligible, classes);
    } catch (e) {
      container.innerHTML = `<div class="buke-msg err">❌ ${e.message}</div>`;
    }
  }

  function renderShell(sb, container, classes, allClasses) {
    const classOpts = classes
      .map(c => `<option value="${c.id}">${c.class_name}（${c.status}）</option>`)
      .join('');
    const thisYear = new Date().getFullYear();

    container.innerHTML = `
      <div style="font-size:14px;color:var(--muted);margin-bottom:16px;line-height:1.7">
        <div><b>上傳官方 Excel（.xlsx）。系統會自動判斷您上傳的是哪一種：</b></div>
        <ul style="margin:4px 0 4px 20px;padding:0">
          <li><b>只有名冊（沒有日期欄）</b>：只會新增或更新學員的姓名、性別、組別等基本資料，不會動到任何出缺勤。想修正組別、補人進名單，請用這種。</li>
          <li><b>含出缺勤的上課紀錄（有日期欄）</b>：除了學員資料，還會用 Excel 裡的出缺勤，覆蓋這個班已有的紀錄；空白的格子會被當成缺課。請小心使用。</li>
        </ul>
        <div>若表內有「執事」或「職司」欄，會一併寫入角色指派：欄內填「班長」「學長」「點名」。<b>一個人有兩個執事，中間用「/」或「、」分隔</b>，例如「學長/點名」。班長與學長只能擇一（同時寫以班長為準）；名單裡有填執事的人，原本的學長／班長身分會被這次的內容取代。</div>
        <div><b>重新匯入同一個班前，請先把已經休學的學員從 Excel 刪掉</b>：沒有出現在檔案裡的人不會被更動（也不會被刪除），休學的學員才不會被改回在學。</div>
      </div>

      <!-- Step 1: 選班別 -->
      <div class="buke-card" style="margin-bottom:14px">
        <div style="font-weight:500;margin-bottom:10px">① 選目標班別</div>
        <select id="imp-class" class="buke-select" style="min-width:200px;font-size:15px">
          <option value="">— 選班別 —</option>${classOpts}
        </select>
      </div>

      <!-- Step 2: 學期年份（僅有日期欄時使用） -->
      <div class="buke-card" style="margin-bottom:14px">
        <div style="font-weight:500;margin-bottom:10px">② 學期年份（官方表頭只有 月/日，若檔案含出缺勤日期欄，請填「第一堂」所在的西元年；學期跨年時，1 月之後的日期會自動算成隔年；純名冊檔案可略過）</div>
        <input id="imp-year" type="number" value="${thisYear}" min="2000" max="2099"
               style="width:100px;font-size:15px;padding:6px 10px;border:1px solid var(--line);border-radius:var(--r-sm)">
      </div>

      <!-- Step 3: 上傳檔案 -->
      <div class="buke-card" style="margin-bottom:14px" id="imp-upload-card">
        <div style="font-weight:500;margin-bottom:10px">③ 上傳 .xlsx</div>
        <div id="imp-dropzone"
             style="border:2px dashed var(--line);border-radius:var(--r-md);padding:28px;
                    text-align:center;color:var(--muted);font-size:15px;cursor:pointer;
                    transition:border-color .15s">
          拖曳 .xlsx 到這裡，或點擊選檔
          <input type="file" id="imp-file" accept=".xlsx,.xls" style="display:none">
        </div>
        <div id="imp-parse-msg" style="font-size:14px;margin-top:8px"></div>
      </div>

      <!-- Step 4: 預覽 -->
      <div id="imp-preview" style="display:none;margin-bottom:14px"></div>

      <!-- Step 5: 匯入結果 -->
      <div id="imp-result" style="margin-bottom:14px"></div>`;

    const dropzone  = container.querySelector('#imp-dropzone');
    const fileInput = container.querySelector('#imp-file');
    dropzone.addEventListener('click', () => fileInput.click());
    dropzone.addEventListener('dragover', e => { e.preventDefault(); dropzone.style.borderColor = 'var(--header)'; });
    dropzone.addEventListener('dragleave', () => { dropzone.style.borderColor = ''; });
    dropzone.addEventListener('drop', e => {
      e.preventDefault(); dropzone.style.borderColor = '';
      const f = e.dataTransfer.files[0];
      if (f) handleFile(sb, container, f, allClasses);
    });
    fileInput.addEventListener('change', e => {
      if (e.target.files[0]) handleFile(sb, container, e.target.files[0], allClasses);
    });
  }

  async function handleFile(sb, container, file, classes) {
    const msgEl  = container.querySelector('#imp-parse-msg');
    const prevEl = container.querySelector('#imp-preview');
    container.querySelector('#imp-result').innerHTML = '';
    prevEl.style.display = 'none';
    msgEl.innerHTML = '解析中…';
    msgEl.style.color = 'var(--muted)';

    if (!file.name.match(/\.xlsx?$/i)) {
      msgEl.innerHTML = '<span style="color:var(--danger-tx)">❌ 僅支援 .xlsx 格式</span>'; return;
    }

    try {
      const rows = await readRows(file);
      if (!rows.length) throw new Error('工作表無資料');

      const header = detectHeader(rows);
      if (!header) throw new Error('無法辨識欄位表頭，請確認檔案格式');

      const dateColsRaw = detectDateCols(rows[header.headerRowIdx]);

      let year = null;
      if (dateColsRaw.length) {
        year = parseInt(container.querySelector('#imp-year').value, 10);
        if (!year || year < 2000 || year > 2099) {
          msgEl.innerHTML = '<span style="color:var(--danger-tx)">❌ 偵測到日期欄，請先填入有效的學期年份（2000–2099）</span>';
          return;
        }
      }

      const parsed = buildParsed(rows, header, dateColsRaw, year);
      if (!parsed.members.length) {
        msgEl.innerHTML = '<span style="color:var(--danger-tx)">❌ 解析不到有效學員列（需有學員編號與姓名）</span>'; return;
      }
      const futureNote = parsed.hasDateCols
        ? `另有 ${parsed.allDates.length - parsed.heldDates.length - parsed.cancelledDates.length} 堂未來堂次${parsed.cancelledDates.length ? `、${parsed.cancelledDates.length} 天停課／颱風假` : ''}`
        : '';
      msgEl.innerHTML = parsed.hasDateCols
        ? `<span style="color:var(--ok-tx)">✅ 解析到 ${parsed.members.length} 位學員、${parsed.heldDates.length} 個已上課次（${futureNote}）</span>`
        : `<span style="color:var(--ok-tx)">✅ 解析到 ${parsed.members.length} 筆學員</span>`;
      renderPreview(sb, container, parsed, classes, file.name);
    } catch (e) {
      msgEl.innerHTML = `<span style="color:var(--danger-tx)">❌ ${e.message}</span>`;
    }
  }

  /** 依 classes 陣列找目標班別物件並組出顯示用文字，如：二夜中級班（夜班・星期三） */
  function formatTargetClassInfo(targetClass) {
    if (!targetClass) return '';
    const dn = targetClass.day_night === '夜' ? '夜班' : '日班';
    return `${targetClass.class_name}（${dn}・星期${targetClass.day_of_week}）`;
  }

  /** 步驟 3：學員編號跨班重疊偵測——查這批學員編號是否已存在於其他 class_ref，依班別分組計數 */
  async function checkMemberOverlap(sb, members, classRef, classes) {
    const ids = members.map(m => m.member_id).filter(Boolean);
    if (!ids.length) return [];
    const { data, error } = await sb
      .from('members')
      .select('member_id, class_ref')
      .neq('class_ref', classRef)
      .in('member_id', ids);
    if (error || !data || !data.length) return [];

    const classById = Object.fromEntries(classes.map(c => [c.id, c]));
    // 已封存（狀態＝已結業）的班別不列入比對：升班（例如初級升中級）是正常情況，
    // 不該每次都被「編號已存在於舊班」的警示打擾；只比對進行中／準備中的班別。
    const countByRef = {};
    for (const row of data) {
      if (classById[row.class_ref]?.status === '已結業') continue;
      countByRef[row.class_ref] = (countByRef[row.class_ref] || 0) + 1;
    }
    return Object.entries(countByRef).map(([ref, count]) => ({
      className: classById[ref]?.class_name || `未知班別（id=${ref}）`,
      count,
    }));
  }

  /** 步驟 4：檔名跟目標班別兜不起來偵測（回傳警示文字陣列，可能同時有多筆）
   *  比對順序：① 完整班名 ② 星期＋日夜關鍵字（例如「三夜」，涵蓋上課紀錄檔名慣例
   *  「星期＋日夜」但沒有寫完整班名的情況，2026-08-05 因應普高事件新增）
   *  ③ 純日/夜字樣（備援，只有目標班還沒填「星期」欄位時才用這條） */
  function dowKeyword(c) {
    return (c && c.day_of_week && c.day_night) ? `${c.day_of_week}${c.day_night}` : null;
  }

  function checkFileNameMismatch(fileName, targetClass, classes) {
    const warnings = [];
    if (!fileName || !targetClass) return warnings;

    // ① 完整班名比對
    const otherNameMatch = classes.find(c =>
      c.id !== targetClass.id && c.class_name && fileName.includes(c.class_name));
    const targetNameInFile = fileName.includes(targetClass.class_name);

    if (otherNameMatch && !targetNameInFile) {
      warnings.push(
        `⚠️ 上傳的檔案名稱「${fileName}」看起來對應到「${otherNameMatch.class_name}」，` +
        `但目前選的目標班別是「${targetClass.class_name}」，請確認有沒有選錯。`
      );
      return warnings;
    }

    // ② 星期＋日夜關鍵字比對（例如檔名含「三夜」，但目標班是「二夜」）
    const targetKw = dowKeyword(targetClass);
    const otherDowMatch = classes.find(c => {
      if (c.id === targetClass.id) return false;
      const kw = dowKeyword(c);
      return kw && fileName.includes(kw);
    });
    if (otherDowMatch && !(targetKw && fileName.includes(targetKw))) {
      const otherKw = dowKeyword(otherDowMatch);
      warnings.push(
        `⚠️ 檔案名稱裡含有「${otherKw}」，看起來對應到「${otherDowMatch.class_name}」` +
        `（星期${otherDowMatch.day_of_week}・${otherDowMatch.day_night}班），但目前選的目標班別是` +
        `「${targetClass.class_name}」，請確認有沒有選錯。`
      );
      return warnings;
    }

    // ③ 純日/夜字樣比對（備援：目標班還沒補「星期」欄位時才用這條）
    if (!targetClass.day_of_week) {
      const hasDay   = fileName.includes('日');
      const hasNight = fileName.includes('夜');
      if (targetClass.day_night === '夜' && hasDay && !hasNight) {
        warnings.push('⚠️ 檔案名稱裡有「日」字樣，但目前選的目標班別是夜班，請確認有沒有選錯班別或傳錯檔案。');
      } else if (targetClass.day_night !== '夜' && hasNight && !hasDay) {
        warnings.push('⚠️ 檔案名稱裡有「夜」字樣，但目前選的目標班別是日班，請確認有沒有選錯班別或傳錯檔案。');
      }
    }
    return warnings;
  }

  async function renderPreview(sb, container, parsed, classes, fileName) {
    const { members, heldDates, allDates, cancelledDates, attendCount, hasDateCols } = parsed;
    const prevEl  = container.querySelector('#imp-preview');
    const sample  = members.slice(0, 5);
    const hasRole = members.some(m => m.role);
    const futureCount = allDates.length - heldDates.length - cancelledDates.length;

    const classRef    = Number(container.querySelector('#imp-class').value);
    const targetClass = classes.find(c => c.id === classRef);
    const targetInfo  = formatTargetClassInfo(targetClass);

    prevEl.innerHTML = `
      <div class="buke-card">
        <div style="font-weight:500;margin-bottom:10px">④ 預覽（前 ${sample.length} 筆，共 ${members.length} 筆）</div>

        ${targetClass ? `
        <div style="background:var(--warn-bg);color:var(--warn-tx);border:1px solid var(--warn-line);
                    border-radius:var(--r-sm);padding:10px 14px;margin-bottom:12px;font-weight:500">
          即將匯入到：${targetInfo}
        </div>` : ''}

        <div id="imp-overlap-warning"></div>
        <div id="imp-warning-gate"></div>

        ${hasDateCols ? `
        <div style="margin-bottom:12px;font-size:14px">
          <span style="margin-right:18px">👤 ${members.length} 位學員</span>
          <span style="margin-right:18px">📅 ${heldDates.length} 個已上課次</span>
          <span style="margin-right:18px">🗓️ ${futureCount} 堂未來堂次</span>
          ${cancelledDates.length ? `<span style="margin-right:18px">🌀 ${cancelledDates.length} 天停課／颱風假／放香（不計入堂次）</span>` : ''}
          <span>📝 ${attendCount} 筆出缺勤</span>
        </div>
        <div style="margin-bottom:12px;font-size:13px;color:var(--muted)">
          ${(() => { const real = allDates.filter(d => !cancelledDates.includes(d) || heldDates.includes(d));
              return real.length ? `學期日期：${real[0]} ～ ${real[real.length - 1]}（共 ${real.length} 堂，請確認年份正確）<br>` : ''; })()}
          已上課次：${heldDates.join('、') || '（無）'}
          ${cancelledDates.length ? `<br>停課／颱風假／放香（F，不建堂次、不建出缺勤）：${cancelledDates.join('、')}` : ''}
        </div>` : ''}

        <div style="overflow-x:auto">
          <table style="width:100%;border-collapse:collapse;font-size:13px">
            <thead>
              <tr style="background:var(--bg);color:var(--muted)">
                <th style="padding:6px 10px;text-align:left">學員編號</th>
                <th style="padding:6px 10px;text-align:left">姓名</th>
                <th style="padding:6px 10px;text-align:left">法名</th>
                <th style="padding:6px 10px;text-align:left">性別</th>
                <th style="padding:6px 10px;text-align:left">組別</th>
                <th style="padding:6px 10px;text-align:left">組號</th>
                ${hasRole ? '<th style="padding:6px 10px;text-align:left">執事</th>' : ''}
              </tr>
            </thead>
            <tbody>
              ${sample.map(m => `<tr style="border-bottom:1px solid var(--line)">
                <td style="padding:6px 10px;color:var(--muted)">${m.member_id}</td>
                <td style="padding:6px 10px;font-weight:500">${m.name}</td>
                <td style="padding:6px 10px">${m.dharma_name || ''}</td>
                <td style="padding:6px 10px">${m.gender || ''}</td>
                <td style="padding:6px 10px">${m.group_id || ''}</td>
                <td style="padding:6px 10px">${m.group_num || ''}</td>
                ${hasRole ? `<td style="padding:6px 10px">${m.role || ''}</td>` : ''}
              </tr>`).join('')}
            </tbody>
          </table>
        </div>
        ${members.length > 5 ? `<p style="font-size:13px;color:var(--muted);margin:8px 0 0">…以及另外 ${members.length - 5} 筆</p>` : ''}
        ${hasRole ? (() => {
          const rs = members.map(m => parseRoleText(m.role));
          return `<p style="font-size:13px;color:var(--ok-tx);margin:8px 0 0">✅ 偵測到執事／職司欄，將寫入角色指派：班長 ${rs.filter(r => r.base === '班長').length} 位、學長 ${rs.filter(r => r.base === '學長').length} 位、兼點名 ${rs.filter(r => r.rollcall).length} 位（其他文字略過）</p>`;
        })() : ''}

        ${hasDateCols ? `
        <label style="display:flex;align-items:center;gap:8px;font-size:14px;margin:14px 0;cursor:pointer">
          <input type="checkbox" id="imp-as-manual" checked>
          這批資料視為已確認結果（勾選後之後刷卡自動同步不會覆蓋這些紀錄）
        </label>` : ''}

        <div style="margin-top:14px;display:flex;align-items:center;gap:12px">
          <button id="imp-confirm" class="buke-btn" style="font-size:15px;padding:8px 24px">確認匯入</button>
          <button id="imp-cancel" class="buke-btn buke-btn-ghost" style="font-size:15px;padding:8px 16px">重選檔案</button>
          <span id="imp-progress" style="font-size:14px;color:var(--muted)"></span>
        </div>
      </div>`;
    prevEl.style.display = '';

    const confirmBtn = prevEl.querySelector('#imp-confirm');
    const warnEl      = prevEl.querySelector('#imp-overlap-warning');
    const gateEl      = prevEl.querySelector('#imp-warning-gate');
    const progEl      = prevEl.querySelector('#imp-progress');

    const fileNameWarnings = targetClass ? checkFileNameMismatch(fileName, targetClass, classes) : [];

    function applyWarnings(extraWarnings) {
      const allWarnings = [...fileNameWarnings, ...extraWarnings];
      warnEl.innerHTML = allWarnings
        .map(w => `<div class="buke-msg err" style="margin-bottom:8px">${w}</div>`)
        .join('');

      // 檔名跟目標班兜不起來：直接擋掉，不給勾選繞過（2026-08-05 決定，起因普高把
      // 兩班的上課紀錄合併匯進同一班；跟「跨班重疊」那種警示不同，這種不留手動確認的後路）
      if (fileNameWarnings.length) {
        gateEl.innerHTML = `
          <div class="buke-msg err" style="margin:10px 0">
            ❌ 檔案名稱跟選擇的目標班別對不起來，為避免匯錯班，無法匯入。
            請確認檔案內容，或重新選擇正確的目標班別後再上傳。
          </div>`;
        confirmBtn.disabled = true;
        return;
      }

      if (allWarnings.length) {
        gateEl.innerHTML = `
          <label style="display:flex;align-items:center;gap:8px;font-size:14px;margin:10px 0;cursor:pointer">
            <input type="checkbox" id="imp-warning-ack">
            我已確認班別沒有選錯，仍要匯入
          </label>`;
        confirmBtn.disabled = true;
        gateEl.querySelector('#imp-warning-ack').addEventListener('change', e => {
          confirmBtn.disabled = !e.target.checked;
        });
      } else {
        gateEl.innerHTML = '';
        confirmBtn.disabled = false;
      }
    }

    applyWarnings([]);

    if (targetClass && members.length) {
      confirmBtn.disabled = true;
      progEl.textContent  = '檢查班別是否選錯中…';
      checkMemberOverlap(sb, members, classRef, classes)
        .then(overlapGroups => {
          const overlapWarnings = overlapGroups.map(g =>
            `⚠️ 偵測到 ${g.count} 位學員的編號已經存在於「${g.className}」，如果您要匯入的對象不是這些人，代表班別可能選錯了，請先確認再匯入。`);
          applyWarnings(overlapWarnings);
        })
        .finally(() => { progEl.textContent = ''; });
    }

    prevEl.querySelector('#imp-cancel').addEventListener('click', () => {
      prevEl.style.display = 'none';
      container.querySelector('#imp-parse-msg').innerHTML = '';
      container.querySelector('#imp-file').value = '';
      container.querySelector('#imp-result').innerHTML = '';
    });
    confirmBtn.addEventListener('click', () =>
      doImport(sb, container, prevEl, parsed));
  }

  // ── 執行匯入 ─────────────────────────────────────────────────────────────

  async function doImport(sb, container, prevEl, parsed) {
    const classRef = Number(container.querySelector('#imp-class').value);
    if (!classRef) {
      container.querySelector('#imp-result').innerHTML =
        '<div class="buke-msg err">❌ 請先選目標班別</div>'; return;
    }

    const { members, heldDates, allDates, cancelledDates, hasDateCols } = parsed;
    const source     = hasDateCols && prevEl.querySelector('#imp-as-manual')?.checked ? 'manual' : 'api';
    const confirmBtn = prevEl.querySelector('#imp-confirm');
    const progEl     = prevEl.querySelector('#imp-progress');
    const resultEl   = container.querySelector('#imp-result');
    confirmBtn.disabled = true;
    progEl.textContent  = '匯入中…';
    resultEl.innerHTML  = '';

    try {
      // 1. upsert members（固定執行）
      const memberRows = members.map(m => ({
        class_ref:   classRef,
        member_id:   m.member_id,
        name:        m.name,
        dharma_name: m.dharma_name || null,
        gender:      ['男','女'].includes(m.gender) ? m.gender : null,
        group_id:    combineGroupId(m.gender, m.group_id) || null,
        group_num:   m.group_num   || null,
        status:      '在學',
      }));
      for (let i = 0; i < memberRows.length; i += BATCH) {
        progEl.textContent = `匯入學員… ${Math.min(i + BATCH, memberRows.length)} / ${memberRows.length}`;
        const { error } = await sb
          .from('members')
          .upsert(memberRows.slice(i, i + BATCH), { onConflict: 'class_ref,member_id' });
        if (error) throw new Error(`members upsert 失敗：${error.message}`);
      }

      // 2. 寫入角色指派（執事／職司欄有值才處理）
      //    資料庫自 重構45 起允許「學長＋兼點名」並存（唯一鍵是 member_id＋class_ref＋role），
      //    所以這裡比照後台「角色指派」頁的做法：先清掉這些人原有的基本身分（學員／學長／班長）
      //    與點名，再寫入這次名單的內容，不使用 upsert，避免唯一鍵不符。
      const withRole = members
        .map(m => ({ ...m, _r: parseRoleText(m.role) }))
        .filter(m => m._r.base || m._r.rollcall);

      if (withRole.length) {
        const ids = withRole.map(m => m.member_id);
        const { data: dbMembers, error: qErr } = await sb
          .from('members')
          .select('id,member_id,group_id')
          .eq('class_ref', classRef)
          .in('member_id', ids);
        if (qErr) throw new Error(`查學員 id 失敗：${qErr.message}`);

        const idMap = Object.fromEntries((dbMembers || []).map(r => [r.member_id, r]));
        const baseIds = [...new Set(withRole.filter(m => m._r.base && idMap[m.member_id]).map(m => m.member_id))];
        const rollIds = [...new Set(withRole.filter(m => m._r.rollcall && idMap[m.member_id]).map(m => m.member_id))];

        for (let i = 0; i < baseIds.length; i += BATCH) {
          const { error } = await sb.from('assignments').delete()
            .eq('class_ref', classRef).in('member_id', baseIds.slice(i, i + BATCH))
            .in('role', ['學員', '學長', '班長']);
          if (error) throw new Error(`清除舊身分失敗：${error.message}`);
        }
        for (let i = 0; i < rollIds.length; i += BATCH) {
          const { error } = await sb.from('assignments').delete()
            .eq('class_ref', classRef).in('member_id', rollIds.slice(i, i + BATCH))
            .eq('role', '點名');
          if (error) throw new Error(`清除舊點名身分失敗：${error.message}`);
        }

        const seen = new Set();
        const assignRows = [];
        for (const m of withRole) {
          const dbMem = idMap[m.member_id];
          if (!dbMem) continue;
          if (m._r.base && !seen.has(m.member_id + '|base')) {
            seen.add(m.member_id + '|base');
            assignRows.push({
              member_id:   m.member_id,
              class_ref:   classRef,
              role:        m._r.base,
              scope_group: m._r.base === '學長'
                ? (dbMem.group_id || combineGroupId(m.gender, m.group_id) || null)
                : null,
            });
          }
          if (m._r.rollcall && !seen.has(m.member_id + '|roll')) {
            seen.add(m.member_id + '|roll');
            assignRows.push({ member_id: m.member_id, class_ref: classRef, role: '點名', scope_group: null });
          }
        }

        for (let i = 0; i < assignRows.length; i += BATCH) {
          const { error } = await sb.from('assignments').insert(assignRows.slice(i, i + BATCH));
          if (error) throw new Error(`寫入角色指派失敗：${error.message}`);
        }
      }

      let attendRowsLen = 0;
      let staleMsg = '';
      let preservedMsg = '';
      if (hasDateCols) {
        const heldSet = new Set(heldDates);
        // 3. upsert sessions（依「本期全部日期欄」建立，含尚未發生、還沒有出缺勤資料的未來堂次；
        //    week_num 依全部日期欄順序編號，不是只算有資料的，避免之後補資料進來時 week_num 跳號）
        //    停課／颱風假／放香（整天全班寫 F、且沒有任何人實際出席）不建堂次，也不占「第幾堂」的號碼。
        const sessionDates = allDates.filter(d => !cancelledDates.includes(d) || heldSet.has(d));
        const sessionRows = sessionDates.map((date, idx) => ({
          class_ref: classRef,
          date,
          is_held:   heldSet.has(date),
          week_num:  idx + 1,
        }));
        for (let i = 0; i < sessionRows.length; i += BATCH) {
          progEl.textContent = `匯入堂次… ${Math.min(i + BATCH, sessionRows.length)} / ${sessionRows.length}`;
          const { error } = await sb
            .from('sessions')
            .upsert(sessionRows.slice(i, i + BATCH), { onConflict: 'class_ref,date' });
          if (error) throw new Error(`sessions upsert 失敗：${error.message}`);
        }

        // 3b. 清掉「資料庫有、這份 Excel 沒有」且完全沒有資料的舊堂次，並依日期重新編號第幾堂
        progEl.textContent = '整理舊堂次…';
        staleMsg = staleResultHtml(await cleanupStaleSessions(sb, classRef, sessionDates));

        // 4. 查回 members id 與 sessions id
        progEl.textContent = '查回索引…';
        const { data: dbMembers, error: mQErr } = await sb
          .from('members')
          .select('id,member_id')
          .eq('class_ref', classRef)
          .in('member_id', members.map(m => m.member_id));
        if (mQErr) throw new Error(`查學員 id 失敗：${mQErr.message}`);

        const { data: dbSessions, error: sQErr } = await sb
          .from('sessions')
          .select('id,date')
          .eq('class_ref', classRef)
          .in('date', heldDates);
        if (sQErr) throw new Error(`查堂次 id 失敗：${sQErr.message}`);

        const memberIdMap  = Object.fromEntries((dbMembers  || []).map(r => [r.member_id, r.id]));
        const sessionIdMap = Object.fromEntries((dbSessions || []).map(r => [r.date, r.id]));

        // 5. upsert attendance（每位學員 × 每個已上課次）
        // 出缺勤代碼只認 16 種官方標記，其餘一律視為無法辨識，匯入前先擋下並明確列出
        // 「哪位學員、哪一天、寫了什麼」，不要讓資料庫的 CHECK 限制擋下整批卻看不出是哪一筆。
        const VALID_MARKS = new Set(['V', 'L', 'ML', 'M', 'A', 'O', 'LL', 'E', 'D', 'N', 'W', 'X', 'F', 'S1', 'S2', 'S3']);
        const attendRows = [];
        const badMarks = [];
        for (const m of members) {
          const membRef = memberIdMap[m.member_id];
          if (!membRef) continue;
          for (const date of heldDates) {
            const sessRef = sessionIdMap[date];
            if (!sessRef) continue;
            const rawMark = m.marks[date] ?? '';
            if (rawMark && !VALID_MARKS.has(rawMark)) {
              badMarks.push(`${m.name}（${date}）寫了「${rawMark}」`);
              continue;
            }
            attendRows.push({
              member_ref:  membRef,
              session_ref: sessRef,
              mark:        rawMark || 'O',
              source,
            });
          }
        }
        if (badMarks.length) {
          throw new Error(
            `偵測到 ${badMarks.length} 筆無法辨識的出缺勤代碼（只認 V/L/ML/M/A/O/LL），已中止匯入，` +
            `請到 Excel 修正下列儲存格後重新匯入：${badMarks.slice(0, 15).join('；')}` +
            `${badMarks.length > 15 ? `…（還有 ${badMarks.length - 15} 筆）` : ''}`
          );
        }
        // 5b. 保護系統裡人工確認的出席類標記：Excel 上是缺課、但系統裡已是人工登打的 V/L/ML/M，不蓋掉
        progEl.textContent = '檢查人工確認的出缺勤…';
        const { rows: writeRows, preserved } = await filterProtectedAttendance(sb, attendRows, Object.values(sessionIdMap));
        if (preserved.length) {
          const nameByRef = {};
          members.forEach(m => { if (memberIdMap[m.member_id]) nameByRef[memberIdMap[m.member_id]] = m.name; });
          const dateById = Object.fromEntries(Object.entries(sessionIdMap).map(([d, id]) => [id, d]));
          const items = preserved.slice(0, 15).map(r => `${nameByRef[r.member_ref] || '—'}（${(dateById[r.session_ref] || '').slice(5)}）`);
          preservedMsg = `<br>🛡 有 ${preserved.length} 筆系統裡已人工確認為出席／補課的紀錄，因為 Excel 上是缺課，沒有被覆蓋：${items.join('、')}${preserved.length > 15 ? `…（還有 ${preserved.length - 15} 筆）` : ''}。這些多半是還沒更新到山上 CTIS，請確認。`;
        }
        attendRowsLen = writeRows.length;

        for (let i = 0; i < writeRows.length; i += BATCH) {
          progEl.textContent = `匯入出缺勤… ${Math.min(i + BATCH, writeRows.length)} / ${writeRows.length}`;
          const { error } = await sb
            .from('attendance')
            .upsert(writeRows.slice(i, i + BATCH), { onConflict: 'member_ref,session_ref' });
          if (error) throw new Error(`attendance upsert 失敗：${error.message}`);
        }
      }

      // 完成
      const roleMsg = withRole.length ? `（含 ${withRole.length} 筆角色指派）` : '';
      const futureCount = allDates.length - heldDates.length - cancelledDates.length;
      const cancelledMsg = cancelledDates.length ? `、${cancelledDates.length} 天停課／颱風假（未建出缺勤）` : '';
      resultEl.innerHTML = hasDateCols
        ? `<div class="buke-msg" style="background:var(--ok-bg);color:var(--ok-tx)">
             ✅ 已匯入 ${members.length} 位學員、${heldDates.length} 堂已上課次（另建 ${futureCount} 堂未來堂次）、${attendRowsLen} 筆出缺勤${cancelledMsg}${roleMsg}。${staleMsg}${preservedMsg}
           </div>`
        : `<div class="buke-msg" style="background:var(--ok-bg);color:var(--ok-tx)">
             ✅ 已匯入 ${members.length} 位學員${roleMsg}。
           </div>`;
      prevEl.style.display = 'none';
      progEl.textContent   = '';

    } catch (e) {
      resultEl.innerHTML  = `<div class="buke-msg err">❌ ${e.message}</div>`;
      confirmBtn.disabled = false;
      progEl.textContent  = '';
    }
  }

  // ── 匯入後整理堂次：刪除多餘的舊堂次＋依日期重新編號 ───────────────────────────
  // 匯入用 (class_ref,date) upsert，只會新增/更新 Excel 裡有的日期，不會動「資料庫有、Excel 沒有」的舊堂次，
  // 新舊並存會讓「第幾堂」重複。這裡把那些舊堂次清掉，但只刪「完全沒有任何資料」的：
  //   - 已標為「已上課」(is_held) 的不刪
  //   - 有出缺勤、補課登記、日夜補（調課）登記的不刪（這三張表對堂次都是 ON DELETE CASCADE，
  //     直接刪堂次會連資料一起消失，所以刪之前逐堂逐表先確認沒有資料）
  // 安全保護：多餘堂次超過 MAX_STALE 堂、或超過班上現有堂次一半時一律不自動刪（可能是這份 Excel 只含部分日期），改為提示手動確認；
  // 檢查或刪除過程出錯也不刪、不中斷匯入，只回報警示。
  const MAX_STALE = 5;
  const _cmpDate = (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0);

  async function cleanupStaleSessions(sb, classRef, keepDates) {
    const result = { deleted: [], kept: [], skipped: 0, warn: '', renumbered: 0 };
    const keepSet = new Set(keepDates);
    try {
      const { data: exist, error: eErr } = await sb.from('sessions')
        .select('id,date,is_held').eq('class_ref', classRef);
      if (eErr) throw new Error(`查堂次失敗：${eErr.message}`);
      const stale = (exist || []).filter(x => !keepSet.has(x.date)).sort(_cmpDate);

      // 多餘的超過 MAX_STALE 堂、或超過這個班現有堂次的一半，都視為異常（例如這份 Excel 只含部分日期），不自動刪
      if (stale.length > MAX_STALE || stale.length * 2 > (exist || []).length) {
        result.skipped = stale.length;
      } else if (stale.length) {
        const deletable = [];
        for (const st of stale) {
          if (st.is_held) { result.kept.push(st.date); continue; }
          let used = false;
          for (const [table, col] of [['attendance', 'session_ref'], ['makeups', 'session_ref'], ['transfers', 'from_session_ref']]) {
            const { data, error } = await sb.from(table).select(col).eq(col, st.id).limit(1);
            if (error) throw new Error(`檢查${table}失敗：${error.message}`);
            if (data && data.length) { used = true; break; }
          }
          if (used) result.kept.push(st.date); else deletable.push(st);
        }
        if (deletable.length) {
          const { error: dErr } = await sb.from('sessions').delete().in('id', deletable.map(x => x.id));
          if (dErr) throw new Error(`刪除多餘堂次失敗：${dErr.message}`);
          result.deleted = deletable.map(x => x.date);
        }
      }
    } catch (e) {
      result.warn = e.message;
      return result;   // 出錯就不繼續（也不重編），保持現狀
    }

    // 依日期先後重新編號「第幾堂」，跟後台「堂次管理」的做法一致
    try {
      const { data: all, error: aErr } = await sb.from('sessions')
        .select('id,date,week_num').eq('class_ref', classRef);
      if (aErr) throw new Error(`查堂次失敗：${aErr.message}`);
      const sorted = (all || []).slice().sort(_cmpDate);
      for (let i = 0; i < sorted.length; i++) {
        if (sorted[i].week_num !== i + 1) {
          const { error: uErr } = await sb.from('sessions').update({ week_num: i + 1 }).eq('id', sorted[i].id);
          if (uErr) throw new Error(`重新編號失敗：${uErr.message}`);
          result.renumbered++;
        }
      }
    } catch (e) {
      result.warn = e.message;
    }
    return result;
  }

  // ── 匯入出缺勤時，保護系統裡「人工確認的出席類標記」不被 Excel 的缺課蓋掉 ─────────
  // 情境：日夜補、補課在系統裡已完成（出缺勤被寫成 V/L/ML/M、來源「人工登打」），但山上 CTIS 還沒更新，
  // 重新匯入的 Excel 上那一格是缺課（O）——這時保留系統裡的標記，不蓋成缺課。
  // 只保護「資料庫現況是人工登打的 V/L/ML/M，而且 Excel 要寫成 O」這一種；其他情況照 Excel 寫入，行為不變。
  // （保護的標記集合與刷卡自動同步的保護規則一致：V／L／ML／M／D（日補）／N（夜補））
  const IMPORT_PROTECT_MARKS = ['V', 'L', 'ML', 'M', 'D', 'N'];

  async function filterProtectedAttendance(sb, attendRows, sessionIds) {
    const protectedKeys = new Set();
    const PAGE = 1000;
    for (let i = 0; i < sessionIds.length; i += 50) {          // 分批查，避免一次帶太多條件
      const ids = sessionIds.slice(i, i + 50);
      for (let from = 0; ; from += PAGE) {
        const { data, error } = await sb.from('attendance')
          .select('member_ref,session_ref')
          .eq('source', 'manual').in('mark', IMPORT_PROTECT_MARKS).in('session_ref', ids)
          .order('id').range(from, from + PAGE - 1);
        if (error) throw new Error(`檢查人工確認的出缺勤失敗：${error.message}`);
        (data || []).forEach(r => protectedKeys.add(`${r.member_ref}|${r.session_ref}`));
        if ((data || []).length < PAGE) break;
      }
    }
    const rows = [], preserved = [];
    for (const r of attendRows) {
      if (r.mark === 'O' && protectedKeys.has(`${r.member_ref}|${r.session_ref}`)) preserved.push(r);
      else rows.push(r);
    }
    return { rows, preserved };
  }

  /** 把整理結果轉成顯示在匯入結果裡的文字（沒事就回傳空字串） */
  function staleResultHtml(r) {
    const parts = [];
    if (r.deleted.length) parts.push(`🧹 已自動刪除 ${r.deleted.length} 堂 Excel 裡沒有、也沒有任何資料的舊堂次：${r.deleted.join('、')}`);
    if (r.kept.length) parts.push(`⚠ 另有 ${r.kept.length} 堂 Excel 裡沒有、但已有出缺勤／補課資料的堂次（${r.kept.join('、')}）已保留未刪，請到「班別設定→堂次管理」確認`);
    if (r.skipped) parts.push(`⚠ 這個班有 ${r.skipped} 堂 Excel 裡沒有的堂次，數量較多，為安全起見沒有自動刪除，請到「班別設定→堂次管理」確認是否要刪`);
    if (r.warn) parts.push(`⚠ 整理舊堂次時發生問題（${r.warn}），請到「班別設定→堂次管理」檢查日期與堂數`);
    return parts.length ? '<br>' + parts.join('<br>') : '';
  }

  window.PanelImport = { loadImportPanel };
})();
