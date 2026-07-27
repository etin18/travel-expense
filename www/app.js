/* ==========================================================================
   旅遊記帳 — 應用程式邏輯

   資料流：本機是操作的即時真相，Google 試算表是同步目標。
   每筆變更先寫進本機（畫面立刻更新），再排隊送上試算表；
   沒網路時就留在佇列裡，等有網路自動補送 —— 旅遊常常收不到訊號。
   ========================================================================== */

'use strict';

/* ---------- 常數 ---------- */

const LS = {
  apiUrl: 'te.apiUrl',
  secret: 'te.secret',
  items: 'te.items',
  payers: 'te.payers',
  lastSync: 'te.lastSync',
};

const SERIES_COUNT = 8; // 調色盤有 8 個分類色，超過的付款人歸到中性灰

const WEEKDAYS = ['週日', '週一', '週二', '週三', '週四', '週五', '週六'];

/* ---------- 狀態 ---------- */

const state = {
  items: [],
  payers: [],
  apiUrl: '',
  secret: '',
  lastSync: null,
  syncing: false,
  page: 'list',
  editingId: null,
  selectedPayer: '',
  pendingPhoto: null,   // 待寫入的 {full, thumb}
  photoCleared: false,  // 編輯時按了移除照片
  selectedDay: null,    // 每日圖表選中的日期
};

const thumbUrls = new Map(); // id -> objectURL，避免每次重繪都重建

/* ---------- 小工具 ---------- */

const $ = (id) => document.getElementById(id);

const fmtMoney = (n) => '$' + Math.round(n).toLocaleString('en-US');

function todayStr(offsetDays = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return toDateStr(d);
}

function toDateStr(d) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** '2026-07-24' → { m:7, d:24, wd:'週四' }，用本地時區解析避免跨日誤差 */
function parseDate(str) {
  const [y, m, d] = String(str).split('-').map(Number);
  const date = new Date(y, (m || 1) - 1, d || 1);
  return { y, m, d, wd: WEEKDAYS[date.getDay()], date };
}

function fmtDayLabel(str) {
  const { m, d, wd } = parseDate(str);
  if (str === todayStr()) return `今天 · ${m}月${d}日`;
  if (str === todayStr(-1)) return `昨天 · ${m}月${d}日`;
  return `${m}月${d}日 ${wd}`;
}

function uuid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

/** 付款人顏色跟著「人」，不跟金額排名 —— 篩選或排序都不會換色 */
function payerColor(name) {
  const idx = state.payers.indexOf(name);
  if (idx === -1 || idx >= SERIES_COUNT) return 'var(--series-other)';
  return `var(--series-${idx + 1})`;
}

let toastTimer = null;
function toast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.hidden = false;
  requestAnimationFrame(() => el.classList.add('is-open'));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.classList.remove('is-open');
    setTimeout(() => { el.hidden = true; }, 220);
  }, 2400);
}

/* ==========================================================================
   本機儲存
   ========================================================================== */

function loadLocal() {
  try {
    state.apiUrl = localStorage.getItem(LS.apiUrl) || '';
    state.secret = localStorage.getItem(LS.secret) || '';
    state.items = JSON.parse(localStorage.getItem(LS.items) || '[]');
    state.payers = JSON.parse(localStorage.getItem(LS.payers) || '[]');
    state.lastSync = localStorage.getItem(LS.lastSync) || null;
  } catch (err) {
    console.warn('讀取本機資料失敗', err);
  }
}

function saveLocal() {
  try {
    localStorage.setItem(LS.items, JSON.stringify(state.items));
    localStorage.setItem(LS.payers, JSON.stringify(state.payers));
    if (state.lastSync) localStorage.setItem(LS.lastSync, state.lastSync);
  } catch (err) {
    toast('本機儲存空間不足');
  }
}

/* ==========================================================================
   照片：IndexedDB（只存在這支手機）
   ========================================================================== */

const PhotoDB = (() => {
  let dbPromise = null;

  function open() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open('travel-expense', 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('photos')) db.createObjectStore('photos');
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return dbPromise;
  }

  async function tx(mode, fn) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const t = db.transaction('photos', mode);
      const store = t.objectStore('photos');
      const req = fn(store);
      t.oncomplete = () => resolve(req && req.result);
      t.onerror = () => reject(t.error);
    });
  }

  return {
    get: (id) => tx('readonly', (s) => s.get(id)),
    put: (id, value) => tx('readwrite', (s) => s.put(value, id)),
    remove: (id) => tx('readwrite', (s) => s.delete(id)),
    clear: () => tx('readwrite', (s) => s.clear()),
    async all() {
      const db = await open();
      return new Promise((resolve, reject) => {
        const out = [];
        const t = db.transaction('photos', 'readonly');
        const req = t.objectStore('photos').openCursor();
        req.onsuccess = () => {
          const cur = req.result;
          if (!cur) return resolve(out);
          out.push({ id: cur.key, value: cur.value });
          cur.continue();
        };
        req.onerror = () => reject(req.error);
      });
    },
  };
})();

