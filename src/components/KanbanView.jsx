import React, { useState, useRef, useEffect, useMemo } from 'react';
import {
  Plus, Play, Square, Trash2, CheckCircle2, Clock, AlertCircle,
  X, Eye, RotateCcw, Terminal, Rocket, Globe, Wrench, FlaskConical, MessageSquare,
} from 'lucide-react';
import { api } from '../lib/api.js';
import { getSwarmWorkers } from '../lib/swarmWorkers.js';
import { parseKanbanLogs } from '../lib/kanbanLogParser.js';
import { filterCardsForProject } from '../lib/kanbanProject.js';
import AgentLogFeed from './AgentLogFeed.jsx';

const COLUMNS = [
  { id: 'backlog', label: 'Backlog', dot: 'bg-zinc-400' },
  { id: 'running', label: 'Running', dot: 'bg-amber-400' },
  { id: 'review', label: 'In Review', dot: 'bg-sky-400' },
  { id: 'done', label: 'Done', dot: 'bg-emerald-400' },
];

const MODE_META = {
  swarm: { label: 'Parallel nodes', icon: Rocket, cls: 'bg-sky-500/15 text-sky-300 border-sky-500/25' },
  coder: { label: 'Single GPU', icon: Wrench, cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/25' },
  browse: { label: 'Browser Agent', icon: Globe, cls: 'bg-amber-500/15 text-amber-300 border-amber-500/25' },
  test: { label: 'Verify Suite', icon: FlaskConical, cls: 'bg-zinc-500/20 text-zinc-300 border-zinc-500/30' },
  verify: { label: 'Project Verification', icon: FlaskConical, cls: 'bg-zinc-500/20 text-zinc-300 border-zinc-500/30' },
};

const CH_COLORS = {
  MAIN: 'text-sky-300',
  DELL: 'text-amber-300',
  LAPTOP: 'text-fuchsia-300',
  VISION: 'text-fuchsia-300',
  VERIFY: 'text-emerald-300',
  SYNDICATE: 'text-indigo-300',
  SWARM: 'text-indigo-300',
  'AUTO-HEAL': 'text-orange-300',
};

const WORKER_STATUS_COLORS = {
  planned: 'text-zinc-300',
  running: 'text-amber-300',
  done: 'text-emerald-300',
  failed: 'text-red-300',
};

function SwarmAssignments({ card, cards, filter, onFilter }) {
  const workers = getSwarmWorkers(card, cards);
  const running = workers.filter(worker => worker.status === 'running').length;
  return (
    <section aria-label="Swarm workers" className="max-h-[46vh] shrink-0 overflow-y-auto border-b border-white/[0.08] px-5 py-3">
      <div className="mb-2 flex items-baseline justify-between gap-2">
        <h4 className="text-sm font-semibold text-white">Worker assignments</h4>
        {workers.length > 0 && <span className="text-xs text-zinc-400">{running} running · {workers.length} assigned</span>}
      </div>
      {workers.length === 0 ? (
        <p className="text-xs text-zinc-400">
          {card.status === 'running' ? 'Waiting for a worker plan.' : 'No worker assignments recorded.'}
        </p>
      ) : (
        <ul className="space-y-2">
          {workers.map(worker => (
            <li key={worker.node} className="rounded-lg border border-white/[0.08] bg-white/[0.03] px-3 py-2 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <strong className={CH_COLORS[worker.node]}>{worker.node}</strong>
                {worker.stage && (
                  <span className={`rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase border ${
                    worker.stage === 'qa'
                      ? 'bg-fuchsia-500/15 border-fuchsia-500/25 text-fuchsia-200'
                      : 'bg-white/[0.06] border-white/[0.08] text-zinc-300'
                  }`}>
                    {worker.stage === 'qa' ? 'QA' : 'Build'}
                  </span>
                )}
                {worker.thinking && (
                  <span className="rounded bg-amber-500/15 border border-amber-500/25 px-1.5 py-0.5 text-[10px] font-semibold text-amber-200">
                    Think
                  </span>
                )}
                <span className={WORKER_STATUS_COLORS[worker.status] || 'text-zinc-400'}>
                  {worker.label}{worker.status === 'failed' && worker.exitCode != null && worker.exitCode !== 'null' ? ` · exit ${worker.exitCode}` : ''}
                </span>
                {worker.status === 'running' && worker.livePhase && (
                  <span className="rounded bg-sky-500/15 border border-sky-500/25 px-1.5 py-0.5 text-[10.5px] text-sky-200">
                    {worker.livePhase}
                  </span>
                )}
                {worker.attempt > 0 && <span className="text-xs text-zinc-300">Recovery {worker.attempt}</span>}
                {worker.actualNode && worker.actualNode !== worker.node && (
                  <span className="text-zinc-300">GPU after failover: {worker.actualNode}</span>
                )}
                {(worker.endedAt || worker.startedAt) && (
                  <span className="text-zinc-400">{worker.endedAt ? 'Ended ' + worker.endedAt : 'Started ' + worker.startedAt}</span>
                )}
                <button type="button" aria-label={`Show ${worker.node} logs`} aria-pressed={filter === worker.node}
                  className="ml-auto rounded px-2 py-1 text-sky-200 hover:bg-white/[0.08] aria-pressed:bg-sky-500/20"
                  onClick={() => onFilter(worker.node)}>
                  View logs
                </button>
              </div>
              {worker.task && <p className="mt-1 leading-relaxed text-zinc-200">{worker.task}</p>}
              {worker.files?.length > 0 && (
                <ul aria-label={`${worker.node} owned files`} className="mt-1 flex flex-wrap gap-1">
                  {worker.files.map(file => <li key={file}><code className="break-all rounded bg-black/25 px-1.5 py-0.5 text-zinc-300">{file}</code></li>)}
                </ul>
              )}
              {(worker.editedFiles?.length > 0 || worker.lastCheck) && (
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px]">
                  {worker.editedFiles?.length > 0 && (
                    <span className="rounded bg-emerald-500/15 border border-emerald-500/25 px-1.5 py-0.5 text-emerald-200 break-all">
                      Edited: {worker.editedFiles.join(', ')}
                    </span>
                  )}
                  {worker.lastCheck && (() => {
                    const passed = typeof worker.lastCheck === 'object'
                      ? Boolean(worker.lastCheck.ok ?? worker.lastCheck.passed)
                      : /^(pass|ok|true)/i.test(String(worker.lastCheck));
                    const checkLabel = typeof worker.lastCheck === 'object' && worker.lastCheck.command
                      ? ` (${worker.lastCheck.command})`
                      : '';
                    return (
                      <span className={`rounded px-1.5 py-0.5 font-medium border ${
                        passed
                          ? 'bg-emerald-500/15 border-emerald-500/25 text-emerald-200'
                          : 'bg-red-500/15 border-red-500/25 text-red-200'
                      }`}>
                        Last check: {passed ? 'PASS' : 'FAIL'}{checkLabel}
                      </span>
                    );
                  })()}
                </div>
              )}
              {worker.status === 'running' && worker.lastAction && <p className="mt-1 break-all text-zinc-400">{worker.lastAction}</p>}
              {worker.failure && <p className="mt-1 break-words text-red-300">{worker.failure}</p>}
              {worker.mergedFiles?.length > 0 && <p className="mt-1 break-all text-emerald-300">Merged {worker.mergedFiles.join(', ')}</p>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function getCardFailureReason(c) {
  if (!c) return '';
  if (c.failureReason) return c.failureReason;
  const texts = (c.logs || []).map((l) => l.text || '');
  const hitMax = texts.some((t) => /DONE in \d+ turns|Turn 18\/18/i.test(t));
  const errLine = [...texts].reverse().find((t) => /EXIT [1-9]|Error:|failed|not recognized|Exception|cannot find/i.test(t));
  if (hitMax && errLine) return `Hit max turns (exit ${c.exitCode ?? 1}) · ${errLine.replace(/^\s*<=\s*/, '').slice(0, 140)}`;
  if (hitMax) return `Reached max turns without finishing (exit ${c.exitCode ?? 1})`;
  if (errLine) return `Exit ${c.exitCode ?? 1} · ${errLine.replace(/^\s*<=\s*/, '').slice(0, 160)}`;
  if (c.status === 'interrupted') return 'Interrupted when Distragent server restarted.';
  if (c.status === 'cancelled') return 'Stopped manually.';
  return `Worker exited with code ${c.exitCode ?? 1}. Open logs below for details.`;
}

export default function KanbanView({
  cards,
  activeProject = null,
  poolActive = false,
  cwd,
  onChangeCwd,
  onRefreshCards,
  selectedCardId,
  onSelectCard,
  onInspectScreenshot,
}) {
  const [showAllProjects, setShowAllProjects] = useState(false);
  const [creating, setCreating] = useState(false);
  const [manualPlan, setManualPlan] = useState(false);
  const [planFields, setPlanFields] = useState({});
  const [createError, setCreateError] = useState('');
  const [title, setTitle] = useState('');
  const [prompt, setPrompt] = useState('');
  const [selectedMode, setMode] = useState('coder');
  const mode = poolActive && selectedMode === 'swarm' ? 'coder' : selectedMode;
  const [node, setNode] = useState('auto');
  const [worktree, setWorktree] = useState(true);
  const [headed, setHeaded] = useState(false);
  const [deepThink, setDeepThink] = useState(false);
  const [chFilter, setChFilter] = useState('ALL');
  const [rawLogs, setRawLogs] = useState(false);
  const [mobileCol, setMobileCol] = useState('running');
  const [undoMsg, setUndoMsg] = useState('');
  const logBoxRef = useRef(null);
  const logPinnedRef = useRef(true);

  const activeProjectPath = activeProject?.path || cwd || '';
  const activeProjectName = activeProject?.name
    || String(activeProjectPath).replace(/\\/g, '/').replace(/\/+$/, '').split('/').pop()
    || 'Active Project';
  const selectedCard = cards.find((c) => c.id === selectedCardId) || null;
  const allBoardCards = cards.filter(card => !card.lane);
  const projectBoardCards = useMemo(
    () => filterCardsForProject(allBoardCards, activeProjectPath),
    [allBoardCards, activeProjectPath]
  );
  const boardCards = showAllProjects ? allBoardCards : projectBoardCards;
  const laneCards = selectedCard?.workflow?.plan
    ? cards.filter(card => card.workflowId === selectedCard.workflowId && card.lane)
    : [];
  const selectedLogs = [...(selectedCard?.logs || []), ...laneCards.flatMap(lane => lane.logs || [])]
    .map((entry, idx) => ({ entry, idx }))
    .sort((a, b) => (a.entry.tsMs && b.entry.tsMs ? a.entry.tsMs - b.entry.tsMs : a.idx - b.idx))
    .map(item => item.entry);
  const selectedScreenshots = [...new Set([...(selectedCard?.screenshots || []), ...laneCards.flatMap(lane => lane.screenshots || [])])];
  const workflow = selectedCard?.workflowId
    ? cards.find(card => card.workflowId === selectedCard.workflowId && card.workflow)?.workflow
    : null;
  const canResume = ['paused', 'blocked'].includes(workflow?.status);
  const canPause = workflow && ['collecting', 'queued', 'running', 'verifying', 'waiting'].includes(workflow.status);

  const lastSelLog = selectedLogs[selectedLogs.length - 1];
  const lastSelLogKey = `${selectedLogs.length}:${lastSelLog?.tsMs || ''}:${lastSelLog?.text?.slice(0, 40) || ''}`;
  const availableChannels = useMemo(() => {
    const parsed = parseKanbanLogs(selectedLogs, { cardRunning: selectedCard?.status === 'running' });
    return parsed.channels.length > 0 ? ['ALL', ...parsed.channels] : ['ALL', 'POOL', 'MAIN', 'DELL', 'LAPTOP', 'VERIFY'];
  }, [lastSelLogKey, selectedCard?.status]);

  useEffect(() => {
    setChFilter('ALL');
    logPinnedRef.current = true;
    if (logBoxRef.current) logBoxRef.current.scrollTop = logBoxRef.current.scrollHeight;
  }, [selectedCardId]);

  useEffect(() => {
    if (!logPinnedRef.current) return;
    if (logBoxRef.current) logBoxRef.current.scrollTop = logBoxRef.current.scrollHeight;
  }, [lastSelLogKey, chFilter]);

  async function handleCreate(runNow) {
    if (!prompt.trim() && !title.trim() && !(mode === 'swarm' && manualPlan)) return;
    setCreateError('');
    const assignments = mode === 'swarm' && manualPlan ? ['main', 'dell', 'laptop'].map(node => ({
      node, task: planFields[node]?.task?.trim() || '',
      files: (planFields[node]?.files || '').split(/[\n,]+/).map(file => file.trim()).filter(Boolean),
    })).filter(assignment => assignment.task || assignment.files.length) : undefined;
    let card;
    try {
      ({ card } = await api.createCard({
      assignments,
      title: title.trim() || prompt.trim().slice(0, 72) || 'Assigned work',
      prompt: prompt.trim() || title.trim() || 'Complete the assigned work and verify the project.',
      mode,
      node: poolActive ? 'pool' : node,
      cwd,
      worktree,
      headed,
      noThink: !deepThink,
      ...(mode === 'swarm' ? { enableThinking: deepThink, requireThree: false } : {}),
      runNow,
      }));
    } catch (error) {
      setCreateError(error.message);
      return;
    }
    setManualPlan(false);
    setPlanFields({});
    setDeepThink(false);
    setCreating(false);
    setTitle('');
    setPrompt('');
    onRefreshCards();
    if (runNow && card) onSelectCard(card.id);
  }

  async function handleUndo() {
    try {
      const r = await api.undoSnapshot(cwd);
      setUndoMsg(`Restored ${r.restored} files from ${r.id}`);
      setTimeout(() => setUndoMsg(''), 3500);
    } catch (e) {
      setUndoMsg(e.message);
      setTimeout(() => setUndoMsg(''), 3500);
    }
  }

  async function handleQuickTest() {
    try {
      const { card } = await api.createCard({
        title: 'Playwright 16-Check Verification Suite',
        prompt: 'Run full verification suite',
        mode: 'test',
        node: 'main',
        cwd,
        runNow: true,
      });
      onRefreshCards();
      if (card) onSelectCard(card.id);
    } catch (e) {
      setUndoMsg(e.message || 'Could not start test card');
      setTimeout(() => setUndoMsg(''), 3500);
    }
  }

  return (
    <div className="flex flex-col h-full bg-[#212121] relative overflow-hidden">
      {/* Header */}
      <header className="px-4 md:px-6 py-3.5 md:py-4 border-b border-white/[0.06] flex items-center justify-between gap-3 flex-wrap shrink-0">
        <div>
          <div className="flex items-center gap-2 flex-wrap">
            <h2 className="text-base md:text-lg font-semibold text-white tracking-tight">Syndicate Kanban Board</h2>
            <span className="px-2 py-0.5 rounded-full bg-white/[0.07] border border-white/[0.08] text-[11px] text-[#d4d4d4] font-medium">
              {showAllProjects ? `All Projects (${allBoardCards.length})` : `${activeProjectName} (${projectBoardCards.length})`}
            </span>
          </div>
          <p className="text-xs text-[#8e8e8e] mt-0.5 hidden sm:block">
            {showAllProjects
              ? 'Showing cards across all projects · switch back to focus on the active project'
              : `Showing cards for ${activeProjectName} with isolated worktrees & live sub-agent logs`}
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap w-full sm:w-auto">
          <div className="flex items-center rounded-xl bg-[#171717] border border-white/[0.08] p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => setShowAllProjects(false)}
              className={`px-2.5 py-1 rounded-lg font-medium transition cursor-pointer ${
                !showAllProjects ? 'bg-white text-[#171717]' : 'text-[#9b9b9b] hover:text-white'
              }`}
              title={`Show only cards for ${activeProjectName}`}
            >
              Project ({projectBoardCards.length})
            </button>
            <button
              type="button"
              onClick={() => setShowAllProjects(true)}
              className={`px-2.5 py-1 rounded-lg font-medium transition cursor-pointer ${
                showAllProjects ? 'bg-white text-[#171717]' : 'text-[#9b9b9b] hover:text-white'
              }`}
              title="Show cards from all projects"
            >
              All ({allBoardCards.length})
            </button>
          </div>
          <input
            value={cwd}
            onChange={(e) => onChangeCwd(e.target.value)}
            className="flex-1 sm:flex-none sm:w-56 min-w-0 rounded-xl bg-[#171717] border border-white/[0.08] px-3 py-1.5 text-xs text-[#ececec] focus:outline-none focus:border-white/25"
            title="Active workspace directory"
          />
          <button
            onClick={handleQuickTest}
            className="px-3 py-1.5 rounded-xl bg-[#2a2a2a] hover:bg-[#333333] border border-white/[0.08] text-xs font-medium text-[#ececec] flex items-center gap-1.5 transition cursor-pointer"
          >
            <FlaskConical className="w-3.5 h-3.5" /> Run Test
          </button>
          <button
            onClick={handleUndo}
            className="px-3 py-1.5 rounded-xl bg-[#2a2a2a] hover:bg-[#333333] border border-white/[0.08] text-xs font-medium text-[#ececec] flex items-center gap-1.5 transition cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" /> Undo
          </button>
          <button
            onClick={() => setCreating(true)}
            className="px-3.5 py-1.5 rounded-full bg-white text-[#171717] hover:bg-neutral-200 text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" /> New Card
          </button>
        </div>
      </header>

      {undoMsg && (
        <div className="mx-6 mt-3 px-3.5 py-2 rounded-xl bg-[#171717] border border-white/[0.1] text-xs text-emerald-300">
          {undoMsg}
        </div>
      )}

      {/* Mobile Column Switcher Tabs */}
      <div className="md:hidden px-4 pt-3 flex items-center gap-1.5 overflow-x-auto shrink-0">
        {COLUMNS.map((col) => {
          const cnt = boardCards.filter((c) => (c.column || 'backlog') === col.id).length;
          const active = mobileCol === col.id;
          return (
            <button
              key={col.id}
              onClick={() => setMobileCol(col.id)}
              className={`px-3 py-1.5 rounded-full text-xs font-medium flex items-center gap-1.5 shrink-0 transition cursor-pointer ${
                active ? 'bg-white text-[#171717]' : 'bg-[#171717] text-[#b4b4b4] border border-white/[0.06]'
              }`}
            >
              <span className={`w-2 h-2 rounded-full ${col.dot}`} />
              <span>{col.label}</span>
              <span className="opacity-70">({cnt})</span>
            </button>
          );
        })}
      </div>

      {/* 4 Kanban Columns (Tabbed on Mobile, Grid on Desktop) */}
      <div className="flex-1 overflow-y-auto md:overflow-x-auto p-4 md:p-6">
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4 h-full">
          {COLUMNS.map((col) => {
            const colCards = boardCards.filter((c) => (c.column || 'backlog') === col.id);
            return (
              <div
                key={col.id}
                className={`${mobileCol === col.id ? 'flex' : 'hidden md:flex'} rounded-2xl bg-[#171717] border border-white/[0.06] flex-col max-h-full overflow-hidden`}
              >
                <div className="px-4 py-3 border-b border-white/[0.05] flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span className={`w-2 h-2 rounded-full ${col.dot}`} />
                    <span className="text-[13px] font-semibold text-[#ececec]">{col.label}</span>
                  </div>
                  <span className="text-xs text-[#7a7a7a] font-medium">{colCards.length}</span>
                </div>

                <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
                  {colCards.map((c) => {
                    const mm = MODE_META[c.mode] || MODE_META.coder;
                    const MIcon = mm.icon;
                    const swarmWorkers = getSwarmWorkers(c, cards);
                    return (
                      <div
                        key={c.id}
                        onClick={() => onSelectCard(c.id)}
                        className={`p-3.5 rounded-2xl bg-[#242424] hover:bg-[#2a2a2a] border transition cursor-pointer ${
                          selectedCardId === c.id ? 'border-white/30' : 'border-white/[0.06]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 mb-2">
                          <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-medium border ${mm.cls}`}>
                            <MIcon className="w-3 h-3" /> {mm.label}
                          </span>
                          {c.status === 'running' && (
                            <span className="text-[11px] text-amber-300 font-medium animate-pulse">
                              {c.retryCount > 0 && !c.workflow?.plan ? `Auto-retry ${c.retryCount}/${c.maxRetries || 2}…` : 'Running…'}
                            </span>
                          )}
                          {c.status === 'done' && <CheckCircle2 className="w-4 h-4 text-emerald-400" title="Completed cleanly (exit 0)" />}
                          {c.status === 'failed' && (
                            <span
                              title={getCardFailureReason(c)}
                              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-red-500/15 border border-red-500/30 text-[10px] font-medium text-red-300"
                            >
                              <AlertCircle className="w-3 h-3" /> Exit {c.exitCode ?? 1}
                            </span>
                          )}
                        </div>

                        <div className="text-[13.5px] font-medium text-white leading-snug mb-2">
                          {c.title}
                        </div>

                        {c.workflow && (
                          <p className="mb-2 text-[11px] text-sky-200">
                            Workflow {c.workflow.status} · {c.workflow.reason}
                          </p>
                        )}
                        {c.status === 'failed' && (
                          <div className="mb-2 px-2.5 py-1.5 rounded-xl bg-red-500/10 border border-red-500/20 text-[11px] text-red-200/90 line-clamp-2">
                            {getCardFailureReason(c)}
                          </div>
                        )}

                        {swarmWorkers.length > 0 && (
                          <ul aria-label="Swarm worker status" className="mb-2 space-y-1">
                            {swarmWorkers.map(worker => (
                              <li key={worker.node} className="flex items-center justify-between gap-2 rounded-md bg-black/15 px-2 py-1 text-[11px]">
                                <span className={`font-semibold ${CH_COLORS[worker.node]}`}>{worker.node}</span>
                                <span className={WORKER_STATUS_COLORS[worker.status] || 'text-zinc-400'}>{worker.label}</span>
                              </li>
                            ))}
                          </ul>
                        )}
                        <div className="flex items-center justify-between text-[11px] text-[#8e8e8e]">
                          <div className="flex items-center gap-1">
                            {swarmWorkers.length === 0 && (c.nodes || [c.node || 'auto']).map((n) => (
                              <span key={n} className="px-1.5 py-0.5 rounded bg-white/[0.06] text-[#c4c4c4] uppercase text-[10px] font-semibold">
                                {n}
                              </span>
                            ))}
                          </div>
                          <div className="flex items-center gap-1.5">
                            {c.durationSec != null && (
                              <span className="flex items-center gap-0.5">
                                <Clock className="w-3 h-3" /> {c.durationSec}s
                              </span>
                            )}
                            {((!c.workflowId && c.status !== 'running' && col.id !== 'done') || ['paused', 'blocked'].includes(c.workflow?.status)) && (
                              <button
                                onClick={(e) => { e.stopPropagation(); api.runCard(c.id).then(onRefreshCards); onSelectCard(c.id); }}
                                className="p-1 rounded-lg bg-white/10 hover:bg-white text-white hover:text-[#171717] transition cursor-pointer"
                                title={c.workflow ? 'Resume workflow' : 'Run card on local GPU(s)'}
                              >
                                <Play className="w-3 h-3 fill-current" />
                              </button>
                            )}
                            {c.status === 'running' && (
                              <button
                                onClick={(e) => { e.stopPropagation(); api.cancelCard(c.id).then(onRefreshCards); }}
                                className="p-1 rounded-lg bg-red-500/20 hover:bg-red-500/40 text-red-300 transition cursor-pointer"
                                title="Stop"
                              >
                                <Square className="w-3 h-3 fill-current" />
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                  {colCards.length === 0 && (
                    <div className="text-center py-8 text-xs text-[#676767]">No cards</div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* New Card Modal */}
      {creating && (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-xs z-50 flex items-center justify-center p-4" onClick={() => setCreating(false)}>
          <div className="w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-3xl bg-[#212121] border border-white/[0.1] p-6 shadow-2xl space-y-4" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-white">New Kanban Task Card</h3>
              <button onClick={() => setCreating(false)} className="p-1 rounded-lg hover:bg-white/10 text-[#9b9b9b] cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3">
              <input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Short card title (optional)"
                className="w-full rounded-xl bg-[#2f2f2f] border border-white/[0.08] px-3.5 py-2 text-sm text-white placeholder-[#7a7a7a] focus:outline-none focus:border-white/25"
              />
              <textarea
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                rows={4}
                placeholder="Describe what your local GPUs should build, debug, or browse…"
                className="w-full rounded-xl bg-[#2f2f2f] border border-white/[0.08] px-3.5 py-2.5 text-sm text-white placeholder-[#7a7a7a] focus:outline-none focus:border-white/25 resize-none"
              />
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] text-[#9b9b9b] mb-1">Execution Mode</label>
                  <select
                    value={mode}
                    onChange={(e) => setMode(e.target.value)}
                    className="w-full rounded-xl bg-[#2f2f2f] border border-white/[0.08] px-3 py-2 text-xs text-white"
                  >
                    {!poolActive && <option value="swarm">Parallel nodes</option>}
                    <option value="coder">{poolActive ? 'Pool' : 'Assigned node'}</option>
                    <option value="browse">Playwright Browser Agent</option>
                    <option value="test">Verification Test Suite</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] text-[#9b9b9b] mb-1">Assigned GPU</label>
                  <select
                    value={poolActive ? 'pool' : node}
                    onChange={(e) => setNode(e.target.value)}
                    disabled={mode === 'swarm' || poolActive}
                    className="w-full rounded-xl bg-[#2f2f2f] border border-white/[0.08] px-3 py-2 text-xs text-white disabled:opacity-40"
                  >
                    {poolActive && <option value="pool">Pool</option>}
                    <option value="auto">Auto (Fastest Idle)</option>
                    <option value="main">Main (RTX 3080)</option>
                    <option value="dell">Dell (RTX 2070)</option>
                    <option value="laptop">Laptop (RTX 2070 Max-Q + Vision)</option>
                  </select>
                </div>
              </div>
              {mode === 'swarm' && (
                <fieldset className="space-y-2 text-xs">
                  <label className="flex items-center gap-2 text-zinc-200">
                    <input type="checkbox" checked={manualPlan} onChange={e => setManualPlan(e.target.checked)} />
                    Assign tasks and files to each GPU
                  </label>
                  {manualPlan && ['main', 'dell', 'laptop'].map(node => (
                    <div key={node} className="space-y-1.5 rounded-xl border border-white/10 p-3">
                      <p className="font-semibold uppercase text-zinc-100">{node}</p>
                      <input aria-label={node + ' task'} placeholder="Worker task" value={planFields[node]?.task || ''}
                        onChange={e => setPlanFields(current => ({ ...current, [node]: { ...current[node], task: e.target.value } }))}
                        className="w-full rounded bg-[#2f2f2f] px-2 py-1.5 text-white" />
                      <textarea aria-label={node + ' owned files'} placeholder="Project-relative files, one per line" rows={2} value={planFields[node]?.files || ''}
                        onChange={e => setPlanFields(current => ({ ...current, [node]: { ...current[node], files: e.target.value } }))}
                        className="w-full rounded bg-[#2f2f2f] px-2 py-1.5 text-white" />
                    </div>
                  ))}
                </fieldset>
              )}
              {createError && <p role="alert" className="text-sm text-red-300">{createError}</p>}
              <div className="flex flex-wrap items-center gap-4 text-xs text-[#b4b4b4] pt-1">
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input type="checkbox" checked={worktree} onChange={(e) => setWorktree(e.target.checked)} />
                  Isolated Worktrees
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input type="checkbox" checked={headed} onChange={(e) => setHeaded(e.target.checked)} />
                  Visible Browser (--headed)
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer text-amber-200/90">
                  <input type="checkbox" checked={deepThink} onChange={(e) => setDeepThink(e.target.checked)} />
                  Deep Think (math/physics/complex debugging)
                </label>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                onClick={() => handleCreate(false)}
                className="px-4 py-2 rounded-full bg-[#2f2f2f] hover:bg-[#3a3a3a] text-xs font-medium text-[#ececec] cursor-pointer"
              >
                Add to Backlog
              </button>
              <button
                onClick={() => handleCreate(true)}
                className="px-4 py-2 rounded-full bg-white text-[#171717] hover:bg-neutral-200 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                <Play className="w-3.5 h-3.5 fill-current" /> Create &amp; Run Now
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Right Slide-Over Card Inspector + Live Sub-Agent Logs */}
      {selectedCard && (
        <div className="fixed inset-y-0 right-0 w-full max-w-2xl bg-[#171717] border-l border-white/[0.08] shadow-2xl z-40 flex flex-col">
          <div className="px-5 py-4 border-b border-white/[0.07] flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold uppercase tracking-wide text-[#9b9b9b]">{selectedCard.mode}</span>
                <span className="text-xs text-[#676767]">•</span>
                <span className={`text-xs font-semibold ${
                  selectedCard.status === 'running'
                    ? 'text-amber-300'
                    : selectedCard.status === 'done'
                    ? 'text-emerald-400'
                    : selectedCard.status === 'failed'
                    ? 'text-red-400'
                    : 'text-[#b4b4b4]'
                }`}>
                  {selectedCard.status.toUpperCase()}
                  {selectedCard.status === 'failed' && selectedCard.exitCode != null ? ` (EXIT ${selectedCard.exitCode})` : ''}
                </span>
                {selectedCard.durationSec != null && <span className="text-xs text-[#7a7a7a]">({selectedCard.durationSec}s)</span>}
              </div>
              <h3 className="text-base font-semibold text-white truncate mt-0.5">{selectedCard.title}</h3>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              {selectedCard.status === 'running' || canPause ? (
                <button onClick={() => api.cancelCard(selectedCard.id).then(onRefreshCards)} className="px-3 py-1.5 rounded-full bg-red-500/20 text-red-300 hover:bg-red-500/30 text-xs font-medium cursor-pointer">
                  {workflow ? 'Pause workflow' : 'Stop'}
                </button>
              ) : (!workflow || canResume) && (
                <button onClick={() => api.runCard(selectedCard.id).then(onRefreshCards)} className="px-3 py-1.5 rounded-full bg-white text-[#171717] hover:bg-neutral-200 text-xs font-semibold cursor-pointer">
                  {workflow ? 'Resume workflow' : 'Run'}
                </button>
              )}
              {!workflow && selectedCard.column !== 'done' && (
                <button onClick={() => api.updateCard(selectedCard.id, { column: 'done' }).then(onRefreshCards)} className="px-3 py-1.5 rounded-full bg-[#2a2a2a] hover:bg-[#333] text-xs text-emerald-300 font-medium cursor-pointer">
                  Mark Done
                </button>
              )}
              {(!workflow || ['passed', 'unverified'].includes(workflow.status)) && (
              <button onClick={() => { api.deleteCard(selectedCard.id).then(onRefreshCards); onSelectCard(null); }} className="p-2 rounded-xl hover:bg-white/10 text-[#8e8e8e] hover:text-red-300 cursor-pointer" title="Delete">
                <Trash2 className="w-4 h-4" />
              </button>
              )}
              <button onClick={() => onSelectCard(null)} className="p-2 rounded-xl hover:bg-white/10 text-[#9b9b9b] hover:text-white cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
          {workflow && (
            <section className="px-5 py-3 border-b border-white/[0.07] text-sm">
              <div className="font-semibold text-white">Workflow {workflow.status}{workflow.round > 0 && ' · repair round ' + workflow.round}</div>
              <p className="mt-1 text-[#c4c4c4]">{workflow.reason}</p>
              {workflow.recoverySteps?.length > 0 && (
                <ul className="mt-2 space-y-1 text-xs">
                  {workflow.recoverySteps.slice(-4).map((step, i) => (
                    <li key={i} className={step.ok ? 'text-emerald-300' : 'text-amber-300'}>{step.action}</li>
                  ))}
                </ul>
              )}
              {workflow.researchSources?.length > 0 && (
                <details className="mt-2 text-xs text-[#c4c4c4]">
                  <summary className="cursor-pointer">References checked</summary>
                  {workflow.researchSources.map(url => (
                    <div key={url} className="mt-1 break-all">{url}</div>
                  ))}
                </details>
              )}
              {workflow.verification?.details && (
                <details className="mt-2 text-xs text-[#c4c4c4]">
                  <summary className="cursor-pointer">Latest verification output</summary>
                  <pre className="mt-2 max-h-44 overflow-auto whitespace-pre-wrap">{workflow.verification.details}</pre>
                </details>
              )}
            </section>
          )}

          {selectedCard.mode === 'swarm' && <SwarmAssignments card={selectedCard} cards={cards} filter={chFilter} onFilter={setChFilter} />}

          {selectedCard.status === 'failed' && (
            <div className="px-5 py-2.5 border-b border-red-500/20 bg-red-500/10 flex items-start gap-2.5 text-xs text-red-200">
              <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
              <div className="min-w-0">
                <div className="font-semibold text-red-300">Why this card has a warning</div>
                <div className="text-red-100/90 mt-0.5 break-words">{getCardFailureReason(selectedCard)}</div>
              </div>
            </div>
          )}

          {selectedCard.mode === 'swarm' ? (
            <details className="shrink-0 border-b border-white/[0.06] bg-[#1c1c1c] px-5 py-2 text-xs text-zinc-300">
              <summary className="cursor-pointer">Original request</summary>
              <p className="mt-2 max-h-24 overflow-y-auto whitespace-pre-wrap">{selectedCard.prompt}</p>
            </details>
          ) : (
            <div className="px-5 py-3 border-b border-white/[0.06] bg-[#1c1c1c] text-xs text-[#c4c4c4] whitespace-pre-wrap max-h-28 overflow-y-auto">
              {selectedCard.prompt}
            </div>
          )}

          {/* Sub-Agent Filter Pills + Chat/Raw View Switcher */}
          <div className="px-5 py-2.5 border-b border-white/[0.06] flex items-center justify-between gap-2 flex-wrap bg-[#1c1c1c]">
            <div className="flex items-center gap-1.5 flex-wrap">
              {availableChannels.map((ch) => (
                <button
                  key={ch}
                  aria-pressed={chFilter === ch}
                  onClick={() => setChFilter(ch)}
                  className={`px-2.5 py-0.5 rounded-full text-[11px] font-medium transition cursor-pointer ${
                    chFilter === ch ? 'bg-white text-[#171717]' : 'bg-[#262626] text-[#9b9b9b] hover:text-white'
                  }`}
                >
                  {ch === 'ALL' ? 'All Agents' : ch}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-1 rounded-full bg-[#262626] p-0.5 border border-white/[0.06]">
              <button
                type="button"
                onClick={() => setRawLogs(false)}
                className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-medium transition cursor-pointer ${
                  !rawLogs ? 'bg-white text-[#171717]' : 'text-[#9b9b9b] hover:text-white'
                }`}
              >
                <MessageSquare className="w-3 h-3" /> Chat
              </button>
              <button
                type="button"
                onClick={() => setRawLogs(true)}
                className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-medium transition cursor-pointer ${
                  rawLogs ? 'bg-white text-[#171717]' : 'text-[#9b9b9b] hover:text-white'
                }`}
              >
                <Terminal className="w-3 h-3" /> Raw
              </button>
            </div>
          </div>

          {/* Live Sub-Agent Activity Feed (Chat-Style by Default) */}
          <div
            ref={logBoxRef}
            onScroll={() => {
              const el = logBoxRef.current;
              if (el) logPinnedRef.current = (el.scrollHeight - el.scrollTop - el.clientHeight) <= 56;
            }}
            className={`min-h-0 flex-1 overflow-y-auto p-4 ${rawLogs ? 'bg-[#111111]' : 'bg-[#212121]'}`}
          >
            <AgentLogFeed
              logs={selectedLogs}
              chFilter={chFilter}
              cardRunning={selectedCard.status === 'running'}
              rawMode={rawLogs}
            />
          </div>

          {/* Captured Screenshots */}
          {selectedScreenshots.length > 0 && (
            <div className="p-4 border-t border-white/[0.07] bg-[#171717] flex items-center gap-3 overflow-x-auto">
              {selectedScreenshots.map((sp) => (
                <div key={sp} className="relative group shrink-0">
                  <img
                    src={`/api/image?path=${encodeURIComponent(sp)}`}
                    alt="capture"
                    className="h-24 rounded-xl border border-white/[0.1]"
                  />
                  <button
                    onClick={() => onInspectScreenshot(sp)}
                    className="absolute inset-0 bg-black/60 opacity-0 group-hover:opacity-100 rounded-xl flex items-center justify-center gap-1 text-xs font-medium text-white transition cursor-pointer"
                  >
                    <Eye className="w-3.5 h-3.5" /> Vision QA
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
