import React, { useState, useEffect } from 'react';
import { X, Volume2, SlidersHorizontal, Sparkles, Check, Loader2, RefreshCw, Zap, CheckCircle2, AlertCircle } from 'lucide-react';
import { api } from '../lib/api.js';
import { fetchLocalTtsBlob } from '../lib/audio.js';
import { GeminiLogo, ChatGptLogo } from './ManagerLogos.jsx';

export const PERSONA_PRESETS = [
  { id: 'balanced', name: 'Default', desc: 'Warm, clear & practical', instructions: 'Be clear, natural, and genuinely helpful without filler.' },
  { id: 'engineer', name: 'Lead Engineer', desc: 'Direct, technical & code-first', instructions: 'Be concise, direct, and technical. Prioritize working code, exact file paths, and zero fluff.' },
  { id: 'creative', name: 'Creative Partner', desc: 'Conversational & brainstorming', instructions: 'Be energetic, conversational, and collaborative. Offer creative ideas and crisp next steps.' },
  { id: 'mentor', name: 'Socratic Mentor', desc: 'Explains the why clearly', instructions: 'Explain reasoning clearly with intuitive analogies and step-by-step clarity.' },
  { id: 'custom', name: 'Custom', desc: 'Your own rules below', instructions: '' },
];

const EFFORT_LEVELS = [
  { id: 'low', label: 'Low' },
  { id: 'medium', label: 'Medium' },
  { id: 'high', label: 'High' },
  { id: 'xhigh', label: 'XHigh' },
];

const ESCALATION_MODES = [
  {
    id: 'on_stuck',
    label: 'On Stuck Only',
    desc: 'Recommended: only intervenes when local GPUs get genuinely stuck.',
  },
  {
    id: 'plan_and_stuck',
    label: 'Plan + On Stuck',
    desc: 'Also drafts high-level milestone plans before local GPUs build.',
  },
  {
    id: 'off',
    label: 'Off',
    desc: '100% local only — Cloud Manager is completely disabled.',
  },
];

function formatCallDuration(ms) {
  const n = Math.max(0, Number(ms) || 0);
  if (n < 1000) return `${Math.round(n)}ms`;
  if (n < 60000) return `${(n / 1000).toFixed(1)}s`;
  const mins = Math.floor(n / 60000);
  const secs = Math.round((n % 60000) / 1000);
  return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
}

function formatCallUsd(usd) {
  const v = Math.max(0, Number(usd) || 0);
  if (v === 0) return '$0.00';
  if (v < 0.01) return `$${v.toFixed(4)}`;
  return `$${v.toFixed(3)}`;
}

