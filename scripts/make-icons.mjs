// Ustvari PNG ikone (strela) brez zunanjih paketov:  node scripts/make-icons.mjs
import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const BOLT = [[290, 60], [150, 290], [245, 290], [210, 452], [362, 210], [265, 210]]; // v enotah 512
const BG = [0x0b, 0x0d, 0x10, 255];
const YELLOW = [0xff, 0xd2, 0x4a, 255];
const WHITE = [255, 255, 255, 255];

function inside(x, y, poly) {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}

function render(size, { bg, fg, scale = 1 }) {
  const px = Buffer.alloc(size * size * 4);
  const k = size / 512, ss = 4;
  // središče strele ~ (256,256); skaliraj okoli središča
  const poly = BOLT.map(([x, y]) => [(256 + (x - 256) * scale) * k, (256 + (y - 256) * scale) * k]);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let cov = 0;
    for (let sy = 0; sy < ss; sy++) for (let sx = 0; sx < ss; sx++)
      if (inside(x + (sx + 0.5) / ss, y + (sy + 0.5) / ss, poly)) cov++;
    const a = cov / (ss * ss), o = (y * size + x) * 4;
    const b = bg || [0, 0, 0, 0];
    for (let c = 0; c < 3; c++) px[o + c] = Math.round(fg[c] * a + b[c] * (1 - a));
    px[o + 3] = bg ? 255 : Math.round(255 * a);
  }
  return png(size, px);
}

const CRC = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
const crc32 = buf => { let c = -1; for (const b of buf) c = CRC[(c ^ b) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(size, px) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; // 8 bit RGBA
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) px.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

const out = new URL('../assets/', import.meta.url);
const files = {
  'icon.png': render(1024, { bg: BG, fg: YELLOW }),
  'android-icon-foreground.png': render(1024, { fg: YELLOW, scale: 0.6 }),
  'android-icon-background.png': render(1024, { bg: BG, fg: BG }),
  'android-icon-monochrome.png': render(1024, { fg: WHITE, scale: 0.6 }),
  'favicon.png': render(48, { bg: BG, fg: YELLOW }),
};
for (const [name, buf] of Object.entries(files)) writeFileSync(new URL(name, out), buf);
console.log('Ikone:', Object.keys(files).join(', '));