/** 縮到指定邊長後轉 JPEG，手機直接拍的大圖不會塞爆本機空間 */
async function compressImage(file, maxSide, quality) {
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch (err) {
    bitmap = await loadViaImgTag(file); // 舊版 Safari 或不支援的格式
  }

  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(1, Math.round(bitmap.width * scale));
  const h = Math.max(1, Math.round(bitmap.height * scale));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  canvas.getContext('2d').drawImage(bitmap, 0, 0, w, h);
  if (bitmap.close) bitmap.close();

  return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
}

function loadViaImgTag(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('無法讀取圖片')); };
    img.src = url;
  });
}

async function getThumbUrl(id) {
  if (thumbUrls.has(id)) return thumbUrls.get(id);
  const rec = await PhotoDB.get(id);
  if (!rec || !rec.thumb) return null;
  const url = URL.createObjectURL(rec.thumb);
  thumbUrls.set(id, url);
  return url;
}

function forgetThumb(id) {
  const url = thumbUrls.get(id);
  if (url) URL.revokeObjectURL(url);
  thumbUrls.delete(id);
}

/* ==========================================================================
   API（Google Apps Script）
   ========================================================================== */

/**
 * 所有讀寫都走 POST，密語放在 body 裡（不放網址，免得出現在伺服器日誌）。
 * Content-Type 用 text/plain 讓瀏覽器當成「簡單請求」，
 * 才不會發出 Apps Script 無法回應的 OPTIONS 預檢。
 */
async function apiCall(payload) {
  const res = await fetch(state.apiUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ ...payload, secret: state.secret || '' }),
    redirect: 'follow',
  });
  if (!res.ok) throw new Error(`連線失敗（${res.status}）`);
  const data = await res.json();
  if (!data.ok) {
    const err = new Error(data.error || '伺服器回報錯誤');
    if (data.authError) err.authError = true; // 密語錯誤，讓上層特別提示
    throw err;
  }
  return data;
}

const apiGet = () => apiCall({ action: 'list' });
const apiPost = (payload) => apiCall(payload);

/* ==========================================================================
   同步
   ========================================================================== */

function setSyncStatus(kind, text) {
  const chip = $('sync-chip');
  chip.className = 'sync-chip' + (kind ? ` is-${kind}` : '');
  $('sync-text').textContent = text;
}

function pendingCount() {
  return state.items.filter((i) => i._op).length;
}

function refreshSyncChip() {
  const n = pendingCount();
  if (!state.apiUrl) return setSyncStatus('', '尚未設定');
  if (state.syncing) return setSyncStatus('busy', '同步中');
  if (n > 0) return setSyncStatus('wait', `${n} 筆待同步`);
  if (!navigator.onLine) return setSyncStatus('', '離線');
  return setSyncStatus('ok', '已同步');
}

function toPayload(item) {
  return {
    id: item.id,
    date: item.date,
    item: item.item,
    amount: item.amount,
    payer: item.payer,
    note: item.note,
    hasPhoto: !!item.hasPhoto,
  };
}

/**
 * 先把本機佇列推上去，再拉回完整清單。
 * 推送失敗的項目保留 _op 標記，下次同步再試。
 */
