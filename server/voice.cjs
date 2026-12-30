// server/voice.cjs — 100% Local Speech-to-Text & Neural TTS
// Primary: Offloaded to Laptop RTX 2070 Max-Q GPU via SSH tunnel (http://127.0.0.1:18085 — CUDA Whisper + CUDA Kokoro-82M)
// Fallback: Main Desktop CPU (whisper.cpp + kokoro-js / Piper) if Laptop GPU voice server is offline.

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const os = require('node:os');

const REMOTE_VOICE_URL = process.env.DISTRAGENT_VOICE_URL || 'http://127.0.0.1:18085';
const VOICE_DIR = path.resolve(__dirname, '..', 'data', 'voice');
const WHISPER_DIR = path.join(VOICE_DIR, 'whisper');
const PIPER_DIR = path.join(VOICE_DIR, 'piper');

const KOKORO_VOICES = [
  { id: 'af_heart',   engine: 'kokoro', label: 'Heart — Warm & Expressive (US Female)',    accent: 'US', gender: 'Female' },
  { id: 'af_sky',     engine: 'kokoro', label: 'Sky — Calm & Airy (US Female)',            accent: 'US', gender: 'Female' },
  { id: 'af_bella',   engine: 'kokoro', label: 'Bella — Bright & Friendly (US Female)',    accent: 'US', gender: 'Female' },
  { id: 'am_michael', engine: 'kokoro', label: 'Michael — Smooth & Confident (US Male)',   accent: 'US', gender: 'Male' },
  { id: 'am_fenrir',  engine: 'kokoro', label: 'Fenrir — Deep & Warm (US Male)',           accent: 'US', gender: 'Male' },
  { id: 'bf_emma',    engine: 'kokoro', label: 'Emma — Polished & Clear (UK Female)',      accent: 'UK', gender: 'Female' },
  { id: 'bm_george',  engine: 'kokoro', label: 'George — Refined & Calm (UK Male)',        accent: 'UK', gender: 'Male' },
];

const PIPER_VOICES = [
  { id: 'piper_lessac', engine: 'piper', label: 'Lessac — Ultra-Fast (Piper US Female)', file: 'en_US-lessac-high.onnx' },
  { id: 'piper_ryan',   engine: 'piper', label: 'Ryan — Ultra-Fast (Piper US Male)',     file: 'en_US-ryan-high.onnx' },
];

let kokoroInstance = null;
let kokoroLoading = null;

function findFile(dir, targetName, usable = () => true) {
  if (!fs.existsSync(dir)) return null;
  const stack = [dir];
  while (stack.length) {
    const cur = stack.pop();
    for (const e of fs.readdirSync(cur, { withFileTypes: true })) {
      const full = path.join(cur, e.name);
      if (e.isDirectory()) stack.push(full);
      else if (e.name.toLowerCase() === targetName.toLowerCase() && usable(full)) return full;
    }
  }
  return null;
}

function piperModel(file) {
  return findFile(PIPER_DIR, file, model => {
    try {
      const config = JSON.parse(fs.readFileSync(model + '.json', 'utf8'));
      return !!(config.audio?.sample_rate && config.phoneme_id_map);
    } catch { return false; }
  });
}

function hasKokoroPkg() {
  try { require.resolve('kokoro-js'); return true; } catch { return false; }
}

async function probeRemoteGpuVoice() {
  try {
    const res = await fetch(`${REMOTE_VOICE_URL}/health`, { signal: AbortSignal.timeout(900) });
    if (res.ok) return await res.json();
  } catch {}
  return null;
}

async function getKokoro() {
  if (kokoroInstance) return kokoroInstance;
  if (!kokoroLoading) {
    kokoroLoading = (async () => {
      const { KokoroTTS } = await import('kokoro-js');
      const tts = await KokoroTTS.from_pretrained('onnx-community/Kokoro-82M-v1.0-ONNX', { dtype: 'q8', device: 'cpu' });
      kokoroInstance = tts;
      return tts;
    })().catch((err) => { kokoroLoading = null; throw err; });
  }
  return kokoroLoading;
}

