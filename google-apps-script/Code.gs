/**
 * 旅遊記帳 App 後端 API — Google Apps Script
 *
 * 部署方式：
 *   1. 開啟目標 Google 試算表 → 擴充功能 → Apps Script
 *   2. 把本檔內容整份貼上，存檔
 *   3. 部署 → 新增部署作業 → 類型選「網頁應用程式」
 *      - 執行身分：我
 *      - 具有存取權的使用者：任何人
 *   4. 複製產生的網址（結尾是 /exec），貼進 App 的「設定」頁
 *
 * 兩個資料表都會在第一次呼叫時自動建立：
 *   「記帳資料」— 每一筆消費
 *   「付款人」  — 成員名單（在 App 內新增的付款人會存在這裡）
 *
 * ★★ 通關密語（重要，建議一定要設）★★
 *   把下面的 SECRET 改成你自己的一組密語（英數字，例如 'travel2026kk'），
 *   再到 App 設定頁填入「同一組」密語。這樣就算有人拿到你的網址，
 *   沒有密語也讀不到、改不了你的資料。
 *
 *   ⚠️ 改好密語的這份程式是貼在「你自己的」Apps Script 編輯器裡，
 *      密語只存在 Google 端。請「不要」把含有真實密語的版本貼回 GitHub
 *      或任何公開的地方 —— 那等於把鑰匙公開。
 *
 *   （SECRET 留空字串代表不驗證，任何知道網址的人都能存取，僅供測試。）
 */

var SECRET = '';   // ← 改成你自己的通關密語，例如 'travel2026kk'

var SHEET_NAME = '記帳資料';
var PAYER_SHEET_NAME = '付款人';
var HEADERS = ['id', 'date', 'item', 'amount', 'payer', 'note', 'hasPhoto', 'createdAt'];
var PAYER_HEADERS = ['name', 'createdAt'];

/* ---------- 進入點 ---------- */

/**
 * 用瀏覽器直接開這個網址時的回應。
 * 不從這裡讀資料 —— 讀寫一律走 POST 並驗證密語，避免有人用 GET 繞過。
 */
function doGet(e) {
  return respond({ ok: true, service: '旅遊記帳 API', message: '這是 API 端點，請從 App 使用。' });
}

function doPost(e) {
  var payload;
  try {
    payload = JSON.parse(e.postData.contents);
  } catch (err) {
    return respond({ ok: false, error: '無法解析請求內容' });
  }
  return respond(route(payload));
}

/**
 * 所有操作都在 script lock 內執行，避免同時送出時互相蓋掉。
 */
function route(payload) {
  var action = payload.action || 'list';

  // 通關密語驗證（SECRET 留空則略過）。放最前面，錯的密語連鎖都不用搶。
  var expected = String(SECRET || '').trim();
  if (expected && String(payload.secret || '').trim() !== expected) {
    return { ok: false, error: '通關密語錯誤，請到設定頁確認', authError: true };
  }

  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
  } catch (err) {
    return { ok: false, error: '系統忙碌中，請稍後再試' };
  }

  try {
    switch (action) {
      case 'list':
        return { ok: true, items: listRecords(), payers: listPayers() };
      case 'create':
        return { ok: true, item: createRecord(payload.item) };
      case 'update':
        return { ok: true, item: updateRecord(payload.item) };
      case 'delete':
        return { ok: true, id: deleteRecord(payload.id) };
      case 'addPayer':
        return { ok: true, payers: addPayer(payload.name) };
      case 'removePayer':
        return { ok: true, payers: removePayer(payload.name) };
      default:
        return { ok: false, error: '未知的操作：' + action };
    }
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  } finally {
    lock.releaseLock();
  }
}

function respond(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

/* ---------- 記帳資料 ---------- */

function getSheet() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(SHEET_NAME);

  if (!sheet) {
    sheet = ss.insertSheet(SHEET_NAME);
    sheet.getRange(1, 1, 1, HEADERS.length).setValues([HEADERS]);
    sheet.setFrozenRows(1);
    sheet.getRange(1, 1, 1, HEADERS.length).setFontWeight('bold');
    // 日期欄設為純文字，避免 Sheets 自動把 2026-07-24 轉成本地日期格式
    sheet.getRange(2, 2, sheet.getMaxRows() - 1, 1).setNumberFormat('@');
    sheet.setColumnWidth(1, 250); // id
    sheet.setColumnWidth(3, 200); // item
    sheet.setColumnWidth(6, 220); // note
  }
  return sheet;
}

function listRecords() {
  var sheet = getSheet();
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return [];

  var values = sheet.getRange(2, 1, lastRow - 1, HEADERS.length).getValues();
  var items = [];

  for (var i = 0; i < values.length; i++) {
    var row = values[i];
    if (!row[0]) continue; // 略過空列
    items.push({
      id: String(row[0]),
      date: normalizeDate(row[1]),
      item: String(row[2] || ''),
      amount: Number(row[3]) || 0,
      payer: String(row[4] || ''),
      note: String(row[5] || ''),
      hasPhoto: row[6] === true || String(row[6]).toUpperCase() === 'TRUE',
      createdAt: normalizeTimestamp(row[7])
    });
  }
  return items;
}

