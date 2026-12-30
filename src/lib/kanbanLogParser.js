// src/lib/kanbanLogParser.js — Parse raw Kanban/Worker log lines into structured chat-style turns
// Supports single-GPU (POOL/MAIN/DELL/LAPTOP) and interleaved multi-agent (SYNDICATE) runs.

const KNOWN_SUBAGENTS = new Set([
  'POOL', 'MAIN', 'DELL', 'LAPTOP', 'VISION', 'VERIFY', 'CLOUD-MANAGER', 'AUTO-HEAL', 'SYSTEM', 'SYNDICATE', 'SWARM',
]);

const TOOL_FAIL_RX = /\b(?:ERROR:|BLOCKED:|Check command failed|Expected output missing|Missing oldText|oldText not found|Lua execution failed|not recognized as|Command failed|Command timed out|ENOENT|EACCES|ERR_CONNECTION_REFUSED|AssertionError|TypeError:|SyntaxError:|ReferenceError:|VERIFY FAIL|TASK BLOCKED|No usable public documentation|No relevant search results)\b/i;

export function formatWorkerToolLabel(name, target = '', { ok = true, running = false } = {}) {
  const n = String(name || '').trim();
  const t = String(target || '').trim();
  const failed = !running && !ok;
  switch (n) {
    case 'read_file':
      return running ? `Reading ${t || 'file'}` : failed ? `Read failed · ${t || 'file'}` : `Read ${t || 'file'}`;
    case 'list_files':
    case 'glob':
    case 'find_files':
      return running ? `Listing ${t || 'files'}` : `Listed ${t || 'files'}`;
    case 'search_code':
    case 'search_text':
    case 'grep':
      return running ? `Searching "${t}"` : `Searched "${t}"`;
    case 'edit_file':
    case 'patch_file':
      return running ? `Editing ${t || 'file'}` : failed ? `Edit failed · ${t || 'file'}` : `Edited ${t || 'file'}`;
    case 'write_file':
      return running ? `Writing ${t || 'file'}` : failed ? `Write failed · ${t || 'file'}` : `Wrote ${t || 'file'}`;
    case 'delete_file':
      return running ? `Deleting ${t || 'file'}` : `Deleted ${t || 'file'}`;
    case 'move_file':
      return running ? `Moving ${t || 'file'}` : `Moved ${t || 'file'}`;
    case 'run_script':
      return running ? `Running npm run ${t || 'script'}` : failed ? `Script failed · ${t || 'script'}` : `Ran npm run ${t || 'script'}`;
    case 'run_cmd': {
      const short = t.length > 64 ? t.slice(0, 61) + '…' : t;
      return running ? `Running ${short || 'command'}` : failed ? `Command failed · ${short || 'command'}` : `Ran ${short || 'command'}`;
    }
    case 'verify_project':
      return running ? 'Verifying project' : failed ? 'Verification failed' : 'Verified project';
    case 'web_search':
      return running ? `Searching web "${t}"` : failed ? `Web search failed · "${t}"` : `Searched web "${t}"`;
    case 'web_fetch': {
      const short = t.length > 52 ? t.slice(0, 49) + '…' : t;
      return running ? `Reading ${short || 'page'}` : failed ? `Fetch failed · ${short || 'page'}` : `Read ${short || 'page'}`;
    }
    case 'lookup_docs':
      return running ? `Looking up docs ${t ? `"${t}"` : ''}`.trim() : failed ? 'Docs lookup found no match' : `Checked docs ${t ? `"${t}"` : ''}`.trim();
    case 'check_tools':
      return running ? 'Checking local tools' : 'Checked local tools';
    case 'install_tool':
      return running ? `Installing ${t || 'tool'}` : failed ? `Install failed · ${t || 'tool'}` : `Installed ${t || 'tool'}`;
    case 'git_diff':
      return running ? 'Checking git diff' : 'Checked git diff';
    case 'load_skill':
      return running ? `Loading skill ${t}` : `Loaded skill ${t}`;
    case 'browser_open':
      return running ? `Opening ${t || 'page'}` : `Opened ${t || 'page'}`;
    case 'browser_snapshot':
      return running ? 'Capturing page snapshot' : 'Captured page snapshot';
    case 'browser_act':
      return running ? `Browser action ${t}` : `Ran browser action ${t}`;
    case 'browser_capture_page':
    case 'browser_screenshot':
      return running ? 'Capturing screenshot' : failed ? 'Screenshot failed' : `Captured screenshot${t ? ` · ${t}` : ''}`;
    case 'vision_inspect':
      return running ? 'Analyzing screenshot' : failed ? 'Vision analysis failed' : 'Analyzed screenshot';
    case 'ask_manager':
      return running ? 'Consulting Cloud Manager' : failed ? 'Cloud Manager unavailable' : 'Consulted Cloud Manager';
    case 'complete_task':
      return 'Completed task';
    case 'report_blocked':
      return 'Reported blocker';
    default:
      return t ? `${n} (${t.slice(0, 56)})` : n;
  }
}

