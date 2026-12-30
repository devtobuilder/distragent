import { clusterProgressLabel } from '../lib/clusterProgress';
import React, { useState, useMemo, useRef, useEffect } from 'react';
import {
  Cpu, Eye, Copy, Check, Activity, Zap, Radio, Brain,
  ShieldAlert, Loader2, Gauge, AlertCircle, CheckCircle2, Layers, RefreshCw, Download,
} from 'lucide-react';
import { countRunningWorkers, getSwarmWorkers } from '../lib/swarmWorkers.js';

const STREAM_CH_COLORS = {
  POOL: 'text-emerald-300',
  MAIN: 'text-sky-300',
  DELL: 'text-amber-300',
  LAPTOP: 'text-fuchsia-300',
  VISION: 'text-fuchsia-300',
  VERIFY: 'text-emerald-300',
  SYNDICATE: 'text-indigo-300',
};

const CLUSTER_MODES = [
  {
    id: 'pool2',
    label: '27B Pool (2-GPU · 18GB)',
    sub: 'Main 3080 + Dell 2070 Ethernet · Laptop Vision & Voice stay active',
    badge: 'Recommended',
  },
  {
    id: 'daily',
    label: 'Daily (3-GPU Separate)',
    sub: 'Main :18080 · Dell :18081 · Laptop :18082',
    badge: null,
  },
  {
    id: 'pool3',
    label: '26B–31B Pool (3-GPU · 26GB)',
    sub: 'All 3 GPUs pooled (balanced 35/35/30 · q8_0 KV · Gemma 4 26B-A4B + Vision default)',
    badge: null,
  },
];

