import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MicRecorder, updateDictationPreview, nextDictationStep, transcribeLocalWav } from './audio.js';

test('live dictation drains recorded audio once and flushes the final segment', async () => {
  const recorder = new MicRecorder();
  recorder.sampleRate = 16000;
  recorder.chunks.push(new Float32Array(1600).fill(0.5));
  recorder.heardSpeech = true;
  assert.equal(recorder.bufferedSeconds, 0.1);
  const preview = recorder.snapshotRecording();
  assert.equal(preview.durationSec, 0.1);
  assert.equal(preview.heardSpeech, true);
  assert.equal(recorder.bufferedSeconds, 0.1);

  const first = recorder.takeRecording();
  assert.equal(first.heardSpeech, true);
  assert.equal(first.durationSec, 0.1);
  assert.equal(recorder.bufferedSeconds, 0);
  assert.equal(recorder.heardSpeech, false);

  recorder.chunks.push(new Float32Array(800).fill(-0.5));
  recorder.heardSpeech = true;
  const last = await recorder.stop();
  assert.equal(last.heardSpeech, true);
  assert.equal(last.durationSec, 0.05);
  assert.equal(new DataView(await last.wav.arrayBuffer()).getInt16(44, true), -16384);
  assert.equal(recorder.bufferedSeconds, 0);
});

test('a fresh dictation preview staggers new words and corrects only the provisional suffix', () => {
  const first = updateDictationPreview([], ['Open', 'the', 'pull'], 2);
  assert.deepEqual(first.map(word => word.delay), [0, 12, 24]);
  assert.equal(first[2].provisional, true);

  const revised = updateDictationPreview(first, ['Open', 'the', 'pool', 'status'], 4);
  assert.equal(revised[0], first[0]);
  assert.equal(revised[1], first[1]);
  assert.deepEqual(revised.slice(2), [
    { text: 'pool', provisional: false, delay: null },
    { text: 'status', provisional: false, delay: 0 },
  ]);
  assert.equal(updateDictationPreview(revised, ['Open', 'the', 'pool', 'status'], 4)[2], revised[2]);
});

test('dictation starts within half a second and skips stale snapshots during an in-flight request', () => {
  const rec = { heardSpeech: true, bufferedSeconds: 0.4, lastSpeechAt: 1000 };
  const session = { rec, previewSeconds: 0 };
  assert.equal(nextDictationStep(session, 1000), null);
  rec.bufferedSeconds = 0.48;
  assert.equal(nextDictationStep(session, 1000), 'preview');
  session.previewSeconds = 0.48;
  rec.bufferedSeconds = 0.72;
  assert.equal(nextDictationStep(session, 1100), null);
  session.pending = true;
  rec.bufferedSeconds = 0.96;
  assert.equal(nextDictationStep(session, 1250), null);
  session.pending = false;
  assert.equal(nextDictationStep(session, 1250), 'preview');
  assert.equal(nextDictationStep(session, 1400), 'final');
  rec.heardSpeech = false;
  assert.equal(nextDictationStep(session, 1400), 'discard');
  rec.heardSpeech = true;
  rec.bufferedSeconds = 6;
  assert.equal(nextDictationStep(session, 1000), 'final');
  session.stopping = true;
  assert.equal(nextDictationStep(session, 1000), null);
});

test('only interim requests ask the backend for fast preview decoding', async t => {
  const headers = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, '/api/voice/stt');
    headers.push(options.headers);
    return Response.json({ text: 'hello' });
  });
  const wav = new Blob(['audio']);
  await transcribeLocalWav(wav, { preview: true });
  await transcribeLocalWav(wav);
  assert.equal(headers[0]['X-Dictation-Preview'], '1');
  assert.equal(headers[1]['X-Dictation-Preview'], undefined);
});
