import React, { useState } from 'react';
import { X, Volume2, SlidersHorizontal, Sparkles, Check, Loader2 } from 'lucide-react';
import { fetchLocalTtsBlob } from '../lib/audio.js';

export const PERSONA_PRESETS = [
  { id: 'balanced', name: 'Default', desc: 'Warm, clear & practical', instructions: 'Be clear, natural, and genuinely helpful without filler.' },
  { id: 'engineer', name: 'Lead Engineer', desc: 'Direct, technical & code-first', instructions: 'Be concise, direct, and technical. Prioritize working code, exact file paths, and zero fluff.' },
  { id: 'creative', name: 'Creative Partner', desc: 'Conversational & brainstorming', instructions: 'Be energetic, conversational, and collaborative. Offer creative ideas and crisp next steps.' },
  { id: 'mentor', name: 'Socratic Mentor', desc: 'Explains the why clearly', instructions: 'Explain reasoning clearly with intuitive analogies and step-by-step clarity.' },
  { id: 'custom', name: 'Custom', desc: 'Your own rules below', instructions: '' },
];

export default function PersonalizationModal({ open, onClose, settings, voices, voiceStatus, onSave }) {
  const [form, setForm] = useState(settings || {});
  const [previewing, setPreviewing] = useState(false);
  const [savedToast, setSavedToast] = useState(false);
  const [err, setErr] = useState('');

  React.useEffect(() => {
    if (open && settings) setForm(settings);
  }, [open, settings]);

  if (!open) return null;

  function applyPreset(p) {
    setForm((prev) => ({
      ...prev,
      preset: p.id,
      customInstructions: p.id === 'custom' ? prev.customInstructions : p.instructions,
    }));
  }

  async function previewVoice() {
    setPreviewing(true);
    setErr('');
    try {
      const onGpu = voiceStatus?.backend === 'laptop-gpu-cuda';
      const sample = form.nickname
        ? `Hey ${form.nickname}! I'm running 100% locally on your ${onGpu ? 'laptop GPU' : 'desktop'}. Ready whenever you want to build.`
        : `Hey there! Distragent voice mode is running 100% locally on your ${onGpu ? 'laptop GPU' : 'desktop'}. Ready whenever you want to build.`;
      const blob = await fetchLocalTtsBlob(sample, form.voiceId || 'af_heart', form.speechSpeed || 1.0);
      const url = URL.createObjectURL(blob);
      const a = new Audio(url);
      a.onended = () => URL.revokeObjectURL(url);
      await a.play();
    } catch (e) {
      setErr(e.message);
    } finally {
      setPreviewing(false);
    }
  }

  async function handleSave(e) {
    e.preventDefault();
    await onSave(form);
    setSavedToast(true);
    setTimeout(() => { setSavedToast(false); onClose(); }, 600);
  }

  return (
    <div className="fixed inset-0 bg-black/75 backdrop-blur-xs z-50 flex items-center justify-center p-4" onClick={onClose}>
      <form
        onSubmit={handleSave}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-xl rounded-3xl bg-[#212121] border border-white/[0.1] shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
      >
        <div className="px-6 py-4 border-b border-white/[0.07] flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <SlidersHorizontal className="w-4 h-4 text-white" />
            <h3 className="text-base font-semibold text-white">Personalization &amp; Voice</h3>
          </div>
          <button type="button" onClick={onClose} className="p-1.5 rounded-xl hover:bg-white/10 text-[#9b9b9b] hover:text-white cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 overflow-y-auto space-y-5">
          {/* Enable Toggle */}
          <div className="flex items-center justify-between">
            <div>
              <div className="text-sm font-medium text-white">Enable Custom Instructions</div>
              <div className="text-xs text-[#8e8e8e]">Applies across Chat and Hands-Free Voice Mode</div>
            </div>
            <input
              type="checkbox"
              checked={form.enabled !== false}
              onChange={(e) => setForm({ ...form, enabled: e.target.checked })}
              className="w-4 h-4 accent-white cursor-pointer"
            />
          </div>

          {/* Persona Presets (GPT-style) */}
          <div>
            <label className="block text-xs font-medium text-[#b4b4b4] mb-2">Personality Preset</label>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {PERSONA_PRESETS.map((p) => {
                const active = (form.preset || 'balanced') === p.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => applyPreset(p)}
                    className={`text-left p-2.5 rounded-xl border transition cursor-pointer ${
                      active
                        ? 'bg-white/[0.1] border-white/30 text-white'
                        : 'bg-[#171717] border-white/[0.06] text-[#c4c4c4] hover:bg-[#262626]'
                    }`}
                  >
                    <div className="text-xs font-semibold flex items-center justify-between">
                      <span>{p.name}</span>
                      {active && <Sparkles className="w-3 h-3 text-white" />}
                    </div>
                    <div className="text-[10.5px] text-[#8e8e8e] mt-0.5">{p.desc}</div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Voice Picker + Preview */}
          <div className="rounded-2xl bg-[#171717] border border-white/[0.07] p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <div className="text-xs font-semibold text-white">Local Neural Voice</div>
                <span className={`px-2 py-0.5 rounded-full text-[10px] font-medium ${
                  voiceStatus?.backend === 'laptop-gpu-cuda'
                    ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/25'
                    : 'bg-white/[0.06] text-[#9b9b9b] border border-white/[0.08]'
                }`}>
                  {voiceStatus?.backend === 'laptop-gpu-cuda' ? 'Laptop RTX 2070 GPU' : 'Main CPU Fallback'}
                </span>
              </div>
              <button
                type="button"
                onClick={previewVoice}
                disabled={previewing}
                className="px-3 py-1 rounded-full bg-white text-[#171717] hover:bg-neutral-200 text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {previewing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Volume2 className="w-3.5 h-3.5" />}
                <span>{previewing ? 'Synthesizing…' : 'Preview Voice'}</span>
              </button>
            </div>
            <select
              value={form.voiceId || 'af_heart'}
              onChange={(e) => setForm({ ...form, voiceId: e.target.value })}
              className="w-full rounded-xl bg-[#262626] border border-white/[0.08] px-3 py-2 text-xs text-white focus:outline-none"
            >
              {(voices?.length ? voices : [
                { id: 'af_heart', label: 'Heart — Warm & Expressive (US Female)' },
                { id: 'af_sky', label: 'Sky — Calm & Airy (US Female)' },
                { id: 'af_bella', label: 'Bella — Bright & Friendly (US Female)' },
                { id: 'am_michael', label: 'Michael — Smooth & Confident (US Male)' },
                { id: 'am_fenrir', label: 'Fenrir — Deep & Warm (US Male)' },
                { id: 'bf_emma', label: 'Emma — Polished & Clear (UK Female)' },
                { id: 'bm_george', label: 'George — Refined & Calm (UK Male)' },
              ]).map((v) => (
                <option key={v.id} value={v.id}>{v.label}</option>
              ))}
            </select>
            <div className="flex items-center justify-between gap-4 text-xs text-[#b4b4b4]">
              <label className="flex items-center gap-2 flex-1">
                <span>Speed ({Number(form.speechSpeed || 1).toFixed(2)}×)</span>
                <input
                  type="range"
                  min="0.8"
                  max="1.35"
                  step="0.05"
                  value={form.speechSpeed || 1.0}
                  onChange={(e) => setForm({ ...form, speechSpeed: Number(e.target.value) })}
                  className="flex-1 accent-white"
                />
              </label>
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={!!form.autoSpeakInChat}
                  onChange={(e) => setForm({ ...form, autoSpeakInChat: e.target.checked })}
                />
                Auto-read chat replies
              </label>
            </div>
            {err && <div className="text-xs text-red-300">{err}</div>}
          </div>

          {/* Nickname & About */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-[#b4b4b4] mb-1">What should Distragent call you?</label>
              <input
                value={form.nickname || ''}
                onChange={(e) => setForm({ ...form, nickname: e.target.value })}
                placeholder="e.g. Alex"
                className="w-full rounded-xl bg-[#2f2f2f] border border-white/[0.08] px-3 py-2 text-sm text-white placeholder-[#7a7a7a] focus:outline-none focus:border-white/25"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#b4b4b4] mb-1">About you / Context</label>
              <input
                value={form.aboutUser || ''}
                onChange={(e) => setForm({ ...form, aboutUser: e.target.value })}
                placeholder="Your stack, goals, preferences…"
                className="w-full rounded-xl bg-[#2f2f2f] border border-white/[0.08] px-3 py-2 text-sm text-white placeholder-[#7a7a7a] focus:outline-none focus:border-white/25"
              />
            </div>
          </div>

          {/* Custom Instructions */}
          <div>
            <label className="block text-xs font-medium text-[#b4b4b4] mb-1">How would you like Distragent to respond?</label>
            <textarea
              value={form.customInstructions || ''}
              onChange={(e) => setForm({ ...form, customInstructions: e.target.value, preset: 'custom' })}
              rows={3}
              placeholder="Tone, verbosity, formatting, coding style…"
              className="w-full rounded-xl bg-[#2f2f2f] border border-white/[0.08] px-3.5 py-2.5 text-sm text-white placeholder-[#7a7a7a] focus:outline-none focus:border-white/25 resize-none"
            />
          </div>
        </div>

        <div className="px-6 py-4 border-t border-white/[0.07] flex items-center justify-end gap-2">
          <button type="button" onClick={onClose} className="px-4 py-2 rounded-full bg-[#2f2f2f] hover:bg-[#3a3a3a] text-xs text-[#ececec] cursor-pointer">
            Cancel
          </button>
          <button type="submit" className="px-5 py-2 rounded-full bg-white text-[#171717] hover:bg-neutral-200 text-xs font-semibold flex items-center gap-1.5 cursor-pointer">
            {savedToast ? <Check className="w-3.5 h-3.5" /> : null}
            <span>{savedToast ? 'Saved!' : 'Save Personalization'}</span>
          </button>
        </div>
      </form>
    </div>
  );
}
