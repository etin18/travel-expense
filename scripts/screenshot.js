/**
 * 用 Playwright 開 App、灌入測試資料、截多張圖檢查版面。
 * 執行：node scripts/screenshot.js
 */

// 直接引用 npx 快取裡已安裝的 playwright-core（瀏覽器在 ~/Library/Caches/ms-playwright）
const { chromium } = require(process.env.PW_CORE);

const OUT = require('path').join(__dirname, '..', 'shots');
require('fs').mkdirSync(OUT, { recursive: true });

const BASE = 'http://localhost:8787';

// 一趟三天兩夜、四個人輪流付的假資料
const SEED = {
  payers: ['小明', '小華', '阿美', '小王'],
  items: [
    ['2026-07-24', '高鐵來回', 3200, '小明', ''],
    ['2026-07-24', '午餐 便當', 480, '小華', '車站附近'],
    ['2026-07-24', '民宿兩晚', 5600, '阿美', '含早餐'],
    ['2026-07-24', '晚餐 熱炒', 1850, '小王', '喝了兩瓶啤酒'],
    ['2026-07-24', '便利商店', 320, '小明', ''],
    ['2026-07-25', '早餐', 260, '小華', ''],
    ['2026-07-25', '租機車', 1200, '小王', '三台'],
    ['2026-07-25', '午餐 海產', 2400, '阿美', ''],
    ['2026-07-25', '門票 遊樂園', 3600, '小明', '四人'],
    ['2026-07-25', '飲料', 220, '小華', ''],
    ['2026-07-25', '晚餐 燒肉', 3200, '小王', ''],
    ['2026-07-26', '早餐 豆漿', 180, '阿美', ''],
    ['2026-07-26', '伴手禮', 1650, '小明', '名產店'],
    ['2026-07-26', '午餐', 960, '小華', ''],
    ['2026-07-26', '加油', 800, '小王', ''],
  ],
};

(async () => {
  const browser = await chromium.launch({ channel: 'chrome' }); // 用系統 Chrome

  for (const scheme of ['light', 'dark']) {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 }, // iPhone 14 尺寸
      deviceScaleFactor: 3,
      colorScheme: scheme,
      isMobile: true,
      hasTouch: true,
    });
    const page = await context.newPage();

    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

    // 先進頁面，灌 localStorage，再重載
    await page.goto(`${BASE}/index.html`, { waitUntil: 'networkidle' });
    await page.evaluate((seed) => {
      const now = Date.now();
      const items = seed.items.map((r, i) => ({
        id: 'seed-' + i,
        date: r[0], item: r[1], amount: r[2], payer: r[3], note: r[4],
        hasPhoto: false,
        createdAt: new Date(now - (seed.items.length - i) * 60000).toISOString(),
      }));
      localStorage.setItem('te.items', JSON.stringify(items));
      localStorage.setItem('te.payers', JSON.stringify(seed.payers));
      localStorage.setItem('te.lastSync', new Date().toISOString());
    }, SEED);
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForTimeout(400);

    // 1) 記帳清單
    await page.screenshot({ path: `${OUT}/${scheme}-1-list.png` });

    // 2) 統計
    await page.click('.tab[data-page="stats"]');
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${OUT}/${scheme}-2-stats.png` });

    // 3) 新增表單
    await page.click('.tab[data-page="list"]');
    await page.waitForTimeout(200);
    await page.click('#fab');
    await page.waitForTimeout(500);
    await page.fill('#f-item', '纜車票');
    await page.fill('#f-amount', '1400');
    await page.screenshot({ path: `${OUT}/${scheme}-3-form.png` });

    // 4) 設定
    await page.click('#btn-cancel');
    await page.waitForTimeout(300);
    await page.click('.tab[data-page="settings"]');
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${OUT}/${scheme}-4-settings.png`, fullPage: true });

    console.log(`[${scheme}] 截圖完成${errors.length ? '，但有錯誤：' : '，無 JS 錯誤'}`);
    errors.forEach((e) => console.log('   ✗', e));

    await context.close();
  }

  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
