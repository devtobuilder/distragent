// server/engine/Creative-Tools.cjs — 100% Local Game-Dev Creative Asset Generation Tools
// 1. generate_3d_glb: Real binary glTF 2.0 (.glb) 3D models from presets or parametric PBR primitive parts
// 2. generate_sfx_wav: Procedural 24kHz 16-bit PCM .wav game sound effects (engine, nitro, skid, UI, impact, etc.)
// 3. generate_voice_asset: Studio-grade game announcer / NPC .wav voiceovers via Laptop CUDA Kokoro-82M TTS
// 4. generate_texture_png: Procedural tileable PNG game textures (asphalt, grass, neon grid, carbon, checker, sky, brick, wood, etc.)

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const voice = require('../voice.cjs');

function safeOutPath(cwd, relPath) {
  const base = path.resolve(cwd);
  const full = path.resolve(base, relPath);
  if (!full.toLowerCase().startsWith(base.toLowerCase())) {
    throw new Error(`Output path escapes project directory: ${relPath}`);
  }
  fs.mkdirSync(path.dirname(full), { recursive: true });
  return full;
}

// ============================================================================
// 1. REAL BINARY glTF 2.0 (.glb) 3D MODEL GENERATOR (Three.js / Godot / Blender)
// ============================================================================
function parseHexColor(hex = '#cccccc') {
  const s = String(hex || '#cccccc').replace('#', '').trim();
  const v = s.length === 3
    ? s.split('').map(c => parseInt(c + c, 16))
    : [parseInt(s.slice(0, 2), 16), parseInt(s.slice(2, 4), 16), parseInt(s.slice(4, 6), 16)];
  return v.map(n => Number.isFinite(n) ? Math.pow(n / 255, 2.2) : 0.7); // sRGB -> linear
}

function buildBoxGeometry() {
  // 24 verts (flat shaded normals per face)
  const faces = [
    { n: [0, 0, 1],  v: [[-0.5,-0.5,0.5],[0.5,-0.5,0.5],[0.5,0.5,0.5],[-0.5,0.5,0.5]] },
    { n: [0, 0, -1], v: [[0.5,-0.5,-0.5],[-0.5,-0.5,-0.5],[-0.5,0.5,-0.5],[0.5,0.5,-0.5]] },
    { n: [0, 1, 0],  v: [[-0.5,0.5,0.5],[0.5,0.5,0.5],[0.5,0.5,-0.5],[-0.5,0.5,-0.5]] },
    { n: [0, -1, 0], v: [[-0.5,-0.5,-0.5],[0.5,-0.5,-0.5],[0.5,-0.5,0.5],[-0.5,-0.5,0.5]] },
    { n: [1, 0, 0],  v: [[0.5,-0.5,0.5],[0.5,-0.5,-0.5],[0.5,0.5,-0.5],[0.5,0.5,0.5]] },
    { n: [-1, 0, 0], v: [[-0.5,-0.5,-0.5],[-0.5,-0.5,0.5],[-0.5,0.5,0.5],[-0.5,0.5,-0.5]] },
  ];
  const pos = [], norm = [], idx = [];
  for (const f of faces) {
    const base = pos.length / 3;
    for (const p of f.v) { pos.push(...p); norm.push(...f.n); }
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  return { pos, norm, idx };
}

function buildCylinderGeometry(topR = 0.5, botR = 0.5, segs = 12) {
  const pos = [], norm = [], idx = [];
  const pushTri = (a, b, c) => {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz) || 1;
    nx /= len; ny /= len; nz /= len;
    const base = pos.length / 3;
    pos.push(...a, ...b, ...c);
    norm.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
    idx.push(base, base + 1, base + 2);
  };
  for (let i = 0; i < segs; i++) {
    const a0 = (i / segs) * Math.PI * 2;
    const a1 = ((i + 1) / segs) * Math.PI * 2;
    const c0 = Math.cos(a0), s0 = Math.sin(a0);
    const c1 = Math.cos(a1), s1 = Math.sin(a1);
    const b0 = [botR * c0, -0.5, botR * s0], b1 = [botR * c1, -0.5, botR * s1];
    const t0 = [topR * c0,  0.5, topR * s0], t1 = [topR * c1,  0.5, topR * s1];
    if (botR > 0.001) pushTri([0, -0.5, 0], b0, b1);
    if (topR > 0.001) pushTri([0, 0.5, 0], t1, t0);
    if (topR > 0.001) {
      pushTri(b0, t0, t1);
      pushTri(b0, t1, b1);
    } else {
      pushTri(b0, [0, 0.5, 0], b1);
    }
  }
  return { pos, norm, idx };
}