async function sync({ silent = true } = {}) {
  if (!state.apiUrl) {
    refreshSyncChip();
    if (!silent) toast('請先到設定頁填入試算表網址');
    return false;
  }
  if (state.syncing) return false;
  if (!navigator.onLine) {
    refreshSyncChip();
    if (!silent) toast('目前離線，記錄會先存在手機裡');
    return false;
  }

  state.syncing = true;
  refreshSyncChip();

  let hadError = null;

  try {
    // 1) 推送佇列
    for (const item of state.items.filter((i) => i._op)) {
      try {
        if (item._op === 'delete') {
          await apiPost({ action: 'delete', id: item.id });
          state.items = state.items.filter((x) => x.id !== item.id);
        } else {
          await apiPost({ action: item._op, item: toPayload(item) });
          delete item._op;
        }
      } catch (err) {
        // 該筆已在伺服器端消失（例如手動刪了試算表列），本機也一併清掉
        if (item._op !== 'create' && /找不到該筆記錄/.test(err.message)) {
          state.items = state.items.filter((x) => x.id !== item.id);
        } else {
          hadError = err;
        }
      }
    }

    // 2) 拉回伺服器版本，疊上仍未同步的本機變更
    const data = await apiGet();
    const stillPending = state.items.filter((i) => i._op);
    const map = new Map((data.items || []).map((i) => [i.id, i]));
    for (const p of stillPending) map.set(p.id, p);

    state.items = [...map.values()];
    state.payers = mergePayers(data.payers || []);
    state.lastSync = new Date().toISOString();
    saveLocal();
  } catch (err) {
    hadError = err;
  } finally {
    state.syncing = false;
  }

  render();
  refreshSyncChip();

  state.lastError = hadError || null;

  if (hadError) {
    setSyncStatus('error', hadError.authError ? '密語錯誤' : '同步失敗');
    if (!silent) toast(hadError.message || '同步失敗');
    return false;
  }
  return true;
}

/** 伺服器名單為主，補上本機新增但還沒同步的付款人 */
function mergePayers(serverPayers) {
  const merged = [...serverPayers];
  for (const name of state.payers) {
    if (name && !merged.includes(name)) merged.push(name);
  }
  // 確保帳目裡出現過的人一定在名單內（顏色才有固定位置）
  for (const item of state.items) {
    if (item.payer && !merged.includes(item.payer)) merged.push(item.payer);
  }
  return merged;
}

/* ==========================================================================
   渲染
   ========================================================================== */

function visibleItems() {
  return state.items
    .filter((i) => i._op !== 'delete')
    .sort((a, b) => {
      if (a.date !== b.date) return a.date < b.date ? 1 : -1;
      return (b.createdAt || '') < (a.createdAt || '') ? -1 : 1;
    });
}

function render() {
  const items = visibleItems();
  renderSummary(items);
  if (state.page === 'list') renderList(items);
  if (state.page === 'stats') renderStats(items);
  if (state.page === 'settings') renderSettings(items);
  refreshSyncChip();
}

/* ---------- 總覽（hero 數字，全畫面只有一個） ---------- */

function renderSummary(items) {
  const box = $('summary');
  if (state.page === 'settings') {
    box.hidden = true;
    return;
  }
  box.hidden = false;

  const total = items.reduce((sum, i) => sum + i.amount, 0);
  const days = new Set(items.map((i) => i.date)).size;

  $('summary-label').textContent = '旅程總花費';
  $('summary-value').textContent = fmtMoney(total);
  $('summary-meta').textContent = items.length
    ? `${items.length} 筆 · ${days} 天 · 平均每天 ${fmtMoney(total / days)}`
    : '還沒有任何記錄';
}

/* ---------- 記帳清單 ---------- */

function renderList(items) {
  const box = $('list');
  $('list-empty').hidden = items.length > 0;

  if (!items.length) {
    box.innerHTML = '';
    return;
  }

  // 依日期分組
  const groups = [];
  for (const item of items) {
    let g = groups[groups.length - 1];
    if (!g || g.date !== item.date) {
      g = { date: item.date, items: [] };
      groups.push(g);
    }
    g.items.push(item);
  }

  box.innerHTML = groups.map((g) => {
    const sum = g.items.reduce((s, i) => s + i.amount, 0);
    return `
      <div class="day">
        <div class="day__head">
          <span class="day__date">${escapeHtml(fmtDayLabel(g.date))}</span>
          <span class="day__sum">${fmtMoney(sum)}</span>
        </div>
        <div class="entries">
          ${g.items.map(entryHtml).join('')}
        </div>
      </div>`;
  }).join('');

  hydrateThumbs(items);
}

function entryHtml(item) {
  const sub = [escapeHtml(item.payer)];
  if (item.note) sub.push(escapeHtml(item.note));

  return `
    <button class="entry" type="button" data-id="${escapeHtml(item.id)}">
      <span class="entry__dot" style="background:${payerColor(item.payer)}"></span>
      <span class="entry__main">
        <span class="entry__item">${escapeHtml(item.item)}</span>
        <span class="entry__sub">
          <span class="entry__payer">${sub[0]}</span>
          ${sub[1] ? `<span class="entry__sep">·</span><span>${sub[1]}</span>` : ''}
        </span>
      </span>
      ${item.hasPhoto ? `<img class="entry__thumb" data-thumb="${escapeHtml(item.id)}" alt="">` : ''}
      ${item._op ? '<span class="entry__pending" title="待同步"></span>' : ''}
      <span class="entry__amount">${fmtMoney(item.amount)}</span>
    </button>`;
}

