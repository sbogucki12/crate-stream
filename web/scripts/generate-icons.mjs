#!/usr/bin/env node
/**
 * Generates the PWA's PNG icons (Android "Install app" needs raster icons)
 * from the same geometry as public/icon.svg. Zero dependencies: shapes are
 * rasterised with 4x4 supersampling and written with node:zlib.
 *
 *   node web/scripts/generate-icons.mjs
 *
 * Outputs (committed): icon-192.png, icon-512.png, icon-maskable-512.png.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../public');

const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const OBSIDIAN = hex('#08090b');
const DISC = hex('#0b0c0f');
const LINE = hex('#232733');
const GROOVE = hex('#151820');
const CYAN = hex('#36e2d8');
const AMBER = hex('#ffb347');

/**
 * Colour at unit coords (u, v in 0..1) or null for transparent.
 * `scale` shrinks the disc (maskable icons keep it inside the 80% safe zone).
 */
function sample(u, v, { rounded, scale }) {
  const x = (u - 0.5) * 512;
  const y = (v - 0.5) * 512;
  // Background: rounded square (radius 96/512) or full bleed.
  if (rounded) {
    const r = 96;
    const qx = Math.abs(x) - (256 - r);
    const qy = Math.abs(y) - (256 - r);
    if (qx > 0 && qy > 0 && Math.hypot(qx, qy) > r) return null;
  }
  const d = Math.hypot(x, y) / scale;
  // Geometry mirrors icon.svg (radii in the 512 box).
  if (d <= 40) return AMBER; // label
  if (d > 40 && d <= 58) return DISC;
  if (d > 108 && d <= 128) return CYAN; // ring
  if (d <= 200) {
    if (d > 150 && d <= 158) return GROOVE;
    if (d > 176 && d <= 182) return GROOVE;
    return DISC;
  }
  if (d <= 208) return LINE; // rim
  return OBSIDIAN;
}

function render(size, opts) {
  const SS = 4;
  const rows = [];
  for (let py = 0; py < size; py++) {
    const row = Buffer.alloc(1 + size * 4); // filter byte 0 + RGBA
    for (let px = 0; px < size; px++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const c = sample((px + (sx + 0.5) / SS) / size, (py + (sy + 0.5) / SS) / size, opts);
          if (!c) continue;
          r += c[0]; g += c[1]; b += c[2]; a += 255;
        }
      }
      const n = SS * SS;
      const cov = a / 255;
      const o = 1 + px * 4;
      if (cov) {
        row[o] = Math.round(r / cov);
        row[o + 1] = Math.round(g / cov);
        row[o + 2] = Math.round(b / cov);
      }
      row[o + 3] = Math.round(a / n);
    }
    rows.push(row);
  }
  return png(size, size, Buffer.concat(rows));
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
function png(w, h, raw) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const targets = [
  ['icon-192.png', 192, { rounded: true, scale: 1.15 }],
  ['icon-512.png', 512, { rounded: true, scale: 1.15 }],
  // Maskable: full-bleed background, disc well inside the 80% safe circle.
  ['icon-maskable-512.png', 512, { rounded: false, scale: 0.95 }],
];
for (const [name, size, opts] of targets) {
  fs.writeFileSync(path.join(OUT, name), render(size, opts));
  console.log(`wrote public/${name}`);
}