function buildSphereGeometry(rings = 8, segs = 12) {
  const pos = [], norm = [], idx = [];
  for (let r = 0; r <= rings; r++) {
    const v = r / rings;
    const phi = v * Math.PI;
    for (let s = 0; s <= segs; s++) {
      const u = s / segs;
      const theta = u * Math.PI * 2;
      const nx = Math.sin(phi) * Math.cos(theta);
      const ny = Math.cos(phi);
      const nz = Math.sin(phi) * Math.sin(theta);
      pos.push(nx * 0.5, ny * 0.5, nz * 0.5);
      norm.push(nx, ny, nz);
    }
  }
  const stride = segs + 1;
  for (let r = 0; r < rings; r++) {
    for (let s = 0; s < segs; s++) {
      const a = r * stride + s;
      const b = a + stride;
      idx.push(a, b, a + 1, a + 1, b, b + 1);
    }
  }
  return { pos, norm, idx };
}

function buildWedgeGeometry() {
  // Sloped ramp/windshield prism
  const pos = [], norm = [], idx = [];
  const pushTri = (a, b, c) => {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz) || 1;
    nx /= len; ny /= len; nz /= len;
    const base = pos.length / 3;
    pos.push(...a, ...b, ...c);
    norm.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
    idx.push(base, base + 1, base + 2);
  };
  const fl = [-0.5, -0.5,  0.5], fr = [0.5, -0.5,  0.5];
  const bl = [-0.5, -0.5, -0.5], br = [0.5, -0.5, -0.5];
  const tl = [-0.5,  0.5, -0.5], tr = [0.5,  0.5, -0.5];
  pushTri(bl, br, fr); pushTri(bl, fr, fl); // bottom
  pushTri(br, bl, tl); pushTri(br, tl, tr); // back
  pushTri(fl, fr, tr); pushTri(fl, tr, tl); // slope
  pushTri(bl, fl, tl); // left
  pushTri(fr, br, tr); // right
  return { pos, norm, idx };
}

function transformGeom(geom, part) {
  const [px, py, pz] = part.pos || [0, 0, 0];
  const [rx, ry, rz] = (part.rot || [0, 0, 0]).map(a => Number(a) || 0);
  const [sx, sy, sz] = part.scale || [1, 1, 1];
  const cx = Math.cos(rx), srx = Math.sin(rx);
  const cy = Math.cos(ry), sry = Math.sin(ry);
  const cz = Math.cos(rz), srz = Math.sin(rz);

  const rotVec = (x, y, z) => {
    // XYZ Euler
    const y1 = y * cx - z * srx, z1 = y * srx + z * cx;
    const x2 = x * cy + z1 * sry, z2 = -x * sry + z1 * cy;
    const x3 = x2 * cz - y1 * srz, y3 = x2 * srz + y1 * cz;
    return [x3, y3, z2];
  };

  const pos = [], norm = [];
  for (let i = 0; i < geom.pos.length; i += 3) {
    const [x, y, z] = rotVec(geom.pos[i] * sx, geom.pos[i + 1] * sy, geom.pos[i + 2] * sz);
    pos.push(x + px, y + py, z + pz);
    const [nx, ny, nz] = rotVec(geom.norm[i], geom.norm[i + 1], geom.norm[i + 2]);
    const nl = Math.hypot(nx, ny, nz) || 1;
    norm.push(nx / nl, ny / nl, nz / nl);
  }
  return { pos, norm, idx: geom.idx };
}

