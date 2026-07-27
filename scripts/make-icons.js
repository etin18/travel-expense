/**
 * 產生 PWA 圖示（不依賴任何套件，純 Node 手寫 PNG）
 * 執行：node scripts/make-icons.js
 *
 * 圖案：藍底 + 白色收據，收據上有三條橫線。
 * 內容都落在中心安全區內，所以可以當 maskable icon 用。
 */

const zlib = require('zlib');
const fs = require('fs');
const path = require('path');

const BG = [0x2a, 0x78, 0xd6]; // 主色藍（與 App 的 --series-1 一致）
const FG = [0xff, 0xff, 0xff]; // 收據白

/* ---------- PNG 編碼 ---------- */

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

/** pixels: Buffer，size*size*4 的 RGBA */
function encodePng(size, pixels) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;  // bit depth
  ihdr[9] = 6;  // color type: RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  // 每條掃描線前面加一個 filter byte（0 = None）
  const stride = size * 4;
  const raw = Buffer.alloc((stride + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (stride + 1)] = 0;
    pixels.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }

  return Buffer.concat([
    signature,
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/* ---------- 圖案 ---------- */

/**
 * 回傳 (x, y) 這個點是不是落在收據形狀內。
 * 座標都用畫布比例表示，所以任何尺寸都畫得出同一個圖案。
 */
function isReceipt(px, py, S) {
  const x0 = 0.29 * S, x1 = 0.71 * S;
  const yTop = 0.23 * S, yBody = 0.68 * S;

  if (px < x0 || px > x1) return false;
  if (py < yTop) return false;

  if (py <= yBody) return true;

  // 底部鋸齒：三角波，往下最多再吃 0.06*S
  const waveLen = (x1 - x0) / 4;
  const phase = ((px - x0) % waveLen) / waveLen;      // 0..1
  const tri = phase < 0.5 ? phase * 2 : (1 - phase) * 2; // 0..1..0
  return py <= yBody + tri * 0.06 * S;
}

/** 收據上的三條橫線（畫成背景色，看起來像鏤空的字） */
function isTextLine(px, py, S) {
  const lines = [
    { y: 0.34 * S, w: 0.30 * S },
    { y: 0.435 * S, w: 0.30 * S },
    { y: 0.53 * S, w: 0.17 * S },
  ];
  const xStart = 0.35 * S;
  const thickness = 0.045 * S;

  for (const line of lines) {
    if (py >= line.y && py <= line.y + thickness &&
        px >= xStart && px <= xStart + line.w) {
      return true;
    }
  }
  return false;
}

function render(size) {
  const pixels = Buffer.alloc(size * size * 4);
  const SS = 3; // 每軸 3x 超取樣，邊緣才不會鋸齒

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let hits = 0;
      const total = SS * SS;

      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const px = x + (sx + 0.5) / SS;
          const py = y + (sy + 0.5) / SS;
          if (isReceipt(px, py, size) && !isTextLine(px, py, size)) hits++;
        }
      }

      const t = hits / total; // 0 = 純背景，1 = 純收據
      const i = (y * size + x) * 4;
      pixels[i]     = Math.round(BG[0] + (FG[0] - BG[0]) * t);
      pixels[i + 1] = Math.round(BG[1] + (FG[1] - BG[1]) * t);
      pixels[i + 2] = Math.round(BG[2] + (FG[2] - BG[2]) * t);
      pixels[i + 3] = 255;
    }
  }
  return pixels;
}

/* ---------- 輸出 ---------- */

const outDir = path.join(__dirname, '..', 'www', 'icons');
fs.mkdirSync(outDir, { recursive: true });

for (const size of [180, 192, 512]) {
  const file = path.join(outDir, `icon-${size}.png`);
  fs.writeFileSync(file, encodePng(size, render(size)));
  console.log(`已產生 ${path.relative(process.cwd(), file)}  (${size}x${size})`);
}
