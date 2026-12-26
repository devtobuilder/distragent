// electron/make-icon.cjs — Generates crisp Distragent matte-charcoal icon (PNG + Windows ICO)
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crcBuf]);
}

function renderIconPng(size) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  const cx = size / 2;
  const cy = size / 2;
  const pad = size * 0.06;
  const rad = size * 0.22;

  // 3 syndicate nodes in a triangle + center hub
  const nodes = [
    { x: cx, y: size * 0.28, r: size * 0.085, col: [52, 211, 153] },   // emerald (Main)
    { x: size * 0.29, y: size * 0.69, r: size * 0.085, col: [56, 189, 248] }, // sky (Dell)
    { x: size * 0.71, y: size * 0.69, r: size * 0.085, col: [232, 121, 249] }, // fuchsia (Laptop)
  ];
  const hub = { x: cx, y: size * 0.53, r: size * 0.115 };

  function distToSeg(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1, dy = y2 - y1;
    const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / (dx * dx + dy * dy)));
    return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
  }

  for (let y = 0; y < size; y++) {
    const rowStart = y * (size * 4 + 1);
    raw[rowStart] = 0;
    for (let x = 0; x < size; x++) {
      // Signed distance to rounded rect
      const rx = Math.max(0, Math.abs(x - cx) - (cx - pad - rad));
      const ry = Math.max(0, Math.abs(y - cy) - (cy - pad - rad));
      const dRect = Math.hypot(rx, ry) - rad;
      const alphaBg = Math.max(0, Math.min(1, 0.5 - dRect));
      if (alphaBg <= 0) continue;

      // Dark charcoal gradient (#1b1b1b -> #111111)
      const grad = y / size;
      let r = 30 - grad * 12;
      let g = 30 - grad * 12;
      let b = 33 - grad * 12;

      // Subtle inner border ring
      if (dRect > -size * 0.022 && dRect < 0) {
        r += 26; g += 26; b += 30;
      }

      // Connecting lines between hub and 3 GPU nodes + triangle edges
      const lineW = size * 0.024;
      for (let i = 0; i < 3; i++) {
        const n1 = nodes[i];
        const n2 = nodes[(i + 1) % 3];
        const dHub = distToSeg(x, y, hub.x, hub.y, n1.x, n1.y);
        const dTri = distToSeg(x, y, n1.x, n1.y, n2.x, n2.y);
        if (dHub < lineW) {
          const a = Math.max(0, Math.min(1, (lineW - dHub) / 1.5)) * 0.78;
          r = r * (1 - a) + 235 * a;
          g = g * (1 - a) + 235 * a;
          b = b * (1 - a) + 240 * a;
        }
        if (dTri < lineW * 0.75) {
          const a = Math.max(0, Math.min(1, (lineW * 0.75 - dTri) / 1.5)) * 0.28;
          r = r * (1 - a) + 210 * a;
          g = g * (1 - a) + 210 * a;
          b = b * (1 - a) + 220 * a;
        }
      }

      // Center white hub
      const dh = Math.hypot(x - hub.x, y - hub.y);
      if (dh < hub.r + 1.5) {
        const a = Math.max(0, Math.min(1, hub.r + 0.5 - dh));
        r = r * (1 - a) + 250 * a;
        g = g * (1 - a) + 250 * a;
        b = b * (1 - a) + 250 * a;
      }

      // 3 colored GPU nodes
      for (const n of nodes) {
        const dn = Math.hypot(x - n.x, y - n.y);
        if (dn < n.r * 1.9) {
          const glow = Math.max(0, 1 - dn / (n.r * 1.9)) * 0.22;
          r = Math.min(255, r + n.col[0] * glow);
          g = Math.min(255, g + n.col[1] * glow);
          b = Math.min(255, b + n.col[2] * glow);
        }
        if (dn < n.r + 1.5) {
          const a = Math.max(0, Math.min(1, n.r + 0.5 - dn));
          r = r * (1 - a) + n.col[0] * a;
          g = g * (1 - a) + n.col[1] * a;
          b = b * (1 - a) + n.col[2] * a;
        }
      }

      const idx = rowStart + 1 + x * 4;
      raw[idx] = Math.max(0, Math.min(255, Math.round(r)));
      raw[idx + 1] = Math.max(0, Math.min(255, Math.round(g)));
      raw[idx + 2] = Math.max(0, Math.min(255, Math.round(b)));
      raw[idx + 3] = Math.round(alphaBg * 255);
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;

  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// Build multi-size PNG-embedded ICO (Vista+/Win10/Win11 standard)
function buildIco(pngBuffers, sizes) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(pngBuffers.length, 4);

  const entries = [];
  let offset = 6 + pngBuffers.length * 16;
  for (let i = 0; i < pngBuffers.length; i++) {
    const e = Buffer.alloc(16);
    const sz = sizes[i];
    e[0] = sz >= 256 ? 0 : sz;
    e[1] = sz >= 256 ? 0 : sz;
    e[2] = 0;
    e[3] = 0;
    e.writeUInt16LE(1, 4);
    e.writeUInt16LE(32, 6);
    e.writeUInt32LE(pngBuffers[i].length, 8);
    e.writeUInt32LE(offset, 12);
    offset += pngBuffers[i].length;
    entries.push(e);
  }
  return Buffer.concat([header, ...entries, ...pngBuffers]);
}

const outDir = __dirname;
const sizes = [16, 32, 48, 128, 256];
const pngs = sizes.map(renderIconPng);
fs.writeFileSync(path.join(outDir, 'icon.png'), pngs[pngs.length - 1]);
fs.writeFileSync(path.join(outDir, 'icon.ico'), buildIco(pngs, sizes));
console.log('[icon] Generated electron/icon.png (256x256) and electron/icon.ico (multi-res)');
