import React, { useState, useRef, useEffect } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  ArrowUp, Square, Plus, ChevronDown, ChevronRight, Sparkles, Copy, Check,
  Eye, Cpu, Rocket, Globe, X, Image as ImageIcon, KanbanSquare,
  FolderOpen, FileCode2, Mic, MicOff, AudioLines, Volume2, SlidersHorizontal, Loader2,
  Brain, Wrench, Terminal, AlertCircle, CheckCircle2, Menu, MessageSquare, ListChecks, Play, RotateCcw, FastForward,
} from 'lucide-react';
import { api } from '../lib/api.js';
import { countRunningWorkers } from '../lib/swarmWorkers.js';
import { MicRecorder, transcribeLocalWav, fetchLocalTtsBlob } from '../lib/audio.js';
import VoiceModeOverlay from './VoiceModeOverlay.jsx';
import { GeminiLogo, ChatGptLogo, ManagerLogo } from './ManagerLogos.jsx';

function formatElapsed(ms) {
  const totalSec = Math.max(0, Math.floor((ms || 0) / 1000));
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hrs > 0) return `${hrs}h ${String(mins).padStart(2, '0')}m ${String(secs).padStart(2, '0')}s`;
  if (mins > 0) return `${mins}m ${String(secs).padStart(2, '0')}s`;
  return `${secs}s`;
}

function describeActiveWork(m) {
  const runningTool = [...(m.toolCalls || [])].reverse().find((t) => t.status === 'running');
  if (runningTool) {
    const a = runningTool.args || {};
    switch (runningTool.name) {
      case 'read_file': return `Reading ${a.path || 'file'}…`;
      case 'list_files': return `Listing ${a.dir || 'project files'}…`;
      case 'search_code':
      case 'search_text': return `Searching "${a.query || ''}"…`;
      case 'edit_file':
      case 'patch_file': return `Editing ${a.path || 'file'}…`;
      case 'write_file': return `Writing ${a.path || 'file'}…`;
      case 'run_script': return `Running npm run ${a.script || 'script'}…`;
      case 'run_cmd': return `Running ${String(a.command || 'command').slice(0, 42)}…`;
      case 'lookup_docs': return `Looking up docs for "${a.query || a.topic || 'reference'}"…`;
      case 'ask_manager': return 'Consulting Cloud Manager…';
      case 'complete_task': return 'Finalizing task…';
      case 'report_blocked': return 'Reporting blocker…';
      case 'vision_inspect': return 'Inspecting image on Laptop Vision…';
      case 'web_search': return `Searching web "${a.query || ''}"…`;
      case 'web_fetch': return `Reading ${String(a.url || 'webpage').slice(0, 40)}…`;
      case 'git_diff': return 'Checking git diff…';
      case 'load_skill': return `Loading skill ${a.name || ''}…`;
      case 'generate_3d_glb': return `Modeling 3D ${a.preset || 'asset'} (${a.outputPath || '.glb'})…`;
      case 'generate_sfx_wav': return `Synthesizing SFX ${a.preset || ''}…`;
      case 'generate_voice_asset': return `Generating voice clip (${a.outputPath || '.wav'})…`;
      case 'generate_texture_png': return `Generating texture ${a.preset || ''}…`;
      case 'browser_open': return `Opening ${String(a.url || 'page').slice(0, 40)}…`;
      case 'browser_snapshot': return 'Inspecting browser accessibility tree…';
      case 'browser_screenshot': return 'Capturing browser screenshot…';
      case 'verify_project': return 'Running automated project verification…';
      case 'check_tools': return 'Checking installed local tools…';
      case 'install_tool': return `Installing ${Array.isArray(a.packages) ? a.packages.join(', ') : (a.source || 'tool')}…`;
      case 'save_skill': return `Saving skill ${a.name || a.id || ''}…`;
      case 'delegate_node': return `Delegating to ${String(a.node || 'node').toUpperCase()}…`;
      case 'create_plan': return `Creating execution plan (${a.title || 'milestones'})…`;
      case 'dispatch_swarm': return 'Launching 3-GPU Swarm…';
      case 'check_cluster_status': return 'Checking cluster status…';
      default: return `Running ${runningTool.name}…`;
    }
  }
  if (m.liveStatus) return m.liveStatus;
  if (m.isThinking) return 'Thinking…';
  if (m.content && m.content.trim().length > 0) return 'Writing response…';
  return `Starting on ${m.node ? String(m.node).toUpperCase() : 'local GPU'}…`;
}

function WorkingStatusBar({ message }) {
  const isWorking = !!(message?.inProgress || message?.finalizing);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!isWorking) return;
    const id = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(id);
  }, [isWorking]);

  if (!isWorking) return null;
  const elapsed = Math.max(0, now - (message.startedAt || now));
  const label = message?.finalizing
    ? 'Summarizing results from all GPU nodes'
    : describeActiveWork(message).replace(/…$/, '');

  return (
    <div className="mt-1.5 inline-flex items-center gap-1.5 text-[13px] text-[#8e8e8e] select-none flex-wrap">
      <Loader2 className="w-3.5 h-3.5 animate-spin opacity-75 shrink-0" />
      <span className="animate-pulse">Working · {label}</span>
      <span className="opacity-60">·</span>
      <span className="tabular-nums opacity-85">{formatElapsed(elapsed)}</span>
    </div>
  );
}

function ThinkingBlock({ reasoning, thinkingMs, isThinkingNow, defaultOpen }) {
  const [open, setOpen] = useState(!!defaultOpen);
  const boxRef = useRef(null);
  const pinnedRef = useRef(true);
  useEffect(() => {
    setOpen(!!defaultOpen);
  }, [defaultOpen]);

  useEffect(() => {
    if (!open || !pinnedRef.current) return;
    if (boxRef.current) boxRef.current.scrollTop = boxRef.current.scrollHeight;
  }, [open, reasoning?.length]);

  if (!reasoning && !isThinkingNow) return null;
  const secs = thinkingMs >= 1000 ? formatElapsed(thinkingMs) : (thinkingMs > 0 ? `${(thinkingMs / 1000).toFixed(1)}s` : '');

  return (
    <div className="mt-2">
      <button
        type="button"
        onClick={() => { pinnedRef.current = true; setOpen((v) => !v); }}
        className="inline-flex items-center gap-1 text-[13px] text-[#8e8e8e] hover:text-[#c4c4c4] transition cursor-pointer select-none"
      >
        <span className={isThinkingNow ? 'animate-pulse' : ''}>
          {isThinkingNow
            ? `Thinking${secs ? ` · ${secs}` : '…'}`
            : `Thought${secs ? ` for ${secs}` : ''}`}
        </span>
        {open ? (
          <ChevronDown className="w-3.5 h-3.5 opacity-70" />
        ) : (
          <ChevronRight className="w-3.5 h-3.5 opacity-70" />
        )}
      </button>
      {open && (
        <div
          ref={boxRef}
          onScroll={() => {
            const el = boxRef.current;
            if (el) pinnedRef.current = (el.scrollHeight - el.scrollTop - el.clientHeight) <= 48;
          }}
          className="mt-1.5 pl-3 border-l border-white/[0.12] text-[12.5px] leading-relaxed text-[#8a8a8a] whitespace-pre-wrap max-h-72 overflow-y-auto"
        >
          {reasoning || 'Thinking…'}
        </div>
      )}
    </div>
  );
}

function summarizeToolArgs(name, args) {
  if (!args || typeof args !== 'object') return '';
  if (name === 'delegate_node') {
    const n = args.node ? `[${String(args.node).toUpperCase()}] ` : '';
    const f = Array.isArray(args.files) && args.files.length ? ` (${args.files.join(', ')})` : '';
    return `${n}${args.title || ''}${f}`.trim();
  }
  if (name === 'dispatch_swarm') return `[3-GPU SWARM] ${args.title || ''}`.trim();
  if (args.path) return args.path + (args.startLine ? `:${args.startLine}${args.endLine ? '-' + args.endLine : ''}` : '');
  if (args.command) return args.command;
  if (args.query) return `"${args.query}"`;
  if (args.dir) return args.dir;
  if (args.imagePath) return args.imagePath;
  const s = JSON.stringify(args);
  return s === '{}' ? '' : s.slice(0, 70);
}

function formatActionLabel(tc, linkedCard, parentRoot = null) {
  const a = tc.args || {};
  const active = tc.status === 'running';
  const failed = tc.status === 'done' && tc.ok === false;
  switch (tc.name) {
    case 'read_file': {
      const loc = a.path ? `${a.path}${a.startLine ? `:${a.startLine}${a.endLine ? `-${a.endLine}` : ''}` : ''}` : 'file';
      return active ? `Reading ${loc}` : failed ? `Read failed · ${loc}` : `Read ${loc}`;
    }
    case 'list_files':
      return active ? `Listing ${a.dir || 'files'}` : failed ? `List failed · ${a.dir || 'files'}` : `Listed ${a.dir || 'files'}`;
    case 'search_code':
    case 'search_text':
      return active ? `Searching "${a.query || ''}"` : `Searched "${a.query || ''}"`;
    case 'edit_file':
    case 'patch_file':
      return active ? `Editing ${a.path || 'file'}` : failed ? `Edit failed · ${a.path || 'file'}` : `Edited ${a.path || 'file'}`;
    case 'write_file':
      return active ? `Writing ${a.path || 'file'}` : failed ? `Write failed · ${a.path || 'file'}` : `Wrote ${a.path || 'file'}`;
    case 'run_script': {
      const sc = String(a.script || 'script');
      return active ? `Running npm run ${sc}` : failed ? `Script failed · ${sc}` : `Ran npm run ${sc}`;
    }
    case 'run_cmd': {
      const cmd = String(a.command || 'command').slice(0, 56);
      return active ? `Running ${cmd}` : failed ? `Command failed · ${cmd}` : `Ran ${cmd}`;
    }
    case 'lookup_docs':
      return active ? `Looking up docs "${a.query || a.topic || ''}"` : `Checked docs "${a.query || a.topic || ''}"`;
    case 'ask_manager':
      return active ? 'Consulting Cloud Manager' : failed ? 'Cloud Manager unavailable' : 'Consulted Cloud Manager';
    case 'complete_task':
      return 'Completed task';
    case 'report_blocked':
      return 'Reported blocker';
    case 'vision_inspect':
      return active ? `Inspecting ${a.imagePath || 'image'}` : `Inspected ${a.imagePath || 'image'}`;
    case 'web_search':
      return active ? `Searching web "${a.query || ''}"` : `Searched web "${a.query || ''}"`;
    case 'web_fetch':
      return active ? `Reading ${String(a.url || 'page').slice(0, 44)}` : `Read ${String(a.url || 'page').slice(0, 44)}`;
    case 'git_diff':
      return active ? 'Checking git diff' : 'Checked git diff';
    case 'load_skill':
      return active ? `Loading skill ${a.name || ''}` : `Loaded skill ${a.name || ''}`;
    case 'generate_3d_glb':
      return active ? `Modeling 3D ${a.outputPath || '.glb'}` : `Generated 3D model ${a.outputPath || '.glb'}`;
    case 'generate_sfx_wav':
      return active ? `Synthesizing ${a.preset || 'SFX'}` : `Generated SFX ${a.outputPath || a.preset || '.wav'}`;
    case 'generate_voice_asset':
      return active ? `Generating voice ${a.outputPath || '.wav'}` : `Generated voice ${a.outputPath || '.wav'}`;
    case 'generate_texture_png':
      return active ? `Generating texture ${a.preset || ''}` : `Generated texture ${a.outputPath || a.preset || '.png'}`;
    case 'browser_open':
      return active ? `Opening ${String(a.url || 'page').slice(0, 44)}` : `Opened ${String(a.url || 'page').slice(0, 44)}`;
    case 'browser_snapshot':
      return active ? 'Reading browser snapshot' : 'Captured browser snapshot';
    case 'browser_screenshot':
      return active ? 'Capturing screenshot' : `Captured ${a.filename || 'screenshot'}`;
    case 'browser_act':
      return active ? `Browser ${a.action || 'action'}` : `Ran browser ${a.action || 'action'}`;
    case 'browser_close':
      return 'Closed browser';
    case 'verify_project':
      return active ? 'Verifying project (syntax + runtime)' : failed ? 'Verification failed' : 'Verified project';
    case 'check_tools':
      return active ? 'Checking local tools' : 'Checked local tools';
    case 'install_tool': {
      const pkgs = Array.isArray(a.packages) && a.packages.length ? a.packages.join(', ') : (a.source || 'tool');
      return active ? `Installing ${pkgs}` : failed ? `Install failed · ${pkgs}` : `Installed ${pkgs}`;
    }
    case 'save_skill':
      return active ? `Saving skill ${a.id || ''}` : `Saved skill ${a.id || ''}`;
    case 'check_cluster_status':
      return active ? 'Checking cluster status' : 'Checked cluster status';
    case 'delegate_node': {
      const node = String(linkedCard?.node || a.node || 'node').toUpperCase();
      const target = Array.isArray(a.files) && a.files.length ? a.files.join(', ') : (a.title || 'task');
      const retryTag = linkedCard?.retryCount > 0 ? ` (auto-retry ${linkedCard.retryCount}/${linkedCard.maxRetries || 2})` : '';
      const wfStatus = parentRoot?.workflow?.status || linkedCard?.workflow?.status;
      if (wfStatus === 'passed') return `Verified on ${node} · ${target}`;
      if (wfStatus && ['collecting', 'queued', 'running', 'verifying', 'waiting'].includes(wfStatus)) {
        return `Working… (${wfStatus}) on ${node}${retryTag} · ${target}`;
      }
      if (linkedCard?.status === 'running') return `Working… on ${node}${retryTag} · ${target}`;
      if (linkedCard?.status === 'done') return `Done on ${node}${retryTag} · ${target}`;
      if (linkedCard?.status === 'failed') return `Failed on ${node}${retryTag} · ${target}`;
      return active ? `Working… delegating to ${node} · ${target}` : `Delegated to ${node} · ${target}`;
    }
    case 'dispatch_swarm': {
      const retryTag = linkedCard?.retryCount > 0 ? ` (auto-retry ${linkedCard.retryCount}/${linkedCard.maxRetries || 2})` : '';
      const wfStatus = parentRoot?.workflow?.status || linkedCard?.workflow?.status;
      if (wfStatus === 'passed') return `Verified on 3-GPU Swarm · ${a.title || 'task'}`;
      if (wfStatus && ['collecting', 'queued', 'running', 'verifying', 'waiting'].includes(wfStatus)) {
        return `Working… (${wfStatus}) on 3-GPU Swarm${retryTag} · ${a.title || 'task'}`;
      }
      if (linkedCard?.status === 'running') return `Working… on 3-GPU Swarm${retryTag} · ${a.title || 'task'}`;
      if (linkedCard?.status === 'done') return `Done on 3-GPU Swarm${retryTag} · ${a.title || 'task'}`;
      if (linkedCard?.status === 'failed') return `Failed on 3-GPU Swarm${retryTag} · ${a.title || 'task'}`;
      return `Dispatched 3-GPU Swarm · ${a.title || 'task'}`;
    }
    default: {
      const s = summarizeToolArgs(tc.name, a);
      return s ? `${tc.name} ${s}` : tc.name;
    }
  }
}

