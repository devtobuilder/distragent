import React, { useState, useMemo, useRef, useEffect } from 'react';
import { Cpu, Eye, Copy, Check, Activity, Zap, Radio, Brain } from 'lucide-react';

const STREAM_CH_COLORS = {
  MAIN: 'text-sky-300',
  DELL: 'text-amber-300',
  LAPTOP: 'text-fuchsia-300',
  VISION: 'text-fuchsia-300',
  VERIFY: 'text-emerald-300',
  SYNDICATE: 'text-indigo-300',
};

export default function AgentsView({ agents, cards, onSelectCard }) {
  const [copied, setCopied] = useState(false);
  const [streamFilter, setStreamFilter] = useState('ALL');
  const [thoughtsOnly, setThoughtsOnly] = useState(false);
  const streamBoxRef = useRef(null);
  const streamPinnedRef = useRef(true);

  function copyUrl() {
    navigator.clipboard.writeText('http://127.0.0.1:18000/v1');
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  const running = cards.filter((c) => c.status === 'running');

  const unifiedLogs = useMemo(() => {
    const out = [];
    const sourceCards = running.length > 0 ? running : cards.slice(0, 4);
    for (const c of sourceCards) {
      for (const l of (c.logs || []).slice(-120)) {
        const ch = (l.ch || c.node || 'SYSTEM').toUpperCase();
        const isThink = /^\s*\[think\]/i.test(l.text || '');
        if (streamFilter !== 'ALL' && ch !== streamFilter) continue;
        if (thoughtsOnly && !isThink) continue;
        out.push({ ...l, ch, isThink, cardId: c.id, cardTitle: c.title });
      }
    }
    return out.slice(-200);
  }, [cards, running.length, streamFilter, thoughtsOnly]);

  useEffect(() => {
    if (!streamPinnedRef.current) return;
    if (streamBoxRef.current) streamBoxRef.current.scrollTop = streamBoxRef.current.scrollHeight;
  }, [unifiedLogs.length]);

  return (
    <div className="h-full overflow-y-auto bg-[#212121] p-4 md:p-6">
      <div className="max-w-5xl mx-auto space-y-5 md:space-y-6">
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div className="min-w-0">
            <h2 className="text-base md:text-lg font-semibold text-white tracking-tight">Cluster Nodes &amp; A2A Agent Cards</h2>
            <p className="text-xs text-[#8e8e8e] mt-0.5">
              Live hardware telemetry across your distributed local `llama-server` syndicate
            </p>
          </div>
          <button
            onClick={copyUrl}
            className="px-3 py-2 rounded-xl bg-[#171717] hover:bg-[#2a2a2a] border border-white/[0.08] text-xs text-[#d4d4d4] flex items-center gap-2 transition cursor-pointer max-w-full"
          >
            <Radio className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            <span className="font-mono truncate">http://127.0.0.1:18000/v1</span>
            {copied ? <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" /> : <Copy className="w-3.5 h-3.5 text-[#8e8e8e] shrink-0" />}
          </button>
        </div>

        {/* 3 GPU Node Cards */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {agents.map((a) => (
            <div key={a.id} className="rounded-2xl bg-[#171717] border border-white/[0.07] p-5 flex flex-col justify-between gap-4">
              <div>
                <div className="flex items-center justify-between mb-3">
                  <div className="flex items-center gap-2">
                    <span className={`w-2.5 h-2.5 rounded-full ${
                      a.status === 'idle' ? 'bg-emerald-400' : a.status === 'busy' ? 'bg-amber-400 animate-pulse' : 'bg-red-400'
                    }`} />
                    <span className="text-sm font-semibold text-white">{a.name}</span>
                  </div>
                  {a.capabilities?.vision && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-fuchsia-500/15 text-fuchsia-300 text-[10px] font-semibold">
                      <Eye className="w-3 h-3" /> VISION
                    </span>
                  )}
                </div>

                <div className="text-xs text-[#9b9b9b] space-y-1.5">
                  <div className="flex justify-between"><span>Hardware</span><span className="text-[#e5e5e5] font-medium">{a.gpu}</span></div>
                  <div className="flex justify-between"><span>Host</span><span className="text-[#e5e5e5]">{a.hostLabel || a.id}</span></div>
                  <div className="flex justify-between"><span>Model Alias</span><span className="font-mono text-[#e5e5e5]">{a.model}</span></div>
                  <div className="flex justify-between"><span>Latency</span><span className="text-[#e5e5e5]">{a.pingMs != null ? `${a.pingMs} ms` : 'offline'}</span></div>
                  <div className="flex justify-between">
                    <span>Slot State</span>
                    <span className={a.status === 'busy' ? 'text-amber-300 font-medium' : 'text-emerald-400'}>
                      {a.slots?.is_processing ? `Decoding (${a.slots.n_decoded || 0} tok)` : a.status}
                    </span>
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap gap-1.5 pt-2 border-t border-white/[0.06]">
                {(a.capabilities?.skills || []).map((s) => (
                  <span key={s} className="px-2 py-0.5 rounded-md bg-white/[0.06] text-[10.5px] text-[#b4b4b4]">
                    {s}
                  </span>
                ))}
              </div>
            </div>
          ))}
        </div>

        {/* Active Sub-Agent Runs */}
        <div className="rounded-2xl bg-[#171717] border border-white/[0.07] p-5">
          <div className="flex items-center gap-2 mb-3">
            <Activity className="w-4 h-4 text-[#b4b4b4]" />
            <h3 className="text-sm font-semibold text-white">Active Sub-Agent Processes ({running.length})</h3>
          </div>
          {running.length === 0 ? (
            <div className="text-xs text-[#7a7a7a] py-4">
              All GPUs are currently idle. Start a card on the Kanban Board or send a 3-GPU Swarm prompt to see live sub-agent execution here.
            </div>
          ) : (
            <div className="space-y-2">
              {running.map((c) => (
                <div
                  key={c.id}
                  onClick={() => onSelectCard(c.id)}
                  className="p-3.5 rounded-xl bg-[#242424] hover:bg-[#2a2a2a] border border-white/[0.06] flex items-center justify-between cursor-pointer transition"
                >
                  <div>
                    <div className="text-sm font-medium text-white flex items-center gap-2">
                      <Zap className="w-3.5 h-3.5 text-amber-400" /> {c.title}
                    </div>
                    <div className="text-xs text-[#8e8e8e] mt-0.5">
                      Last log: {c.logs?.[c.logs.length - 1]?.text?.slice(0, 100) || 'Starting…'}
                    </div>
                  </div>
                  <span className="text-xs text-amber-300 font-medium">View Stream →</span>
                </div>
              ))}
            </div>
          )}
        </div>
        {/* Unified Live 3-GPU Thought & Tool Stream (Hermes-style) */}
        <div className="rounded-2xl bg-[#171717] border border-white/[0.07] overflow-hidden">
          <div className="px-5 py-3.5 border-b border-white/[0.06] flex items-center justify-between gap-3 flex-wrap">
            <div className="flex items-center gap-2">
              <Brain className="w-4 h-4 text-amber-300" />
              <h3 className="text-sm font-semibold text-white">Live 3-GPU Thought &amp; Tool Stream</h3>
              {running.length > 0 && (
                <span className="px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-300 text-[10.5px] font-medium animate-pulse">
                  LIVE ({running.length} active)
                </span>
              )}
            </div>
            <div className="flex items-center gap-1.5 flex-wrap">
              {['ALL', 'MAIN', 'DELL', 'LAPTOP'].map((ch) => (
                <button
                  key={ch}
                  onClick={() => setStreamFilter(ch)}
                  className={`px-2.5 py-0.5 rounded-full text-[11px] font-medium transition cursor-pointer ${
                    streamFilter === ch ? 'bg-white text-[#171717]' : 'bg-[#242424] text-[#9b9b9b] hover:text-white'
                  }`}
                >
                  {ch}
                </button>
              ))}
              <button
                onClick={() => setThoughtsOnly((v) => !v)}
                className={`px-2.5 py-0.5 rounded-full text-[11px] font-medium border transition cursor-pointer ${
                  thoughtsOnly
                    ? 'bg-amber-500/20 border-amber-500/35 text-amber-200'
                    : 'bg-[#242424] border-white/[0.06] text-[#9b9b9b] hover:text-white'
                }`}
              >
                Thoughts Only
              </button>
            </div>
          </div>
          <div
            ref={streamBoxRef}
            onScroll={() => {
              const el = streamBoxRef.current;
              if (el) streamPinnedRef.current = (el.scrollHeight - el.scrollTop - el.clientHeight) <= 56;
            }}
            className="p-4 bg-[#111111] font-mono text-[12px] leading-relaxed max-h-96 overflow-y-auto space-y-1"
          >
            {unifiedLogs.length === 0 ? (
              <div className="text-xs text-[#676767] py-8 text-center">
                No thoughts or tool events yet. Run any Kanban card or delegate from Chat to watch live reasoning across Main, Dell &amp; Laptop here.
              </div>
            ) : (
              unifiedLogs.map((l, idx) => {
                const isTool = /^\s*->\s/.test(l.text || '');
                const isResult = /^\s*<=\s/.test(l.text || '');
                const cls = l.isThink
                  ? 'text-amber-200/90 italic'
                  : isTool
                  ? 'text-sky-300 font-medium'
                  : isResult
                  ? 'text-emerald-200/80'
                  : 'text-[#d4d4d4]';
                return (
                  <div
                    key={idx}
                    onClick={() => onSelectCard(l.cardId)}
                    className="flex gap-2 hover:bg-white/[0.03] rounded px-1 cursor-pointer"
                    title={`Open card: ${l.cardTitle}`}
                  >
                    <span className="text-[#5a5a5a] shrink-0">{l.ts}</span>
                    <span className={`font-semibold w-16 shrink-0 ${STREAM_CH_COLORS[l.ch] || 'text-zinc-400'}`}>[{l.ch}]</span>
                    <span className={`${cls} whitespace-pre-wrap break-words`}>{l.text}</span>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