/** 縮圖是非同步從 IndexedDB 取的，畫面先出來再補圖 */
async function hydrateThumbs(items) {
  for (const item of items) {
    if (!item.hasPhoto) continue;
    const img = document.querySelector(`[data-thumb="${CSS.escape(item.id)}"]`);
    if (!img) continue;
    const url = await getThumbUrl(item.id);
    if (url) img.src = url;
    else img.remove(); // 照片在別支手機拍的，這台沒有
  }
}

/* ---------- 統計 ---------- */

function renderStats(items) {
  const hasData = items.length > 0;
  $('stats-empty').hidden = hasData;
  document.querySelectorAll('#page-stats .card').forEach((c) => { c.hidden = !hasData; });
  if (!hasData) return;

  renderPayerChart(items);
  renderDailyChart(items);
}

function renderPayerChart(items) {
  const total = items.reduce((s, i) => s + i.amount, 0);

  const byPayer = new Map();
  for (const item of items) {
    const cur = byPayer.get(item.payer) || { name: item.payer, amount: 0, count: 0 };
    cur.amount += item.amount;
    cur.count += 1;
    byPayer.set(item.payer, cur);
  }

  // 段落由大到小排，但顏色仍綁定「人」而非名次
  const rows = [...byPayer.values()].sort((a, b) => b.amount - a.amount);

  $('payer-chart-sub').textContent = `${rows.length} 人 · 合計 ${fmtMoney(total)}`;

  $('payer-stackbar').innerHTML = rows.map((r) => `
    <span class="stackbar__seg"
          style="flex:${r.amount};background:${payerColor(r.name)}"></span>
  `).join('');

  $('payer-legend').innerHTML = rows.map((r) => `
    <li class="legend__row">
      <span class="legend__dot" style="background:${payerColor(r.name)}"></span>
      <span class="legend__name">${escapeHtml(r.name)}</span>
      <span class="legend__count">${r.count} 筆</span>
      <span class="legend__value">${fmtMoney(r.amount)}</span>
      <span class="legend__pct">${Math.round((r.amount / total) * 100)}%</span>
    </li>
  `).join('');
}

function renderDailyChart(items) {
  const byDay = new Map();
  for (const item of items) {
    byDay.set(item.date, (byDay.get(item.date) || 0) + item.amount);
  }

  const days = [...byDay.entries()]
    .map(([date, amount]) => ({ date, amount }))
    .sort((a, b) => (a.date < b.date ? -1 : 1));

  if (!days.some((d) => d.date === state.selectedDay)) {
    state.selectedDay = days[days.length - 1].date; // 預設看最近一天
  }

  $('daily-chart').innerHTML = dailyChartHtml(days);

  // 點柱子換讀數
  $('daily-chart').querySelectorAll('[data-day]').forEach((el) => {
    el.addEventListener('click', () => {
      state.selectedDay = el.dataset.day;
      renderDailyChart(visibleItems());
    });
  });
}

function dailyChartHtml(days) {
  const W = 340, H = 132;
  const padT = 18, padB = 22;
  const plotH = H - padT - padB;

  const max = Math.max(...days.map((d) => d.amount));
  const slot = W / days.length;
  const barW = Math.min(24, slot * 0.62); // 條狀 mark 上限 24px，留白給資料呼吸

  const sel = days.find((d) => d.date === state.selectedDay) || days[days.length - 1];

  const bars = days.map((d, i) => {
    const h = max > 0 ? Math.max(2, (d.amount / max) * plotH) : 2;
    const x = slot * i + (slot - barW) / 2;
    const y = padT + plotH - h;
    const isSel = d.date === sel.date;

    return `
      <path class="bar${isSel ? '' : ' is-dim'}"
            d="${roundedTopBar(x, y, barW, h, 4)}"
            fill="var(--accent)"></path>
      <rect class="bar-hit" data-day="${d.date}"
            x="${slot * i}" y="0" width="${slot}" height="${H}"></rect>`;
  }).join('');

  // x 軸標籤：太密就間隔標，但頭尾一定看得到
  const step = Math.max(1, Math.ceil(days.length / 6));
  const labels = days.map((d, i) => {
    const show = i % step === 0 || i === days.length - 1;
    if (!show) return '';
    const { m, d: dd } = parseDate(d.date);
    return `<text class="axis-label" x="${slot * i + slot / 2}" y="${H - 6}"
                  text-anchor="middle">${m}/${dd}</text>`;
  }).join('');

  const { m, d: dd, wd } = parseDate(sel.date);

  return `
    <div class="chart__readout">
      <span class="chart__readout-date">${m}月${dd}日 ${wd}</span>
      <span class="chart__readout-value">${fmtMoney(sel.amount)}</span>
    </div>
    <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img"
         aria-label="每日花費柱狀圖，共 ${days.length} 天">
      <line x1="0" y1="${padT + plotH}" x2="${W}" y2="${padT + plotH}"
            stroke="var(--baseline)" stroke-width="1"></line>
      ${bars}
      ${labels}
    </svg>`;
}