const MODEL_PRESETS = {
  sports_car: (col = '#e63946') => [
    { type: 'box', pos: [0, 0.42, 0], scale: [1.9, 0.45, 4.3], color: col, metallic: 0.45, roughness: 0.3 },
    { type: 'wedge', pos: [0, 0.72, 1.45], scale: [1.7, 0.28, 1.3], color: col, metallic: 0.45, roughness: 0.3 },
    { type: 'box', pos: [0, 0.88, -0.25], scale: [1.48, 0.48, 1.85], color: '#1b263b', metallic: 0.7, roughness: 0.15 },
    { type: 'box', pos: [0, 0.96, -1.92], scale: [1.85, 0.08, 0.42], color: '#111111', metallic: 0.3, roughness: 0.5 },
    { type: 'box', pos: [-0.65, 0.76, -1.9], scale: [0.1, 0.35, 0.18], color: '#111111' },
    { type: 'box', pos: [0.65, 0.76, -1.9], scale: [0.1, 0.35, 0.18], color: '#111111' },
    { type: 'cylinder', pos: [-0.98, 0.34, 1.3], rot: [0, 0, Math.PI / 2], scale: [0.68, 0.32, 0.68], color: '#1a1a1a', roughness: 0.85 },
    { type: 'cylinder', pos: [0.98, 0.34, 1.3], rot: [0, 0, Math.PI / 2], scale: [0.68, 0.32, 0.68], color: '#1a1a1a', roughness: 0.85 },
    { type: 'cylinder', pos: [-0.98, 0.34, -1.3], rot: [0, 0, Math.PI / 2], scale: [0.68, 0.36, 0.68], color: '#1a1a1a', roughness: 0.85 },
    { type: 'cylinder', pos: [0.98, 0.34, -1.3], rot: [0, 0, Math.PI / 2], scale: [0.68, 0.36, 0.68], color: '#1a1a1a', roughness: 0.85 },
    { type: 'box', pos: [0, 0.48, 2.16], scale: [1.6, 0.12, 0.06], color: '#fff3b0', roughness: 0.1 },
    { type: 'box', pos: [0, 0.48, -2.16], scale: [1.65, 0.12, 0.06], color: '#ff2a2a', roughness: 0.1 },
  ],
  pine_tree: (col = '#2d6a4f') => [
    { type: 'cylinder', pos: [0, 0.9, 0], scale: [0.55, 1.8, 0.55], color: '#6c4932', roughness: 0.9 },
    { type: 'cone', pos: [0, 2.6, 0], scale: [2.6, 2.4, 2.6], color: col, roughness: 0.85 },
    { type: 'cone', pos: [0, 4.1, 0], scale: [2.0, 2.1, 2.0], color: '#40916c', roughness: 0.85 },
    { type: 'cone', pos: [0, 5.4, 0], scale: [1.3, 1.7, 1.3], color: '#52b788', roughness: 0.85 },
  ],
  lowpoly_rock: (col = '#6c757d') => [
    { type: 'sphere', pos: [0, 0.55, 0], scale: [2.2, 1.35, 1.8], color: col, roughness: 0.92 },
    { type: 'sphere', pos: [0.7, 0.35, 0.45], scale: [1.1, 0.85, 1.0], color: '#5a6268', roughness: 0.92 },
  ],
  arch_gate: (col = '#00b4d8') => [
    { type: 'box', pos: [-7.5, 3.8, 0], scale: [0.9, 7.6, 0.9], color: '#2b2d42', metallic: 0.5 },
    { type: 'box', pos: [7.5, 3.8, 0], scale: [0.9, 7.6, 0.9], color: '#2b2d42', metallic: 0.5 },
    { type: 'box', pos: [0, 7.4, 0], scale: [16.2, 1.3, 1.1], color: '#1b1d2b', metallic: 0.4 },
    { type: 'box', pos: [0, 7.4, 0.58], scale: [14.5, 0.45, 0.12], color: col, roughness: 0.2 },
  ],
  grandstand: (col = '#e63946') => [
    { type: 'box', pos: [0, 0.6, 0], scale: [16, 1.2, 6], color: '#495057', roughness: 0.85 },
    { type: 'box', pos: [0, 1.6, -1.0], scale: [16, 1.0, 4], color: '#6c757d', roughness: 0.85 },
    { type: 'box', pos: [0, 2.6, -2.0], scale: [16, 1.0, 2], color: '#8d99ae', roughness: 0.85 },
    { type: 'box', pos: [0, 5.4, -0.8], scale: [16.6, 0.3, 6.8], color: col, metallic: 0.3 },
    { type: 'box', pos: [-7.5, 3.0, -2.6], scale: [0.4, 5.2, 0.4], color: '#2b2d42' },
    { type: 'box', pos: [7.5, 3.0, -2.6], scale: [0.4, 5.2, 0.4], color: '#2b2d42' },
  ],
  crate: (col = '#bc6c25') => [
    { type: 'box', pos: [0, 0.5, 0], scale: [1, 1, 1], color: col, roughness: 0.85 },
    { type: 'box', pos: [0, 0.5, 0], scale: [1.04, 0.14, 1.04], color: '#6c4932', roughness: 0.9 },
  ],
  trophy: (col = '#ffd166') => [
    { type: 'box', pos: [0, 0.15, 0], scale: [0.7, 0.3, 0.7], color: '#2b2d42', roughness: 0.4 },
    { type: 'cylinder', pos: [0, 0.6, 0], scale: [0.22, 0.6, 0.22], color: col, metallic: 0.9, roughness: 0.2 },
    { type: 'cylinder', pos: [0, 1.2, 0], scale: [0.75, 0.7, 0.75], color: col, metallic: 0.9, roughness: 0.18 },
  ],
};

