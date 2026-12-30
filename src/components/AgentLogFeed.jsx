import React, { useState, useMemo } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  ChevronDown,
  ChevronRight,
  Loader2,
  CheckCircle2,
  AlertCircle,
  Sparkles,
  Wrench,
  Info,
  Cpu,
} from 'lucide-react';
import { parseKanbanLogs, formatWorkerToolLabel } from '../lib/kanbanLogParser.js';

const AGENT_BADGE = {
  POOL: { label: '27B Pool', dot: 'bg-violet-400', text: 'text-violet-300', pill: 'bg-violet-500/15 border-violet-500/25 text-violet-200' },
  MAIN: { label: 'Main', dot: 'bg-sky-400', text: 'text-sky-300', pill: 'bg-sky-500/15 border-sky-500/25 text-sky-200' },
  DELL: { label: 'Dell', dot: 'bg-amber-400', text: 'text-amber-300', pill: 'bg-amber-500/15 border-amber-500/25 text-amber-200' },
  LAPTOP: { label: 'Laptop', dot: 'bg-fuchsia-400', text: 'text-fuchsia-300', pill: 'bg-fuchsia-500/15 border-fuchsia-500/25 text-fuchsia-200' },
  VISION: { label: 'Vision', dot: 'bg-fuchsia-400', text: 'text-fuchsia-300', pill: 'bg-fuchsia-500/15 border-fuchsia-500/25 text-fuchsia-200' },
  VERIFY: { label: 'Verify', dot: 'bg-emerald-400', text: 'text-emerald-300', pill: 'bg-emerald-500/15 border-emerald-500/25 text-emerald-200' },
  'CLOUD-MANAGER': { label: 'Cloud', dot: 'bg-cyan-400', text: 'text-cyan-300', pill: 'bg-cyan-500/15 border-cyan-500/25 text-cyan-200' },
  'AUTO-HEAL': { label: 'Auto-Heal', dot: 'bg-orange-400', text: 'text-orange-300', pill: 'bg-orange-500/15 border-orange-500/25 text-orange-200' },
  SYNDICATE: { label: 'Swarm', dot: 'bg-indigo-400', text: 'text-indigo-300', pill: 'bg-indigo-500/15 border-indigo-500/25 text-indigo-200' },
  SYSTEM: { label: 'System', dot: 'bg-zinc-400', text: 'text-zinc-300', pill: 'bg-white/[0.06] border-white/[0.1] text-zinc-300' },
};

function getAgentStyle(agent) {
  return AGENT_BADGE[String(agent || 'SYSTEM').toUpperCase()] || AGENT_BADGE.SYSTEM;
}