function extractMediaFromTool(tc) {
  let parsed = null;
  if (typeof tc.output === 'string' && tc.output.trim().startsWith('{')) {
    try { parsed = JSON.parse(tc.output); } catch {}
  }
  const rel = parsed?.path || tc.args?.outputPath || null;
  if (!rel || typeof rel !== 'string') return null;
  const clean = rel.replace(/\\/g, '/').replace(/^\.\//, '');
  if (/\.(?:wav|mp3|ogg|m4a|webm|flac)$/i.test(clean)) return { kind: 'audio', rel: clean };
  if (/\.(?:png|jpg|jpeg|webp|gif|svg)$/i.test(clean)) return { kind: 'image', rel: clean };
  return null;
}

function extractAudioRefsFromText(text) {
  if (!text) return [];
  const found = new Set();
  const rx = /(?:`|["'(]|^|\s)([a-zA-Z0-9_./-]+\.(?:wav|mp3|ogg|m4a|flac))(?=`|["')]|\s|$|[.,;:])/gi;
  let m;
  while ((m = rx.exec(text)) !== null) {
    const rel = m[1].replace(/^\.\//, '');
    if (rel && !rel.startsWith('http')) found.add(rel);
  }
  return [...found];
}

function InlineAudioPlayer({ rel, cwd, cacheKey }) {
  const [audioErr, setAudioErr] = useState(false);
  const src = `/api/project-file?cwd=${encodeURIComponent(cwd || '')}&rel=${encodeURIComponent(rel)}${cacheKey ? `&v=${encodeURIComponent(cacheKey)}` : ''}`;
  const name = rel.split('/').pop();
  return (
    <div className="mt-2 rounded-2xl bg-[#171717] border border-white/[0.08] px-3 py-2 flex flex-col sm:flex-row sm:items-center gap-2 max-w-md">
      <div className="flex items-center gap-2 min-w-0">
        <Volume2 className={`w-3.5 h-3.5 shrink-0 ${audioErr ? 'text-red-400' : 'text-emerald-400'}`} />
        <span className="text-xs font-mono text-[#e5e5e5] truncate" title={rel}>{name}</span>
      </div>
      {audioErr ? (
        <span className="text-[11px] text-red-300">Invalid WAV/audio header — ask Distragent to regenerate via generate_sfx_wav</span>
      ) : (
        <audio
          key={src}
          controls
          preload="metadata"
          src={src}
          onError={() => setAudioErr(true)}
          className="h-8 w-full sm:w-56 shrink-0"
        />
      )}
    </div>
  );
}

function ToolCallCard({ tc, defaultOpen, onOpenKanbanCard, linkedCard, allCards = [], projectCwd }) {
  const [open, setOpen] = useState(!!defaultOpen);
  const [now, setNow] = useState(() => Date.now());
  const logBoxRef = useRef(null);
  const logPinnedRef = useRef(true);
  useEffect(() => { setOpen(!!defaultOpen); }, [defaultOpen]);

  const childLanes = linkedCard?.workflow?.plan
    ? allCards.filter((c) => c.workflowId === linkedCard.workflowId && c.lane)
    : [];
  const laneOrder = { main: 0, dell: 1, laptop: 2 };
  const sortedChildLanes = [...childLanes].sort(
    (a, b) => (laneOrder[String(a.lane || a.node || '').toLowerCase()] ?? 9) - (laneOrder[String(b.lane || b.node || '').toLowerCase()] ?? 9)
  );
  const combinedLogs = childLanes.length > 0
    ? [...(linkedCard?.logs || []), ...childLanes.flatMap((l) => l.logs || [])]
        .map((entry, idx) => ({ entry, idx }))
        .sort((a, b) => (a.entry.tsMs && b.entry.tsMs ? a.entry.tsMs - b.entry.tsMs : a.idx - b.idx))
        .map((item) => item.entry)
    : (linkedCard?.logs || []);

  const running = tc.status === 'running';
  const failed = tc.status === 'done' && tc.ok === false;
  const parentRoot = linkedCard?.workflowId
    ? allCards.find((c) => c.workflowId === linkedCard.workflowId && c.workflow)
    : (linkedCard?.workflow ? linkedCard : null);
  const wfStatus = parentRoot?.workflow?.status;
  const workflowActive = Boolean(wfStatus && ['collecting', 'queued', 'running', 'verifying', 'waiting'].includes(wfStatus));
  const workflowPassed = wfStatus === 'passed';
  const workerRunning = workflowActive || linkedCard?.status === 'running' || childLanes.some((l) => l.status === 'running');
  const workerDone = workflowPassed || (!workflowActive && linkedCard?.status === 'done');
  const workerFailed = !workflowActive && !workflowPassed && (wfStatus === 'blocked' || linkedCard?.status === 'failed');

  useEffect(() => {
    if (!workerRunning) return;
    const id = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(id);
  }, [workerRunning]);

  const label = formatActionLabel(tc, linkedCard, parentRoot);
  const recentLogs = combinedLogs.slice(-60);
  const lastLog = combinedLogs[combinedLogs.length - 1];
  const lastLogKey = `${combinedLogs.length}:${lastLog?.tsMs || ''}:${lastLog?.text?.slice(0, 40) || ''}`;
  const media = tc.status === 'done' && tc.ok !== false ? extractMediaFromTool(tc) : null;

  useEffect(() => {
    if (!open || !logPinnedRef.current) return;
    if (logBoxRef.current) logBoxRef.current.scrollTop = logBoxRef.current.scrollHeight;
  }, [open, lastLogKey]);

  const workerElapsedMs = workerRunning && linkedCard?.startedAt
    ? Math.max(0, now - new Date(linkedCard.startedAt).getTime())
    : 0;

  const metaSuffix = linkedCard
    ? workerRunning
      ? `${formatElapsed(workerElapsedMs)}`
      : workerDone
      ? `${linkedCard.durationSec != null ? formatElapsed(linkedCard.durationSec * 1000) : ''}`
      : workerFailed
      ? `exit ${linkedCard.exitCode ?? 1}`
      : linkedCard.status
    : tc.ms != null
    ? `${tc.ms}ms`
    : '';

  return (
    <div className="mt-1.5">
      <div className="flex items-center gap-2 flex-wrap">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className={`inline-flex items-center gap-1.5 text-[13px] transition cursor-pointer select-none min-w-0 max-w-full ${
            failed || workerFailed
              ? 'text-red-400/85 hover:text-red-300'
              : 'text-[#8e8e8e] hover:text-[#c4c4c4]'
          }`}
        >
          {(running || workerRunning) && <Loader2 className="w-3 h-3 animate-spin opacity-80 shrink-0" />}
          <span className={`truncate ${running || workerRunning ? 'animate-pulse' : ''}`}>
            {label}
            {metaSuffix ? ` · ${metaSuffix}` : ''}
          </span>
          {open ? (
            <ChevronDown className="w-3.5 h-3.5 opacity-70 shrink-0" />
          ) : (
            <ChevronRight className="w-3.5 h-3.5 opacity-70 shrink-0" />
          )}
        </button>
      </div>

      {sortedChildLanes.length > 0 && (
        <div className="mt-1.5 space-y-1 rounded-xl bg-[#161616] border border-white/[0.06] px-2.5 py-2 text-[11.5px]">
          {sortedChildLanes.map((lane) => {
            const nodeName = String(lane.lane || lane.node || 'NODE').toUpperCase();
            const planTask = linkedCard?.workflow?.plan?.tasks?.find(
              (t) => String(t.node || '').toLowerCase() === String(lane.lane || lane.node || '').toLowerCase()
            );
            const stage = lane.stage || planTask?.stage || 'build';
            const lastAction = [...(lane.logs || [])].reverse().find((entry) => /^\s*->/.test(entry.text || ''))?.text || '';
            const activity = lane.livePhase || lastAction;
            const editedCount = Array.isArray(lane.editedFiles) ? lane.editedFiles.length : 0;
            const nodeColor = nodeName === 'MAIN'
              ? 'text-sky-300'
              : nodeName === 'DELL'
              ? 'text-amber-300'
              : nodeName === 'LAPTOP'
              ? 'text-fuchsia-300'
              : 'text-[#d4d4d4]';
            const statusColor = lane.status === 'running'
              ? 'text-amber-300'
              : lane.status === 'done'
              ? 'text-emerald-300'
              : lane.status === 'failed'
              ? 'text-red-300'
              : 'text-[#8e8e8e]';

            return (
              <div key={lane.id || nodeName} className="flex items-center gap-2 min-w-0 flex-wrap sm:flex-nowrap">
                <span className={`font-mono font-semibold w-14 shrink-0 ${nodeColor}`}>{nodeName}</span>
                <span className={`px-1.5 py-0.5 rounded text-[10px] uppercase font-semibold shrink-0 border ${
                  stage === 'qa'
                    ? 'bg-fuchsia-500/15 text-fuchsia-200 border-fuchsia-500/25'
                    : 'bg-white/[0.06] text-[#c4c4c4] border-white/[0.08]'
                }`}>
                  {stage}
                </span>
                <span className={`inline-flex items-center gap-1 font-medium shrink-0 ${statusColor}`}>
                  {(lane.status === 'running' || lane.pendingRetry) && <Loader2 className="w-3 h-3 animate-spin shrink-0" />}
                  <span>{lane.pendingRetry ? 'recovering' : (lane.status || 'queued')}</span>
                </span>
                {activity && (
                  <span className="text-[#9b9b9b] truncate min-w-0 flex-1 font-mono text-[11px]" title={activity}>
                    {activity}
                  </span>
                )}
                <span className={`ml-auto shrink-0 px-1.5 py-0.5 rounded font-mono text-[10.5px] ${
                  editedCount > 0 ? 'bg-emerald-500/10 text-emerald-300' : 'bg-white/[0.04] text-[#7a7a7a]'
                }`}>
                  {editedCount} edited
                </span>
              </div>
            );
          })}
        </div>
      )}

      {/* Always show inline audio player right under generated SFX/voice actions so user can press Play immediately */}
      {media?.kind === 'audio' && projectCwd && (
        <InlineAudioPlayer rel={media.rel} cwd={projectCwd} />
      )}

      {/* Show inline image thumbnail right under generated textures */}
      {media?.kind === 'image' && projectCwd && (
        <div className="mt-2 inline-flex flex-col gap-1 rounded-2xl bg-[#171717] border border-white/[0.08] p-2">
          <img
            src={`/api/project-file?cwd=${encodeURIComponent(projectCwd)}&rel=${encodeURIComponent(media.rel)}`}
            alt={media.rel}
            className="w-36 h-36 object-cover rounded-xl bg-black border border-white/[0.06]"
          />
          <span className="text-[11px] font-mono text-[#9b9b9b] truncate max-w-[144px]">{media.rel}</span>
        </div>
      )}

      {/* Distinct structured breakdown when expanded */}
      {open && (
        <div className="mt-2 ml-0.5 pl-3.5 border-l-2 border-white/[0.12] space-y-2.5 text-[12px]">
          <div className="flex items-center justify-between gap-2 text-[11px] font-mono text-[#7a7a7a] flex-wrap">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="px-1.5 py-0.5 rounded bg-white/[0.05] text-[#c4c4c4]">{tc.name}</span>
              {linkedCard && (
                <span className={`px-1.5 py-0.5 rounded uppercase font-semibold text-[10px] ${
                  workerRunning
                    ? 'bg-amber-500/15 text-amber-300'
                    : workerDone
                    ? 'bg-emerald-500/15 text-emerald-300'
                    : workerFailed
                    ? 'bg-red-500/15 text-red-300'
                    : 'bg-white/[0.05] text-[#9b9b9b]'
                }`}>
                  {linkedCard.node} · {linkedCard.status}
                </span>
              )}
              {tc.ms != null && <span>{tc.ms}ms</span>}
            </div>
            {tc.cardId && onOpenKanbanCard && (
              <button
                type="button"
                onClick={() => onOpenKanbanCard(tc.cardId)}
                className="px-2 py-0.5 rounded-full bg-white/[0.06] hover:bg-white/[0.12] text-[10.5px] font-sans font-medium text-[#d4d4d4] hover:text-white flex items-center gap-1 transition cursor-pointer"
              >
                <KanbanSquare className="w-3 h-3" /> Open in Kanban
              </button>
            )}
          </div>

          {linkedCard && recentLogs.length > 0 && (
            <div
              ref={logBoxRef}
              onScroll={() => {
                const el = logBoxRef.current;
                if (el) logPinnedRef.current = (el.scrollHeight - el.scrollTop - el.clientHeight) <= 48;
              }}
              className="rounded-xl bg-[#161616] border border-white/[0.06] p-2.5 font-mono text-[11.5px] space-y-0.5 max-h-48 overflow-y-auto"
            >
              <div className="text-[10px] uppercase tracking-wider text-[#6e6e6e] mb-1">
                Live Worker Stream ({combinedLogs.length} lines)
              </div>
              {recentLogs.map((l, idx) => (
                <div
                  key={idx}
                  className={
                    /^\s*\[think\]/i.test(l.text || '')
                      ? 'text-amber-200/80 italic whitespace-pre-wrap break-words'
                      : /^\s*->\s/.test(l.text || '')
                      ? 'text-sky-300/90 whitespace-pre-wrap break-words'
                      : 'text-[#b4b4b4] whitespace-pre-wrap break-words'
                  }
                >
                  {l.text}
                </div>
              ))}
            </div>
          )}

          <div className="rounded-xl bg-[#161616] border border-white/[0.06] p-2.5 font-mono text-[11.5px] space-y-2">
            <div>
              <div className="text-[10px] uppercase tracking-wider text-[#6e6e6e] mb-1">Parameters</div>
              <pre className="text-[#c4c4c4] overflow-x-auto max-h-36 whitespace-pre-wrap">
                {JSON.stringify(tc.args || {}, null, 2)}
              </pre>
            </div>
            {tc.output != null && (
              <div className="pt-2 border-t border-white/[0.05]">
                <div className="text-[10px] uppercase tracking-wider text-[#6e6e6e] mb-1">Result</div>
                <pre className={`overflow-x-auto max-h-52 whitespace-pre-wrap ${failed ? 'text-red-300' : 'text-emerald-200/85'}`}>
                  {tc.output}
                </pre>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function CodeBlock({ className, children }) {
  const [copied, setCopied] = useState(false);
  const lang = (className || '').replace('language-', '') || 'code';
  const code = String(children).replace(/\n$/, '');

  function copy() {
    navigator.clipboard.writeText(code);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  }

  return (
    <div className="my-3 rounded-xl overflow-hidden bg-[#171717] border border-white/[0.08]">
      <div className="px-3.5 py-2 bg-[#1c1c1c] border-b border-white/[0.06] flex items-center justify-between text-xs text-[#9b9b9b]">
        <span className="font-mono">{lang}</span>
        <button onClick={copy} className="flex items-center gap-1.5 hover:text-white transition cursor-pointer">
          {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
          <span>{copied ? 'Copied' : 'Copy'}</span>
        </button>
      </div>
      <pre className="p-3.5 overflow-x-auto text-[13px] leading-relaxed text-[#e5e5e5]">
        <code>{code}</code>
      </pre>
    </div>
  );
}

const MODELS = [
  { id: 'workbench-auto', label: 'Auto (Match task)', sub: '27B Pool (when online) / Main for code, Laptop for chat & vision' },
  { id: 'workbench-pooled', label: 'GPU Pool · workbench-pooled', sub: 'Shared model across the active pool devices' },
  { id: 'workbench-code', label: 'Main · workbench-code', sub: 'RTX 3080 10GB — Fast coding & architecture' },
  { id: 'workbench-review', label: 'Dell · workbench-review', sub: 'RTX 2070 8GB — Code review & surgical fixes' },
  { id: 'workbench-vision', label: 'Laptop · workbench-vision', sub: 'RTX 2070 Max-Q 8GB — Multimodal Vision & Research', vision: true },
];

const SUGGESTIONS = [
  { title: 'Dispatch a 3-GPU Swarm', desc: 'Plan & code a feature across Main, Dell & Laptop in parallel worktrees', action: 'swarm', prompt: 'Add a neon speed-lines warp effect during nitro boost and verify with Playwright' },
  { title: 'Inspect UI with Vision GPU', desc: 'Attach or paste a screenshot to audit layout, overlap & 3D clipping locally', action: 'vision', prompt: 'Inspect this screenshot for any UI overlaps, visual defects, or clipping.' },
  { title: 'Run Browser Agent', desc: 'Open a local app or website via Playwright accessibility tree', action: 'browse', prompt: 'Open http://127.0.0.1:8080, select Alpine Switchback + Daylight, start race & screenshot.' },
  { title: 'Project Codebase Review', desc: 'Analyze files & exports in your currently focused project folder', action: 'chat', prompt: 'Review the current project structure from the Repo Map and suggest the highest-impact improvement.' },
];

function MilestonePlanCard({ plan, onRunNext, onRunMilestone, onToggleAutoAdvance, onModeChange, onOpenKanbanCard, compact = false }) {
  const [busyId, setBusyId] = useState(null);
  const [actionError, setActionError] = useState('');
  const [expanded, setExpanded] = useState(!compact);
  if (!plan) return null;
  const milestones = plan.milestones || [];
  const doneCount = milestones.filter((m) => m.status === 'done' || m.status === 'skipped').length;
  const isRunning = milestones.some((m) => m.status === 'running');
  const remaining = milestones.filter(m => ['pending', 'paused', 'failed'].includes(m.status));
  const nextMilestone = remaining[0];
  const allSwarm = remaining.every(m => m.mode === 'swarm');

  async function trigger(key, fn) {
    setBusyId(key);
    setActionError('');
    try { await fn(); } catch (err) { setActionError(err.message); } finally { setBusyId(null); }
  }

  return (
    <div className={`rounded-2xl bg-[#191919] border border-white/[0.09] overflow-hidden ${compact ? 'mb-2.5' : 'mt-3'}`}>
      <div className="px-3.5 py-2.5 flex items-center justify-between gap-2 flex-wrap border-b border-white/[0.06]">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="flex items-center gap-2 min-w-0 text-left cursor-pointer"
        >
          <ListChecks className="w-4 h-4 text-violet-300 shrink-0" />
          <span className="text-[13px] font-semibold text-white truncate">{plan.title}</span>
          <span className={`px-2 py-0.5 rounded-full text-[10.5px] font-medium shrink-0 ${
            plan.status === 'completed'
              ? 'bg-emerald-500/15 text-emerald-300'
              : plan.status === 'running'
              ? 'bg-sky-500/15 text-sky-300'
              : plan.status === 'blocked'
              ? 'bg-red-500/15 text-red-300'
              : 'bg-violet-500/15 text-violet-200'
          }`}>
            {doneCount}/{milestones.length} done
          </span>
          {expanded ? <ChevronDown className="w-3.5 h-3.5 text-[#8e8e8e]" /> : <ChevronRight className="w-3.5 h-3.5 text-[#8e8e8e]" />}
        </button>

        <div className="flex flex-wrap items-center gap-1.5">
          {nextMilestone && !isRunning && (
            <button type="button" disabled={busyId !== null}
              title="Change all unfinished milestones without starting any jobs"
              onClick={() => trigger('mode', () => onModeChange(plan, allSwarm ? 'coder' : 'swarm'))}
              className="px-2 py-1 rounded-lg text-[11px] font-medium border border-violet-400/30 text-violet-200 hover:bg-violet-400/10 cursor-pointer">
              {allSwarm ? 'Use single agent' : 'Use 3-GPU Swarm'}
            </button>
          )}
          <button
            type="button"
            disabled={busyId !== null}
            onClick={() => trigger('auto', () => onToggleAutoAdvance(plan))}
            title="When ON, Distragent automatically launches the next milestone as soon as the current one passes verification"
            className={`px-2 py-1 rounded-lg text-[11px] font-medium border flex items-center gap-1 transition cursor-pointer ${
              plan.autoAdvance
                ? 'bg-violet-500/20 border-violet-500/40 text-violet-200'
                : 'bg-white/[0.04] border-white/[0.08] text-[#9b9b9b] hover:text-white'
            }`}
          >
            <FastForward className="w-3 h-3" />
            <span>Auto-Run: {plan.autoAdvance ? 'ON' : 'OFF'}</span>
          </button>
          {nextMilestone && !isRunning && (
            <button
              type="button"
              disabled={busyId !== null}
              onClick={() => trigger('next', () => onRunNext(plan))}
              className="px-2.5 py-1 rounded-lg bg-white text-[#171717] hover:bg-neutral-200 text-[11px] font-semibold flex items-center gap-1 transition cursor-pointer disabled:opacity-50"
            >
              {busyId === 'next' ? <Loader2 className="w-3 h-3 animate-spin" /> : <Play className="w-3 h-3 fill-current" />}
              <span>{nextMilestone.status === 'failed' ? 'Retry Milestone' : 'Run Next'}</span>
            </button>
          )}
        </div>
      </div>

      {actionError && <p role="alert" className="px-3 py-2 text-xs text-red-300">{actionError}</p>}
      {expanded && (
        <div className={`p-2.5 space-y-1.5 ${compact ? 'max-h-52 overflow-y-auto' : ''}`}>
          {plan.summary && (
            <p className="px-1.5 pb-1 text-[12px] text-[#a3a3a3] leading-relaxed">{plan.summary}</p>
          )}
          {milestones.map((ms, idx) => {
            const st = ms.status || 'pending';
            return (
              <div
                key={ms.id}
                className={`rounded-xl px-3 py-2 border transition ${
                  st === 'running'
                    ? 'bg-sky-500/[0.08] border-sky-500/30'
                    : st === 'done'
                    ? 'bg-emerald-500/[0.05] border-emerald-500/20'
                    : st === 'failed'
                    ? 'bg-red-500/[0.07] border-red-500/30'
                    : 'bg-[#222222] border-white/[0.06]'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-start gap-2 min-w-0">
                    <div className="mt-0.5 shrink-0">
                      {st === 'done' && <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />}
                      {st === 'running' && <Loader2 className="w-3.5 h-3.5 text-sky-400 animate-spin" />}
                      {st === 'failed' && <AlertCircle className="w-3.5 h-3.5 text-red-400" />}
                      {(st === 'pending' || st === 'paused' || st === 'skipped') && (
                        <span className="w-3.5 h-3.5 rounded-full border border-white/25 inline-flex items-center justify-center text-[9px] text-[#9b9b9b]">
                          {idx + 1}
                        </span>
                      )}
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-[12.5px] font-medium text-[#ececec]">M{idx + 1}: {ms.title}</span>
                        <span className="px-1.5 py-0.5 rounded bg-white/[0.07] text-[10px] text-[#c4c4c4]">
                          {ms.mode === 'swarm' ? '3-GPU' : 'Agent'}
                        </span>
                        {ms.enableThinking && (
                          <span className="px-1.5 py-0.5 rounded bg-amber-500/15 text-[10px] text-amber-200">
                            Deep Think
                          </span>
                        )}
                      </div>
                      <p className="text-[11.5px] text-[#9b9b9b] mt-0.5 leading-snug">{ms.goal}</p>
                      {ms.acceptanceCriteria && (
                        <p className="text-[11px] text-[#7a7a7a] mt-0.5">Verify: {ms.acceptanceCriteria}</p>
                      )}
                      {ms.summary && (
                        <p className={`text-[11px] mt-0.5 ${st === 'failed' ? 'text-red-300' : 'text-emerald-300/90'}`}>
                          {ms.summary}
                        </p>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0 ml-auto">
                    {ms.cardId && (
                      <button
                        type="button"
                        onClick={() => onOpenKanbanCard?.(ms.cardId)}
                        className="px-2 py-1 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-[10.5px] text-sky-300 transition cursor-pointer"
                      >
                        Card
                      </button>
                    )}
                    {st !== 'running' && !isRunning && (
                      <button
                        type="button"
                        disabled={busyId !== null}
                        onClick={() => trigger(ms.id, () => onRunMilestone(plan, ms))}
                        className="px-2 py-1 rounded-lg bg-white/[0.08] hover:bg-white/[0.16] text-[10.5px] text-white flex items-center gap-1 transition cursor-pointer disabled:opacity-50"
                      >
                        {busyId === ms.id
                          ? <Loader2 className="w-3 h-3 animate-spin" />
                          : st === 'done' || st === 'failed'
                          ? <RotateCcw className="w-3 h-3" />
                          : <Play className="w-3 h-3 fill-current" />}
                        <span>{st === 'done' ? 'Re-run' : st === 'failed' ? 'Retry' : 'Run'}</span>
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export default function ChatView({
  chat,
  activeProject,
  cwd,
  personalization,
  cloudManager,
  onUpdateCloudManager,
  onRefreshCloudManager,
  voiceStatus,
  onSavePersonalization,
  onOpenPersonalization,
  onOpenMobileMenu,
  onUpdateChat,
  agents,
  clusterStatus,
  cards = [],
  plans = [],
  onRefreshCards,
  onRefreshPlans,
  onCreateKanbanAndRun,
  onOpenKanbanCard,
}) {
  const [model, setModel] = useState('workbench-auto');
  const [modelOpen, setModelOpen] = useState(false);
  const [attachMenuOpen, setAttachMenuOpen] = useState(false);
  const [projectFiles, setProjectFiles] = useState([]);
  const [pinnedFiles, setPinnedFiles] = useState([]); // [{ rel, content }]
  const [focusProject, setFocusProject] = useState(true);
  const [input, setInput] = useState('');
  const [reasoningMode, setReasoningMode] = useState('Auto');
  const [chatMode, setChatMode] = useState(() => {
    try {
      const saved = localStorage.getItem('distragent_chat_mode');
      return ['chat', 'plan', 'agent', 'swarm'].includes(saved) ? saved : 'agent';
    } catch {
      return 'agent';
    }
  });
  useEffect(() => {
    try { localStorage.setItem('distragent_chat_mode', chatMode); } catch {}
  }, [chatMode]);
  const [chatManagerPrefs, setChatManagerPrefs] = useState({});
  const [expandAllActivity, setExpandAllActivity] = useState(false);
  const [streaming, setStreaming] = useState(false);
  const [imageUrl, setImageUrl] = useState(null);
  const [imageName, setImageName] = useState('');
  const [dictating, setDictating] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [voiceModeOpen, setVoiceModeOpen] = useState(false);
  const [speakingMsgId, setSpeakingMsgId] = useState(null);
  const [voiceErr, setVoiceErr] = useState('');
  const abortRef = useRef(null);
  const scrollBoxRef = useRef(null);
  const isAtBottomRef = useRef(true);
  const bottomRef = useRef(null);
  const fileRef = useRef(null);
  const dictRecRef = useRef(null);
  const ttsAudioRef = useRef(null);
  const chatRef = useRef(chat);
  const streamingRef = useRef(false);

  const messages = chat?.messages || [];
  useEffect(() => { chatRef.current = chat; }, [chat]);

  const activeManagerId = cloudManager?.manager || 'gemini-neon';
  const activeManagerName = activeManagerId === 'astra-6.3' ? 'Astra 6.3' : 'Gemini Neon';
  const activeManagerShort = activeManagerId === 'astra-6.3' ? 'Astra' : 'Neon';
  const activeEffort = cloudManager?.effort || 'medium';
  const activeEffortFull = activeEffort === 'xhigh'
    ? 'XHigh'
    : activeEffort.charAt(0).toUpperCase() + activeEffort.slice(1);
  const activeEffortShort = activeEffort === 'medium' ? 'Med' : activeEffortFull;
  const globalManagerOff = cloudManager?.mode === 'off';
  const hasPerChatPref = chat?.id && Object.prototype.hasOwnProperty.call(chatManagerPrefs, chat.id);
  const perChatManagerSetting = hasPerChatPref ? chatManagerPrefs[chat.id] : chat?.managerEnabled;
  const chatManagerEnabled = globalManagerOff ? false : (perChatManagerSetting ?? true);
  const managerDegraded = chatManagerEnabled && cloudManager?.degraded && (!cloudManager.retryAt || Date.parse(cloudManager.retryAt) > Date.now());
  const retryLabel = managerDegraded && cloudManager.retryAt ? new Date(cloudManager.retryAt).toLocaleString() : '';

  function handleToggleChatManager() {
    if (globalManagerOff) {
      onOpenPersonalization?.();
      return;
    }
    const nextVal = !chatManagerEnabled;
    if (chat?.id) {
      setChatManagerPrefs((prev) => ({ ...prev, [chat.id]: nextVal }));
      const cur = chatRef.current || chat;
      const updated = { ...cur, managerEnabled: nextVal };
      chatRef.current = updated;
      onUpdateChat(updated, true);
    }
  }

  function handleChatScroll() {
    const el = scrollBoxRef.current;
    if (!el) return;
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    isAtBottomRef.current = distFromBottom <= 80;
  }

  // Always snap to bottom when switching chats or sending a new message
  useEffect(() => {
    isAtBottomRef.current = true;
    const el = scrollBoxRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [chat?.id, messages.length]);

  // Sticky auto-scroll: when scrolled at/near bottom, keep latest streamed tokens, actions & final report in view
  const lastMsg = messages[messages.length - 1];
  const scrollPulse = `${lastMsg?.content?.length || 0}:${lastMsg?.finalReport?.length || 0}:${lastMsg?.toolCalls?.length || 0}:${lastMsg?.reasoning?.length || 0}:${lastMsg?.inProgress ? 1 : 0}:${lastMsg?.finalizing ? 1 : 0}`;
  useEffect(() => {
    if (!isAtBottomRef.current) return;
    const el = scrollBoxRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    } else {
      bottomRef.current?.scrollIntoView({ behavior: 'auto' });
    }
  }, [scrollPulse, streaming]);

  // Load project's Repo Map files whenever activeProject changes
  useEffect(() => {
    setPinnedFiles([]);
    if (!activeProject?.path) { setProjectFiles([]); return; }
    api.getRepoMap(activeProject.path)
      .then((d) => setProjectFiles(d.files || []))
      .catch(() => setProjectFiles([]));
  }, [activeProject?.path]);

  async function togglePinFile(rel) {
    if (pinnedFiles.some((f) => f.rel === rel)) {
      setPinnedFiles((prev) => prev.filter((f) => f.rel !== rel));
      return;
    }
    if (!activeProject?.path) return;
    try {
      const data = await api.getFileContent(activeProject.path, rel);
      setPinnedFiles((prev) => [...prev, { rel, content: data.content }]);
    } catch {}
  }

  function handleFile(file) {
    if (!file || !file.type.startsWith('image/')) return;
    const reader = new FileReader();
    reader.onload = () => {
      setImageUrl(reader.result);
      setImageName(file.name || 'image.png');
    };
    reader.readAsDataURL(file);
  }

  function handlePaste(e) {
    for (const item of e.clipboardData?.items || []) {
      if (item.type.startsWith('image/')) handleFile(item.getAsFile());
    }
  }

  const chatLinkedCardIds = new Set(
    messages.flatMap((m) => (m.toolCalls || []).map((tc) => tc.cardId).filter(Boolean))
  );
  const chatLinkedPlanIds = new Set(messages.map((m) => m.planId).filter(Boolean));
  for (const p of plans) {
    if (chatLinkedPlanIds.has(p.id)) {
      for (const ms of p.milestones || []) {
        if (ms.cardId) chatLinkedCardIds.add(ms.cardId);
      }
    }
  }
  const chatWorkflows = new Set(cards.filter(card => chatLinkedCardIds.has(card.id)).map(card => card.workflowId).filter(Boolean));
  const chatActiveWorkers = cards.filter(card =>
    (chatLinkedCardIds.has(card.id) || chatWorkflows.has(card.workflowId)) &&
    (card.status === 'running' || (card.workflow && ['collecting', 'queued', 'running', 'verifying', 'waiting'].includes(card.workflow.status)))
  );
  const hasAnyInProgressMsg = messages.some((m) => m.inProgress || m.finalizing);
  const isChatBusy = streaming || hasAnyInProgressMsg || chatActiveWorkers.length > 0;
  const chatActiveWorkerCount = countRunningWorkers(chatActiveWorkers);

  // Automatic Prompt -> Agents Work -> Final Result loop:
  // Once all dispatched workers/workflows/milestones for an assistant message settle, fetch and render m.finalReport automatically.
  const finalizingIdsRef = useRef(new Set());
  const finalizerAbortRef = useRef(null);
  useEffect(() => {
    const ACTIVE_WF = new Set(['collecting', 'queued', 'running', 'verifying', 'waiting']);
    const targetChatId = chatRef.current?.id;
    // Track the LATEST assistant message for each planId so we never stamp duplicate reports onto older messages
    const latestMsgForPlan = new Map();
    for (const m of messages) {
      if (m.role === 'assistant' && m.planId) latestMsgForPlan.set(m.planId, m.id);
    }

    for (const m of messages) {
      if (m.role !== 'assistant' || m.inProgress || m.finalizing) continue;

      const msgCardIds = new Set((m.toolCalls || []).map((tc) => tc.cardId).filter(Boolean));
      const linkedPlan = m.planId ? plans.find((p) => p.id === m.planId) : null;
      if (linkedPlan) {
        if (latestMsgForPlan.get(linkedPlan.id) !== m.id) continue;
        for (const ms of linkedPlan.milestones || []) {
          if (ms.cardId) msgCardIds.add(ms.cardId);
        }
      }
      if (msgCardIds.size === 0) continue;

      const directCards = [...msgCardIds].map((id) => cards.find((c) => c.id === id)).filter(Boolean);
      if (directCards.length === 0) continue;
      const wfIds = new Set(directCards.map((c) => c.workflowId).filter(Boolean));
      const relatedCards = cards.filter((c) => msgCardIds.has(c.id) || (c.workflowId && wfIds.has(c.workflowId)));
      const anyRunning = relatedCards.some((c) =>
        c.status === 'running' || c.pendingRetry || (c.workflow && ACTIVE_WF.has(c.workflow.status))
      );
      const planBusy = Boolean(linkedPlan && (
        linkedPlan.status === 'running' ||
        (linkedPlan.autoAdvance && linkedPlan.status !== 'completed' && linkedPlan.status !== 'blocked' &&
          (linkedPlan.milestones || []).some((ms) => ms.status === 'pending' || ms.status === 'running'))
      ));

      // If a previously finalized workflow/plan resumed or restarted, clear stale finalReport so it re-finalizes cleanly!
      if ((anyRunning || planBusy) && (m.workersFinalized || m.finalReport)) {
        const cur = chatRef.current;
        if (cur?.id === targetChatId && cur.messages) {
          const next = {
            ...cur,
            messages: cur.messages.map((item) => item.id === m.id ? { ...item, workersFinalized: false, finalReport: '' } : item),
          };
          chatRef.current = next;
          onUpdateChat(next, false);
        }
        continue;
      }

      if (m.workersFinalized || m.finalReport) continue;
      if (finalizingIdsRef.current.has(m.id)) continue;
      if (anyRunning || planBusy) continue;
      // For manual plans (autoAdvance: false), wait until the plan actually completes or blocks (never finalize on 'ready' after M1!)
      if (linkedPlan && !linkedPlan.autoAdvance && !['completed', 'blocked'].includes(linkedPlan.status)) continue;

      finalizingIdsRef.current.add(m.id);
      const targetMsgId = m.id;
      const payloadIds = [...msgCardIds];
      const payloadPlanId = linkedPlan?.id || null;

      void (async () => {
        const updateMsg = (patch, persist = false) => {
          const cur = chatRef.current;
          if (!cur?.messages || cur.id !== targetChatId) return;
          const next = {
            ...cur,
            messages: cur.messages.map((item) => (item.id === targetMsgId ? { ...item, ...patch } : item)),
          };
          chatRef.current = next;
          onUpdateChat(next, persist);
        };

        updateMsg({ finalizing: true }, false);
        const ctrl = new AbortController();
        finalizerAbortRef.current = ctrl;
        try {
          const res = await fetch('/api/chat/finalize-workers', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ cardIds: payloadIds, planId: payloadPlanId }),
            signal: ctrl.signal,
          });
          if (!res.ok || !res.body) throw new Error('Finalizer unavailable');
          const reader = res.body.getReader();
          const dec = new TextDecoder();
          let buf = '';
          let report = '';
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            buf += dec.decode(value, { stream: true });
            let nl;
            while ((nl = buf.indexOf('\n')) !== -1) {
              const line = buf.slice(0, nl).replace(/\r$/, '');
              buf = buf.slice(nl + 1);
              if (!line.startsWith('data:')) continue;
              try {
                const j = JSON.parse(line.slice(5).trim());
                if (j.delta) report += j.delta;
              } catch {}
            }
          }
          updateMsg({ finalReport: report.trim(), finalizing: false, workersFinalized: true }, true);
        } catch {
          updateMsg({ finalizing: false, workersFinalized: true }, true);
        } finally {
          finalizingIdsRef.current.delete(targetMsgId);
          if (finalizerAbortRef.current === ctrl) finalizerAbortRef.current = null;
        }
      })();
    }
  }, [messages, cards, plans]);

  async function stopCard(cardId) {
    try {
      await api.cancelCard(cardId);
      if (onRefreshCards) await onRefreshCards();
    } catch {}
  }

  async function stopAllActive(workerList = chatActiveWorkers) {
    // 1. Abort active chat stream and any active post-worker finalizer stream
    abortRef.current?.abort();
    finalizerAbortRef.current?.abort();
    streamingRef.current = false;
    setStreaming(false);

    // 2. Stop any local TTS audio playback
    if (ttsAudioRef.current) {
      ttsAudioRef.current.pause();
      ttsAudioRef.current = null;
      setSpeakingMsgId(null);
    }

    // 3. Immediately clear any inProgress/finalizing/running tool UI state AND suppress post-stop failure reports
    const cur = chatRef.current;
    if (cur?.messages?.length) {
      const cleaned = cur.messages.map((m) => {
        const hasDispatched = Boolean(m.planId || (m.toolCalls || []).some((t) => t.cardId));
        if (!hasDispatched && !m.inProgress && !m.finalizing && !m.isThinking && !(m.toolCalls || []).some((t) => t.status === 'running')) {
          return m;
        }
        return {
          ...m,
          inProgress: false,
          isThinking: false,
          finalizing: false,
          liveStatus: '',
          workersFinalized: true,
          toolCalls: (m.toolCalls || []).map((t) =>
            t.status === 'running' ? { ...t, status: 'done', ok: false, output: t.output || 'Stopped by user' } : t
          ),
        };
      });
      const nextChat = { ...cur, messages: cleaned };
      chatRef.current = nextChat;
      onUpdateChat(nextChat, true);
    }

    // 4. Cancel all running GPU worker cards spawned by this chat
    const activeRoots = cards.filter(card => chatWorkflows.has(card.workflowId) && card.workflow &&
      ['collecting', 'queued', 'running', 'verifying', 'waiting'].includes(card.workflow.status));
    const toCancel = [...new Map([...workerList, ...activeRoots].map(card => [card.id, card])).values()];
    if (toCancel.length > 0) {
      await Promise.all(toCancel.map((c) => api.cancelCard(c.id).catch(() => {})));
      if (onRefreshCards) await onRefreshCards();
    }
  }

  function stopStream() {
    stopAllActive(chatActiveWorkers);
  }

  async function toggleDictation() {
    setVoiceErr('');
    if (dictating && dictRecRef.current) {
      setDictating(false);
      setTranscribing(true);
      try {
        const { wav } = await dictRecRef.current.stop();
        dictRecRef.current = null;
        const r = await transcribeLocalWav(wav);
        if (r.text) setInput((prev) => (prev ? `${prev} ${r.text}` : r.text));
      } catch (e) {
        setVoiceErr(e.message);
      } finally {
        setTranscribing(false);
      }
      return;
    }
    try {
      const rec = new MicRecorder();
      dictRecRef.current = rec;
      await rec.start({ autoStopOnSilence: false });
      setDictating(true);
    } catch (e) {
      setVoiceErr('Mic error: ' + e.message);
    }
  }

  async function speakMessage(msgId, text) {
    if (ttsAudioRef.current) {
      ttsAudioRef.current.pause();
      ttsAudioRef.current = null;
      if (speakingMsgId === msgId) { setSpeakingMsgId(null); return; }
    }
    setSpeakingMsgId(msgId);
    try {
      const blob = await fetchLocalTtsBlob(text, personalization?.voiceId || 'af_heart', personalization?.speechSpeed || 1.0);
      const url = URL.createObjectURL(blob);
      const a = new Audio(url);
      ttsAudioRef.current = a;
      a.onended = () => { URL.revokeObjectURL(url); ttsAudioRef.current = null; setSpeakingMsgId(null); };
      a.onerror = () => { URL.revokeObjectURL(url); ttsAudioRef.current = null; setSpeakingMsgId(null); };
      await a.play();
    } catch (e) {
      setVoiceErr(e.message);
      setSpeakingMsgId(null);
    }
  }

  async function sendMessage(overrideText = null, { isVoice = false, workflowMode } = {}) {
    const text = (overrideText ?? input).trim();
    if ((!text && !imageUrl) || streamingRef.current) return '';
    if (overrideText == null) setInput('');

    const currentChat = chatRef.current || chat;
    const currentMsgs = currentChat?.messages || [];

    const attachedImg = imageUrl;
    const attachedCodeFiles = [...pinnedFiles];
    setImageUrl(null);
    setImageName('');
    setAttachMenuOpen(false);

    const userMsg = {
      id: 'm_' + Date.now(),
      role: 'user',
      content: text || 'Inspect this image carefully.',
      image: attachedImg || null,
      files: attachedCodeFiles.map((f) => f.rel),
    };
    const asstId = 'm_' + (Date.now() + 1);
    const turnStartedAt = Date.now();
    const asstMsg = {
      id: asstId,
      role: 'assistant',
      content: '',
      reasoning: '',
      thinkingMs: 0,
      isThinking: false,
      inProgress: true,
      startedAt: turnStartedAt,
      elapsedMs: 0,
      toolCalls: [],
      node: attachedImg ? 'laptop' : model,
      vision: !!attachedImg,
    };

    const nextMsgs = [...currentMsgs, userMsg, asstMsg];
    const title = currentChat.title && currentChat.title !== 'New Chat' ? currentChat.title : (text || 'Vision Inspection').slice(0, 48);
    const updatedBase = { ...currentChat, projectId: activeProject?.id || currentChat.projectId, title, messages: nextMsgs };
    chatRef.current = updatedBase;
    onUpdateChat(updatedBase);

    streamingRef.current = true;
    setStreaming(true);
    const ctrl = new AbortController();
    abortRef.current = ctrl;

    // Build personalized + project-focused system prompt
    const sysParts = ['You are Distragent, a helpful local AI assistant running on the user\'s 3-GPU cluster.'];
    if (personalization?.enabled !== false) {
      if (personalization?.nickname) sysParts.push(`Address the user as ${personalization.nickname}.`);
      if (personalization?.aboutUser) sysParts.push(`About the user: ${personalization.aboutUser}`);
      if (personalization?.customInstructions) sysParts.push(`Response style instructions: ${personalization.customInstructions}`);
    }
    if (isVoice) {
      sysParts.push('VOICE MODE ACTIVE: Respond naturally in 1-3 short spoken sentences. Avoid markdown tables, bullet lists, or reading raw code aloud.');
    }
    if (focusProject && activeProject) {
      const mapLines = projectFiles.slice(0, 35).map((f) => `- ${f.rel} (${f.size})${f.exports ? ` -> ${f.exports}` : ''}`).join('\n');
      sysParts.push(`Focused Project: "${activeProject.name}" at ${activeProject.path}`);
      if (mapLines) sysParts.push(`Project Repo Map:\n${mapLines}`);
      if (attachedCodeFiles.length > 0) {
        sysParts.push('Attached Project Files:\n' + attachedCodeFiles.map((f) => `\n--- ${f.rel} ---\n${f.content}`).join('\n'));
      }
    }

    const apiMsgs = [{ role: 'system', content: sysParts.join('\n\n') }];

    for (const m of [...currentMsgs, userMsg]) {
      if (m === userMsg && m.image) {
        apiMsgs.push({
          role: 'user',
          content: [
            { type: 'image_url', image_url: { url: m.image } },
            { type: 'text', text: m.content },
          ],
        });
      } else {
        apiMsgs.push({ role: m.role, content: m.content });
      }
    }

    const targetModel = attachedImg ? 'workbench-vision' : model;
    const effectiveChatMode = workflowMode === 'swarm' ? 'swarm' : chatMode;
    const payload = {
      model: targetModel,
      messages: apiMsgs,
      cwd: activeProject?.path || cwd || undefined,
      chatMode: effectiveChatMode,
      activePlanId: activeProjectPlan?.id,
      workflowMode: workflowMode || (chatMode === 'swarm' ? 'swarm' : undefined),
      enableThinking: isVoice ? false : reasoningMode === 'Auto' ? undefined : reasoningMode === 'Deep Think',
      enableTools: (effectiveChatMode === 'agent' || effectiveChatMode === 'swarm') && !isVoice && !attachedImg,
      enableDelegation: (effectiveChatMode === 'agent' || effectiveChatMode === 'swarm') && !attachedImg,
      enableCloudManager: chatManagerEnabled && cloudManager?.mode !== 'off',
      workflowFiles: attachedCodeFiles.map(file => file.rel),
      temperature: isVoice ? 0.45 : undefined,
      max_tokens: isVoice ? 512 : ((effectiveChatMode === 'agent' || effectiveChatMode === 'swarm') ? 8192 : (reasoningMode === 'Fast' ? 2048 : 8192)),
    };

    let accText = '';
    let accReasoning = '';
    let thinkStart = null;
    let thinkingMs = 0;
    let isThinking = false;
    let inProgress = true;
    let liveStatus = '';
    let toolCalls = [];
    let routedNode = asstMsg.node;
    let planId = null;

    const pushState = (persist = false) => {
      const updated = nextMsgs.map((m) => (
        m.id === asstId
          ? {
              ...m,
              content: accText,
              reasoning: accReasoning,
              thinkingMs,
              isThinking,
              inProgress,
              liveStatus,
              startedAt: turnStartedAt,
              elapsedMs: Date.now() - turnStartedAt,
              toolCalls: [...toolCalls],
              node: routedNode,
              ...(planId ? { planId } : {}),
            }
          : m
      ));
      const nextChat = { ...currentChat, projectId: activeProject?.id || currentChat.projectId, title, messages: updated };
      chatRef.current = nextChat;
      onUpdateChat(nextChat, persist);
    };

    try {
      const res = await fetch('/api/chat/stream', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: ctrl.signal,
      });
      if (!res.ok) {
        const detail = await res.text();
        let message;
        try { message = JSON.parse(detail).error; } catch {}
        throw new Error(message || detail.slice(0, 300));
      }

      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      let curEvent = 'message';
      let completed = false;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let nl;
        while ((nl = buf.indexOf('\n')) !== -1) {
          const line = buf.slice(0, nl).replace(/\r$/, '');
          buf = buf.slice(nl + 1);
          if (line === '') { curEvent = 'message'; continue; }
          if (line.startsWith('event:')) { curEvent = line.slice(6).trim(); continue; }
          if (!line.startsWith('data:')) continue;
          let j;
          try { j = JSON.parse(line.slice(5).trim()); } catch { continue; }

          if (curEvent === 'meta') {
            routedNode = j.node || routedNode;
            if (j.thinkingEnabled) { isThinking = true; thinkStart = Date.now(); }
            pushState(false);
          } else if (curEvent === 'status') {
            routedNode = j.node || routedNode;
            const nodeLabel = String(j.node || routedNode || 'GPU').toUpperCase();
            liveStatus = j.liveStatus
              ? j.liveStatus
              : j.phase === 'planning'
              ? 'Drafting milestone plan…'
              : j.phase === 'summarizing'
              ? `Summarizing on ${nodeLabel}…`
              : j.phase === 'retrying_tool'
              ? `Retrying tool call on ${nodeLabel}…`
              : `Analyzing on ${nodeLabel}${j.turn > 1 ? ` (step ${j.turn})` : ''}…`;
            pushState(false);
          } else if (curEvent === 'plan_created' || curEvent === 'plan_updated') {
            if (j.plan?.id) {
              planId = j.plan.id;
              onRefreshPlans?.();
              pushState(true);
            }
          } else if (curEvent === 'thinking') {
            if (!thinkStart) thinkStart = Date.now();
            isThinking = true;
            liveStatus = 'Thinking…';
            accReasoning += j.delta || '';
            thinkingMs = Date.now() - thinkStart;
            pushState(false);
          } else if (curEvent === 'tool_preparing') {
            isThinking = false;
            const cnt = j.count > 1 ? ` #${j.count}` : '';
            const ch = j.chars > 0 ? ` (${j.chars.toLocaleString()} chars)` : '';
            liveStatus = `Preparing ${j.name}${cnt}${ch}…`;
            pushState(false);
          } else if (curEvent === 'content') {
            if (isThinking) {
              isThinking = false;
              if (thinkStart) thinkingMs = Date.now() - thinkStart;
            }
            liveStatus = 'Writing response…';
            accText += j.delta || '';
            pushState(false);
          } else if (curEvent === 'tool_start') {
            if (isThinking) {
              isThinking = false;
              if (thinkStart) thinkingMs = Date.now() - thinkStart;
            }
            liveStatus = '';
            toolCalls = [...toolCalls, { id: j.id, name: j.name, args: j.args, status: 'running', output: null, ok: null, ms: null }];
            pushState(false);
          } else if (curEvent === 'tool_result') {
            toolCalls = toolCalls.map((t) => (
              t.id === j.id ? { ...t, status: 'done', ok: j.ok, cardId: j.cardId || null, output: j.output, ms: j.ms } : t
            ));
            // Persist immediately whenever a GPU worker card is dispatched so reloads/network blips never lose card links
            pushState(!!j.cardId);
          } else if (curEvent === 'done') {
            completed = true;
            isThinking = false;
            liveStatus = '';
            if (j.thinkingMs) thinkingMs = j.thinkingMs;
            if (j.node) routedNode = j.node;
          } else if (curEvent === 'error') {
            throw new Error(j.error || 'Stream error');
          }
        }
      }

      isThinking = false;
      inProgress = false;
      if (!completed) throw new Error('Response interrupted before completion.');
      if (!accText.trim() && !toolCalls.length) throw new Error('The model returned no answer.');
      pushState(true);
      if (!isVoice && personalization?.autoSpeakInChat && accText) {
        speakMessage(asstId, accText);
      }
      return accText;
    } catch (err) {
      isThinking = false;
      inProgress = false;
      if (err.name !== 'AbortError') {
        accText = accText ? `${accText}\n\n**Error:** ${err.message}` : `**Error:** ${err.message}`;
        pushState(true);
      } else {
        pushState(true);
      }
      return '';
    } finally {
      streamingRef.current = false;
      setStreaming(false);
    }
  }

  const activeModelMeta = MODELS.find((m) => m.id === model) || MODELS[0];
  const isEmpty = messages.length === 0;
  const activeProjectPlan = activeProject?.path
    ? plans.find((p) => p.cwd && p.cwd.toLowerCase() === activeProject.path.toLowerCase() && p.status !== 'completed')
    : null;
  const lastMsgHasActivePlan = Boolean(activeProjectPlan && messages.some((m) => m.planId === activeProjectPlan.id));

  function clearPlanFinalReport(planId) {
    const cur = chatRef.current;
    if (!cur?.messages || !planId) return;
    if (!cur.messages.some((m) => m.planId === planId && (m.workersFinalized || m.finalReport))) return;
    const next = {
      ...cur,
      messages: cur.messages.map((m) => m.planId === planId ? { ...m, workersFinalized: false, finalReport: '' } : m),
    };
    chatRef.current = next;
    onUpdateChat(next, false);
  }

  async function handlePlanRunNext(plan) {
    clearPlanFinalReport(plan.id);
    await api.runNextMilestone(plan.id);
    onRefreshPlans?.();
    onRefreshCards?.();
  }

  async function handlePlanRunMilestone(plan, ms) {
    clearPlanFinalReport(plan.id);
    await api.runPlanMilestone(plan.id, ms.id);
    onRefreshPlans?.();
    onRefreshCards?.();
  }

  async function handlePlanToggleAuto(plan) {
    await api.updatePlan(plan.id, { autoAdvance: !plan.autoAdvance });
    onRefreshPlans?.();
  }

  async function handlePlanModeChange(plan, mode) {
    const result = await api.setPlanMode(plan.id, mode);
    if (!result.plan) throw new Error('Restart the Distragent backend to enable plan editing.');
    await onRefreshPlans?.();
  }

  const composer = (
    <div className="w-full max-w-3xl mx-auto relative">
      {activeProjectPlan && !lastMsgHasActivePlan && (
        <MilestonePlanCard
          plan={activeProjectPlan}
          compact
          onRunNext={handlePlanRunNext}
          onRunMilestone={handlePlanRunMilestone}
          onToggleAutoAdvance={handlePlanToggleAuto}
          onModeChange={handlePlanModeChange}
          onOpenKanbanCard={onOpenKanbanCard}
        />
      )}
      <div className="rounded-3xl bg-[#2f2f2f] border border-white/[0.08] shadow-xl px-4 pt-3 pb-2.5 transition focus-within:border-white/20">
        {(imageUrl || pinnedFiles.length > 0) && (
          <div className="mb-2.5 flex items-center gap-2 flex-wrap">
            {imageUrl && (
              <div className="inline-flex items-center gap-2 rounded-2xl bg-[#212121] border border-white/[0.08] p-1.5 pr-2.5">
                <img src={imageUrl} alt="attachment" className="w-10 h-10 rounded-xl object-cover" />
                <div className="text-xs">
                  <div className="text-white font-medium truncate max-w-[160px]">{imageName}</div>
                  <div className="text-fuchsia-300 text-[10.5px] flex items-center gap-1">
                    <Eye className="w-3 h-3" /> Laptop Vision
                  </div>
                </div>
                <button onClick={() => { setImageUrl(null); setImageName(''); }} className="p-1 rounded-lg hover:bg-white/10 text-[#9b9b9b] hover:text-white cursor-pointer">
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
            {pinnedFiles.map((f) => (
              <div key={f.rel} className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-[#212121] border border-white/[0.08] text-xs text-sky-200">
                <FileCode2 className="w-3.5 h-3.5 text-sky-400" />
                <span>{f.rel}</span>
                <button onClick={() => togglePinFile(f.rel)} className="hover:text-white text-[#8e8e8e] cursor-pointer">
                  <X className="w-3 h-3" />
                </button>
              </div>
            ))}
          </div>
        )}

        <textarea
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onPaste={handlePaste}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              sendMessage();
            }
          }}
          rows={isEmpty ? 2 : 1}
          placeholder={
            chatMode === 'plan'
              ? 'Describe a project to draft an editable milestone plan (PLAN.md)…'
              : chatMode === 'agent'
              ? 'Ask Distragent Agent to inspect, plan, edit, or verify this project…'
              : chatMode === 'swarm'
              ? (agents.some((a) => a.id === 'pool' && a.status !== 'offline')
                ? 'Describe what to build on the 27B Pool (auto-plans milestones & verifies)…'
                : 'Describe a task for Main, Dell & Laptop (large projects auto-split into milestones)…')
              : 'Quick Q&A chat (tools off — pick Agent or Auto Build to edit/build files)…'
          }
          className="w-full bg-transparent text-[15px] text-[#ececec] placeholder-[#8e8e8e] resize-none focus:outline-none max-h-44 leading-relaxed"
        />

        <div className="flex flex-wrap items-center justify-between gap-y-2 gap-x-2 pt-2 relative">
          {attachMenuOpen && (
            <div className="absolute left-0 bottom-11 w-72 max-w-[calc(100vw-3rem)] rounded-2xl bg-[#262626] border border-white/[0.1] shadow-2xl p-1.5 z-50">
              <button
                onClick={() => { setAttachMenuOpen(false); fileRef.current?.click(); }}
                className="w-full px-3 py-2 rounded-xl hover:bg-white/[0.07] text-xs font-medium text-white flex items-center gap-2 cursor-pointer"
              >
                <ImageIcon className="w-3.5 h-3.5 text-fuchsia-300" /> Upload Image (Laptop Vision)
              </button>
              {activeProject && projectFiles.length > 0 && (
                <>
                  <div className="px-3 pt-2 pb-1 text-[10.5px] font-semibold uppercase tracking-wider text-[#7a7a7a] border-t border-white/[0.06] mt-1">
                    Pin File from {activeProject.name}
                  </div>
                  <div className="max-h-48 overflow-y-auto space-y-0.5">
                    {projectFiles.map((f) => {
                      const pinned = pinnedFiles.some((p) => p.rel === f.rel);
                      return (
                        <button
                          key={f.rel}
                          onClick={() => togglePinFile(f.rel)}
                          className={`w-full text-left px-3 py-1.5 rounded-lg text-xs flex items-center justify-between transition cursor-pointer ${
                            pinned ? 'bg-white/[0.1] text-white' : 'hover:bg-white/[0.05] text-[#c4c4c4]'
                          }`}
                        >
                          <span className="truncate flex items-center gap-1.5">
                            <FileCode2 className="w-3 h-3 text-[#8e8e8e] shrink-0" /> {f.rel}
                          </span>
                          {pinned && <Check className="w-3 h-3 text-emerald-400 shrink-0" />}
                        </button>
                      );
                    })}
                  </div>
                </>
              )}
            </div>
          )}

          <div className="flex items-center gap-1.5 flex-wrap min-w-0 flex-1">
            <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={(e) => handleFile(e.target.files?.[0])} />
            <button
              onClick={() => setAttachMenuOpen(!attachMenuOpen)}
              title="Attach project file or screenshot"
              className="p-2 rounded-full text-[#b4b4b4] hover:text-white hover:bg-white/[0.08] transition cursor-pointer shrink-0"
            >
              <Plus className="w-4 h-4" />
            </button>

            {activeProject && (
              <button
                onClick={() => setFocusProject(!focusProject)}
                title="Include active project's Repo Map automatically in chat context"
                className={`px-2.5 py-1 rounded-full text-xs font-medium border flex items-center gap-1.5 transition cursor-pointer shrink-0 whitespace-nowrap max-w-[120px] sm:max-w-none ${
                  focusProject
                    ? 'bg-sky-500/15 border-sky-500/30 text-sky-200'
                    : 'bg-transparent border-white/[0.06] text-[#8e8e8e] hover:text-white'
                }`}
              >
                <FolderOpen className="w-3 h-3 shrink-0" /> <span className="truncate">{activeProject.name}</span>
              </button>
            )}

            <div
              role="radiogroup"
              aria-label="Chat execution mode"
              className="inline-flex items-center rounded-full bg-[#212121] border border-white/[0.08] p-0.5 shrink-0"
            >
              <button
                type="button"
                role="radio"
                aria-checked={chatMode === 'chat'}
                onClick={() => setChatMode('chat')}
                title="Fast direct chat — zero tools, zero regex intent interception"
                className={`px-2.5 py-1 rounded-full text-xs font-medium flex items-center gap-1.5 transition cursor-pointer whitespace-nowrap ${
                  chatMode === 'chat'
                    ? 'bg-white text-[#171717]'
                    : 'text-[#9b9b9b] hover:text-white'
                }`}
              >
                <MessageSquare className="w-3 h-3 shrink-0" />
                <span>Chat</span>
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={chatMode === 'plan'}
                onClick={() => setChatMode('plan')}
                title="Draft a multi-milestone plan to execute step-by-step over time (also activates automatically for large projects)"
                className={`px-2.5 py-1 rounded-full text-xs font-medium flex items-center gap-1.5 transition cursor-pointer whitespace-nowrap ${
                  chatMode === 'plan'
                    ? 'bg-violet-500/20 text-violet-200 ring-1 ring-inset ring-violet-500/40'
                    : 'text-[#9b9b9b] hover:text-white'
                }`}
              >
                <ListChecks className="w-3 h-3 shrink-0" />
                <span>Plan</span>
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={chatMode === 'agent'}
                onClick={() => setChatMode('agent')}
                title="Single-GPU coding agent with full workspace tools"
                className={`px-2.5 py-1 rounded-full text-xs font-medium flex items-center gap-1.5 transition cursor-pointer whitespace-nowrap ${
                  chatMode === 'agent'
                    ? 'bg-emerald-500/20 text-emerald-200 ring-1 ring-inset ring-emerald-500/40'
                    : 'text-[#9b9b9b] hover:text-white'
                }`}
              >
                <Wrench className="w-3 h-3 shrink-0" />
                <span>Agent</span>
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={chatMode === 'swarm'}
                onClick={() => setChatMode('swarm')}
                title="Tracked staged 3-GPU DAG workflow across Main, Dell & Laptop (auto-plans large multi-part projects)"
                className={`px-2.5 py-1 rounded-full text-xs font-medium flex items-center gap-1.5 transition cursor-pointer whitespace-nowrap ${
                  chatMode === 'swarm'
                    ? 'bg-sky-500/20 text-sky-200 ring-1 ring-inset ring-sky-500/40'
                    : 'text-[#9b9b9b] hover:text-white'
                }`}
              >
                <Rocket className="w-3 h-3 shrink-0" />
                <span className="hidden sm:inline">
                  {agents.some((a) => a.id === 'pool' && a.status !== 'offline') ? 'Auto Build' : '3-GPU Swarm'}
                </span>
                <span className="sm:hidden">Build</span>
              </button>
            </div>

            <button
              onClick={() => setReasoningMode(reasoningMode === 'Auto' ? 'Fast' : reasoningMode === 'Fast' ? 'Deep Think' : 'Auto')}
              title="Cycle reasoning between automatic, fast and deep thinking"
              className={`px-2.5 py-1 rounded-full text-xs font-medium border flex items-center gap-1.5 transition cursor-pointer shrink-0 whitespace-nowrap ${
                reasoningMode === 'Deep Think'
                  ? 'bg-amber-500/15 border-amber-500/35 text-amber-200'
                  : 'bg-white/[0.06] border-white/[0.1] text-[#c4c4c4] hover:text-white'
              }`}
            >
              <Brain className="w-3 h-3 shrink-0" />
              <span className="hidden sm:inline">{reasoningMode === 'Auto' ? 'Auto Think' : reasoningMode}</span>
              <span className="sm:hidden">{reasoningMode === 'Deep Think' ? 'Think' : reasoningMode}</span>
            </button>

            <button
              type="button"
              onClick={handleToggleChatManager}
              title={
                managerDegraded
                  ? [cloudManager.degradedReason || 'Cloud Manager unavailable', 'Local work continues', retryLabel && 'Retry after ' + retryLabel].filter(Boolean).join(' · ')
                  : globalManagerOff
                  ? `Cloud Manager (${activeManagerName}, ${activeEffortFull} thought) — OFF globally. Click to open Settings and enable.`
                  : chatManagerEnabled
                  ? `Cloud Manager (${activeManagerName}, ${activeEffortFull} thought) — ON for this chat (only assists if local GPUs get truly stuck). Click to disable for this chat.`
                  : `Cloud Manager (${activeManagerName}, ${activeEffortFull} thought) — OFF for this chat (100% local). Click to enable for this chat.`
              }
              className={`px-2.5 py-1 rounded-full text-xs font-medium border flex items-center gap-1.5 transition cursor-pointer shrink-0 whitespace-nowrap ${
                chatManagerEnabled && !globalManagerOff
                  ? activeManagerId === 'astra-6.3'
                    ? 'bg-emerald-500/15 border-emerald-400/35 text-emerald-100 hover:bg-emerald-500/20'
                    : 'bg-sky-500/15 border-sky-400/35 text-sky-100 hover:bg-sky-500/20'
                  : 'bg-transparent border-white/[0.08] text-[#8e8e8e] hover:text-white hover:border-white/[0.16]'
              }`}
            >
              {activeManagerId === 'astra-6.3' ? (
                <ChatGptLogo className={`w-3.5 h-3.5 shrink-0 ${chatManagerEnabled && !globalManagerOff ? '' : 'opacity-55'}`} />
              ) : (
                <GeminiLogo className={`w-3.5 h-3.5 shrink-0 ${chatManagerEnabled && !globalManagerOff ? '' : 'opacity-55'}`} />
              )}
              <span className="hidden sm:inline">{activeManagerName}</span>
              <span className="sm:hidden">{activeManagerShort}</span>
              <span className={`px-1.5 py-[1px] rounded-full text-[9.5px] font-semibold tracking-wide ${
                chatManagerEnabled && !globalManagerOff
                  ? activeManagerId === 'astra-6.3'
                    ? 'bg-emerald-400/20 text-emerald-200'
                    : 'bg-sky-400/20 text-sky-200'
                  : 'bg-white/[0.06] text-[#7a7a7a]'
              }`}>
                {managerDegraded ? 'LOCAL ONLY' : chatManagerEnabled && !globalManagerOff ? 'ON' : 'OFF'}
              </span>
            </button>
          </div>

          <div className="flex items-center gap-1.5 shrink-0 ml-auto">
            <button
              onClick={toggleDictation}
              disabled={transcribing}
              title={dictating ? 'Stop dictating & transcribe locally' : `Local Voice Dictation (Whisper on ${voiceStatus?.backend === 'laptop-gpu-cuda' ? 'Laptop GPU' : 'Main CPU'})`}
              className={`w-8 h-8 rounded-full flex items-center justify-center transition cursor-pointer ${
                dictating
                  ? 'bg-red-500 text-white animate-pulse'
                  : 'text-[#b4b4b4] hover:text-white hover:bg-white/[0.08]'
              }`}
            >
              {transcribing ? <Loader2 className="w-4 h-4 animate-spin" /> : (dictating ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />)}
            </button>

            {isChatBusy ? (
              <button
                onClick={stopStream}
                className="w-8 h-8 rounded-full bg-white text-[#171717] flex items-center justify-center hover:bg-neutral-200 transition cursor-pointer"
                title={chatActiveWorkerCount > 0 ? `Stop chat and ${chatActiveWorkerCount} running GPU worker(s)` : 'Stop all active actions for this chat'}
              >
                <Square className="w-3.5 h-3.5 fill-current" />
              </button>
            ) : (input.trim() || imageUrl) ? (
              <button onClick={() => sendMessage()} className="w-8 h-8 rounded-full bg-white text-[#171717] flex items-center justify-center hover:bg-neutral-200 transition cursor-pointer" title="Send message">
                <ArrowUp className="w-4 h-4 stroke-[2.5]" />
              </button>
            ) : (
              <button
                onClick={() => setVoiceModeOpen(true)}
                title="Start Hands-Free Voice Mode (Local Whisper + Kokoro Neural TTS)"
                className="px-3 h-8 rounded-full bg-white text-[#171717] hover:bg-neutral-200 flex items-center gap-1.5 text-xs font-semibold transition cursor-pointer"
              >
                <AudioLines className="w-4 h-4" /> Voice
              </button>
            )}
          </div>
        </div>
      </div>
      {voiceErr && <div className="text-center text-xs text-red-300 mt-1.5">{voiceErr}</div>}
      <div className="text-center text-[11px] text-[#6e6e6e] mt-2">
        100% local inference · Focused folder: {activeProject ? activeProject.path : 'None'}
      </div>
    </div>
  );

  return (
    <div className="flex flex-col h-full bg-[#212121]">
      {/* Open WebUI Top Bar (Desktop + Mobile) */}
      <header className="h-14 px-3 md:px-4 flex items-center justify-between gap-2 shrink-0 border-b border-white/[0.04] md:border-b-0">
        <div className="flex items-center gap-1.5 min-w-0">
          {onOpenMobileMenu && (
            <button
              onClick={onOpenMobileMenu}
              aria-label="Open navigation menu"
              className="md:hidden p-2 rounded-xl text-[#b4b4b4] hover:text-white hover:bg-white/[0.08] transition shrink-0 cursor-pointer"
            >
              <Menu className="w-5 h-5" />
            </button>
          )}
          <div className="relative min-w-0">
            <button
              onClick={() => setModelOpen(!modelOpen)}
              className="flex items-center gap-1.5 px-2.5 md:px-3 py-1.5 rounded-xl hover:bg-white/[0.06] transition text-[14px] md:text-[15px] font-semibold text-[#ececec] cursor-pointer max-w-[220px] sm:max-w-none"
            >
              <span className="truncate">{activeModelMeta.label}</span>
              <ChevronDown className="w-4 h-4 text-[#9b9b9b] shrink-0" />
            </button>

            {modelOpen && (
              <div className="absolute left-0 mt-1.5 w-72 sm:w-80 max-w-[calc(100vw-2rem)] rounded-2xl bg-[#2a2a2a] border border-white/[0.09] shadow-2xl p-1.5 z-40">
                {MODELS.map((m) => (
                  <button
                    key={m.id}
                    onClick={() => { setModel(m.id); setModelOpen(false); }}
                    className={`w-full text-left px-3 py-2.5 rounded-xl transition cursor-pointer ${
                      model === m.id ? 'bg-white/[0.1] text-white' : 'hover:bg-white/[0.05] text-[#d4d4d4]'
                    }`}
                  >
                    <div className="flex items-center justify-between text-sm font-medium">
                      <span>{m.label}</span>
                      {m.vision && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded-md bg-fuchsia-500/20 text-fuchsia-300 font-semibold">
                          VISION
                        </span>
                      )}
                    </div>
                    <div className="text-[11.5px] text-[#8e8e8e] mt-0.5">
                      {m.id === 'workbench-pooled' && clusterStatus?.activeMode === 'pool3'
                        ? '3 devices · 26 GB · Main, Dell, Laptop'
                        : m.id === 'workbench-pooled' && clusterStatus?.activeMode === 'pool2'
                        ? '2 devices · 18 GB · Main, Dell'
                        : m.sub}
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="flex md:hidden items-center gap-1.5 shrink-0">
          <button
            onClick={onOpenPersonalization}
            title={`Cloud Manager: ${activeManagerName} (${globalManagerOff ? 'Off' : activeEffortFull}) — Open Settings`}
            className="px-2 py-1 rounded-full bg-[#171717] border border-white/[0.06] text-[11px] text-[#d4d4d4] hover:text-white flex items-center gap-1 cursor-pointer"
          >
            <ManagerLogo manager={activeManagerId} className={`w-3.5 h-3.5 shrink-0 ${globalManagerOff ? 'opacity-50' : ''}`} />
            <span className="text-[10px] text-[#9b9b9b]">{globalManagerOff ? 'Off' : activeEffortShort}</span>
          </button>
          <span className="px-2 py-0.5 rounded-full bg-[#171717] border border-white/[0.06] text-[11px] text-[#b4b4b4] flex items-center gap-1">
            <span className={`w-2 h-2 rounded-full ${agents.some((a) => a.status !== 'offline') ? 'bg-emerald-400' : 'bg-red-400'}`} />
            {agents.filter((a) => a.status !== 'offline').length}/{agents.length || 3}
          </span>
          <button
            onClick={onOpenPersonalization}
            aria-label="Settings & Personalization"
            className="p-2 rounded-xl bg-[#171717] border border-white/[0.06] text-[#b4b4b4] hover:text-white cursor-pointer"
          >
            <SlidersHorizontal className="w-4 h-4" />
          </button>
        </div>

        <div className="hidden md:flex items-center gap-2">
          <button
            onClick={() => setExpandAllActivity((v) => !v)}
            title="Expand or collapse all Thinking & Tool Call blocks"
            className={`px-2.5 py-1 rounded-full border flex items-center gap-1.5 text-[11.5px] transition cursor-pointer ${
              expandAllActivity
                ? 'bg-amber-500/15 border-amber-500/35 text-amber-200'
                : 'bg-[#171717] hover:bg-[#2a2a2a] border-white/[0.06] text-[#b4b4b4] hover:text-white'
            }`}
          >
            <Brain className="w-3 h-3" />
            <span>{expandAllActivity ? 'Trace: Expanded' : 'Show Trace'}</span>
          </button>
          <button
            onClick={onOpenPersonalization}
            title="Settings & Personalization"
            className="px-2.5 py-1 rounded-full bg-[#171717] hover:bg-[#2a2a2a] border border-white/[0.06] flex items-center gap-1.5 text-[11.5px] text-[#b4b4b4] hover:text-white transition cursor-pointer"
          >
            <SlidersHorizontal className="w-3 h-3" />
            <span>{personalization?.preset ? personalization.preset.charAt(0).toUpperCase() + personalization.preset.slice(1) : 'Persona'}</span>
          </button>
          <button
            onClick={onOpenPersonalization}
            title={`Cloud Manager: ${activeManagerName} · ${globalManagerOff ? 'Off' : `${activeEffortFull} thought`} — Click to configure`}
            className="px-2.5 py-1 rounded-full bg-[#171717] hover:bg-[#2a2a2a] border border-white/[0.06] flex items-center gap-1.5 text-[11.5px] text-[#d4d4d4] hover:text-white transition cursor-pointer"
          >
            <ManagerLogo manager={activeManagerId} className={`w-3.5 h-3.5 shrink-0 ${globalManagerOff ? 'opacity-50' : ''}`} />
            <span className="font-medium">{activeManagerName}</span>
            <span className={`px-1.5 py-[1px] rounded-full text-[10px] font-medium ${
              globalManagerOff
                ? 'bg-white/[0.06] text-[#8e8e8e]'
                : activeManagerId === 'astra-6.3'
                ? 'bg-emerald-500/15 text-emerald-300'
                : 'bg-sky-500/15 text-sky-300'
            }`}>
              {globalManagerOff ? 'Off' : activeEffortShort}
            </span>
          </button>
          {agents.map((a) => (
            <div key={a.id} className="px-2.5 py-1 rounded-full bg-[#171717] border border-white/[0.06] flex items-center gap-1.5 text-[11.5px] text-[#b4b4b4]">
              <span className={`w-2 h-2 rounded-full ${a.status === 'idle' ? 'bg-emerald-400' : a.status === 'busy' ? 'bg-amber-400 animate-pulse' : 'bg-red-400'}`} />
              <span className="font-medium text-[#e5e5e5] capitalize">{a.id}</span>
              {a.capabilities?.vision && <Eye className="w-3 h-3 text-fuchsia-300" />}
              {a.pingMs != null && <span className="text-[#7a7a7a]">{a.pingMs}ms</span>}
            </div>
          ))}
        </div>
      </header>

      {/* Center Stage */}
      {isEmpty ? (
        <div className="flex-1 flex flex-col items-center justify-center px-4 pb-16">
          <div className="w-11 h-11 rounded-2xl bg-white/[0.08] border border-white/[0.08] flex items-center justify-center mb-4">
            <Sparkles className="w-5 h-5 text-white" />
          </div>
          <h2 className="text-2xl font-semibold text-white tracking-tight mb-1.5">
            {activeProject ? `Working on ${activeProject.name}` : 'What can your 3-GPU syndicate build?'}
          </h2>
          {activeProject && (
            <p className="text-xs text-[#8e8e8e] mb-6 font-mono">
              {activeProject.path} · {projectFiles.length} indexed files
            </p>
          )}

          {composer}

          <div className="w-full max-w-3xl grid grid-cols-1 sm:grid-cols-2 gap-2.5 mt-6">
            {SUGGESTIONS.map((s) => (
              <button
                key={s.title}
                onClick={() => {
                  if (s.action === 'swarm') {
                    setChatMode('swarm');
                    onCreateKanbanAndRun({ title: s.title, prompt: s.prompt, mode: 'swarm' });
                  }
                  else if (s.action === 'browse') onCreateKanbanAndRun({ title: s.title, prompt: s.prompt, mode: 'browse' });
                  else if (s.action === 'vision') fileRef.current?.click();
                  else sendMessage(s.prompt);
                }}
                className="text-left p-3.5 rounded-2xl bg-[#1b1b1b] hover:bg-[#2a2a2a] border border-white/[0.06] transition cursor-pointer group"
              >
                <div className="text-[13.5px] font-medium text-[#ececec] group-hover:text-white flex items-center justify-between">
                  <span>{s.title}</span>
                  {s.action === 'swarm' && <KanbanSquare className="w-3.5 h-3.5 text-[#7a7a7a]" />}
                  {s.action === 'browse' && <Globe className="w-3.5 h-3.5 text-[#7a7a7a]" />}
                  {s.action === 'vision' && <ImageIcon className="w-3.5 h-3.5 text-[#7a7a7a]" />}
                  {s.action === 'chat' && <Cpu className="w-3.5 h-3.5 text-[#7a7a7a]" />}
                </div>
                <div className="text-xs text-[#8e8e8e] mt-1 line-clamp-2">{s.desc}</div>
              </button>
            ))}
          </div>
        </div>
      ) : (
        <>
          <div
            ref={scrollBoxRef}
            onScroll={handleChatScroll}
            className="flex-1 overflow-y-auto px-4 py-4"
          >
            <div className="max-w-3xl mx-auto space-y-6">
              {messages.map((m) => (
                <div key={m.id} className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start gap-3.5'}`}>
                  {m.role === 'assistant' && (
                    <div className="w-8 h-8 rounded-full bg-[#171717] border border-white/[0.1] flex items-center justify-center shrink-0 mt-0.5">
                      {m.vision ? <Eye className="w-4 h-4 text-fuchsia-300" /> : <Sparkles className="w-4 h-4 text-white" />}
                    </div>
                  )}

                  {m.role === 'user' ? (
                    <div className="max-w-[80%] rounded-3xl bg-[#2f2f2f] px-4 py-3 text-[14.5px] text-[#ececec] leading-relaxed">
                      {m.image && (
                        <img src={m.image} alt="upload" className="max-w-xs rounded-2xl mb-2.5 border border-white/[0.08]" />
                      )}
                      {m.files?.length > 0 && (
                        <div className="flex flex-wrap gap-1.5 mb-2">
                          {m.files.map((f) => (
                            <span key={f} className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-[#212121] text-[11px] text-sky-300">
                              <FileCode2 className="w-3 h-3" /> {f}
                            </span>
                          ))}
                        </div>
                      )}
                      <div className="whitespace-pre-wrap">{m.content}</div>
                    </div>
                  ) : (
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 mb-1.5">
                        <span className="text-xs font-semibold text-white uppercase tracking-wide">
                          {m.node || 'Local GPU'}
                        </span>
                        {m.vision && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-fuchsia-500/20 text-fuchsia-300 font-medium">
                            Vision
                          </span>
                        )}
                      </div>

                      {m.content ? (
                        <div className="prose-owui text-[14.5px] text-[#e5e5e5]">
                          <ReactMarkdown
                            remarkPlugins={[remarkGfm]}
                            components={{
                              code({ inline, className, children, ...props }) {
                                if (inline || !String(children).includes('\n')) {
                                  return (
                                    <code className="px-1.5 py-0.5 rounded-md bg-white/[0.08] text-[13px] text-[#f3f4f6]" {...props}>
                                      {children}
                                    </code>
                                  );
                                }
                                return <CodeBlock className={className}>{children}</CodeBlock>;
                              },
                            }}
                          >
                            {m.content}
                          </ReactMarkdown>
                        </div>
                      ) : null}

                      {/* Activity Trace & Live Working Status appear BELOW the message */}
                      <ThinkingBlock
                        reasoning={m.reasoning}
                        thinkingMs={m.thinkingMs}
                        isThinkingNow={!!m.isThinking}
                        defaultOpen={expandAllActivity}
                      />

                      {m.planId && (() => {
                        const linkedPlan = plans.find((p) => p.id === m.planId);
                        if (!linkedPlan) return null;
                        return (
                          <MilestonePlanCard
                            plan={linkedPlan}
                            onRunNext={handlePlanRunNext}
                            onRunMilestone={handlePlanRunMilestone}
                            onToggleAutoAdvance={handlePlanToggleAuto}
                            onModeChange={handlePlanModeChange}
                            onOpenKanbanCard={onOpenKanbanCard}
                          />
                        );
                      })()}

                      {m.toolCalls?.length > 0 && (
                        <div className="mt-2">
                          {m.toolCalls.map((tc) => (
                            <ToolCallCard
                              key={tc.id}
                              tc={tc}
                              defaultOpen={expandAllActivity}
                              onOpenKanbanCard={onOpenKanbanCard}
                              linkedCard={tc.cardId ? cards.find((c) => c.id === tc.cardId) : null}
                              allCards={cards}
                              projectCwd={activeProject?.path}
                            />
                          ))}
                        </div>
                      )}

                      {activeProject?.path && (() => {
                        const toolAudioSet = new Set(
                          (m.toolCalls || []).map(extractMediaFromTool).filter((x) => x?.kind === 'audio').map((x) => x.rel)
                        );
                        const mentionedAudio = extractAudioRefsFromText(`${m.content || ''}\n${m.finalReport || ''}`)
                          .filter((rel) => !toolAudioSet.has(rel));
                        if (!mentionedAudio.length) return null;
                        return (
                          <div className="mt-1">
                            {mentionedAudio.map((rel) => (
                              <InlineAudioPlayer key={rel} rel={rel} cwd={activeProject.path} cacheKey={m.id} />
                            ))}
                          </div>
                        );
                      })()}

                      {(() => {
                        const ids = new Set((m.toolCalls || []).map(tool => tool.cardId).filter(Boolean));
                        const linkedPlan = m.planId ? plans.find((p) => p.id === m.planId) : null;
                        if (linkedPlan) {
                          for (const ms of linkedPlan.milestones || []) {
                            if (ms.cardId) ids.add(ms.cardId);
                          }
                        }
                        const groups = new Set(cards.filter(card => ids.has(card.id)).map(card => card.workflowId).filter(Boolean));
                        return cards.filter(card => card.workflow && groups.has(card.workflowId)).map(root => {
                          const workflow = root.workflow;
                          const repairs = cards.filter(card => card.workflowId === root.workflowId && card.workflowRound === workflow.round && workflow.round > 0);
                          return (
                            <section key={root.id} className="mt-3 border-t border-white/[0.08] pt-3 text-sm" aria-live="polite">
                              <div className="flex flex-wrap items-center gap-2">
                                <strong className={workflow.status === 'passed' ? 'text-emerald-300' : workflow.status === 'blocked' ? 'text-red-300' : 'text-white'}>
                                  {workflow.status === 'passed' ? 'Verified' : workflow.status[0].toUpperCase() + workflow.status.slice(1)}
                                </strong>
                                {workflow.round > 0 && <span className="text-[#a3a3a3]">Repair round {workflow.round}</span>}
                                {(workflow.status === 'blocked' || workflow.status === 'paused') && (
                                  <button
                                    type="button"
                                    className="px-2 py-0.5 rounded-full bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 text-xs font-medium cursor-pointer"
                                    onClick={async () => {
                                      try {
                                        await api.runCard(root.id);
                                        await onRefreshCards?.();
                                        const cur = chatRef.current;
                                        if (cur?.messages) {
                                          const next = {
                                            ...cur,
                                            messages: cur.messages.map((item) => item.id === m.id ? { ...item, workersFinalized: false, finalReport: '' } : item),
                                          };
                                          chatRef.current = next;
                                          onUpdateChat(next, false);
                                        }
                                      } catch {}
                                    }}
                                  >
                                    Resume &amp; Retry
                                  </button>
                                )}
                                <button className="text-sky-300 hover:underline" onClick={() => onOpenKanbanCard?.(root.id)}>Open workflow</button>
                              </div>
                              <p className="mt-1 text-[#c4c4c4]">{workflow.reason}</p>
                              {repairs.map(card => (
                                <button key={card.id} className="block text-left text-xs text-sky-300 hover:underline" onClick={() => onOpenKanbanCard?.(card.id)}>
                                  {card.node.toUpperCase()} · {card.title} · {card.status}
                                </button>
                              ))}
                            </section>
                          );
                        });
                      })()}

                      {m.finalReport && (
                        <div className="mt-3 pt-3 border-t border-white/[0.08] prose-owui text-[14.5px] text-[#e5e5e5]">
                          <ReactMarkdown
                            remarkPlugins={[remarkGfm]}
                            components={{
                              code({ inline, className, children, ...props }) {
                                if (inline || !String(children).includes('\n')) {
                                  return (
                                    <code className="px-1.5 py-0.5 rounded-md bg-white/[0.08] text-[13px] text-[#f3f4f6]" {...props}>
                                      {children}
                                    </code>
                                  );
                                }
                                return <CodeBlock className={className}>{children}</CodeBlock>;
                              },
                            }}
                          >
                            {m.finalReport}
                          </ReactMarkdown>
                        </div>
                      )}

                      {(() => {
                        const ACTIVE_WF = new Set(['collecting', 'queued', 'running', 'verifying', 'waiting']);
                        const allLinkedIds = new Set((m.toolCalls || []).map((tc) => tc.cardId).filter(Boolean));
                        const linkedPlan = m.planId ? plans.find((p) => p.id === m.planId) : null;
                        if (linkedPlan) {
                          for (const ms of linkedPlan.milestones || []) {
                            if (ms.cardId) allLinkedIds.add(ms.cardId);
                          }
                        }
                        const linkedCards = [...allLinkedIds]
                          .map((id) => cards.find((c) => c.id === id))
                          .filter(Boolean);
                        const wfIds = new Set(linkedCards.map((c) => c.workflowId).filter(Boolean));
                        const wfRoots = cards.filter((c) => c.workflow && wfIds.has(c.workflowId));
                        const planRunning = Boolean(linkedPlan && (linkedPlan.status === 'running' || (linkedPlan.autoAdvance && linkedPlan.status !== 'completed' && linkedPlan.status !== 'blocked')));
                        const activeWorkers = [
                          ...linkedCards.filter((c) => c.status === 'running' || c.pendingRetry),
                          ...wfRoots.filter((r) => ACTIVE_WF.has(r.workflow?.status)),
                          ...(planRunning ? [linkedPlan] : []),
                        ];
                        const failedWorkers = linkedCards.filter((c) => {
                          if (c.status !== 'failed') return false;
                          const root = c.workflowId ? wfRoots.find((r) => r.workflowId === c.workflowId) : null;
                          // If the parent workflow later passed via repair/continuation, don't show a stale red warning!
                          if (root?.workflow?.status === 'passed') return false;
                          if (root && ACTIVE_WF.has(root.workflow?.status)) return false;
                          return true;
                        });
                        const totalElapsedMs = (() => {
                          if (linkedCards.length > 0 && m.startedAt) {
                            const maxEnd = Math.max(
                              ...linkedCards.map((c) => (c.endedAt ? new Date(c.endedAt).getTime() : 0)),
                              ...wfRoots.map((r) => (r.endedAt ? new Date(r.endedAt).getTime() : 0))
                            );
                            if (maxEnd > m.startedAt) return maxEnd - m.startedAt;
                          }
                          return m.elapsedMs || 0;
                        })();

                        return (
                          <>
                            <WorkingStatusBar message={m} />

                            {!m.inProgress && !m.finalizing && activeWorkers.length === 0 && (m.content || m.finalReport || m.toolCalls?.length > 0) && (
                              <div className="flex items-center gap-2 mt-2 text-[11px] text-[#7a7a7a]">
                                {(m.finalReport || m.content) && (
                                  <button
                                    onClick={() => speakMessage(m.id, m.finalReport || m.content)}
                                    title="Read aloud with local neural voice"
                                    className={`p-1.5 rounded-lg hover:bg-white/[0.07] transition cursor-pointer ${
                                      speakingMsgId === m.id ? 'text-emerald-400' : 'text-[#7a7a7a] hover:text-white'
                                    }`}
                                  >
                                    <Volume2 className="w-3.5 h-3.5" />
                                  </button>
                                )}
                                {failedWorkers.length > 0 ? (
                                  <span className="font-mono text-red-300/90">
                                    Finished with {failedWorkers.length} warning{failedWorkers.length === 1 ? '' : 's'}
                                    {totalElapsedMs > 0 ? ` · ${formatElapsed(totalElapsedMs)}` : ''}
                                  </span>
                                ) : totalElapsedMs > 0 ? (
                                  <span className="font-mono">
                                    Completed in {formatElapsed(totalElapsedMs)}
                                  </span>
                                ) : null}
                                {linkedCards.length > 0 ? (
                                  <span className={`px-1.5 py-0.5 rounded font-medium ${
                                    failedWorkers.length > 0
                                      ? 'bg-red-500/10 text-red-300/90'
                                      : 'bg-emerald-500/10 text-emerald-300/90'
                                  }`}>
                                    {linkedCards.length - failedWorkers.length}/{linkedCards.length} node{linkedCards.length === 1 ? '' : 's'} done
                                  </span>
                                ) : m.toolCalls?.length > 0 ? (
                                  <span className="px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-300/90 font-medium">
                                    {m.toolCalls.length} tool{m.toolCalls.length === 1 ? '' : 's'}
                                  </span>
                                ) : null}
                              </div>
                            )}
                          </>
                        );
                      })()}
                    </div>
                  )}
                </div>
              ))}
              <div ref={bottomRef} />
            </div>
          </div>

          <div className="px-3 md:px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-2 shrink-0">{composer}</div>
        </>
      )}

      <VoiceModeOverlay
        open={voiceModeOpen}
        onClose={() => setVoiceModeOpen(false)}
        model={activeModelMeta.label}
        voiceId={personalization?.voiceId || 'af_heart'}
        speechSpeed={personalization?.speechSpeed || 1.0}
        voices={voiceStatus?.voices || []}
        voiceStatus={voiceStatus}
        onChangeVoice={(vid) => onSavePersonalization({ ...personalization, voiceId: vid })}
        activeProject={activeProject}
        onSendVoiceTurn={(spoken, opts) => sendMessage(spoken, { isVoice: opts?.isVoice ?? true })}
      />
    </div>
  );
}