function generate3dGlb(cwd, { outputPath, preset, color, parts }) {
  const out = safeOutPath(cwd, outputPath || `assets/models/${preset || 'model'}.glb`);
  let partList = Array.isArray(parts) && parts.length > 0 ? parts : null;
  if (!partList) {
    const fn = MODEL_PRESETS[String(preset || 'sports_car').toLowerCase()] || MODEL_PRESETS.sports_car;
    partList = fn(color);
  }

  const binChunks = [];
  let byteOffset = 0;
  const bufferViews = [];
  const accessors = [];
  const materials = [];
  const primitives = [];

  const appendBuf = (typedArr, target) => {
    const raw = Buffer.from(typedArr.buffer, typedArr.byteOffset, typedArr.byteLength);
    const pad = (4 - (raw.length % 4)) % 4;
    const padded = pad ? Buffer.concat([raw, Buffer.alloc(pad)]) : raw;
    const bvIndex = bufferViews.length;
    bufferViews.push({ buffer: 0, byteOffset, byteLength: raw.length, ...(target ? { target } : {}) });
    binChunks.push(padded);
    byteOffset += padded.length;
    return bvIndex;
  };

  for (let i = 0; i < partList.length; i++) {
    const p = partList[i];
    const t = String(p.type || 'box').toLowerCase();
    const baseGeom = t === 'cylinder'
      ? buildCylinderGeometry(0.5, 0.5, 12)
      : t === 'cone'
      ? buildCylinderGeometry(0, 0.5, 12)
      : t === 'sphere'
      ? buildSphereGeometry(7, 10)
      : t === 'wedge' || t === 'prism'
      ? buildWedgeGeometry()
      : buildBoxGeometry();
    const g = transformGeom(baseGeom, p);

    const posArr = new Float32Array(g.pos);
    const normArr = new Float32Array(g.norm);
    const idxArr = new Uint16Array(g.idx);

    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (let k = 0; k < posArr.length; k += 3) {
      for (let a = 0; a < 3; a++) {
        if (posArr[k + a] < min[a]) min[a] = posArr[k + a];
        if (posArr[k + a] > max[a]) max[a] = posArr[k + a];
      }
    }

    const bvPos = appendBuf(posArr, 34962);
    const bvNorm = appendBuf(normArr, 34962);
    const bvIdx = appendBuf(idxArr, 34963);

    const accPos = accessors.length;
    accessors.push({ bufferView: bvPos, componentType: 5126, count: posArr.length / 3, type: 'VEC3', min, max });
    const accNorm = accessors.length;
    accessors.push({ bufferView: bvNorm, componentType: 5126, count: normArr.length / 3, type: 'VEC3' });
    const accIdx = accessors.length;
    accessors.push({ bufferView: bvIdx, componentType: 5123, count: idxArr.length, type: 'SCALAR' });

    const [r, gr, b] = parseHexColor(p.color || color || '#cccccc');
    const matIdx = materials.length;
    materials.push({
      name: `mat_${i}`,
      pbrMetallicRoughness: {
        baseColorFactor: [r, gr, b, 1],
        metallicFactor: p.metallic ?? 0.15,
        roughnessFactor: p.roughness ?? 0.65,
      },
    });

    primitives.push({
      attributes: { POSITION: accPos, NORMAL: accNorm },
      indices: accIdx,
      material: matIdx,
    });
  }

  const binBuf = Buffer.concat(binChunks);
  const gltf = {
    asset: { version: '2.0', generator: 'Distragent Creative-Tools 1.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name: preset || 'DistragentModel' }],
    meshes: [{ name: preset || 'DistragentModel', primitives }],
    materials,
    accessors,
    bufferViews,
    buffers: [{ byteLength: binBuf.length }],
  };

  let jsonBuf = Buffer.from(JSON.stringify(gltf), 'utf8');
  const jsonPad = (4 - (jsonBuf.length % 4)) % 4;
  if (jsonPad) jsonBuf = Buffer.concat([jsonBuf, Buffer.alloc(jsonPad, 0x20)]);

  const totalLen = 12 + 8 + jsonBuf.length + 8 + binBuf.length;
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0); // 'glTF'
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(totalLen, 8);

  const jsonHdr = Buffer.alloc(8);
  jsonHdr.writeUInt32LE(jsonBuf.length, 0);
  jsonHdr.writeUInt32LE(0x4e4f534a, 4); // 'JSON'

  const binHdr = Buffer.alloc(8);
  binHdr.writeUInt32LE(binBuf.length, 0);
  binHdr.writeUInt32LE(0x004e4942, 4); // 'BIN\0'

  const glb = Buffer.concat([header, jsonHdr, jsonBuf, binHdr, binBuf]);
  fs.writeFileSync(out, glb);
  return {
    ok: true,
    path: path.relative(cwd, out).replace(/\\/g, '/'),
    bytes: glb.length,
    parts: partList.length,
    preset: preset || 'custom',
  };
}