function formatCallTokens(n) {
  const v = Math.max(0, Number(n) || 0);
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(2)}M`;
  if (v >= 1000) return `${(v / 1000).toFixed(1)}k`;
  return String(Math.round(v));
}

function formatGeminiQuota(provider) {
  const rows = Array.isArray(provider?.usage) ? provider.usage : [];
  if (!rows.length) return '';
  const weekly = rows.find((r) => /week|wk|7d|1w/i.test(`${r.window || ''} ${r.group || ''}`));
  const picked = weekly || rows[0];
  const rem = String(picked?.remaining || '').trim();
  if (!rem) return '';
  const pctMatch = rem.match(/\d+(?:\.\d+)?%/);
  const pct = pctMatch ? pctMatch[0] : rem;
  const winRaw = String(picked?.window || '').toLowerCase();
  const winShort = /week|wk|7d|1w/.test(winRaw)
    ? 'wk'
    : /day|24h|1d/.test(winRaw)
    ? 'day'
    : /5h/.test(winRaw)
    ? '5h'
    : winRaw.slice(0, 6);
  return winShort ? `${pct} ${winShort}` : pct;
}

export default function PersonalizationModal({
  open,
  onClose,
  settings,
  cloudManager,
  onUpdateCloudManager,
  onRefreshCloudManager,
  voices,
  voiceStatus,
  onSave,
}) {
  const [form, setForm] = useState(settings || {});
  const [previewing, setPreviewing] = useState(false);
  const [savedToast, setSavedToast] = useState(false);
  const [err, setErr] = useState('');
  const [refreshingMgr, setRefreshingMgr] = useState(false);
  const [testingMgr, setTestingMgr] = useState(false);
  const [testResult, setTestResult] = useState(null);

  useEffect(() => {
    if (open && settings) setForm(settings);
  }, [open, settings]);

  useEffect(() => {
    if (!open) return;
    setTestResult(null);
    const geminiAuth = cloudManager?.providers?.['gemini-neon']?.authenticated;
    const astraAuth = cloudManager?.providers?.['astra-6.3']?.authenticated;
    if (onRefreshCloudManager && (geminiAuth == null || astraAuth == null)) {
      setRefreshingMgr(true);
      Promise.resolve(onRefreshCloudManager(false)).finally(() => setRefreshingMgr(false));
    }
  }, [open]);

  if (!open) return null;

  const activeManager = cloudManager?.manager || 'gemini-neon';
  const activeEffort = cloudManager?.effort || 'medium';
  const activeMode = cloudManager?.mode || 'on_stuck';
  const totalCalls = Number(cloudManager?.totalCalls || 0);
  const totalCostUsd = Number(cloudManager?.totalCostUsd || 0);
  const recentCalls = Array.isArray(cloudManager?.recentCalls) ? cloudManager.recentCalls : [];
  const geminiProv = cloudManager?.providers?.['gemini-neon'] || null;
  const astraProv = cloudManager?.providers?.['astra-6.3'] || null;
  const geminiTotals = cloudManager?.usageTotals?.['gemini-neon'] || null;
  const astraTotals = cloudManager?.usageTotals?.['astra-6.3'] || null;
  const geminiQuota = formatGeminiQuota(geminiProv);
  const activeModeMeta = ESCALATION_MODES.find((m) => m.id === activeMode) || ESCALATION_MODES[0];

  async function handleRefreshStatus() {
    if (!onRefreshCloudManager || refreshingMgr) return;
    setRefreshingMgr(true);
    try {
      await onRefreshCloudManager(true);
    } finally {
      setRefreshingMgr(false);
    }
  }

  async function handleTestManager() {
    if (testingMgr) return;
    setTestingMgr(true);
    setTestResult(null);
    const t0 = Date.now();
    try {
      const res = await api.askManager({ question: 'Reply with just READY.', force: true });
      const ms = res?.ms ?? (Date.now() - t0);
      if (res?.ok) {
        const reply = String(res.advice || 'READY').trim().split(/\r?\n/)[0].slice(0, 48);
        setTestResult({ ok: true, text: reply || 'READY', ms, usage: res.usage || null });
      } else {
        setTestResult({ ok: false, text: res?.error || 'Manager test failed', ms, usage: null });
      }
    } catch (e) {
      setTestResult({ ok: false, text: e.message || 'Manager test failed', ms: Date.now() - t0 });
    } finally {
      setTestingMgr(false);
    }
  }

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
        className="w-full max-w-2xl rounded-3xl bg-[#212121] border border-white/[0.1] shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
      >
        <div className="px-6 py-4 border-b border-white/[0.07] flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <SlidersHorizontal className="w-4 h-4 text-white" />
            <h3 className="text-base font-semibold text-white">Settings &amp; Personalization</h3>
          </div>
          <button type="button" onClick={onClose} className="p-1.5 rounded-xl hover:bg-white/10 text-[#9b9b9b] hover:text-white cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 overflow-y-auto space-y-5">
          {/* Cloud Manager (Stuck Escalation) */}
          <div className="rounded-2xl bg-[#171717] border border-white/[0.08] p-4 space-y-4">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div>
                <div className="text-sm font-semibold text-white">Cloud Manager (Stuck Escalation)</div>
                <div className="text-[11.5px] text-[#8e8e8e]">
                  Read-only senior advisor using your existing subscription plan — saves automatically
                </div>
              </div>
              <span className={`px-2.5 py-0.5 rounded-full text-[10.5px] font-medium border ${
                activeMode === 'off'
                  ? 'bg-white/[0.05] text-[#9b9b9b] border-white/[0.08]'
                  : activeManager === 'astra-6.3'
                  ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                  : 'bg-sky-500/15 text-sky-300 border-sky-500/30'
              }`}>
                {activeMode === 'off' ? '100% Local' : activeMode === 'plan_and_stuck' ? 'Plan + On Stuck' : 'On Stuck Only'}
              </span>
            </div>

            {/* Select Manager Model */}
            <div>
              <div className="text-xs font-medium text-[#b4b4b4] mb-2">Select Manager Model</div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {/* Gemini Neon Card */}
                {(() => {
                  const selected = activeManager === 'gemini-neon';
                  const authed = geminiProv?.authenticated;
                  const pillText = authed === true
                    ? `Signed in${geminiQuota ? ` · ${geminiQuota}` : ''}`
                    : authed === false
                    ? 'Not signed in'
                    : refreshingMgr
                    ? 'Checking…'
                    : geminiProv?.installed === false
                    ? 'Not signed in'
                    : 'Checking…';
                  return (
                    <button
                      type="button"
                      onClick={() => onUpdateCloudManager?.({ manager: 'gemini-neon' })}
                      className={`text-left p-3 rounded-2xl border transition cursor-pointer flex flex-col gap-2 ${
                        selected
                          ? 'bg-sky-500/[0.09] border-sky-400/50 shadow-[0_0_0_1px_rgba(56,189,248,0.18)]'
                          : 'bg-[#212121] border-white/[0.07] hover:bg-[#262626] hover:border-white/[0.14]'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <GeminiLogo className="w-6 h-6 shrink-0" />
                          <div className="min-w-0">
                            <div className="text-[13px] font-semibold text-white truncate">Gemini Neon</div>
                            <div className="text-[11px] text-[#8e8e8e]">Antigravity Plan</div>
                          </div>
                        </div>
                        {selected && (
                          <span className="w-5 h-5 rounded-full bg-sky-400/20 border border-sky-400/40 flex items-center justify-center shrink-0">
                            <Check className="w-3 h-3 text-sky-300" />
                          </span>
                        )}
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10.5px] font-medium border ${
                          authed === true
                            ? 'bg-emerald-500/12 text-emerald-300 border-emerald-500/25'
                            : authed === false
                            ? 'bg-amber-500/12 text-amber-300 border-amber-500/25'
                            : 'bg-white/[0.05] text-[#9b9b9b] border-white/[0.08]'
                        }`}>
                          <span className={`w-1.5 h-1.5 rounded-full ${
                            authed === true ? 'bg-emerald-400' : authed === false ? 'bg-amber-400' : 'bg-[#7a7a7a]'
                          }`} />
                          {pillText}
                        </span>
                      </div>
                    </button>
                  );
                })()}

                {/* Astra 6.3 Card */}
                {(() => {
                  const selected = activeManager === 'astra-6.3';
                  const authed = astraProv?.authenticated;
                  const pillText = authed === true
                    ? 'Signed in'
                    : authed === false
                    ? 'Run codex login'
                    : refreshingMgr
                    ? 'Checking…'
                    : astraProv?.installed === false
                    ? 'Run codex login'
                    : 'Checking…';
                  return (
                    <button
                      type="button"
                      onClick={() => onUpdateCloudManager?.({ manager: 'astra-6.3' })}
                      className={`text-left p-3 rounded-2xl border transition cursor-pointer flex flex-col gap-2 ${
                        selected
                          ? 'bg-emerald-500/[0.09] border-emerald-400/50 shadow-[0_0_0_1px_rgba(52,211,153,0.18)]'
                          : 'bg-[#212121] border-white/[0.07] hover:bg-[#262626] hover:border-white/[0.14]'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <ChatGptLogo className="w-6 h-6 shrink-0" />
                          <div className="min-w-0">
                            <div className="text-[13px] font-semibold text-white truncate">Astra 6.3</div>
                            <div className="text-[11px] text-[#8e8e8e]">ChatGPT Plan</div>
                          </div>
                        </div>
                        {selected && (
                          <span className="w-5 h-5 rounded-full bg-emerald-400/20 border border-emerald-400/40 flex items-center justify-center shrink-0">
                            <Check className="w-3 h-3 text-emerald-300" />
                          </span>
                        )}
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10.5px] font-medium border ${
                          authed === true
                            ? 'bg-emerald-500/12 text-emerald-300 border-emerald-500/25'
                            : authed === false
                            ? 'bg-amber-500/12 text-amber-300 border-amber-500/25'
                            : 'bg-white/[0.05] text-[#9b9b9b] border-white/[0.08]'
                        }`}>
                          <span className={`w-1.5 h-1.5 rounded-full ${
                            authed === true ? 'bg-emerald-400' : authed === false ? 'bg-amber-400' : 'bg-[#7a7a7a]'
                          }`} />
                          {pillText}
                        </span>
                      </div>
                    </button>
                  );
                })()}
              </div>
            </div>

            {/* Manager Thought Level */}
            <div>
              <div className="text-xs font-medium text-[#b4b4b4] mb-1.5">Manager Thought Level</div>
              <div className="grid grid-cols-4 gap-1 p-1 rounded-xl bg-[#212121] border border-white/[0.07]">
                {EFFORT_LEVELS.map((lvl) => {
                  const active = activeEffort === lvl.id;
                  return (
                    <button
                      key={lvl.id}
                      type="button"
                      onClick={() => onUpdateCloudManager?.({ effort: lvl.id })}
                      className={`py-1.5 rounded-lg text-xs font-medium transition cursor-pointer ${
                        active
                          ? 'bg-white text-[#171717] font-semibold shadow-xs'
                          : 'text-[#a3a3a3] hover:text-white hover:bg-white/[0.05]'
                      }`}
                    >
                      {lvl.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Escalation Mode */}
            <div>
              <div className="text-xs font-medium text-[#b4b4b4] mb-1.5">Escalation Mode</div>
              <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-[#212121] border border-white/[0.07]">
                {ESCALATION_MODES.map((m) => {
                  const active = activeMode === m.id;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => onUpdateCloudManager?.({ mode: m.id })}
                      className={`py-1.5 px-2 rounded-lg text-xs font-medium transition cursor-pointer ${
                        active
                          ? m.id === 'off'
                            ? 'bg-white/[0.14] text-white font-semibold'
                            : 'bg-white text-[#171717] font-semibold shadow-xs'
                          : 'text-[#a3a3a3] hover:text-white hover:bg-white/[0.05]'
                      }`}
                    >
                      {m.label}
                    </button>
                  );
                })}
              </div>
              <div className="text-[11px] text-[#8e8e8e] mt-1.5">{activeModeMeta.desc}</div>
            </div>

            {/* Compact Footer Row */}
            <div className="pt-2.5 border-t border-white/[0.06] flex items-center justify-between gap-2 flex-wrap">
              <div className="text-[11.5px] text-[#9b9b9b] font-mono">
                {totalCalls} cloud calls
                {totalCostUsd > 0 ? ` · ${formatCallUsd(totalCostUsd)} API eq` : ''}
                {(geminiTotals?.calls || astraTotals?.calls)
                  ? ` (Neon ${formatCallUsd(geminiTotals?.costUsd || 0)} · Astra ${formatCallUsd(astraTotals?.costUsd || 0)})`
                  : ''}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleRefreshStatus}
                  disabled={refreshingMgr}
                  className="px-2.5 py-1 rounded-full bg-[#262626] hover:bg-[#323232] border border-white/[0.08] text-[11.5px] font-medium text-[#e5e5e5] flex items-center gap-1.5 transition cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw className={`w-3 h-3 ${refreshingMgr ? 'animate-spin' : ''}`} />
                  <span>Refresh Status</span>
                </button>
                <button
                  type="button"
                  onClick={handleTestManager}
                  disabled={testingMgr}
                  className="px-3 py-1 rounded-full bg-white text-[#171717] hover:bg-neutral-200 text-[11.5px] font-semibold flex items-center gap-1.5 transition cursor-pointer disabled:opacity-50"
                >
                  {testingMgr ? <Loader2 className="w-3 h-3 animate-spin" /> : <Zap className="w-3 h-3" />}
                  <span>{testingMgr ? 'Testing…' : 'Test Manager'}</span>
                </button>
              </div>
            </div>

            {recentCalls.length > 0 && (
              <details className="rounded-xl bg-[#111111] border border-white/[0.06] text-[11px]">
                <summary className="cursor-pointer px-3 py-2 text-[#b4b4b4] hover:text-white flex items-center justify-between">
                  <span>Recent Cloud Escalations ({recentCalls.length})</span>
                  <span className="text-[#7a7a7a] font-mono">Plan quota · API eq cost</span>
                </summary>
                <div className="px-3 pb-2.5 space-y-1.5 max-h-40 overflow-y-auto border-t border-white/[0.05] pt-2">
                  {recentCalls.slice(0, 6).map((c, idx) => (
                    <div key={`${c.ts || idx}-${idx}`} className="flex items-center justify-between gap-2 font-mono text-[10.5px]">
                      <span className="truncate min-w-0 flex items-center gap-1.5">
                        <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${c.ok ? 'bg-emerald-400' : 'bg-red-400'}`} />
                        <span className="text-[#e5e5e5] shrink-0">{c.manager === 'astra-6.3' ? 'Astra' : 'Neon'}</span>
                        <span className="text-[#7a7a7a] shrink-0">{formatCallDuration(c.ms)}</span>
                        <span className="text-[#8e8e8e] truncate">{c.summary || c.source}</span>
                      </span>
                      <span className="shrink-0 text-[#a3a3a3]">
                        {c.usage
                          ? `${formatCallTokens(c.usage.inputTokens)}/${formatCallTokens(c.usage.outputTokens)} · ${c.usage.estimated ? '~' : ''}${formatCallUsd(c.usage.costUsd)}`
                          : (c.ok ? 'plan' : 'err')}
                      </span>
                    </div>
                  ))}
                </div>
              </details>
            )}

            {testResult && (
              <div className={`px-3 py-2 rounded-xl text-xs flex items-center justify-between gap-2 border ${
                testResult.ok
                  ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-200'
                  : 'bg-red-500/10 border-red-500/25 text-red-200'
              }`}>
                <span className="flex items-center gap-1.5 min-w-0 truncate">
                  {testResult.ok
                    ? <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    : <AlertCircle className="w-3.5 h-3.5 text-red-400 shrink-0" />}
                  <span className="truncate">{testResult.text}</span>
                </span>
                <span className="font-mono text-[11px] opacity-80 shrink-0">
                  {formatCallDuration(testResult.ms)}
                  {testResult.usage
                    ? ` · ${testResult.usage.estimated ? '~' : ''}${formatCallUsd(testResult.usage.costUsd)} eq`
                    : ''}
                </span>
              </div>
            )}
          </div>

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