function encodeFloat32ToWav(samples, sampleRate = 24000) {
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

async function getVoiceStatus() {
  const remote = await probeRemoteGpuVoice();
  const whisperBin = findFile(WHISPER_DIR, 'whisper-cli.exe') || findFile(WHISPER_DIR, 'main.exe');
  const whisperModel = findFile(WHISPER_DIR, 'ggml-base.en.bin');
  const piperBin = findFile(PIPER_DIR, 'piper.exe');
  const kokoroReady = hasKokoroPkg();
  const piperList = piperBin ? PIPER_VOICES.filter(v => piperModel(v.file)) : [];
  const voices = [
    ...((remote || kokoroReady) ? KOKORO_VOICES : []),
    ...piperList.map(({ id, engine, label }) => ({ id, engine, label })),
  ];
  return {
    sttReady: Boolean(remote || (whisperBin && whisperModel)),
    ttsReady: voices.length > 0,
    backend: remote ? 'laptop-gpu-cuda' : 'main-cpu-fallback',
    remoteGpu: remote,
    sttModel: remote ? remote.stt : (whisperModel ? path.basename(whisperModel) : null),
    ttsModel: remote ? remote.tts : (kokoroReady ? 'kokoro-js (cpu)' : 'piper'),
    voices,
  };
}

function cleanForSpeech(raw) {
  return String(raw || '')
    .replace(/```[\s\S]*?```/g, ' Code snippet omitted. ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^[#>*\-\s]+/gm, '')
    .replace(/[*_~]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 1400);
}

let retryPreviewAt = 0;
const previewService = require('./engine/DictationPreview.cjs');
function warmDictation() {
  return previewService.warm(findFile(WHISPER_DIR,'whisper-server.exe'),findFile(WHISPER_DIR,'ggml-base.en.bin'));
}
async function transcribeWavBuffer(wavBuffer, { preview = false } = {}) {
  // The browser sends 16 kHz mono PCM. Only shorten the encoder window
  // for provisional text; the final recording always gets the full decoder.
  const whisperBin = findFile(WHISPER_DIR, 'whisper-cli.exe') || findFile(WHISPER_DIR, 'main.exe');
  const whisperModel = findFile(WHISPER_DIR, 'ggml-base.en.bin');
  const cpuReady = !!(whisperBin && whisperModel);
  const fastPreview = preview && wavBuffer.length <= 44 + 6 * 32000;
  // 1. Try Laptop RTX 2070 Max-Q CUDA Whisper server first (~50-100ms, 0% Main CPU)
  if (!cpuReady || Date.now() >= retryPreviewAt) try {
    const t0 = Date.now();
    const res = await fetch(`${REMOTE_VOICE_URL}/stt`, {
      method: 'POST',
      headers: { 'Content-Type': 'audio/wav' },
      body: wavBuffer,
      signal: AbortSignal.timeout(cpuReady ? (preview ? 450 : 1800) : 15000),
    });
    if (res.ok) {
      const d = await res.json();
      retryPreviewAt = 0;
      return { text: (d.text || '').trim(), ms: d.ms ?? (Date.now() - t0), device: d.device || 'laptop-cuda' };
    }
  } catch {}

  if (fastPreview && cpuReady) {
    const t0 = Date.now();
    retryPreviewAt = Math.max(retryPreviewAt, t0 + 10000);
    try {
      const text = await previewService.transcribe(findFile(WHISPER_DIR,'whisper-server.exe'),whisperModel,wavBuffer);
      if (text !== null) return {text,ms:Date.now()-t0,device:'main-cpu-preview'};
    } catch { /* Fall through to the standalone binary. */ }
  }
  // 2. Local Main CPU whisper.cpp fallback
  return new Promise((resolve, reject) => {
    if (!whisperBin || !whisperModel) {
      return reject(new Error('Voice STT offline (Laptop GPU :18085 and local Whisper unavailable).'));
    }
    if (Date.now() >= retryPreviewAt) retryPreviewAt = Date.now() + 10000;
    const tmpWav = path.join(os.tmpdir(), `distragent_stt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.wav`);
    fs.writeFileSync(tmpWav, wavBuffer);
    const t0 = Date.now();
    const args = ['-m', whisperModel, '-f', tmpWav, '-nt', '-np', '-t', '8', '-l', 'en'];
    if (fastPreview) {
      const seconds = wavBuffer.length / 32000;
      args.push('-ac', String(seconds <= 3 ? 256 : 512), '-bo', '1', '-bs', '1', '-nf');
    }
    const proc = spawn(whisperBin, args, { cwd: path.dirname(whisperBin), windowsHide: true, timeout: fastPreview ? 2000 : 30000 });
    let stdout = '', stderr = '';
    proc.stdout.on('data', (d) => { stdout += d.toString('utf8'); });
    proc.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
    proc.on('error', (err) => { try { fs.unlinkSync(tmpWav); } catch {} reject(err); });
    proc.on('close', (code) => {
      try { fs.unlinkSync(tmpWav); } catch {}
      if (code !== 0) return reject(new Error(`whisper-cli failed (${code}): ${stderr.slice(0, 300)}`));
      const text = stdout.replace(/\[BLANK_AUDIO\]/gi, '').replace(/\((?:silence|inaudible|music|applause)\)/gi, '').replace(/\s+/g, ' ').trim();
      resolve({ text, ms: Date.now() - t0, device: 'main-cpu' });
    });
  });
}

function synthesizePiper(spoken, voiceId) {
  return new Promise((resolve, reject) => {
    const piperBin = findFile(PIPER_DIR, 'piper.exe');
    if (!piperBin) return reject(new Error('Piper TTS binary not found.'));
    const chosen = PIPER_VOICES.find(v => v.id === voiceId) || PIPER_VOICES[0];
    const modelPath = piperModel(chosen.file);
    if (!modelPath) return reject(new Error(`Piper voice model not found: ${chosen.file}`));
    const tmpOut = path.join(os.tmpdir(), `distragent_tts_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.wav`);
    const t0 = Date.now();
    const proc = spawn(piperBin, ['--model', modelPath, '--output_file', tmpOut], { cwd: path.dirname(piperBin), windowsHide: true });
    let stderr = '';
    proc.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
    proc.on('error', (err) => { try { fs.unlinkSync(tmpOut); } catch {} reject(err); });
    proc.on('close', (code) => {
      if (code !== 0 || !fs.existsSync(tmpOut)) { try { fs.unlinkSync(tmpOut); } catch {} return reject(new Error(`piper failed (${code}): ${stderr.slice(0, 300)}`)); }
      const wav = fs.readFileSync(tmpOut);
      try { fs.unlinkSync(tmpOut); } catch {}
      resolve({ wav, ms: Date.now() - t0, voice: chosen.id, engine: 'main-piper-cpu' });
    });
    proc.stdin.write(spoken + '\n');
    proc.stdin.end();
  });
}

async function synthesizeSpeech(text, voiceId = 'af_heart', speed = 1.0) {
  const spoken = cleanForSpeech(text);
  if (!spoken) throw new Error('No speakable text provided.');

  const isPiper = String(voiceId || '').startsWith('piper_');

  // 1. Try Laptop RTX 2070 Max-Q CUDA Kokoro-82M server first (~80-180ms, 0% Main CPU)
  if (!isPiper) {
    try {
      const t0 = Date.now();
      const res = await fetch(`${REMOTE_VOICE_URL}/tts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: spoken, voice: voiceId, speed: Number(speed) || 1.0 }),
        signal: AbortSignal.timeout(25000),
      });
      if (res.ok) {
        const wav = Buffer.from(await res.arrayBuffer());
        return {
          wav,
          ms: Number(res.headers.get('x-voice-ms')) || (Date.now() - t0),
          voice: res.headers.get('x-voice-id') || voiceId,
          engine: res.headers.get('x-voice-engine') || 'laptop-kokoro-cuda',
        };
      }
    } catch {}
  }

  // 2. Fallback to Main CPU Kokoro-js
  if (!isPiper && hasKokoroPkg()) {
    try {
      const t0 = Date.now();
      const tts = await getKokoro();
      const validVoice = KOKORO_VOICES.some(v => v.id === voiceId) ? voiceId : 'af_heart';
      const audio = await tts.generate(spoken, { voice: validVoice, speed: Math.max(0.75, Math.min(1.4, Number(speed) || 1.0)) });
      return { wav: encodeFloat32ToWav(audio.audio, audio.sampling_rate || 24000), ms: Date.now() - t0, voice: validVoice, engine: 'main-kokoro-cpu' };
    } catch (err) {
      console.warn('[voice] Main CPU Kokoro fallback failed:', err.message);
    }
  }
  return await synthesizePiper(spoken, voiceId);
}

module.exports = { getVoiceStatus, transcribeWavBuffer, synthesizeSpeech, cleanForSpeech, warmDictation };