// ============================================================================
// 2. PROCEDURAL 16-BIT PCM .WAV GAME SFX SYNTHESIZER
// ============================================================================
function encodeWav16(samples, sampleRate = 24000) {
  const buf = Buffer.alloc(44 + samples.length * 2);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + samples.length * 2, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(samples.length * 2, 40);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    buf.writeInt16LE(s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff), 44 + i * 2);
  }
  return buf;
}

function generateSfxWav(cwd, { outputPath, preset = 'ui_click', durationSec, freqStart, freqEnd, fadeOutSec, fadeInSec, volume = 1.0, decay }) {
  const sr = 24000;
  const p = String(preset || 'ui_click').toLowerCase();
  const defaultDurs = {
    engine_loop: 2.0, nitro_boost: 1.4, tire_skid: 1.0, countdown_beep: 0.25,
    countdown_go: 0.6, ui_click: 0.08, pickup_chime: 0.45, crash_impact: 0.55,
    laser: 0.28, explosion: 1.4, victory_fanfare: 1.3,
  };
  const dur = Math.max(0.05, Math.min(8.0, Number(durationSec) || defaultDurs[p] || 0.5));
  const n = Math.floor(sr * dur);
  const samples = new Float32Array(n);
  const vol = Math.max(0.05, Math.min(1.5, Number(volume) || 1.0));
  const decayRate = Number(decay) > 0 ? Number(decay) : null;
  let phase = 0, phase2 = 0, lp = 0;
  let seed = 1337;
  const rand = () => { seed = (seed * 16807) % 2147483647; return (seed / 1073741823.5) - 1; };

  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const u = i / Math.max(1, n - 1);
    let val = 0;

    if (p === 'engine_loop') {
      const f = (Number(freqStart) || 72) + Math.sin(u * Math.PI * 2) * 3;
      phase += (f / sr) * Math.PI * 2;
      phase2 += ((f * 1.995) / sr) * Math.PI * 2;
      const saw = ((phase / Math.PI) % 2) - 1;
      const sub = Math.sin(phase * 0.5);
      const harm = Math.sin(phase2) * 0.35;
      lp += 0.14 * ((saw * 0.45 + sub * 0.45 + harm) - lp);
      val = lp * 0.85;
    } else if (p === 'nitro_boost') {
      const f = (Number(freqStart) || 140) + u * ((Number(freqEnd) || 660) - (Number(freqStart) || 140));
      phase += (f / sr) * Math.PI * 2;
      const env = Math.sin(Math.min(1, u * 6) * Math.PI * 0.5) * Math.pow(1 - u, 1.35);
      lp += 0.22 * (rand() - lp);
      val = (Math.sin(phase) * 0.35 + lp * 0.9) * env;
    } else if (p === 'tire_skid') {
      const env = Math.min(1, u * 12) * Math.min(1, (1 - u) * 8);
      const screech = Math.sin(t * 2 * Math.PI * (980 + Math.sin(t * 28) * 65)) * 0.28;
      lp += 0.38 * (rand() - lp);
      val = (lp * 0.55 + screech) * env * 0.75;
    } else if (p === 'countdown_beep') {
      const env = Math.exp(-u * (decayRate || 6)) * (1 - u);
      val = Math.sin(t * 2 * Math.PI * (Number(freqStart) || 520)) * env * 0.75;
    } else if (p === 'countdown_go') {
      const env = Math.exp(-u * (decayRate || 3.5)) * (1 - u);
      val = (Math.sin(t * 2 * Math.PI * 880) * 0.55 + Math.sin(t * 2 * Math.PI * 1320) * 0.35) * env;
    } else if (p === 'pickup_chime') {
      const f = u < 0.35 ? 660 : (u < 0.7 ? 880 : 1320);
      const env = Math.exp(-u * (decayRate || 4.2)) * (1 - u);
      val = (Math.sin(t * 2 * Math.PI * f) * 0.6 + Math.sin(t * 2 * Math.PI * f * 2) * 0.2) * env;
    } else if (p === 'crash_impact' || p === 'explosion') {
      const rate = decayRate || (p === 'explosion' ? 4.8 : 7.5);
      const env = Math.exp(-u * rate) * Math.pow(1 - u, 1.5);
      const baseFreq = Number(freqStart) || (p === 'explosion' ? 110 : 95);
      const endFreq = Number(freqEnd) || 28;
      const thump = Math.sin(t * 2 * Math.PI * (baseFreq + (endFreq - baseFreq) * u)) * 0.72;
      lp += (p === 'explosion' ? 0.12 : 0.3) * (rand() - lp);
      val = (thump + lp * 1.15) * env * 0.92;
    } else if (p === 'laser') {
      const f = (Number(freqStart) || 1200) * Math.pow(0.15, u);
      phase += (f / sr) * Math.PI * 2;
      val = Math.sin(phase) * Math.pow(1 - u, 1.2) * 0.75;
    } else if (p === 'victory_fanfare') {
      const notes = [523.25, 659.25, 783.99, 1046.5];
      const idxNote = Math.min(notes.length - 1, Math.floor(u * notes.length));
      const f = notes[idxNote];
      const localU = (u * notes.length) % 1;
      const env = Math.exp(-localU * 2.6) * (1 - u);
      val = (Math.sin(t * 2 * Math.PI * f) * 0.55 + Math.sin(t * 2 * Math.PI * f * 1.5) * 0.25) * env;
    } else {
      const f0 = Number(freqStart) || 900;
      const f1 = Number(freqEnd) || 420;
      const f = f0 + (f1 - f0) * u;
      phase += (f / sr) * Math.PI * 2;
      val = Math.sin(phase) * Math.exp(-u * (decayRate || 9)) * (1 - u) * 0.7;
    }
    samples[i] = val * vol;
  }

  // Apply smooth fade-in (anti-click) & guaranteed smooth fade-out to EXACT 0.0 for all non-loop SFX
  if (p !== 'engine_loop') {
    const fiSec = Math.max(0.002, Math.min(dur * 0.25, Number(fadeInSec) || 0.005));
    const foSec = Math.max(0.04, Math.min(dur * 0.85, Number(fadeOutSec) || Math.min(0.45, dur * 0.35)));
    const fiSamples = Math.min(n, Math.floor(fiSec * sr));
    const foSamples = Math.min(n, Math.floor(foSec * sr));
    for (let i = 0; i < fiSamples; i++) {
      samples[i] *= i / Math.max(1, fiSamples);
    }
    const foStart = n - foSamples;
    for (let i = 0; i < foSamples; i++) {
      // Smooth raised-cosine fade to exact 0.0 at final sample
      const frac = i / Math.max(1, foSamples - 1);
      const gain = 0.5 * (1 + Math.cos(Math.PI * frac));
      samples[foStart + i] *= gain;
    }
    if (n > 0) samples[n - 1] = 0;
  }

  const out = safeOutPath(cwd, outputPath || `assets/audio/${p}.wav`);
  const wav = encodeWav16(samples, sr);
  fs.writeFileSync(out, wav);
  return {
    ok: true,
    path: path.relative(cwd, out).replace(/\\/g, '/'),
    bytes: wav.length,
    durationSec: dur,
    preset: p,
    endsAtZero: p !== 'engine_loop',
  };
}

