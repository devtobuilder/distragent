// server/voice.cjs — 100% Local Speech-to-Text (whisper.cpp) & Studio-Quality Neural TTS (Kokoro-82M + Piper fallback)
// Runs on Main's 10-core i9 CPU with 0 MB GPU VRAM (leaves RTX 3080 100% free for workbench-code).

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const os = require('node:os');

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

function findFile(dir, targetName) {
  if (!fs.existsSync(dir)) return null;
  const stack = [dir];
  while (stack.length) {
    const cur = stack.pop();
    for (const e of fs.readdirSync(cur, { withFileTypes: true })) {
      const full = path.join(cur, e.name);
      if (e.isDirectory()) stack.push(full);
      else if (e.name.toLowerCase() === targetName.toLowerCase()) return full;
    }
  }
  return null;
}

function hasKokoroPkg() {
  try { require.resolve('kokoro-js'); return true; } catch { return false; }
}

async function getKokoro() {
  if (kokoroInstance) return kokoroInstance;
  if (!kokoroLoading) {
    kokoroLoading = (async () => {
      const { KokoroTTS } = await import('kokoro-js');
      // q8 gives studio-quality voices in ~92 MB RAM with fast CPU inference
      const tts = await KokoroTTS.from_pretrained('onnx-community/Kokoro-82M-v1.0-ONNX', {
        dtype: 'q8',
        device: 'cpu',
      });
      kokoroInstance = tts;
      return tts;
    })().catch((err) => {
      kokoroLoading = null;
      throw err;
    });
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

function getVoiceStatus() {
  const whisperBin = findFile(WHISPER_DIR, 'whisper-cli.exe') || findFile(WHISPER_DIR, 'main.exe');
  const whisperModel = findFile(WHISPER_DIR, 'ggml-base.en.bin');
  const piperBin = findFile(PIPER_DIR, 'piper.exe');
  const kokoroReady = hasKokoroPkg();
  const piperList = piperBin ? PIPER_VOICES.filter(v => !!findFile(PIPER_DIR, v.file)) : [];
  const voices = [
    ...(kokoroReady ? KOKORO_VOICES : []),
    ...piperList.map(({ id, engine, label }) => ({ id, engine, label })),
  ];
  return {
    sttReady: Boolean(whisperBin && whisperModel),
    ttsReady: voices.length > 0,
    kokoroInstalled: kokoroReady,
    kokoroLoaded: Boolean(kokoroInstance),
    sttModel: whisperModel ? path.basename(whisperModel) : null,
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

function transcribeWavBuffer(wavBuffer) {
  return new Promise((resolve, reject) => {
    const whisperBin = findFile(WHISPER_DIR, 'whisper-cli.exe') || findFile(WHISPER_DIR, 'main.exe');
    const whisperModel = findFile(WHISPER_DIR, 'ggml-base.en.bin');
    if (!whisperBin || !whisperModel) {
      return reject(new Error('Local Whisper STT is not installed in data/voice/whisper.'));
    }
    const tmpWav = path.join(os.tmpdir(), `distragent_stt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.wav`);
    fs.writeFileSync(tmpWav, wavBuffer);

    const t0 = Date.now();
    const args = ['-m', whisperModel, '-f', tmpWav, '-nt', '-np', '-t', '8', '-l', 'en'];
    const proc = spawn(whisperBin, args, { cwd: path.dirname(whisperBin), windowsHide: true });
    let stdout = '';
    let stderr = '';
    proc.stdout.on('data', (d) => { stdout += d.toString('utf8'); });
    proc.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
    proc.on('error', (err) => { try { fs.unlinkSync(tmpWav); } catch {} reject(err); });
    proc.on('close', (code) => {
      try { fs.unlinkSync(tmpWav); } catch {}
      if (code !== 0) return reject(new Error(`whisper-cli failed (${code}): ${stderr.slice(0, 300)}`));
      const text = stdout
        .replace(/\[BLANK_AUDIO\]/gi, '')
        .replace(/\((?:silence|inaudible|music|applause)\)/gi, '')
        .replace(/\s+/g, ' ')
        .trim();
      resolve({ text, ms: Date.now() - t0 });
    });
  });
}

function synthesizePiper(spoken, voiceId) {
  return new Promise((resolve, reject) => {
    const piperBin = findFile(PIPER_DIR, 'piper.exe');
    if (!piperBin) return reject(new Error('Piper TTS binary not found.'));
    const chosen = PIPER_VOICES.find(v => v.id === voiceId) || PIPER_VOICES[0];
    const modelPath = findFile(PIPER_DIR, chosen.file) || findFile(PIPER_DIR, PIPER_VOICES[0].file);
    if (!modelPath) return reject(new Error(`Piper voice model not found: ${chosen.file}`));

    const tmpOut = path.join(os.tmpdir(), `distragent_tts_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.wav`);
    const t0 = Date.now();
    const proc = spawn(piperBin, ['--model', modelPath, '--output_file', tmpOut], {
      cwd: path.dirname(piperBin),
      windowsHide: true,
    });
    let stderr = '';
    proc.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
    proc.on('error', (err) => { try { fs.unlinkSync(tmpOut); } catch {} reject(err); });
    proc.on('close', (code) => {
      if (code !== 0 || !fs.existsSync(tmpOut)) {
        try { fs.unlinkSync(tmpOut); } catch {}
        return reject(new Error(`piper failed (${code}): ${stderr.slice(0, 300)}`));
      }
      const wav = fs.readFileSync(tmpOut);
      try { fs.unlinkSync(tmpOut); } catch {}
      resolve({ wav, ms: Date.now() - t0, voice: chosen.id, engine: 'piper' });
    });
    proc.stdin.write(spoken + '\n');
    proc.stdin.end();
  });
}

async function synthesizeSpeech(text, voiceId = 'af_heart', speed = 1.0) {
  const spoken = cleanForSpeech(text);
  if (!spoken) throw new Error('No speakable text provided.');

  const isPiper = String(voiceId || '').startsWith('piper_');
  if (!isPiper && hasKokoroPkg()) {
    try {
      const t0 = Date.now();
      const tts = await getKokoro();
      const validVoice = KOKORO_VOICES.some(v => v.id === voiceId) ? voiceId : 'af_heart';
      const audio = await tts.generate(spoken, { voice: validVoice, speed: Math.max(0.75, Math.min(1.4, Number(speed) || 1.0)) });
      const wav = encodeFloat32ToWav(audio.audio, audio.sampling_rate || 24000);
      return { wav, ms: Date.now() - t0, voice: validVoice, engine: 'kokoro' };
    } catch (err) {
      console.warn('[voice] Kokoro failed, falling back to Piper:', err.message);
    }
  }
  return await synthesizePiper(spoken, voiceId);
}

module.exports = { getVoiceStatus, transcribeWavBuffer, synthesizeSpeech, cleanForSpeech, getKokoro };
