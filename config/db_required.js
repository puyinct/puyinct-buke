// 職責：這一版網站需要資料庫執行到第幾號修正（db/貼上用/ 的號碼）。
// 不負責：各精舍自己的設定（那些在 config.js；本檔各精舍不要改，自動更新會覆蓋）。
// 規則：新增 db/貼上用/N_….sql 而且網站會用到它時，把 REQUIRED 改成 N，並在 FILES 補一行。
'use strict';
(function (root) {
  const DB_REQUIRED = {
    REQUIRED: 11,
    FILES: {
      1: '1_更新同步程式.sql',
      2: '2_預覽補缺席名單.sql',
      3: '3_真正補齊缺席.sql',
      4: '4_櫃台撤銷到場.sql',
      5: '5_點名頁顯示調來學員.sql',
      6: '6_班長看板顯示調來學員.sql',
      7: '7_櫃台主班優先取進行中的班.sql',
      8: '8_同步稽核按鈕權限.sql',
      9: '9_資料庫版本號.sql',
      10: '10_櫃台培訓補課編輯取消.sql',
      11: '11_執事稱呼設定.sql',
    },
  };
  if (typeof module !== 'undefined') module.exports = DB_REQUIRED;
  if (root) root.DB_REQUIRED = DB_REQUIRED;
})(typeof window !== 'undefined' ? window : null);