/** 頂端 4px 圓角、底部貼齊基線的長條 */
function roundedTopBar(x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h);
  return [
    `M ${x} ${y + h}`,
    `L ${x} ${y + rr}`,
    `Q ${x} ${y} ${x + rr} ${y}`,
    `L ${x + w - rr} ${y}`,
    `Q ${x + w} ${y} ${x + w} ${y + rr}`,
    `L ${x + w} ${y + h}`,
    'Z',
  ].join(' ');
}

/* ---------- 設定 ---------- */

async function renderSettings(items) {
  $('api-url').value = state.apiUrl;
  $('api-secret').value = state.secret;
  $('stat-count').textContent = `${items.length} 筆`;
  $('stat-pending').textContent = `${pendingCount()} 筆`;
  $('stat-lastsync').textContent = state.lastSync
    ? new Date(state.lastSync).toLocaleString('zh-TW', {
        month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
      })
    : '—';

  // 付款人名單
  const counts = new Map();
  for (const item of items) {
    counts.set(item.payer, (counts.get(item.payer) || 0) + 1);
  }

  $('payer-admin').innerHTML = state.payers.length
    ? state.payers.map((name) => `
        <li class="payer-admin__row">
          <span class="payer-admin__dot" style="background:${payerColor(name)}"></span>
          <span class="payer-admin__name">${escapeHtml(name)}</span>
          <span class="payer-admin__meta">${counts.get(name) || 0} 筆</span>
          <button class="payer-admin__del" data-del-payer="${escapeHtml(name)}"
                  type="button">移除</button>
        </li>`).join('')
    : '<li class="hint">還沒有付款人，記第一筆時新增即可</li>';

  // 照片用量
  const photos = await PhotoDB.all();
  const bytes = photos.reduce((sum, p) => {
    const v = p.value || {};
    return sum + (v.full ? v.full.size : 0) + (v.thumb ? v.thumb.size : 0);
  }, 0);
  $('photo-count').textContent = `${photos.length} 張`;
  $('photo-size').textContent = bytes > 0
    ? `${(bytes / 1024 / 1024).toFixed(1)} MB`
    : '0 MB';
}

/* ==========================================================================
   分頁切換
   ========================================================================== */

function switchPage(page) {
  state.page = page;

  ['list', 'stats', 'settings'].forEach((p) => {
    $(`page-${p}`).hidden = p !== page;
  });

  document.querySelectorAll('.tab').forEach((t) => {
    const on = t.dataset.page === page;
    t.classList.toggle('is-active', on);
    t.setAttribute('aria-selected', String(on));
  });

  $('topbar-title').textContent =
    { list: '旅遊記帳', stats: '統計', settings: '設定' }[page];
  $('fab').hidden = page === 'settings';

  window.scrollTo({ top: 0 });
  render();
}

/* ==========================================================================
   新增 / 編輯表單
   ========================================================================== */