// ============================================================================
// 3. LOCAL NEURAL VOICE ASSET GENERATOR (Kokoro-82M on Laptop RTX 2070 GPU!)
// ============================================================================
async function generateVoiceAsset(cwd, { text, outputPath, voiceId = 'am_michael', speed = 1.0 }) {
  if (!text || !String(text).trim()) throw new Error('text is required for generate_voice_asset');
  const out = safeOutPath(cwd, outputPath || `assets/audio/voice_${Date.now().toString(36)}.wav`);
  const r = await voice.synthesizeSpeech(String(text), voiceId, Number(speed) || 1.0);
  fs.writeFileSync(out, r.wav);
  return {
    ok: true,
    path: path.relative(cwd, out).replace(/\\/g, '/'),
    bytes: r.wav.length,
    voice: r.voice,
    engine: r.engine,
    ms: r.ms,
  };
}

// ============================================================================
// 4. PROCEDURAL SEAMLESS PNG GAME TEXTURE GENERATOR (Zero external deps!)
// ============================================================================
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
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}
function encodeRgbaPng(rgba, width, height) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0;
    rgba.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 6 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}
function hash2(x, y) {
  let n = Math.imul(x, 374761393) + Math.imul(y, 668265263);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}

function generateTexturePng(cwd, { outputPath, preset = 'asphalt_road', size = 256, primaryColor, accentColor }) {
  const sz = Math.max(64, Math.min(1024, Number(size) || 256));
  const p = String(preset || 'asphalt_road').toLowerCase();
  const rgba = Buffer.alloc(sz * sz * 4);
  const parseRgb = (hex, fb) => {
    if (!hex) return fb;
    const s = String(hex).replace('#', '');
    if (s.length !== 6) return fb;
    return [parseInt(s.slice(0, 2), 16), parseInt(s.slice(2, 4), 16), parseInt(s.slice(4, 6), 16)];
  };
  const c1 = parseRgb(primaryColor, [38, 40, 46]);
  const c2 = parseRgb(accentColor, [56, 189, 248]);

  for (let y = 0; y < sz; y++) {
    for (let x = 0; x < sz; x++) {
      const u = x / sz, v = y / sz;
      const n = hash2(x, y);
      let r = c1[0], g = c1[1], b = c1[2], a = 255;

      if (p === 'asphalt_road') {
        const grain = (n - 0.5) * 26;
        r = 42 + grain; g = 44 + grain; b = 50 + grain;
        // Rumble curbs on left/right edges + center dashed line
        if (u < 0.06 || u > 0.94) {
          const stripe = Math.floor(v * 8) % 2 === 0;
          r = stripe ? 215 : 235; g = stripe ? 45 : 235; b = stripe ? 45 : 235;
        } else if (Math.abs(u - 0.5) < 0.018 && (v * 4) % 1 < 0.55) {
          r = 242; g = 210; b = 60;
        }
      } else if (p === 'grass_terrain') {
        const wave = Math.sin(u * Math.PI * 8) * Math.cos(v * Math.PI * 8) * 14;
        const blade = (n - 0.5) * 32;
        r = 46 + wave * 0.4 + blade * 0.5;
        g = 112 + wave + blade;
        b = 44 + blade * 0.4;
      } else if (p === 'checker_flag') {
        const chk = (Math.floor(u * 8) + Math.floor(v * 8)) % 2 === 0;
        r = g = b = chk ? 245 : 22;
      } else if (p === 'neon_grid') {
        const gx = Math.min(u * 8 % 1, 1 - (u * 8 % 1));
        const gy = Math.min(v * 8 % 1, 1 - (v * 8 % 1));
        const line = gx < 0.045 || gy < 0.045;
        r = line ? c2[0] : 14;
        g = line ? c2[1] : 16;
        b = line ? c2[2] : 28;
      } else if (p === 'carbon_fiber') {
        const cell = ((Math.floor(x / 8) + Math.floor(y / 8)) % 2 === 0);
        const shade = cell ? 28 + ((x % 8) / 8) * 24 : 22 + ((y % 8) / 8) * 20;
        r = shade; g = shade + 1; b = shade + 3;
      } else if (p === 'brick_wall') {
        const row = Math.floor(v * 8);
        const bx = (u * 4 + (row % 2 ? 0.5 : 0)) % 1;
        const by = (v * 8) % 1;
        const mortar = bx < 0.06 || by < 0.1;
        r = mortar ? 180 : 145 + (n - 0.5) * 28;
        g = mortar ? 175 : 64 + (n - 0.5) * 18;
        b = mortar ? 168 : 52 + (n - 0.5) * 14;
      } else if (p === 'wood_planks') {
        const plank = Math.floor(v * 6);
        const seam = (v * 6) % 1 < 0.04;
        const grain = Math.sin(u * 22 + plank * 3 + n * 1.5) * 14;
        r = seam ? 55 : 138 + grain;
        g = seam ? 36 : 92 + grain * 0.7;
        b = seam ? 24 : 56 + grain * 0.5;
      } else if (p === 'sky_gradient') {
        r = c1[0] * (1 - v) + c2[0] * v;
        g = c1[1] * (1 - v) + c2[1] * v;
        b = c1[2] * (1 - v) + c2[2] * v;
      }

      const idx = (y * sz + x) * 4;
      rgba[idx] = Math.max(0, Math.min(255, Math.round(r)));
      rgba[idx + 1] = Math.max(0, Math.min(255, Math.round(g)));
      rgba[idx + 2] = Math.max(0, Math.min(255, Math.round(b)));
      rgba[idx + 3] = a;
    }
  }

  const out = safeOutPath(cwd, outputPath || `assets/textures/${p}.png`);
  const png = encodeRgbaPng(rgba, sz, sz);
  fs.writeFileSync(out, png);
  return { ok: true, path: path.relative(cwd, out).replace(/\\/g, '/'), bytes: png.length, width: sz, height: sz, preset: p };
}

