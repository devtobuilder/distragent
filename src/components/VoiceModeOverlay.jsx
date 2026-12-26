import React, { useState, useEffect, useRef } from 'react';
import { Mic, MicOff, PhoneOff, Volume2, Loader2, Sparkles } from 'lucide-react';
import { MicRecorder, transcribeLocalWav, fetchLocalTtsBlob } from '../lib/audio.js';

export default function VoiceModeOverlay({
  open,
  onClose,
  model,
  voiceId,
  speechSpeed = 1.0,
  voices,
  voiceStatus,
  onChangeVoice,
  activeProject,
  onSendVoiceTurn,
}) {
  const [phase, setPhase] = useState('listening'); // listening | transcribing | thinking | speaking | paused | error
  const [level, setLevel] = useState(0);
  const [heardText, setHeardText] = useState('');
  const [replyText, setReplyText] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const recRef = useRef(null);
  const audioRef = useRef(null);
  const aliveRef = useRef(false);
  const processingRef = useRef(false);
  const onSendRef = useRef(onSendVoiceTurn);
  const voiceIdRef = useRef(voiceId);
  const speedRef = useRef(speechSpeed);

  useEffect(() => { onSendRef.current = onSendVoiceTurn; }, [onSendVoiceTurn]);
  useEffect(() => { voiceIdRef.current = voiceId; }, [voiceId]);
  useEffect(() => { speedRef.current = speechSpeed; }, [speechSpeed]);

  function cleanupAudio() {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.src = '';
      audioRef.current = null;
    }
  }

  async function processWav(wav, durationSec, { closingOverlay = false } = {}) {
    if (durationSec < 0.35) {
      if (!closingOverlay && aliveRef.current) startListening();
      return;
    }

    if (!closingOverlay) {
      setPhase('transcribing');
      setLevel(0);
    }

    try {
      const stt = await transcribeLocalWav(wav);
      const text = (stt.text || '').trim();
      if (!text) {
        if (!closingOverlay && aliveRef.current) startListening();
        return;
      }

      if (aliveRef.current && !closingOverlay) {
        setHeardText(text);
        setPhase('thinking');
      }

      // Always send the transcribed speech into the chat even if the user closed Voice Mode mid-turn
      const stillInVoice = aliveRef.current && !closingOverlay;
      const assistantReply = await onSendRef.current(text, { isVoice: stillInVoice });

      // If user closed Voice Mode while LLM was responding, let the chat keep the full response and skip TTS/re-listening
      if (!aliveRef.current || closingOverlay) return;
      setReplyText(assistantReply || '');

      if (assistantReply) {
        setPhase('speaking');
        const wavBlob = await fetchLocalTtsBlob(assistantReply, voiceIdRef.current, speedRef.current);
        if (!aliveRef.current) return;
        const url = URL.createObjectURL(wavBlob);
        const audio = new Audio(url);
        audioRef.current = audio;
        audio.onended = () => {
          URL.revokeObjectURL(url);
          audioRef.current = null;
          if (aliveRef.current) startListening();
        };
        audio.onerror = () => {
          URL.revokeObjectURL(url);
          audioRef.current = null;
          if (aliveRef.current) startListening();
        };
        await audio.play();
      } else {
        startListening();
      }
    } catch (e) {
      if (!aliveRef.current || closingOverlay) return;
      setErrorMsg(e.message);
      setPhase('error');
    }
  }

  async function stopListeningAndProcess() {
    const rec = recRef.current;
    if (!rec || processingRef.current) return;
    processingRef.current = true;
    recRef.current = null;
    try {
      const { wav, durationSec } = await rec.stop();
      await processWav(wav, durationSec, { closingOverlay: !aliveRef.current });
    } finally {
      processingRef.current = false;
    }
  }

  function handleEndVoiceMode() {
    // Stop listening & close overlay immediately, but do NOT discard spoken speech or cancel an active chat response
    aliveRef.current = false;
    cleanupAudio();
    const rec = recRef.current;
    if (rec && !processingRef.current) {
      recRef.current = null;
      const hadSpeech = !!rec.heardSpeech;
      rec.stop().then(({ wav, durationSec }) => {
        if (hadSpeech && durationSec >= 0.35) {
          processWav(wav, durationSec, { closingOverlay: true }).catch(() => {});
        }
      }).catch(() => {});
    }
    onClose();
  }

  async function startListening() {
    if (!aliveRef.current) return;
    cleanupAudio();
    setErrorMsg('');
    setPhase('listening');
    try {
      const rec = new MicRecorder({
        onLevel: (lv) => setLevel(lv),
        onSilence: () => stopListeningAndProcess(),
      });
      recRef.current = rec;
      await rec.start({ autoStopOnSilence: true, silenceMs: 1350 });
    } catch (e) {
      setErrorMsg('Microphone unavailable: ' + e.message);
      setPhase('error');
    }
  }

  function interruptAndListen() {
    cleanupAudio();
    if (recRef.current) {
      stopListeningAndProcess();
    } else {
      startListening();
    }
  }

  useEffect(() => {
    if (!open) return;
    aliveRef.current = true;
    setHeardText('');
    setReplyText('');
    setErrorMsg('');
    startListening();
    return () => {
      aliveRef.current = false;
      cleanupAudio();
      if (recRef.current) {
        recRef.current.stop().catch(() => {});
        recRef.current = null;
      }
    };
  }, [open]);

  if (!open) return null;

  const onGpu = voiceStatus?.backend === 'laptop-gpu-cuda';
  const engineLoc = onGpu ? 'Laptop RTX 2070 GPU' : 'Main CPU';
  const orbScale = phase === 'listening' ? 1 + level * 0.28 : (phase === 'speaking' ? 1.12 : 1);
  const phaseLabel = {
    listening: 'Listening… speak naturally (auto-sends on pause)',
    transcribing: `Transcribing via Whisper on ${engineLoc}…`,
    thinking: `Thinking on ${model}…`,
    speaking: `Speaking via Kokoro Neural TTS on ${engineLoc} (tap orb to interrupt)…`,
    paused: 'Paused',
    error: errorMsg || 'Voice error',
  }[phase];

  return (
    <div className="fixed inset-0 z-50 bg-[#141414]/95 backdrop-blur-md flex flex-col items-center justify-between p-6 select-none">
      {/* Top Bar */}
      <div className="w-full max-w-2xl flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-full bg-white text-[#171717] flex items-center justify-center">
            <Sparkles className="w-4 h-4" />
          </div>
          <div>
            <div className="text-sm font-semibold text-white">Distragent Voice Mode</div>
            <div className="text-xs text-[#8e8e8e]">
              100% Local Whisper + Kokoro Neural TTS ({engineLoc}) {activeProject ? `· ${activeProject.name}` : ''}
            </div>
          </div>
        </div>

        <select
          value={voiceId}
          onChange={(e) => onChangeVoice(e.target.value)}
          className="rounded-xl bg-[#262626] border border-white/[0.1] px-3 py-1.5 text-xs text-white focus:outline-none"
        >
          {(voices?.length ? voices : [{ id: 'lessac', label: 'Lessac (Female)' }, { id: 'ryan', label: 'Ryan (Male)' }]).map((v) => (
            <option key={v.id} value={v.id}>{v.label}</option>
          ))}
        </select>
      </div>

      {/* Animated Center Voice Orb */}
      <div className="flex flex-col items-center text-center max-w-xl w-full gap-6">
        <button
          onClick={interruptAndListen}
          title={phase === 'listening' ? 'Click to finish speaking now' : 'Click to interrupt and speak'}
          style={{ transform: `scale(${orbScale})` }}
          className={`w-36 h-36 rounded-full flex items-center justify-center transition-transform duration-100 shadow-2xl cursor-pointer border ${
            phase === 'listening'
              ? 'bg-gradient-to-br from-white via-zinc-200 to-sky-200 text-[#171717] border-white/50 shadow-white/20'
              : phase === 'speaking'
              ? 'bg-gradient-to-br from-emerald-300 via-teal-200 to-white text-[#171717] border-emerald-200/50 animate-pulse'
              : phase === 'error'
              ? 'bg-red-500/20 text-red-300 border-red-400/40'
              : 'bg-[#2a2a2a] text-white border-white/15'
          }`}
        >
          {phase === 'listening' && <Mic className="w-12 h-12" />}
          {(phase === 'transcribing' || phase === 'thinking') && <Loader2 className="w-11 h-11 animate-spin" />}
          {phase === 'speaking' && <Volume2 className="w-12 h-12" />}
          {phase === 'error' && <MicOff className="w-11 h-11" />}
        </button>

        <div className="space-y-2">
          <div className={`text-sm font-medium ${phase === 'error' ? 'text-red-300' : 'text-[#d4d4d4]'}`}>
            {phaseLabel}
          </div>
          {heardText && (
            <div className="text-sm text-white bg-white/[0.06] border border-white/[0.08] rounded-2xl px-4 py-2.5">
              “{heardText}”
            </div>
          )}
          {replyText && (
            <div className="text-xs text-[#b4b4b4] max-h-28 overflow-y-auto px-3 leading-relaxed">
              {replyText}
            </div>
          )}
        </div>
      </div>

      {/* Bottom Controls */}
      <div className="flex items-center gap-3">
        {phase === 'listening' && (
          <button
            onClick={stopListeningAndProcess}
            className="px-5 py-2.5 rounded-full bg-[#2a2a2a] hover:bg-[#363636] text-xs font-semibold text-white cursor-pointer"
          >
            Done Speaking
          </button>
        )}
        {phase === 'error' && (
          <button
            onClick={startListening}
            className="px-5 py-2.5 rounded-full bg-white text-[#171717] hover:bg-neutral-200 text-xs font-semibold cursor-pointer"
          >
            Retry Mic
          </button>
        )}
        <button
          onClick={handleEndVoiceMode}
          className="px-6 py-2.5 rounded-full bg-red-500/20 hover:bg-red-500/35 border border-red-500/35 text-red-200 text-xs font-semibold flex items-center gap-2 transition cursor-pointer"
        >
          <PhoneOff className="w-4 h-4" /> End Voice Mode
        </button>
      </div>
    </div>
  );
}