function openSheet(id = null) {
  state.editingId = id;
  state.pendingPhoto = null;
  state.photoCleared = false;

  const item = id ? state.items.find((i) => i.id === id) : null;

  $('sheet-title').textContent = item ? '編輯' : '記一筆';
  $('btn-delete').hidden = !item;
  $('f-item').value = item ? item.item : '';
  $('f-amount').value = item ? String(item.amount) : '';
  $('f-note').value = item ? item.note : '';
  $('f-date').value = item ? item.date : todayStr();
  state.selectedPayer = item ? item.payer : (state.payers[0] || '');
  $('form-error').hidden = true;
  $('f-photo').value = '';

  // 編輯既有項目時把已存的照片載出來
  $('photo-preview').hidden = true;
  $('photo-btn-text').textContent = '拍照或選圖';
  if (item && item.hasPhoto) {
    getThumbUrl(item.id).then((url) => {
      if (url && state.editingId === id) showPhotoPreview(url);
    });
  }

  const details = document.querySelector('.more');
  details.open = !!(item && (item.note || item.hasPhoto));

  renderPayerChips();
  renderDateChips();

  $('scrim').hidden = false;
  $('entry-sheet').hidden = false;
  requestAnimationFrame(() => {
    $('scrim').classList.add('is-open');
    $('entry-sheet').classList.add('is-open');
    if (!item) setTimeout(() => $('f-item').focus(), 260);
  });
}

function closeSheet() {
  $('scrim').classList.remove('is-open');
  $('entry-sheet').classList.remove('is-open');
  setTimeout(() => {
    $('scrim').hidden = true;
    $('entry-sheet').hidden = true;
    state.editingId = null;
    state.pendingPhoto = null;
  }, 260);
}

function renderPayerChips() {
  $('payer-chips').innerHTML = state.payers.map((name) => `
      <button class="chip ${name === state.selectedPayer ? 'is-on' : ''}"
              type="button" data-payer="${escapeHtml(name)}"
              style="${name === state.selectedPayer ? `border-color:${payerColor(name)}` : ''}">
        <span class="chip__dot" style="background:${payerColor(name)}"></span>
        ${escapeHtml(name)}
      </button>`).join('')
    + '<button class="chip chip--add" type="button" id="chip-add-payer">＋ 新增</button>';
}

function renderDateChips() {
  const val = $('f-date').value;
  document.querySelectorAll('#date-chips .chip').forEach((chip) => {
    const target = todayStr(Number(chip.dataset.offset));
    chip.classList.toggle('is-on', target === val);
  });
}

function showPhotoPreview(url) {
  $('photo-preview-img').src = url;
  $('photo-preview').hidden = false;
  $('photo-btn-text').textContent = '換一張';
}

async function submitEntry(e) {
  e.preventDefault();

  const itemName = $('f-item').value.trim();
  const amount = Number(String($('f-amount').value).replace(/[^\d.]/g, ''));
  const payer = state.selectedPayer;
  const date = $('f-date').value;

  const err = $('form-error');
  const fail = (msg) => {
    err.textContent = msg;
    err.hidden = false;
  };

  if (!itemName) return fail('請填寫項目名稱');
  if (!isFinite(amount) || amount <= 0) return fail('請填寫大於 0 的金額');
  if (!payer) return fail('請選擇付款人（沒有的話點「＋ 新增」）');
  if (!date) return fail('請選擇日期');
  err.hidden = true;

  const editing = state.editingId
    ? state.items.find((i) => i.id === state.editingId)
    : null;

  const id = editing ? editing.id : uuid();

  // 照片先落地，hasPhoto 才會是正確的
  let hasPhoto = editing ? !!editing.hasPhoto : false;
  if (state.photoCleared) {
    await PhotoDB.remove(id);
    forgetThumb(id);
    hasPhoto = false;
  }
  if (state.pendingPhoto) {
    await PhotoDB.put(id, state.pendingPhoto);
    forgetThumb(id);
    hasPhoto = true;
  }

  const record = {
    id,
    date,
    item: itemName,
    amount,
    payer,
    note: $('f-note').value.trim(),
    hasPhoto,
    createdAt: editing ? editing.createdAt : new Date().toISOString(),
    _op: editing && !editing._op ? 'update' : (editing ? editing._op : 'create'),
  };

  if (editing) {
    Object.assign(editing, record);
  } else {
    state.items.push(record);
  }

  if (payer && !state.payers.includes(payer)) state.payers.push(payer);

  saveLocal();
  closeSheet();
  render();
  toast(editing ? '已更新' : `已記下 ${fmtMoney(amount)}`);

  sync(); // 背景送出，失敗就留在佇列
}

async function deleteEntry() {
  const item = state.items.find((i) => i.id === state.editingId);
  if (!item) return;
  if (!confirm(`確定要刪除「${item.item}」嗎？`)) return;

  await PhotoDB.remove(item.id);
  forgetThumb(item.id);

  if (item._op === 'create') {
    // 還沒上傳過，本機直接移除即可
    state.items = state.items.filter((i) => i.id !== item.id);
  } else {
    item._op = 'delete';
  }

  saveLocal();
  closeSheet();
  render();
  toast('已刪除');
  sync();
}