const CREATIVE_TOOL_SCHEMAS = [
  {
    type: 'function',
    function: {
      name: 'generate_3d_glb',
      description: 'Generate a real binary glTF 2.0 (.glb) 3D game model ready for Three.js/Godot/Blender. Use a built-in preset (sports_car, pine_tree, lowpoly_rock, arch_gate, grandstand, crate, trophy) OR compose a custom model from PBR primitive parts (box, cylinder, cone, sphere, wedge).',
      parameters: {
        type: 'object',
        properties: {
          outputPath: { type: 'string', description: 'Relative output .glb path (e.g. "assets/models/racer.glb")' },
          preset: { type: 'string', description: 'Optional preset: sports_car, pine_tree, lowpoly_rock, arch_gate, grandstand, crate, trophy' },
          color: { type: 'string', description: 'Primary hex color (e.g. "#e63946")' },
          parts: {
            type: 'array',
            description: 'Optional custom 3D primitive parts array for building any custom low-poly model',
            items: {
              type: 'object',
              properties: {
                type: { type: 'string', enum: ['box', 'cylinder', 'cone', 'sphere', 'wedge'] },
                pos: { type: 'array', items: { type: 'number' } },
                rot: { type: 'array', items: { type: 'number' } },
                scale: { type: 'array', items: { type: 'number' } },
                color: { type: 'string' },
                metallic: { type: 'number' },
                roughness: { type: 'number' },
              },
            },
          },
        },
        required: ['outputPath'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'generate_sfx_wav',
      description: 'Synthesize a clean 24kHz 16-bit PCM .wav game sound effect locally to disk with guaranteed smooth fade-to-zero ending. ALWAYS use this tool instead of hand-writing RIFF/WAV binary headers.',
      parameters: {
        type: 'object',
        properties: {
          outputPath: { type: 'string', description: 'Relative output .wav path (e.g. "assets/audio/boom.wav")' },
          preset: { type: 'string', enum: ['engine_loop', 'nitro_boost', 'tire_skid', 'countdown_beep', 'countdown_go', 'ui_click', 'pickup_chime', 'crash_impact', 'laser', 'explosion', 'victory_fanfare'] },
          durationSec: { type: 'number', description: 'Duration in seconds (0.05 to 8.0)' },
          fadeOutSec: { type: 'number', description: 'Smooth raised-cosine fade-out duration to exact 0.0 volume (seconds)' },
          fadeInSec: { type: 'number', description: 'Fade-in duration in seconds (default 0.005)' },
          decay: { type: 'number', description: 'Exponential decay steepness (higher = faster fade, e.g. 3..10)' },
          volume: { type: 'number', description: 'Output gain multiplier (0.1..1.5, default 1.0)' },
          freqStart: { type: 'number', description: 'Optional starting frequency in Hz' },
          freqEnd: { type: 'number', description: 'Optional ending frequency in Hz' },
        },
        required: ['outputPath', 'preset'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'generate_voice_asset',
      description: 'Generate a studio-quality spoken game announcer / NPC dialogue .wav asset using the local Kokoro-82M Neural TTS GPU engine.',
      parameters: {
        type: 'object',
        properties: {
          text: { type: 'string', description: 'Spoken dialogue / callout text (e.g. "Three! Two! One! Go!")' },
          outputPath: { type: 'string', description: 'Relative output .wav path (e.g. "assets/audio/announcer_go.wav")' },
          voiceId: { type: 'string', description: 'Kokoro voice ID: af_heart, af_sky, af_bella, am_michael, am_fenrir, bf_emma, bm_george' },
          speed: { type: 'number', description: 'Speech speed 0.8..1.35 (default 1.0)' },
        },
        required: ['text', 'outputPath'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'generate_texture_png',
      description: 'Generate a tileable PNG game texture locally (asphalt_road, grass_terrain, checker_flag, neon_grid, carbon_fiber, brick_wall, wood_planks, sky_gradient).',
      parameters: {
        type: 'object',
        properties: {
          outputPath: { type: 'string', description: 'Relative output .png path (e.g. "assets/textures/asphalt.png")' },
          preset: { type: 'string', enum: ['asphalt_road', 'grass_terrain', 'checker_flag', 'neon_grid', 'carbon_fiber', 'brick_wall', 'wood_planks', 'sky_gradient'] },
          size: { type: 'integer', description: 'Square texture size in pixels (64..1024, default 256)' },
          primaryColor: { type: 'string', description: 'Optional hex primary color' },
          accentColor: { type: 'string', description: 'Optional hex accent color' },
        },
        required: ['outputPath', 'preset'],
      },
    },
  },
];

module.exports = {
  generate3dGlb,
  generateSfxWav,
  generateVoiceAsset,
  generateTexturePng,
  CREATIVE_TOOL_SCHEMAS,
};