export default function AgentsView({
  agents,
  cards,
  clusterStatus,
  onRefreshNodes,
  onRestartBackend,
  onReconnectNode,
  onSwitchCluster,
  onDownloadModel,
  onBenchmarkCluster,
  onOptimizeNetwork,
  onSelectCard,
}) {
  const [copied, setCopied] = useState(false);
  const [streamFilter, setStreamFilter] = useState('ALL');
  const [thoughtsOnly, setThoughtsOnly] = useState(false);
  const [refreshBusy, setRefreshBusy] = useState(false);
  const [benchBusy, setBenchBusy] = useState(false);
  const [netBusy, setNetBusy] = useState(false);
  const [ubuntuPw, setUbuntuPw] = useState('');
  const [showTcpSetup, setShowTcpSetup] = useState(false);
  const [poolProfile, setPoolProfile] = useState(clusterStatus?.profile || 'fast');
  const [showSwitchLogs, setShowSwitchLogs] = useState(false);
  const streamBoxRef = useRef(null);
  const streamPinnedRef = useRef(true);

  async function handleRefreshNodes() {
    if (!onRefreshNodes || refreshBusy) return;
    setRefreshBusy(true);
    try { await onRefreshNodes(); } finally { setRefreshBusy(false); }
  }

  async function handleRunBenchmark() {
    if (!onBenchmarkCluster || benchBusy) return;
    setBenchBusy(true);
    try { await onBenchmarkCluster(); } finally { setBenchBusy(false); }
  }

  async function handleOptimizeNet(e) {
    if (e?.preventDefault) e.preventDefault();
    if (!onOptimizeNetwork || netBusy) return;
    setNetBusy(true);
    try {
      const r = await onOptimizeNetwork(ubuntuPw);
      if (r?.ok) {
        setUbuntuPw('');
        setShowTcpSetup(false);
      }
    } finally { setNetBusy(false); }
  }

  function copyUrl() {
    navigator.clipboard.writeText('http://127.0.0.1:18000/v1');
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  const running = cards.filter((c) => c.status === 'running');
  const workerCount = countRunningWorkers(running);
  const poolAgent = agents.find(a => a.id === 'pool');
  const poolOnline = !clusterStatus?.switching && poolAgent && poolAgent.status !== 'offline';
  const poolMode = clusterStatus?.activeMode;
  const showNetworkSetup = Boolean(poolOnline && onOptimizeNetwork && clusterStatus?.network &&
    ((clusterStatus.routes?.dell === 'ssh' && !clusterStatus.network.dellDirectReachable) ||
     (poolMode === 'pool3' && clusterStatus.routes?.laptop === 'ssh' && !clusterStatus.network.laptopDirectReachable)));
  useEffect(() => {
    if (!showNetworkSetup) { setShowTcpSetup(false); setUbuntuPw(''); }
  }, [showNetworkSetup]);
  const loadedModelId = poolOnline ? clusterStatus?.activeModelId : null;
  const memberIds = poolOnline && poolMode === 'pool3' ? ['main', 'dell', 'laptop']
    : poolOnline && poolMode === 'pool2' ? ['main', 'dell'] : [];
  const physicalNodes = agents.filter(a => a.id !== 'pool');
  const onlineNodes = physicalNodes.filter(a => memberIds.includes(a.id) || clusterStatus?.network?.devices?.[a.id] || a.status !== 'offline');
  const offlineNodes = physicalNodes.filter(a => !onlineNodes.includes(a));
  const slotColors = {
    connected: 'text-sky-300',
    pooled: 'text-emerald-300',
    idle: 'text-sky-300',
    busy: 'text-amber-300',
    offline: 'text-red-300',
  };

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
          <div className="flex items-center gap-2 flex-wrap">
            {onRestartBackend && (
              <button
                type="button"
                onClick={onRestartBackend}
                className="flex items-center gap-1.5 rounded-xl border border-white/[0.08] bg-[#171717] px-3 py-2 text-xs text-[#e5e5e5] hover:bg-[#2a2a2a]"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Restart Backend
              </button>
            )}
            {onRefreshNodes && (
              <button
                onClick={handleRefreshNodes}
                disabled={refreshBusy}
                className="px-3 py-2 rounded-xl bg-[#171717] hover:bg-[#2a2a2a] disabled:opacity-50 border border-white/[0.08] text-xs text-[#e5e5e5] flex items-center gap-1.5 transition cursor-pointer"
                title="Re-probe all GPU nodes, slots, and direct Ethernet link immediately"
              >
                <RefreshCw className={`w-3.5 h-3.5 text-sky-400 ${refreshBusy ? 'animate-spin' : ''}`} />
                <span>{refreshBusy ? 'Refreshing…' : 'Refresh Nodes'}</span>
              </button>
            )}
            <button
              onClick={copyUrl}
              className="px-3 py-2 rounded-xl bg-[#171717] hover:bg-[#2a2a2a] border border-white/[0.08] text-xs text-[#d4d4d4] flex items-center gap-2 transition cursor-pointer max-w-full"
            >
              <Radio className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              <span className="font-mono truncate">http://127.0.0.1:18000/v1</span>
              {copied ? <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" /> : <Copy className="w-3.5 h-3.5 text-[#8e8e8e] shrink-0" />}
            </button>
          </div>
        </div>

        {/* Native Cluster Mode Switcher & Live Loader */}
        <div className="rounded-2xl bg-[#171717] border border-white/[0.08] p-5 space-y-4">
          <div className="flex items-start justify-between gap-3 flex-wrap">
            <div>
              <div className="flex items-center gap-2">
                <Layers className="w-4 h-4 text-emerald-400" />
                <h3 className="text-sm font-semibold text-white">GPU Cluster Mode &amp; Live Loader</h3>
                {clusterStatus?.activeMode && clusterStatus.activeMode !== 'unknown' && (
                  <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 text-[10.5px] font-semibold uppercase">
                    {clusterStatus.activeMode === 'pool2'
                      ? 'Pool · 2 GPUs · 18 GB'
                      : clusterStatus.activeMode === 'pool3'
                      ? 'Pool · 3 GPUs · 26 GB'
                      : clusterStatus.activeMode === 'daily'
                      ? 'Daily 3-GPU'
                      : 'Offline'}
                  </span>
                )}
              </div>
              <p className="text-xs text-[#8e8e8e] mt-1">
                Switch GPU modes directly inside Distragent. If an existing GPU server needs Administrator permission to stop, Windows will prompt you once automatically.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={handleRunBenchmark}
              disabled={benchBusy || clusterStatus?.switching}
              className="px-3 py-1.5 rounded-xl bg-[#242424] hover:bg-[#2d2d2d] disabled:opacity-50 border border-white/[0.08] text-xs text-[#e5e5e5] flex items-center gap-1.5 transition cursor-pointer"
            >
              {benchBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin text-sky-400" /> : <Gauge className="w-3.5 h-3.5 text-sky-400" />}
              {benchBusy ? 'Measuring…' : 'Check VRAM & Speed'}
            </button>
            {poolOnline && (poolMode === 'pool2' || poolMode === 'pool3') && onSwitchCluster && (
              <button
                type="button"
                onClick={() => onSwitchCluster(poolMode, { action: 'reload', profile: poolProfile, modelId: loadedModelId })}
                className="flex items-center gap-1.5 rounded-xl border border-white/[0.08] bg-[#242424] px-3 py-1.5 text-xs text-[#e5e5e5] hover:bg-[#2d2d2d]"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Reload Pool
              </button>
            )}
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
            {CLUSTER_MODES.map((m) => {
              const isCurrent = clusterStatus?.activeMode === m.id && !clusterStatus?.switching;
              const isTarget = clusterStatus?.switching && clusterStatus?.targetMode === m.id;
              return (
                <button
                  key={m.id}
                  onClick={() => onSwitchCluster && onSwitchCluster(m.id, { profile: poolProfile })}
                  disabled={clusterStatus?.switching || isCurrent}
                  className={`text-left p-3.5 rounded-xl border transition cursor-pointer disabled:cursor-not-allowed ${
                    isTarget
                      ? 'bg-sky-500/15 border-sky-400/50'
                      : isCurrent
                      ? 'bg-emerald-500/10 border-emerald-500/40 hover:bg-emerald-500/15'
                      : 'bg-[#212121] border-white/[0.07] hover:bg-[#282828] hover:border-white/[0.15]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-white flex items-center gap-1.5">
                      {isTarget ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-sky-400" />
                      ) : isCurrent ? (
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                      ) : (
                        <RefreshCw className="w-3 h-3 text-[#8e8e8e]" />
                      )}
                      {m.label}
                    </span>
                    {m.badge && !isCurrent && (
                      <span className="px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-300 text-[9.5px] font-semibold">
                        {m.badge}
                      </span>
                    )}
                    {isCurrent && (
                      <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 text-[9.5px] font-semibold">
                        Active
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] text-[#8e8e8e] mt-1 leading-snug">{m.sub}</div>
                </button>
              );
            })}
          </div>

          {/* Free Traffic Routing & Prefill Profile Controls */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-white/[0.06] text-[11px]">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="text-[#8e8e8e]">Pool Speed Profile:</span>
              {[
                { id: 'fast', label: 'Fast 40K' },
                { id: 'max_ctx', label: 'Max Context 65K' },
                { id: 'exp_ub16', label: 'Experimental 40K' },
              ].map((p) => (
                <button
                  key={p.id}
                  type="button"
                  disabled={clusterStatus?.switching}
                  onClick={() => setPoolProfile(p.id)}
                  className={`px-2 py-0.5 rounded-lg border transition cursor-pointer disabled:opacity-50 ${
                    poolProfile === p.id
                      ? 'bg-sky-500/15 border-sky-400/40 text-sky-200 font-medium'
                      : 'bg-[#212121] border-white/[0.07] text-[#9b9b9b] hover:text-white'
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              {clusterStatus?.transport && (
                <span className={`px-2 py-0.5 rounded-lg border font-medium ${
                  clusterStatus.transport === 'direct_tcp'
                    ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                    : clusterStatus.transport === 'hybrid_tcp'
                    ? 'bg-sky-500/15 border-sky-500/35 text-sky-200'
                    : 'bg-amber-500/10 border-amber-500/25 text-amber-200'
                }`}>
                  {clusterStatus.transport === 'direct_tcp'
                    ? '⚡ Direct Raw TCP (Zero SSH)'
                    : clusterStatus.transport === 'hybrid_tcp'
                    ? '⚡ Hybrid Direct TCP + AES-NI SSH'
                    : 'AES-NI SSH Tunnel · SSD Cache ON'}
                </span>
              )}
              {showNetworkSetup && (
                <button
                  type="button"
                  disabled={netBusy || clusterStatus?.switching}
                  onClick={() => setShowTcpSetup((v) => !v)}
                  title="Configure Main 10.10.10.1/24 + Dell & Laptop firewall rules in 1 step"
                  className="px-2.5 py-0.5 rounded-lg bg-sky-500/20 hover:bg-sky-500/30 border border-sky-400/35 text-sky-200 font-medium transition cursor-pointer disabled:opacity-50"
                >
                  {netBusy ? 'Configuring…' : 'Setup Direct Raw TCP'}
                </button>
              )}
            </div>
          </div>

          {/* 1-Click Direct Raw TCP Setup Drawer (Main UAC + Dell & Laptop ufw) */}
          {showNetworkSetup && showTcpSetup && (
            <form onSubmit={handleOptimizeNet} className="rounded-xl bg-[#1a2232] border border-sky-500/30 p-3 space-y-2 text-xs">
              <div className="font-semibold text-white">One-Click Direct Raw TCP Setup (No Terminal Needed)</div>
              <p className="text-[11px] text-[#b4b4b4]">
                Sets <code className="text-white">10.10.10.1/24</code> on Main&apos;s Dell Ethernet port (via Windows UAC) and opens port <code className="text-white">50052</code> on Dell &amp; Laptop via SSH. Your Ubuntu sudo password is used once in memory and never saved.
              </p>
              <div className="flex items-center gap-2 flex-wrap">
                <input
                  type="password"
                  value={ubuntuPw}
                  onChange={(e) => setUbuntuPw(e.target.value)}
                  placeholder="Ubuntu sudo password for Dell & Laptop (optional if already open)"
                  className="flex-1 min-w-[220px] rounded-lg bg-[#111722] border border-white/[0.12] px-3 py-1.5 text-xs text-white"
                />
                <button
                  type="submit"
                  disabled={netBusy}
                  className="px-3.5 py-1.5 rounded-lg bg-sky-500 hover:bg-sky-400 text-[#0b1220] text-xs font-semibold cursor-pointer disabled:opacity-50"
                >
                  {netBusy ? 'Applying…' : 'Apply Direct TCP'}
                </button>
              </div>
            </form>
          )}

          {/* Pool Model Selector & 1-Click Hugging Face Downloader */}
          {(clusterStatus?.models?.length || 0) > 0 && (
            <div className="space-y-2 pt-2 border-t border-white/[0.06]">
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span className="text-[#9b9b9b] font-medium">Pooled Model Selection (Qwen3.8-27B &amp; Gemma 4)</span>
                {clusterStatus?.download?.active && (
                  <span className="text-sky-300 font-mono">
                    Downloading {clusterStatus.download.label}: {clusterStatus.download.downloadedGb}/{clusterStatus.download.totalGb} GB ({clusterStatus.download.pct}%)
                  </span>
                )}
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                {clusterStatus.models.map((mdl) => {
                  const isSelected = loadedModelId === mdl.id;
                  const isDownloadingThis = clusterStatus.download?.active && clusterStatus.download.modelId === mdl.id;
                  const canSwitch = mdl.installed && !isSelected && !clusterStatus.switching && onSwitchCluster;
                  const changeModel = () => {
                    const mode = mdl.minPool === 'pool3' || poolMode === 'pool3' ? 'pool3' : 'pool2';
                    onSwitchCluster(mode, { profile: poolProfile, modelId: mdl.id, modelLabel: mdl.label });
                  };
                  const ModelRow = canSwitch ? 'button' : 'div';
                  return (
                    <ModelRow
                      key={mdl.id}
                      {...(canSwitch ? { type: 'button', onClick: changeModel } : {})}
                      className={`text-left p-2.5 rounded-xl border flex items-center justify-between gap-2 transition ${
                        canSwitch ? 'cursor-pointer' : ''
                      } ${
                        isSelected
                          ? 'bg-emerald-500/10 border-emerald-500/40'
                          : 'bg-[#1f1f1f] border-white/[0.07] hover:border-white/[0.15]'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-white truncate flex items-center gap-1.5">
                          <span>{mdl.label}</span>
                          {mdl.minPool === 'pool3' && (
                            <span className="px-1.5 py-0.2 rounded bg-fuchsia-500/15 text-fuchsia-300 text-[9.5px]">3-GPU</span>
                          )}
                        </div>
                        <div className="text-[10.5px] text-[#8e8e8e] truncate mt-0.5">{mdl.notes}</div>
                      </div>
                      <div className="shrink-0 flex items-center gap-1.5">
                        {isSelected && <span className="text-[11px] font-medium text-emerald-300">Loaded</span>}
                        {!mdl.installed && (
                          <button
                            type="button"
                            disabled={Boolean(clusterStatus?.download?.active)}
                            onClick={(e) => {
                              e.stopPropagation();
                              onDownloadModel && onDownloadModel(mdl.id);
                            }}
                            className="px-2.5 py-1 rounded-lg bg-sky-500/20 hover:bg-sky-500/30 border border-sky-400/35 text-[11px] font-medium text-sky-200 flex items-center gap-1 cursor-pointer disabled:opacity-45"
                          >
                            {isDownloadingThis ? <Loader2 className="w-3 h-3 animate-spin" /> : <Download className="w-3 h-3" />}
                            {isDownloadingThis ? `${clusterStatus.download.pct}%` : 'Download'}
                          </button>
                        )}
                      </div>
                    </ModelRow>
                  );
                })}
              </div>
            </div>
          )}

          {/* Live Switch Progress Bar & Status */}
          {clusterStatus && (clusterStatus.switching || clusterStatus.phase === 'ready' || clusterStatus.phase === 'error' || clusterStatus.phase === 'awaiting_uac') && (
            <div className={`rounded-xl p-3.5 border space-y-2 ${
              clusterStatus.phase === 'error'
                ? 'bg-red-950/35 border-red-500/30'
                : clusterStatus.phase === 'awaiting_uac'
                ? 'bg-amber-950/40 border-amber-500/35'
                : clusterStatus.phase === 'ready'
                ? 'bg-emerald-950/25 border-emerald-500/25'
                : 'bg-[#111520] border-sky-500/25'
            }`}>
              <div className="flex items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2 min-w-0">
                  {clusterStatus.phase === 'awaiting_uac' ? (
                    <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0 animate-pulse" />
                  ) : clusterStatus.phase === 'error' ? (
                    <AlertCircle className="w-4 h-4 text-red-400 shrink-0" />
                  ) : clusterStatus.phase === 'ready' ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                  ) : (
                    <Loader2 className="w-4 h-4 text-sky-400 shrink-0 animate-spin" />
                  )}
                  <span className="font-medium text-white truncate">
                    {memberIds.includes('laptop') && clusterStatus.message === 'Laptop Vision & Voice reconnect triggered.'
                      ? 'Three-GPU pool ready'
                      : clusterStatus.message || 'Ready'}
                  </span>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <span className="tabular-nums text-[11px] text-[#b4b4b4] font-mono">
                    {clusterProgressLabel(clusterStatus)}
                  </span>
                  {(clusterStatus.logs?.length || 0) > 0 && (
                    <button
                      onClick={() => setShowSwitchLogs((v) => !v)}
                      className="text-[11px] text-sky-300 hover:text-sky-200 underline cursor-pointer"
                    >
                      {showSwitchLogs ? 'Hide log' : 'Show log'}
                    </button>
                  )}
                </div>
              </div>

              <div className="h-2 w-full rounded-full bg-white/[0.08] overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all duration-500 ${
                    clusterStatus.phase === 'error'
                      ? 'bg-red-500'
                      : clusterStatus.phase === 'awaiting_uac'
                      ? 'bg-amber-400'
                      : clusterStatus.phase === 'ready'
                      ? 'bg-emerald-400'
                      : 'bg-sky-400'
                  }`}
                  style={{ width: `${Math.max(clusterStatus.switching ? 5 : 0, clusterStatus.progress || 0)}%` }}
                />
              </div>

              {showSwitchLogs && (clusterStatus.logs?.length || 0) > 0 && (
                <div className="mt-2 p-2.5 rounded-lg bg-black/40 font-mono text-[11px] max-h-40 overflow-y-auto space-y-0.5">
                  {clusterStatus.logs.map((entry, idx) => (
                    <div key={idx} className={entry.level === 'error' ? 'text-red-300' : entry.level === 'warn' ? 'text-amber-300' : 'text-[#c4c4c4]'}>
                      <span className="text-[#666] mr-2">{entry.ts}</span>
                      <span>{entry.text}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Live VRAM Split & Token Speed Telemetry */}
          {clusterStatus?.speed && (
            <div className="flex flex-wrap items-center gap-2 text-[11.5px]">
              {clusterStatus.speed && (
                <span className="px-2.5 py-1 rounded-lg bg-emerald-500/10 border border-emerald-500/25 text-emerald-200 font-medium">
                  ⚡ Prefill {clusterStatus.speed.promptTokPerSec ?? '?'} tok/s · Gen {clusterStatus.speed.genTokPerSec ?? '?'} tok/s
                </span>
              )}
            </div>
          )}
        </div>

        <div className="space-y-3">
          <h3 className="text-sm font-semibold text-white">Devices ({physicalNodes.length})</h3>
          {[{ label: 'Online devices', nodes: onlineNodes }, { label: 'Offline devices', nodes: offlineNodes }].map(({ label, nodes }, index) => (
          <details key={label} open={index === 0} className="rounded-xl border border-white/[0.08] bg-[#171717]">
            <summary className="cursor-pointer px-4 py-3 text-sm font-semibold text-white">{label} ({nodes.length})</summary>
            <div className="grid grid-cols-1 gap-2 px-3 pb-3">
          {!nodes.length && <p className="px-2 py-1 text-xs text-[#9b9b9b]">No {label.toLowerCase()}.</p>}
          {nodes.map((a) => {
            const pooled = memberIds.includes(a.id);
            const connected = !pooled && a.status === 'offline' && clusterStatus?.network?.devices?.[a.id];
            const slotState = pooled ? 'pooled' : connected ? 'connected' : a.status;
            const latency = pooled ? poolAgent.pingMs : a.pingMs;
            const showVisionNote = pooled && a.id === 'laptop';
            const canReconnect = !pooled && a.status === 'offline' && onReconnectNode;
            const skills = pooled ? [] : a.capabilities?.skills || [];
            return (
            <div key={a.id} className="rounded-2xl bg-[#171717] border border-white/[0.07] p-5 flex flex-col justify-between gap-4">
              <div>
                <div className="flex items-center justify-between mb-3">
                  <div className="flex items-center gap-2">
                    <span aria-hidden="true" className={slotColors[slotState]}>●</span>
                    <span className="text-sm font-semibold text-white">{a.name}</span>
                  </div>
                  {!pooled && a.capabilities?.vision && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-fuchsia-500/15 text-fuchsia-300 text-[10px] font-semibold">
                      <Eye className="w-3 h-3" /> VISION
                    </span>
                  )}
                </div>

                <div className="text-xs text-[#9b9b9b] space-y-1.5">
                  <div className="flex justify-between"><span>Hardware</span><span className="text-[#e5e5e5] font-medium">{a.gpu}</span></div>
                  <div className="flex justify-between"><span>Host</span><span className="text-[#e5e5e5]">{a.hostLabel || a.id}</span></div>
                  <div className="flex justify-between"><span>Model Alias</span><span className="font-mono text-[#e5e5e5]">{pooled ? 'workbench-pooled' : a.model}</span></div>
                  {!connected && slotState !== 'offline' && latency != null && (
                    <div className="flex justify-between"><span>{pooled ? 'Pool latency (shared)' : 'Latency'}</span><span className="text-[#e5e5e5]">{latency} ms</span></div>
                  )}
                  <div className="flex justify-between">
                    <span>Slot State</span>
                    <span className={slotColors[slotState]}>
                      {pooled ? 'Online · In pool' : connected ? 'Online · Model offline' : a.slots?.is_processing ? `Decoding (${a.slots.n_decoded || 0} tok)` : a.status}
                    </span>
                  </div>
                </div>
              </div>

              {(skills.length > 0 || showVisionNote || canReconnect) && (
              <div className="space-y-2.5 pt-2 border-t border-white/[0.06]">
                {skills.length > 0 && <div className="flex flex-wrap gap-1.5">
                  {skills.map((s) => (
                    <span key={s} className="px-2 py-0.5 rounded-md bg-white/[0.06] text-[10.5px] text-[#b4b4b4]">
                      {s}
                    </span>
                  ))}
                </div>}
                {showVisionNote && (
                  <p className="text-xs text-[#9b9b9b]">
                    {poolAgent?.capabilities?.vision
                      ? 'Pool Vision is active directly on workbench-pooled.'
                      : 'Standalone Vision is available in 2-GPU Pool or Daily mode (or switch 3-GPU Pool to Gemma 4 26B-A4B + Vision).'}
                  </p>
                )}
                {canReconnect && (
                  <button
                    type="button"
                    disabled={clusterStatus?.switching}
                    onClick={() => onReconnectNode(a.id)}
                    className="w-full py-1.5 px-2.5 rounded-xl bg-white/[0.07] hover:bg-white/[0.14] disabled:opacity-45 border border-white/[0.08] text-[11px] font-medium text-white flex items-center justify-center gap-1.5 transition cursor-pointer"
                  >
                    <RefreshCw className="w-3 h-3 text-sky-300" />
                    {a.id === 'laptop'
                      ? 'Reconnect Laptop Vision'
                      : `Start Daily Mode (${a.id.toUpperCase()})`}
                  </button>
                )}
              </div>
              )}
            </div>
            );
          })}
            </div>
          </details>
          ))}
        </div>

        {/* Active Sub-Agent Runs */}
        <div className="rounded-2xl bg-[#171717] border border-white/[0.07] p-5">
          <div className="flex items-center gap-2 mb-3">
            <Activity className="w-4 h-4 text-[#b4b4b4]" />
            <h3 className="text-sm font-semibold text-white">Active GPU workers ({workerCount})</h3>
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
                      {c.mode === 'swarm'
                        ? (getSwarmWorkers(c, cards).map(worker => `${worker.node} · ${worker.label}`).join('  /  ') || 'Planning worker assignments')
                        : 'Last log: ' + (c.logs?.[c.logs.length - 1]?.text?.slice(0, 100) || 'Starting…')}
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
                  LIVE ({workerCount} workers)
                </span>
              )}
            </div>
            <div className="flex items-center gap-1.5 flex-wrap">
              {['ALL', 'POOL', 'MAIN', 'DELL', 'LAPTOP'].map((ch) => (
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
