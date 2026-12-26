import React, { useState, useRef, useEffect } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  ArrowUp, Square, Plus, ChevronDown, ChevronRight, Sparkles, Copy, Check,
  Eye, Cpu, Rocket, Globe, X, Image as ImageIcon, KanbanSquare,
  FolderOpen, FileCode2, Mic, MicOff, AudioLines, Volume2, SlidersHorizontal, Loader2,
  Brain, Wrench, Terminal, AlertCircle, CheckCircle2, Menu,
} from 'lucide-react';
import { api } from '../lib/api.js';
import { MicRecorder, transcribeLocalWav, fetchLocalTtsBlob } from '../lib/audio.js';
import VoiceModeOverlay from './VoiceModeOverlay.jsx';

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
      case 'search_text': return `Searching "${a.query || ''}"…`;
      case 'patch_file': return `Editing ${a.path || 'file'}…`;
      case 'write_file': return `Writing ${a.path || 'file'}…`;
      case 'run_cmd': return `Running ${String(a.command || 'command').slice(0, 42)}…`;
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
      case 'delegate_node': return `Delegating to ${String(a.node || 'node').toUpperCase()}…`;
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

function formatActionLabel(tc, linkedCard) {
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
    case 'search_text':
      return active ? `Searching "${a.query || ''}"` : `Searched "${a.query || ''}"`;
    case 'patch_file':
      return active ? `Editing ${a.path || 'file'}` : failed ? `Edit failed · ${a.path || 'file'}` : `Edited ${a.path || 'file'}`;
    case 'write_file':
      return active ? `Writing ${a.path || 'file'}` : failed ? `Write failed · ${a.path || 'file'}` : `Wrote ${a.path || 'file'}`;
    case 'run_cmd': {
      const cmd = String(a.command || 'command').slice(0, 56);
      return active ? `Running ${cmd}` : failed ? `Command failed · ${cmd}` : `Ran ${cmd}`;
    }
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
    case 'check_cluster_status':
      return active ? 'Checking cluster status' : 'Checked cluster status';
    case 'delegate_node': {
      const node = String(linkedCard?.node || a.node || 'node').toUpperCase();
      const target = Array.isArray(a.files) && a.files.length ? a.files.join(', ') : (a.title || 'task');
      const retryTag = linkedCard?.retryCount > 0 ? ` (auto-retry ${linkedCard.retryCount}/${linkedCard.maxRetries || 2})` : '';
      if (linkedCard?.status === 'running') return `Working… on ${node}${retryTag} · ${target}`;
      if (linkedCard?.status === 'done') return `Done on ${node}${retryTag} · ${target}`;
      if (linkedCard?.status === 'failed') return `Failed on ${node}${retryTag} · ${target}`;
      return active ? `Working… delegating to ${node} · ${target}` : `Delegated to ${node} · ${target}`;
    }
    case 'dispatch_swarm': {
      const retryTag = linkedCard?.retryCount > 0 ? ` (auto-retry ${linkedCard.retryCount}/${linkedCard.maxRetries || 2})` : '';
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

function ToolCallCard({ tc, defaultOpen, onOpenKanbanCard, linkedCard, projectCwd }) {
  const [open, setOpen] = useState(!!defaultOpen);
  const [now, setNow] = useState(() => Date.now());
  const logBoxRef = useRef(null);
  const logPinnedRef = useRef(true);
  useEffect(() => { setOpen(!!defaultOpen); }, [defaultOpen]);

  const running = tc.status === 'running';
  const failed = tc.status === 'done' && tc.ok === false;
  const workerRunning = linkedCard?.status === 'running';
  const workerDone = linkedCard?.status === 'done';
  const workerFailed = linkedCard?.status === 'failed';

  useEffect(() => {
    if (!workerRunning) return;
    const id = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(id);
  }, [workerRunning]);

  const label = formatActionLabel(tc, linkedCard);
  const recentLogs = (linkedCard?.logs || []).slice(-60);
  const media = tc.status === 'done' && tc.ok !== false ? extractMediaFromTool(tc) : null;

  useEffect(() => {
    if (!open || !logPinnedRef.current) return;
    if (logBoxRef.current) logBoxRef.current.scrollTop = logBoxRef.current.scrollHeight;
  }, [open, linkedCard?.logs?.length]);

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
                Live Worker Stream ({linkedCard.logs.length} lines)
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
  { id: 'workbench-auto', label: 'Auto (Fastest Idle GPU)', sub: 'Routes across Main, Dell & Laptop' },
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

export default function ChatView({
  chat,
  activeProject,
  personalization,
  voiceStatus,
  onSavePersonalization,
  onOpenPersonalization,
  onOpenMobileMenu,
  onUpdateChat,
  agents,
  cards = [],
  onRefreshCards,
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
  const [fastMode, setFastMode] = useState(false);
  const [toolsEnabled, setToolsEnabled] = useState(true);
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
  const finalizeAbortRef = useRef(null);
  const scrollBoxRef = useRef(null);
  const isAtBottomRef = useRef(true);
  const bottomRef = useRef(null);
  const fileRef = useRef(null);
  const dictRecRef = useRef(null);
  const ttsAudioRef = useRef(null);
  const chatRef = useRef(chat);
  const streamingRef = useRef(false);
  const finalizedMsgsRef = useRef(new Set());

  const messages = chat?.messages || [];
  useEffect(() => { chatRef.current = chat; }, [chat]);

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
  const chatActiveWorkers = cards.filter((c) => c.status === 'running' && chatLinkedCardIds.has(c.id));
  const hasAnyInProgressMsg = messages.some((m) => m.inProgress || m.finalizing);
  const isChatBusy = streaming || hasAnyInProgressMsg || chatActiveWorkers.length > 0;

  // Automatically generate a deterministic final summary in Chat the moment ALL delegated GPU workers for a message finish
  useEffect(() => {
    const curChat = chatRef.current;
    if (!curChat?.messages?.length || streamingRef.current) return;

    for (let i = curChat.messages.length - 1; i >= 0; i--) {
      const m = curChat.messages[i];
      if (m.role !== 'assistant' || m.inProgress || m.workersFinalized || finalizedMsgsRef.current.has(m.id)) continue;
      const cIds = [...new Set((m.toolCalls || []).map((tc) => tc.cardId).filter(Boolean))];
      if (cIds.length === 0) continue;
      const linked = cIds.map((id) => cards.find((c) => c.id === id)).filter(Boolean);
      if (linked.length === 0) continue;
      const stillRunning = linked.some((c) => c.status === 'running' || c.status === 'idle');
      if (stillRunning) continue;
      const allCancelled = linked.every((c) => c.status === 'cancelled');
      if (allCancelled) {
        finalizedMsgsRef.current.add(m.id);
        const updatedMsgs = curChat.messages.map((x) => (x.id === m.id ? { ...x, workersFinalized: true } : x));
        const nextChat = { ...curChat, messages: updatedMsgs };
        chatRef.current = nextChat;
        onUpdateChat(nextChat, true);
        continue;
      }

      // Only auto-finalize recent active runs (started within the last 30 minutes) so old history chats don't re-trigger
      if (m.startedAt && (Date.now() - m.startedAt) > 30 * 60 * 1000) {
        finalizedMsgsRef.current.add(m.id);
        continue;
      }

      finalizedMsgsRef.current.add(m.id);
      const prevUser = [...curChat.messages.slice(0, i)].reverse().find((x) => x.role === 'user');
      const originalPrompt = prevUser?.content || '';

      (async () => {
        const updateMsg = (patch, persist = false) => {
          const latest = chatRef.current || curChat;
          const nextMsgs = latest.messages.map((x) => (x.id === m.id ? { ...x, ...patch } : x));
          const nextChat = { ...latest, messages: nextMsgs };
          chatRef.current = nextChat;
          onUpdateChat(nextChat, persist);
        };

        updateMsg({ workersFinalized: true, finalizing: true }, false);
        let finalReport = '';
        const finCtrl = new AbortController();
        finalizeAbortRef.current = finCtrl;
        try {
          const res = await fetch('/api/chat/finalize-workers', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            signal: finCtrl.signal,
            body: JSON.stringify({
              chatId: curChat.id,
              messageId: m.id,
              cardIds: cIds,
              model,
              cwd: activeProject?.path,
              originalPrompt,
            }),
          });
          if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
          const reader = res.body.getReader();
          const dec = new TextDecoder();
          let buf = '';
          let curEv = 'message';
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            buf += dec.decode(value, { stream: true });
            let nl;
            while ((nl = buf.indexOf('\n')) !== -1) {
              const line = buf.slice(0, nl).replace(/\r$/, '');
              buf = buf.slice(nl + 1);
              if (line === '') { curEv = 'message'; continue; }
              if (line.startsWith('event:')) { curEv = line.slice(6).trim(); continue; }
              if (!line.startsWith('data:')) continue;
              let j;
              try { j = JSON.parse(line.slice(5).trim()); } catch { continue; }
              if (curEv === 'content' && j.delta) {
                finalReport += j.delta;
                updateMsg({ finalReport, finalizing: true }, false);
              }
            }
          }
          const finalElapsed = m.startedAt ? (Date.now() - m.startedAt) : (m.elapsedMs || 0);
          updateMsg({ finalReport: finalReport.trim(), finalizing: false, workersFinalized: true, elapsedMs: finalElapsed }, true);
          if (personalization?.autoSpeakInChat && finalReport.trim()) {
            speakMessage(m.id, finalReport.trim());
          }
        } catch (err) {
          if (err.name === 'AbortError') {
            updateMsg({ finalizing: false, workersFinalized: true }, true);
          } else {
            updateMsg({
              finalReport: `**Final Summary:** All ${linked.length} GPU worker(s) finished (${linked.filter(c => c.status === 'done').length} succeeded, ${linked.filter(c => c.status === 'failed').length} failed).`,
              finalizing: false,
              workersFinalized: true,
            }, true);
          }
        } finally {
          if (finalizeAbortRef.current === finCtrl) finalizeAbortRef.current = null;
        }
      })();
      break;
    }
  }, [cards, chat?.id]);

  async function stopCard(cardId) {
    try {
      await api.cancelCard(cardId);
      if (onRefreshCards) await onRefreshCards();
    } catch {}
  }

  async function stopAllActive(workerList = chatActiveWorkers) {
    // 1. Abort active chat stream and any active post-worker finalizer stream
    abortRef.current?.abort();
    finalizeAbortRef.current?.abort();
    streamingRef.current = false;
    setStreaming(false);

    // 2. Stop any local TTS audio playback
    if (ttsAudioRef.current) {
      ttsAudioRef.current.pause();
      ttsAudioRef.current = null;
      setSpeakingMsgId(null);
    }

    // 3. Immediately clear any inProgress/finalizing/running tool UI state in this chat
    const cur = chatRef.current;
    if (cur?.messages?.length) {
      const cleaned = cur.messages.map((m) => {
        if (!m.inProgress && !m.finalizing && !m.isThinking && !(m.toolCalls || []).some((t) => t.status === 'running')) {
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
    const toCancel = workerList.length > 0 ? workerList : chatActiveWorkers;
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

  async function sendMessage(overrideText = null, { isVoice = false } = {}) {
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
      if (m.role === 'user' && m.image) {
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
    const payload = {
      model: targetModel,
      messages: apiMsgs,
      cwd: activeProject?.path || undefined,
      enableThinking: !fastMode && !isVoice,
      enableTools: toolsEnabled && !isVoice && !attachedImg,
      enableDelegation: !attachedImg,
      temperature: isVoice ? 0.45 : (!fastMode ? 0.4 : 0.25),
      max_tokens: isVoice ? 512 : (toolsEnabled ? 8192 : (!fastMode ? 4096 : 2048)),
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
      if (!res.ok) throw new Error((await res.text()).slice(0, 300));

      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      let curEvent = 'message';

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
            const nodeLabel = String(j.node || routedNode || 'GPU').toUpperCase();
            liveStatus = j.phase === 'summarizing'
              ? `Summarizing on ${nodeLabel}…`
              : `Analyzing on ${nodeLabel}${j.turn > 1 ? ` (step ${j.turn})` : ''}…`;
            pushState(false);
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
            pushState(false);
          } else if (curEvent === 'done') {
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
      if (!accText && toolCalls.length === 0) accText = '(empty response)';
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

  const composer = (
    <div className="w-full max-w-3xl mx-auto relative">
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
            activeProject
              ? `Ask about ${activeProject.name}, attach files/screenshots, or run a 3-GPU Swarm…`
              : 'Message Distragent… (paste or attach a screenshot for local Vision)'
          }
          className="w-full bg-transparent text-[15px] text-[#ececec] placeholder-[#8e8e8e] resize-none focus:outline-none max-h-44 leading-relaxed"
        />

        <div className="flex items-center justify-between gap-2 pt-2 flex-nowrap relative">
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

          <div className="flex items-center gap-1.5 flex-nowrap min-w-0 flex-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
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

            <button
              onClick={() => setFastMode(!fastMode)}
              title={fastMode ? 'Fast direct answers (click to enable live Think reasoning)' : 'Deep Think enabled — streams live model thoughts'}
              className={`px-2.5 py-1 rounded-full text-xs font-medium border flex items-center gap-1.5 transition cursor-pointer shrink-0 whitespace-nowrap ${
                !fastMode
                  ? 'bg-amber-500/15 border-amber-500/35 text-amber-200'
                  : 'bg-white/[0.06] border-white/[0.1] text-[#c4c4c4] hover:text-white'
              }`}
            >
              <Brain className="w-3 h-3 shrink-0" />
              <span className="hidden sm:inline">{fastMode ? 'Fast' : 'Deep Think'}</span>
              <span className="sm:hidden">{fastMode ? 'Fast' : 'Think'}</span>
            </button>

            <button
              onClick={() => setToolsEnabled(!toolsEnabled)}
              title={toolsEnabled ? 'Local project tools enabled (read/search/patch/write/run_cmd/vision)' : 'Click to allow local project tool calls in chat'}
              className={`px-2.5 py-1 rounded-full text-xs font-medium border flex items-center gap-1.5 transition cursor-pointer shrink-0 whitespace-nowrap ${
                toolsEnabled
                  ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-200'
                  : 'bg-transparent border-white/[0.06] text-[#8e8e8e] hover:text-white'
              }`}
            >
              <Wrench className="w-3 h-3 shrink-0" />
              <span>Tools</span>
            </button>

            {input.trim() && (
              <button
                onClick={() => {
                  const p = input.trim();
                  setInput('');
                  onCreateKanbanAndRun({
                    title: p.slice(0, 72),
                    prompt: p,
                    mode: 'swarm',
                    files: pinnedFiles.map((f) => f.rel),
                  });
                }}
                title="Run this prompt as a 3-GPU Swarm Kanban card in the focused project"
                className="px-2.5 py-1 rounded-full text-xs font-medium bg-white/[0.06] hover:bg-white/[0.12] text-[#d4d4d4] hover:text-white flex items-center gap-1.5 transition cursor-pointer shrink-0 whitespace-nowrap"
              >
                <Rocket className="w-3.5 h-3.5 shrink-0" /> <span className="hidden sm:inline">3-GPU Swarm</span><span className="sm:hidden">Swarm</span>
              </button>
            )}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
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
                title={chatActiveWorkers.length > 0 ? `Stop chat & ${chatActiveWorkers.length} running GPU worker(s)` : 'Stop all active actions for this chat'}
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
                    <div className="text-[11.5px] text-[#8e8e8e] mt-0.5">{m.sub}</div>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="flex md:hidden items-center gap-1.5 shrink-0">
          <span className="px-2 py-0.5 rounded-full bg-[#171717] border border-white/[0.06] text-[11px] text-[#b4b4b4] flex items-center gap-1">
            <span className={`w-2 h-2 rounded-full ${agents.some((a) => a.status !== 'offline') ? 'bg-emerald-400' : 'bg-red-400'}`} />
            {agents.filter((a) => a.status !== 'offline').length}/{agents.length || 3}
          </span>
          <button
            onClick={onOpenPersonalization}
            aria-label="Personalization & Voice"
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
            title="Personalization & Voice Settings"
            className="px-2.5 py-1 rounded-full bg-[#171717] hover:bg-[#2a2a2a] border border-white/[0.06] flex items-center gap-1.5 text-[11.5px] text-[#b4b4b4] hover:text-white transition cursor-pointer"
          >
            <SlidersHorizontal className="w-3 h-3" />
            <span>{personalization?.preset ? personalization.preset.charAt(0).toUpperCase() + personalization.preset.slice(1) : 'Persona'}</span>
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
                  if (s.action === 'swarm') onCreateKanbanAndRun({ title: s.title, prompt: s.prompt, mode: 'swarm' });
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

                      {m.toolCalls?.length > 0 && (
                        <div className="mt-2">
                          {m.toolCalls.map((tc) => (
                            <ToolCallCard
                              key={tc.id}
                              tc={tc}
                              defaultOpen={expandAllActivity}
                              onOpenKanbanCard={onOpenKanbanCard}
                              linkedCard={tc.cardId ? cards.find((c) => c.id === tc.cardId) : null}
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
                        const linkedCards = (m.toolCalls || [])
                          .map((tc) => (tc.cardId ? cards.find((c) => c.id === tc.cardId) : null))
                          .filter(Boolean);
                        const activeWorkers = linkedCards.filter((c) => c.status === 'running');
                        const failedWorkers = linkedCards.filter((c) => c.status === 'failed');
                        const totalElapsedMs = (() => {
                          if (linkedCards.length > 0 && m.startedAt) {
                            const maxEnd = Math.max(
                              ...linkedCards.map((c) => (c.endedAt ? new Date(c.endedAt).getTime() : 0))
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