function AgentPill({ agent }) {
  const style = getAgentStyle(agent);
  return (
    <span className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10.5px] font-medium border shrink-0 ${style.pill}`}>
      <span className={`w-1.5 h-1.5 rounded-full ${style.dot}`} />
      {style.label}
    </span>
  );
}

function StepMeta({ turnNum, maxTurns, ts }) {
  if (turnNum == null && !ts) return null;
  return (
    <span className="ml-auto flex items-center gap-1.5 text-[11px] text-[#737373] shrink-0 tabular-nums">
      {turnNum != null && (
        <span>
          Step {turnNum}{maxTurns ? `/${maxTurns}` : ''}
        </span>
      )}
      {turnNum != null && ts && <span className="opacity-50">·</span>}
      {ts && <span>{ts}</span>}
    </span>
  );
}

function ThoughtRow({ agent, thinking, duration, isThinkingNow, turnNum, maxTurns, ts }) {
  const [open, setOpen] = useState(Boolean(isThinkingNow));

  return (
    <div className="py-1.5">
      <div className="flex items-center gap-2.5 min-w-0">
        <AgentPill agent={agent} />
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="inline-flex items-center gap-1 text-[13px] text-[#9b9b9b] hover:text-[#e5e5e5] transition cursor-pointer select-none min-w-0 truncate"
        >
          {isThinkingNow && <Loader2 className="w-3 h-3 animate-spin text-amber-300 shrink-0" />}
          <span className={`truncate ${isThinkingNow ? 'animate-pulse text-[#d4d4d4]' : ''}`}>
            {isThinkingNow
              ? 'Thinking…'
              : `Thought${duration ? ` · ${duration}` : ''}`}
          </span>
          {open ? (
            <ChevronDown className="w-3.5 h-3.5 opacity-70 shrink-0" />
          ) : (
            <ChevronRight className="w-3.5 h-3.5 opacity-70 shrink-0" />
          )}
        </button>
        <StepMeta turnNum={turnNum} maxTurns={maxTurns} ts={ts} />
      </div>
      {open && (
        <div className="mt-1.5 ml-3 pl-3 border-l border-white/[0.12] text-[12.5px] leading-relaxed text-[#8a8a8a] whitespace-pre-wrap max-h-64 overflow-y-auto">
          {thinking || 'Thinking…'}
        </div>
      )}
    </div>
  );
}

function ActionRow({ agent, tc, turnNum, maxTurns, ts }) {
  const [open, setOpen] = useState(false);
  const running = tc.status === 'running';
  const failed = !running && tc.ok === false;
  const label = formatWorkerToolLabel(tc.name, tc.target, { ok: tc.ok, running });
  const hasOutput = Boolean(tc.output && tc.output.trim());

  return (
    <div className="py-1.5">
      <div className="flex items-center gap-2.5 min-w-0">
        <AgentPill agent={agent} />
        <button
          type="button"
          onClick={() => hasOutput && setOpen((v) => !v)}
          className={`inline-flex items-center gap-1.5 text-[13px] transition select-none min-w-0 truncate ${
            hasOutput ? 'cursor-pointer' : 'cursor-default'
          } ${
            failed
              ? 'text-red-400/90 hover:text-red-300'
              : 'text-[#d4d4d4] hover:text-white'
          }`}
        >
          {running ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-300 shrink-0" />
          ) : failed ? (
            <AlertCircle className="w-3.5 h-3.5 text-red-400 shrink-0" />
          ) : (
            <Wrench className="w-3 h-3 opacity-65 shrink-0" />
          )}
          <span className={`truncate ${running ? 'animate-pulse' : ''}`}>{label}</span>
          {hasOutput && (
            open
              ? <ChevronDown className="w-3.5 h-3.5 opacity-70 shrink-0" />
              : <ChevronRight className="w-3.5 h-3.5 opacity-70 shrink-0" />
          )}
        </button>
        <StepMeta turnNum={turnNum} maxTurns={maxTurns} ts={tc.ts || ts} />
      </div>
      {open && hasOutput && (
        <div className="mt-1.5 ml-3 pl-3 border-l border-white/[0.12]">
          <div className="rounded-xl bg-[#171717] border border-white/[0.07] p-3 text-[12px] font-mono text-[#c4c4c4] whitespace-pre-wrap break-words max-h-60 overflow-y-auto">
            {tc.output}
          </div>
        </div>
      )}
    </div>
  );
}

function PrefillRow({ agent, text, turnNum, maxTurns, ts }) {
  return (
    <div className="py-1.5 flex items-center gap-2.5 min-w-0">
      <AgentPill agent={agent} />
      <span className="inline-flex items-center gap-1.5 text-[12.5px] text-[#8e8e8e] min-w-0 truncate">
        <Loader2 className="w-3.5 h-3.5 animate-spin opacity-75 shrink-0" />
        <span className="animate-pulse truncate">{text}</span>
      </span>
      <StepMeta turnNum={turnNum} maxTurns={maxTurns} ts={ts} />
    </div>
  );
}

function ProseRow({ agent, text, turnNum, maxTurns, ts }) {
  return (
    <div className="py-2">
      <div className="flex items-center gap-2.5 mb-1">
        <AgentPill agent={agent} />
        <StepMeta turnNum={turnNum} maxTurns={maxTurns} ts={ts} />
      </div>
      <div className="pl-1 prose prose-invert prose-sm max-w-none text-[13.5px] leading-relaxed text-[#ececec] prose-p:my-1.5 prose-pre:bg-[#171717] prose-pre:border prose-pre:border-white/[0.08] prose-code:text-[#e5e5e5]">
        <ReactMarkdown remarkPlugins={[remarkGfm]}>{text}</ReactMarkdown>
      </div>
    </div>
  );
}

function NoticeRow({ agent, notice, turnNum, maxTurns }) {
  const toneCls = notice.tone === 'warn'
    ? 'text-amber-300'
    : notice.tone === 'accent'
    ? 'text-cyan-300'
    : 'text-[#8e8e8e]';
  return (
    <div className="py-1.5 flex items-center gap-2.5 min-w-0">
      <AgentPill agent={agent} />
      <span className={`inline-flex items-center gap-1.5 text-[12.5px] min-w-0 truncate ${toneCls}`} title={notice.body}>
        {notice.tone === 'accent' ? (
          <Sparkles className="w-3.5 h-3.5 shrink-0" />
        ) : notice.tone === 'warn' ? (
          <AlertCircle className="w-3.5 h-3.5 shrink-0" />
        ) : (
          <Info className="w-3.5 h-3.5 shrink-0 opacity-75" />
        )}
        <span className="truncate">{notice.body}</span>
      </span>
      <StepMeta turnNum={turnNum} maxTurns={maxTurns} ts={notice.ts} />
    </div>
  );
}

function EventRow({ ev }) {
  const toneCls = ev.tone === 'error'
    ? 'text-red-300'
    : ev.tone === 'success'
    ? 'text-emerald-300'
    : 'text-[#9b9b9b]';
  const summary = ev.detail ? `${ev.title} — ${ev.detail}` : ev.title;

  return (
    <div className="py-1.5 flex items-center gap-2.5 min-w-0">
      <AgentPill agent={ev.agent} />
      <span className={`inline-flex items-center gap-1.5 text-[12.5px] min-w-0 truncate ${toneCls}`} title={summary}>
        {ev.tone === 'error' ? (
          <AlertCircle className="w-3.5 h-3.5 text-red-400 shrink-0" />
        ) : ev.tone === 'success' ? (
          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
        ) : (
          <Cpu className="w-3.5 h-3.5 opacity-70 shrink-0" />
        )}
        <span className="truncate">{summary}</span>
      </span>
      <StepMeta ts={ev.ts} />
    </div>
  );
}

export default function AgentLogFeed({ logs, chFilter, cardRunning, rawMode = false }) {
  const parsed = useMemo(
    () => parseKanbanLogs(logs, { cardRunning }),
    [logs, cardRunning]
  );

  if (rawMode) {
    const filteredRaw = (logs || []).filter((l) => chFilter === 'ALL' || String(l.ch || '').toUpperCase() === chFilter);
    return (
      <div className="font-mono text-[12px] leading-relaxed space-y-1">
        {filteredRaw.map((l, idx) => (
          <div key={idx} className="flex gap-2">
            <span className="text-[#5a5a5a] shrink-0">{l.ts}</span>
            <span className={`font-semibold w-20 shrink-0 ${getAgentStyle(l.ch).text}`}>[{l.ch}]</span>
            <span className="text-[#d4d4d4] whitespace-pre-wrap break-words">{l.text}</span>
          </div>
        ))}
        {filteredRaw.length === 0 && (
          <div className="text-[#676767] text-center py-10">No logs for this filter yet.</div>
        )}
      </div>
    );
  }

  const visibleItems = parsed.items.filter(
    (item) => chFilter === 'ALL' || item.agent === chFilter
  );

  if (visibleItems.length === 0) {
    return (
      <div className="text-[#7a7a7a] text-sm text-center py-12">
        {cardRunning ? (
          <span className="inline-flex items-center gap-2">
            <Loader2 className="w-4 h-4 animate-spin text-amber-300" />
            Starting worker…
          </span>
        ) : (
          'No execution activity yet. Click Run to dispatch this card.'
        )}
      </div>
    );
  }

  // Flatten turns into sequential single-line rows: Thought -> Prefill -> Action(s) -> Prose -> Notice(s)
  const rows = [];
  for (const item of visibleItems) {
    if (item.kind === 'event') {
      rows.push(<EventRow key={item.id} ev={item} />);
      continue;
    }
    const { agent, turnNum, maxTurns, ts, thinking, stats, isThinkingNow, prefill, tools, prose, notices } = item;
    if (thinking || isThinkingNow) {
      rows.push(
        <ThoughtRow
          key={`${item.id}_think`}
          agent={agent}
          thinking={thinking}
          duration={stats?.duration}
          isThinkingNow={isThinkingNow}
          turnNum={turnNum}
          maxTurns={maxTurns}
          ts={ts}
        />
      );
    }
    if (prefill) {
      rows.push(
        <PrefillRow
          key={`${item.id}_prefill`}
          agent={agent}
          text={prefill}
          turnNum={turnNum}
          maxTurns={maxTurns}
          ts={ts}
        />
      );
    }
    for (const tc of tools) {
      rows.push(
        <ActionRow
          key={tc.id}
          agent={agent}
          tc={tc}
          turnNum={turnNum}
          maxTurns={maxTurns}
          ts={ts}
        />
      );
    }
    const proseText = prose.join('\n').trim();
    if (proseText) {
      rows.push(
        <ProseRow
          key={`${item.id}_prose`}
          agent={agent}
          text={proseText}
          turnNum={turnNum}
          maxTurns={maxTurns}
          ts={ts}
        />
      );
    }
    for (let idx = 0; idx < notices.length; idx++) {
      rows.push(
        <NoticeRow
          key={`${item.id}_notice_${idx}`}
          agent={agent}
          notice={notices[idx]}
          turnNum={turnNum}
          maxTurns={maxTurns}
        />
      );
    }
  }

  return (
    <div className="divide-y divide-white/[0.04]">
      {rows}
      {cardRunning && (
        <div className="pt-2.5 flex items-center gap-2 text-[12.5px] text-[#8e8e8e]">
          <Loader2 className="w-3.5 h-3.5 animate-spin opacity-75" />
          <span className="animate-pulse">Agent working…</span>
        </div>
      )}
    </div>
  );
}