function createRecord(item) {
  validateItem(item);
  var sheet = getSheet();
  var record = {
    id: item.id || Utilities.getUuid(),
    date: normalizeDate(item.date),
    item: String(item.item || '').trim(),
    amount: Math.abs(Number(item.amount)),
    payer: String(item.payer || '').trim(),
    note: String(item.note || ''),
    hasPhoto: !!item.hasPhoto,
    createdAt: new Date().toISOString()
  };

  sheet.appendRow([
    record.id, record.date, record.item, record.amount,
    record.payer, record.note, record.hasPhoto, record.createdAt
  ]);
  sheet.getRange(sheet.getLastRow(), 2).setNumberFormat('@');

  // 記到新付款人時，順手補進付款人名單
  if (record.payer) ensurePayer(record.payer);

  return record;
}

function updateRecord(item) {
  if (!item || !item.id) throw new Error('缺少要更新的項目 id');
  validateItem(item);

  var sheet = getSheet();
  var rowIndex = findRowById(sheet, item.id);
  if (rowIndex === -1) throw new Error('找不到該筆記錄，可能已被刪除');

  var existing = sheet.getRange(rowIndex, 1, 1, HEADERS.length).getValues()[0];
  var record = {
    id: item.id,
    date: normalizeDate(item.date),
    item: String(item.item || '').trim(),
    amount: Math.abs(Number(item.amount)),
    payer: String(item.payer || '').trim(),
    note: String(item.note || ''),
    hasPhoto: !!item.hasPhoto,
    createdAt: normalizeTimestamp(existing[7]) || new Date().toISOString()
  };

  sheet.getRange(rowIndex, 1, 1, HEADERS.length).setValues([[
    record.id, record.date, record.item, record.amount,
    record.payer, record.note, record.hasPhoto, record.createdAt
  ]]);
  sheet.getRange(rowIndex, 2).setNumberFormat('@');

  if (record.payer) ensurePayer(record.payer);

  return record;
}

function deleteRecord(id) {
  if (!id) throw new Error('缺少要刪除的項目 id');
  var sheet = getSheet();
  var rowIndex = findRowById(sheet, id);
  if (rowIndex === -1) throw new Error('找不到該筆記錄，可能已被刪除');
  sheet.deleteRow(rowIndex);
  return id;
}

function findRowById(sheet, id) {
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return -1;

  var ids = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
  for (var i = 0; i < ids.length; i++) {
    if (String(ids[i][0]) === String(id)) return i + 2; // +2：跳過表頭且轉 1-based
  }
  return -1;
}

/* ---------- 付款人名單 ---------- */

function getPayerSheet() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(PAYER_SHEET_NAME);

  if (!sheet) {
    sheet = ss.insertSheet(PAYER_SHEET_NAME);
    sheet.getRange(1, 1, 1, PAYER_HEADERS.length).setValues([PAYER_HEADERS]);
    sheet.setFrozenRows(1);
    sheet.getRange(1, 1, 1, PAYER_HEADERS.length).setFontWeight('bold');
    sheet.setColumnWidth(1, 160);
  }
  return sheet;
}

function listPayers() {
  var sheet = getPayerSheet();
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return [];

  var values = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
  var names = [];
  for (var i = 0; i < values.length; i++) {
    var name = String(values[i][0] || '').trim();
    if (name && names.indexOf(name) === -1) names.push(name);
  }
  return names;
}

function addPayer(name) {
  name = String(name || '').trim();
  if (!name) throw new Error('付款人名稱不可空白');
  if (name.length > 20) throw new Error('付款人名稱請控制在 20 字以內');
  ensurePayer(name);
  return listPayers();
}

function ensurePayer(name) {
  var existing = listPayers();
  if (existing.indexOf(name) !== -1) return;
  getPayerSheet().appendRow([name, new Date().toISOString()]);
}

/**
 * 只從名單移除，已記錄的帳不動 —— 歷史帳目要保持完整。
 */
function removePayer(name) {
  name = String(name || '').trim();
  var sheet = getPayerSheet();
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return [];

  var values = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
  for (var i = values.length - 1; i >= 0; i--) {
    if (String(values[i][0]).trim() === name) sheet.deleteRow(i + 2);
  }
  return listPayers();
}

/* ---------- 驗證與正規化 ---------- */

function validateItem(item) {
  if (!item) throw new Error('缺少項目資料');
  if (!String(item.item || '').trim()) throw new Error('請填寫項目名稱');
  var amount = Number(item.amount);
  if (!isFinite(amount) || amount <= 0) throw new Error('金額必須是大於 0 的數字');
  if (!String(item.payer || '').trim()) throw new Error('請選擇付款人');
  if (!item.date) throw new Error('缺少日期');
}

/**
 * 試算表可能把日期回傳為 Date 物件或字串，統一輸出 YYYY-MM-DD。
 */
function normalizeDate(value) {
  if (value instanceof Date) {
    return Utilities.formatDate(value, Session.getScriptTimeZone(), 'yyyy-MM-dd');
  }
  var text = String(value || '').trim();
  var match = text.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (match) {
    return match[1] + '-' + pad2(match[2]) + '-' + pad2(match[3]);
  }
  return text;
}

function normalizeTimestamp(value) {
  if (value instanceof Date) return value.toISOString();
  return String(value || '');
}

function pad2(n) {
  n = String(n);
  return n.length < 2 ? '0' + n : n;
}