/* ==========================================================================
   付款人管理
   ========================================================================== */

function openPayerSheet() {
  $('scrim').hidden = false;
  $('payer-sheet').hidden = false;
  requestAnimationFrame(() => {
    $('scrim').classList.add('is-open');
    $('payer-sheet').classList.add('is-open');
    setTimeout(() => $('f-new-payer').focus(), 260);
  });
}

function closePayerSheet() {
  $('payer-sheet').classList.remove('is-open');
  setTimeout(() => { $('payer-sheet').hidden = true; }, 260);
  // 記帳表單還開著的話，遮罩要留著
  if ($('entry-sheet').hidden) {
    $('scrim').classList.remove('is-open');
    setTimeout(() => { $('scrim').hidden = true; }, 260);
  }
}

function addPayerLocal(name) {
  name = name.trim();
  if (!name) return false;
  if (state.payers.includes(name)) {
    toast('這個名字已經有了');
    return false;
  }
  state.payers.push(name);
  saveLocal();

  if (state.apiUrl && navigator.onLine) {
    apiPost({ action: 'addPayer', name }).catch(() => {
      /* 沒送成功也沒關係：記帳時會連著這個名字一起送上去 */
    });
  }
  return true;
}

/* ==========================================================================
   匯出
   ========================================================================== */