function normalizeEntryChannelAndText(entry) {
  let ch = String(entry?.ch || 'SYSTEM').toUpperCase().trim() || 'SYSTEM';
  let text = String(entry?.text ?? '');

  // Unwrap interleaved swarm prefix like "[MAIN] -> read_file(a.js)"
  const prefixMatch = text.match(/^\s*\[([A-Z0-9_-]+)\]\s*(.*)$/);
  if (prefixMatch && KNOWN_SUBAGENTS.has(prefixMatch[1].toUpperCase())) {
    const innerCh = prefixMatch[1].toUpperCase();
    // Keep inner channel when outer is SYNDICATE/SWARM or matches
    if (ch === 'SYNDICATE' || ch === 'SWARM' || innerCh === ch || innerCh === 'CLOUD-MANAGER' || innerCh === 'VERIFY' || innerCh === 'AUTO-HEAL') {
      ch = innerCh;
      text = prefixMatch[2];
    }
  }
  return { ch, text };
}

function formatPipeOutput(raw) {
  // WorkerRunner joins multi-line tool previews with " | "
  if (!raw.includes(' | ')) return raw;
  return raw.split(' | ').join('\n');
}

function isResultFailure(toolName, text) {
  if (!text) return false;
  if (toolName === 'report_blocked') return true;
  if (/^\s*Already read\b/i.test(text)) return false;
  if (/^\s*\{\s*"ok"\s*:\s*false\b/i.test(text)) return true;
  if (/^\s*TASK COMPLETED:/i.test(text)) return false;
  return TOOL_FAIL_RX.test(text);
}

/**
 * Parse flat Kanban log entries into structured chat-style events/turns.
 * Keeps each sub-agent's interleaved turns coherent while preserving chronological order.
 */
export function parseKanbanLogs(logs = [], { cardRunning = false } = {}) {
  const items = [];
  const channels = new Set();
  const activeTurnByAgent = new Map();

  const ensureTurn = (agent, ts, tsMs) => {
    let t = activeTurnByAgent.get(agent);
    if (!t) {
      t = {
        kind: 'turn',
        id: `turn_${items.length}_${agent}`,
        agent,
        turnNum: null,
        maxTurns: null,
        directAct: false,
        ts,
        tsMs,
        thinking: '',
        tools: [],
        prose: [],
        notices: [],
        prefill: '',
        stats: null,
        isThinkingNow: false,
      };
      activeTurnByAgent.set(agent, t);
      items.push(t);
    }
    return t;
  };

  for (let i = 0; i < logs.length; i++) {
    const entry = logs[i];
    if (!entry) continue;
    const ts = entry.ts || '';
    const tsMs = entry.tsMs || 0;
    const { ch, text } = normalizeEntryChannelAndText(entry);
    const trimmed = text.trim();
    if (!trimmed) continue;
    channels.add(ch);

    // 1. Worker boot header: "LOCAL-CODER -> POOL (...) | cwd: ..."
    if (/^LOCAL-CODER\s*->/i.test(trimmed)) {
      items.push({
        kind: 'event',
        id: `ev_${i}`,
        tone: 'info',
        agent: ch,
        ts,
        title: 'Worker started',
        detail: trimmed.replace(/^LOCAL-CODER\s*->\s*/i, ''),
      });
      continue;
    }

    // 2. Turn header: "--- Turn 9/24 [POOL (...)] (direct-act) ---"
    const turnMatch = trimmed.match(/^---\s*Turn\s+(\d+)\s*\/\s*(\d+)\s*\[([^\]]+)\]\s*(?:\(([^)]+)\))?\s*---$/i);
    if (turnMatch) {
      const turnNum = Number(turnMatch[1]);
      const maxTurns = Number(turnMatch[2]);
      const label = turnMatch[3].trim();
      const modeTag = (turnMatch[4] || '').trim();
      const turnObj = {
        kind: 'turn',
        id: `turn_${i}_${ch}_${turnNum}`,
        agent: ch,
        nodeDetail: label,
        turnNum,
        maxTurns,
        directAct: /direct-act/i.test(modeTag),
        ts,
        tsMs,
        thinking: '',
        tools: [],
        prose: [],
        notices: [],
        prefill: '',
        stats: null,
        isThinkingNow: false,
      };
      activeTurnByAgent.set(ch, turnObj);
      items.push(turnObj);
      continue;
    }

    // 3. Completion / Swarm summary banners
    const doneMatch = trimmed.match(/^===\s*DONE in (\d+) turns?(?:\s*\(([^)]+)\))?\s*===$/i);
    if (doneMatch) {
      activeTurnByAgent.delete(ch);
      const statusTag = (doneMatch[2] || 'done').toLowerCase();
      items.push({
        kind: 'event',
        id: `ev_${i}`,
        tone: /fail|error|block|stagnat/i.test(statusTag) ? 'error' : 'success',
        agent: ch,
        ts,
        title: `Finished in ${doneMatch[1]} turn${doneMatch[1] === '1' ? '' : 's'} (${statusTag})`,
        detail: '',
      });
      continue;
    }

    if (/^===\s*SWARM SUMMARY\s*===/i.test(trimmed)) {
      items.push({ kind: 'event', id: `ev_${i}`, tone: 'info', agent: ch, ts, title: 'Swarm Summary', detail: '' });
      continue;
    }

    // 4. System / Cloud Manager / Verify standalone events
    if (ch === 'SYSTEM' || ch === 'VERIFY' || ch === 'AUTO-HEAL' || ch === 'CLOUD-MANAGER') {
      const tone = /fail|error|limit|stalled|stopped|blocked/i.test(trimmed)
        ? 'error'
        : /answered|passed|verified|complete|ok/i.test(trimmed)
        ? 'success'
        : 'info';
      items.push({
        kind: 'event',
        id: `ev_${i}`,
        tone,
        agent: ch,
        ts,
        title: ch === 'CLOUD-MANAGER' ? 'Cloud Manager' : ch === 'VERIFY' ? 'Verification' : ch === 'AUTO-HEAL' ? 'Auto-Heal' : 'System',
        detail: trimmed,
      });
      continue;
    }

    // 5. Thinking lines: "[think] ..."
    const thinkMatch = trimmed.match(/^\[think\]\s*(.*)$/i);
    if (thinkMatch) {
      const t = ensureTurn(ch, ts, tsMs);
      const chunk = thinkMatch[1].trim();
      if (chunk) {
        t.thinking = t.thinking ? `${t.thinking} ${chunk}` : chunk;
      }
      t.prefill = '';
      t.isThinkingNow = true;
      continue;
    }

    // 6. Prefill progress lines: "[prefill] Reading prompt context: ..."
    const prefillMatch = trimmed.match(/^\[prefill\]\s*(.*)$/i);
    if (prefillMatch) {
      const t = ensureTurn(ch, ts, tsMs);
      t.prefill = prefillMatch[1].trim();
      continue;
    }

    // 7. Model stats line: "[pool :18083 | 7.25s | ~18 chunks (2.5/s) | tools=1 | finish=tool_calls]"
    const statsMatch = trimmed.match(/^\[([a-z0-9_-]+)\s*:\d+\s*\|\s*([0-9.]+s)\s*\|\s*~?(\d+)\s*chunks\s*\(([^)]+)\)\s*\|\s*tools=(\d+)\s*\|\s*finish=([^\]]+)\]$/i);
    if (statsMatch) {
      const t = ensureTurn(ch, ts, tsMs);
      t.isThinkingNow = false;
      t.prefill = '';
      t.stats = {
        node: statsMatch[1],
        duration: statsMatch[2],
        chunks: Number(statsMatch[3]),
        tps: statsMatch[4],
        tools: Number(statsMatch[5]),
        finish: statsMatch[6].trim(),
      };
      continue;
    }

    // 8. Tool invocation: "-> tool_name(args)"
    const toolMatch = trimmed.match(/^->\s*([a-zA-Z0-9_.-]+)(?:\((.*)\))?$/);
    if (toolMatch) {
      const t = ensureTurn(ch, ts, tsMs);
      t.isThinkingNow = false;
      t.prefill = '';
      const name = toolMatch[1];
      const target = (toolMatch[2] || '').trim();
      t.tools.push({
        id: `tool_${i}_${name}`,
        name,
        target,
        ts,
        output: '',
        ok: true,
        status: 'running',
      });
      continue;
    }

    // 9. Tool result: "<= output..."
    const resultMatch = trimmed.match(/^<=\s*(.*)$/);
    if (resultMatch) {
      const t = ensureTurn(ch, ts, tsMs);
      const formatted = formatPipeOutput(resultMatch[1]);
      const lastTool = t.tools[t.tools.length - 1];
      if (lastTool) {
        lastTool.output = lastTool.output ? `${lastTool.output}\n${formatted}` : formatted;
        lastTool.status = 'done';
        lastTool.ok = !isResultFailure(lastTool.name, lastTool.output);
      } else {
        t.prose.push(formatted);
      }
      continue;
    }

    // 10. Structured runtime notices: [auto-compact], [edit-thrash], [cloud-manager], [RESEARCH], [wrap-up], [stagnated], [blocked], [auto-act]
    const noticeMatch = trimmed.match(/^\[(auto-compact|edit-thrash|cloud-manager|research|wrap-up|stagnated|blocked|auto-act|verify|recovery)\]\s*(.*)$/i);
    if (noticeMatch) {
      const t = ensureTurn(ch, ts, tsMs);
      const tag = noticeMatch[1].toLowerCase();
      const body = noticeMatch[2].trim();
      const tone = ['edit-thrash', 'stagnated', 'blocked'].includes(tag)
        ? 'warn'
        : ['cloud-manager', 'research'].includes(tag)
        ? 'accent'
        : 'muted';
      t.notices.push({ tag, body, tone, ts });
      continue;
    }

    // 11. Everything else: assistant prose / summary / markdown output
    const t = ensureTurn(ch, ts, tsMs);
    t.isThinkingNow = false;
    t.prose.push(text);
  }

  // Finalize running flags: only the latest active turn of a running card can still be thinking/running
  for (const item of items) {
    if (item.kind !== 'turn') continue;
    const isLatestForAgent = activeTurnByAgent.get(item.agent) === item;
    if (!cardRunning || !isLatestForAgent) {
      item.isThinkingNow = false;
      item.prefill = '';
      for (const tc of item.tools) {
        if (tc.status === 'running') tc.status = 'done';
      }
    }
  }

  // Order channels sensibly
  const order = ['POOL', 'MAIN', 'DELL', 'LAPTOP', 'VISION', 'VERIFY', 'CLOUD-MANAGER', 'AUTO-HEAL', 'SYNDICATE', 'SYSTEM'];
  const sortedChannels = [...channels].sort((a, b) => {
    const ia = order.indexOf(a);
    const ib = order.indexOf(b);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib) || a.localeCompare(b);
  });

  return { items, channels: sortedChannels };
}
