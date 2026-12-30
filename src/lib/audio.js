// src/lib/audio.js — Pure Web Audio 16kHz Mono PCM WAV Microphone Recorder + Voice Activity Detection (VAD)
// Zero ffmpeg or external dependencies required — encodes clean 16kHz WAV directly in browser for whisper.cpp!

function downsampleTo16k(float32, inSampleRate) {
  if (inSampleRate === 16000) return float32;
  const ratio = inSampleRate / 16000;
  const outLen = Math.round(float32.length / ratio);
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(float32.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    let count = 0;
    for (let j = start; j < end; j++) { sum += float32[j]; count++; }
    out[i] = count > 0 ? sum / count : 0;
  }
  return out;
}

function encodeWav16k(samples) {
  const buf = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buf);
  const writeStr = (off, s) => { for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i)); };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, 16000, true);
  view.setUint32(28, 32000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  let off = 44;
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(off, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    off += 2;
  }
  return new Blob([buf], { type: 'audio/wav' });
}

export class MicRecorder {
  constructor({ onLevel, onSilence } = {}) {
    this.onLevel = onLevel;
    this.onSilence = onSilence;
    this.stream = null;
    this.ctx = null;
    this.processor = null;
    this.chunks = [];
    this.sampleRate = 48000;
    this.heardSpeech = false;
    this.lastSpeechAt = 0;
    this.startedAt = 0;
    this.active = false;
  }

  async start({ autoStopOnSilence = false, silenceMs = 1350, speechThreshold = 0.022 } = {}) {
    this.chunks = [];
    this.heardSpeech = false;
    this.startedAt = Date.now();
    this.lastSpeechAt = Date.now();
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    this.ctx = new (window.AudioContext || window.webkitAudioContext)();
    this.sampleRate = this.ctx.sampleRate;
    const source = this.ctx.createMediaStreamSource(this.stream);
    this.processor = this.ctx.createScriptProcessor(2048, 1, 1);
    this.active = true;

    this.processor.onaudioprocess = (e) => {
      if (!this.active) return;
      const data = e.inputBuffer.getChannelData(0);
      this.chunks.push(new Float32Array(data));
      let sum = 0;
      for (let i = 0; i < data.length; i++) sum += data[i] * data[i];
      const rms = Math.sqrt(sum / data.length);
      if (this.onLevel) this.onLevel(Math.min(1, rms * 8));

      const now = Date.now();
      if (rms >= speechThreshold) {
        this.heardSpeech = true;
        this.lastSpeechAt = now;
      } else if (autoStopOnSilence && this.heardSpeech && (now - this.lastSpeechAt) >= silenceMs && (now - this.startedAt) > 700) {
        this.active = false;
        if (this.onSilence) this.onSilence();
      }
    };

    source.connect(this.processor);
    this.processor.connect(this.ctx.destination);
  }

  async stop() {
    this.active = false;
    if (this.processor) { try { this.processor.disconnect(); } catch {} this.processor = null; }
    if (this.ctx) { try { await this.ctx.close(); } catch {} this.ctx = null; }
    if (this.stream) { this.stream.getTracks().forEach(t => t.stop()); this.stream = null; }

    return this.takeRecording();
  }

  get bufferedSeconds() {
    return this.chunks.reduce((total, chunk) => total + chunk.length, 0) / this.sampleRate;
  }

  takeRecording() {
    const recording = this.snapshotRecording();
    this.chunks = [];
    this.heardSpeech = false;
    return recording;
  }

  snapshotRecording() {
    const total = this.chunks.reduce((sum, chunk) => sum + chunk.length, 0);
    const merged = new Float32Array(total);
    let off = 0;
    for (const c of this.chunks) { merged.set(c, off); off += c.length; }
    const down = downsampleTo16k(merged, this.sampleRate);
    return { wav: encodeWav16k(down), heardSpeech: this.heardSpeech, durationSec: down.length / 16000 };
  }
}

// Only one request may be active. After it finishes take the newest audio,
// skipping intermediate snapshots instead of queuing stale transcriptions.
export function nextDictationStep(session, now = Date.now()) {
  if (session.pending || session.stopping) return null;
  const { bufferedSeconds, heardSpeech, lastSpeechAt } = session.rec;
  if (!heardSpeech) return bufferedSeconds >= 0.75 ? 'discard' : null;
  if (bufferedSeconds >= 6 || (bufferedSeconds >= 0.55 && now - lastSpeechAt >= 380)) return 'final';
  return bufferedSeconds >= 0.42 && bufferedSeconds - session.previewSeconds >= 0.32 ? 'preview' : null;
}

export function updateDictationPreview(previous, words, confirmed) {
  let newWords = 0;
  return words.map((text, index) => {
    const prior = previous[index];
    const provisional = index >= confirmed;
    if (prior?.text === text) return prior.provisional === provisional ? prior : { ...prior, provisional };
    return { text, provisional, delay: prior ? null : Math.min(newWords++ * 12, 36) };
  });
}

export async function transcribeLocalWav(wavBlob, { preview = false } = {}) {
  const res = await fetch('/api/voice/stt', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'audio/wav', ...(preview ? { 'X-Dictation-Preview': '1' } : {}) },
    signal: AbortSignal.timeout(preview ? 2500 : 45000),
    body: wavBlob,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `STT HTTP ${res.status}`);
  return data;
}

export async function fetchLocalTtsBlob(text, voice = 'af_heart', speed = 1.0) {
  const res = await fetch('/api/voice/tts', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, voice, speed }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || `TTS HTTP ${res.status}`);
  }
  return await res.blob();
}