function exportCsv() {
  const items = visibleItems();
  if (!items.length) return toast('沒有資料可以匯出');

  const rows = [['日期', '項目', '金額', '付款人', '備註']];
  for (const i of items) {
    rows.push([i.date, i.item, i.amount, i.payer, i.note || '']);
  }

  const csv = rows
    .map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(','))
    .join('\r\n');

  // 加 BOM，Excel 開中文才不會變亂碼
  const blob = new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `旅遊記帳_${todayStr()}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/* ==========================================================================
   事件綁定
   ========================================================================== */

function bindEvents() {
  // 分頁
  document.querySelectorAll('.tab').forEach((tab) => {
    tab.addEventListener('click', () => switchPage(tab.dataset.page));
  });

  // 新增 / 編輯
  $('fab').addEventListener('click', () => openSheet());
  $('btn-cancel').addEventListener('click', closeSheet);
  $('scrim').addEventListener('click', () => {
    if (!$('payer-sheet').hidden) return closePayerSheet();
    closeSheet();
  });
  $('entry-form').addEventListener('submit', submitEntry);
  $('btn-delete').addEventListener('click', deleteEntry);

  $('list').addEventListener('click', (e) => {
    const btn = e.target.closest('.entry');
    if (btn) openSheet(btn.dataset.id);
  });

  // 付款人 chips
  $('payer-chips').addEventListener('click', (e) => {
    const add = e.target.closest('#chip-add-payer');
    if (add) return openPayerSheet();

    const chip = e.target.closest('[data-payer]');
    if (!chip) return;
    state.selectedPayer = chip.dataset.payer;
    renderPayerChips();
  });

  $('payer-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const name = $('f-new-payer').value;
    if (!addPayerLocal(name)) return;
    state.selectedPayer = name.trim();
    $('f-new-payer').value = '';
    closePayerSheet();
    renderPayerChips();
  });
  $('btn-payer-cancel').addEventListener('click', () => {
    $('f-new-payer').value = '';
    closePayerSheet();
  });

  // 日期
  $('date-chips').addEventListener('click', (e) => {
    const chip = e.target.closest('.chip[data-offset]');
    if (!chip) return;
    $('f-date').value = todayStr(Number(chip.dataset.offset));
    renderDateChips();
  });
  $('f-date').addEventListener('change', renderDateChips);

  // 金額只留數字與小數點
  $('f-amount').addEventListener('input', (e) => {
    const cleaned = e.target.value.replace(/[^\d.]/g, '').replace(/(\..*)\./g, '$1');
    if (cleaned !== e.target.value) e.target.value = cleaned;
  });

  // 照片
  $('f-photo').addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    $('photo-btn-text').textContent = '處理中…';
    try {
      const [full, thumb] = await Promise.all([
        compressImage(file, 1400, 0.78),
        compressImage(file, 200, 0.7),
      ]);
      state.pendingPhoto = { full, thumb };
      state.photoCleared = false;
      showPhotoPreview(URL.createObjectURL(thumb));
    } catch (err) {
      toast('這張圖讀不到，換一張試試');
      $('photo-btn-text').textContent = '拍照或選圖';
    }
  });

  $('btn-remove-photo').addEventListener('click', () => {
    state.pendingPhoto = null;
    state.photoCleared = true;
    $('photo-preview').hidden = true;
    $('photo-btn-text').textContent = '拍照或選圖';
    $('f-photo').value = '';
  });

  // 點清單縮圖看大圖（不要順便打開編輯）
  $('list').addEventListener('click', async (e) => {
    const img = e.target.closest('.entry__thumb');
    if (!img) return;
    e.stopPropagation();
    const id = img.dataset.thumb;
    const rec = await PhotoDB.get(id);
    if (!rec || !rec.full) return;
    $('viewer-img').src = URL.createObjectURL(rec.full);
    $('viewer').hidden = false;
  }, true);

  $('viewer-close').addEventListener('click', closeViewer);
  $('viewer').addEventListener('click', (e) => {
    if (e.target === $('viewer')) closeViewer();
  });

  // 設定
  $('btn-save-api').addEventListener('click', async () => {
    const url = $('api-url').value.trim();
    const status = $('api-status');

    if (!/^https:\/\/script\.google\.com\/.+\/exec$/.test(url)) {
      status.className = 'hint is-error';
      status.textContent = '網址格式怪怪的，應該是 https://script.google.com/macros/s/.../exec';
      return;
    }

    state.apiUrl = url;
    state.secret = $('api-secret').value.trim();
    localStorage.setItem(LS.apiUrl, url);
    localStorage.setItem(LS.secret, state.secret);
    status.className = 'hint';
    status.textContent = '連線測試中…';

    const ok = await sync({ silent: false });
    status.className = ok ? 'hint is-ok' : 'hint is-error';
    if (ok) {
      status.textContent = state.secret ? '連線成功，資料已同步（密語已啟用）' : '連線成功，資料已同步';
    } else if (state.lastError && state.lastError.authError) {
      status.textContent = '通關密語不對，請確認和後端 Code.gs 的 SECRET 一模一樣';
    } else {
      status.textContent = '連線失敗，請確認部署設定是「任何人」都可存取';
    }
  });

  $('btn-sync-now').addEventListener('click', () => sync({ silent: false }));
  $('sync-chip').addEventListener('click', () => sync({ silent: false }));

  $('btn-add-payer').addEventListener('click', () => {
    const input = $('new-payer');
    if (addPayerLocal(input.value)) {
      input.value = '';
      render();
    }
  });
  $('new-payer').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') $('btn-add-payer').click();
  });

  $('payer-admin').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-del-payer]');
    if (!btn) return;
    const name = btn.dataset.delPayer;
    if (!confirm(`把「${name}」從名單移除？已經記過的帳不會受影響。`)) return;

    state.payers = state.payers.filter((p) => p !== name);
    saveLocal();
    render();

    if (state.apiUrl && navigator.onLine) {
      apiPost({ action: 'removePayer', name }).catch(() => {});
    }
  });

  $('btn-clear-photos').addEventListener('click', async () => {
    if (!confirm('清除全部收據照片？文字帳目不受影響，但照片無法復原。')) return;
    await PhotoDB.clear();
    for (const id of [...thumbUrls.keys()]) forgetThumb(id);
    for (const item of state.items) {
      if (item.hasPhoto) {
        item.hasPhoto = false;
        if (!item._op) item._op = 'update';
      }
    }
    saveLocal();
    render();
    toast('照片已清除');
    sync();
  });

  $('btn-export').addEventListener('click', exportCsv);

  // 連線狀態
  window.addEventListener('online', () => { refreshSyncChip(); sync(); });
  window.addEventListener('offline', refreshSyncChip);

  // 回到前景時補同步
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) sync();
  });

  // 返回鍵先關面板
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (!$('viewer').hidden) return closeViewer();
    if (!$('payer-sheet').hidden) return closePayerSheet();
    if (!$('entry-sheet').hidden) return closeSheet();
  });
}

function closeViewer() {
  const img = $('viewer-img');
  if (img.src.startsWith('blob:')) URL.revokeObjectURL(img.src);
  img.src = '';
  $('viewer').hidden = true;
}

/* ==========================================================================
   啟動
   ========================================================================== */

function init() {
  loadLocal();
  bindEvents();
  switchPage('list');

  if (state.apiUrl) sync();
  else refreshSyncChip();

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('sw.js').catch(() => {});
    });
  }
}

init();
