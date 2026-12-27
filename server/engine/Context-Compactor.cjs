// server/engine/Context-Compactor.cjs — Automatic Token-Budget Context Compactor for Local 65K GPUs
// Preserves: system prompt, original user goal, recent turns (exact assistant+tool_call pairs),
// while shrinking stale bulky read_file / write_file / command outputs into concise stubs.

function estimateMessageChars(msg) {
  if (!msg) return 0;
  let total = 24;
  if (typeof msg.content === 'string') total += msg.content.length;
  else if (Array.isArray(msg.content)) {
    for (const p of msg.content) {
      if (typeof p === 'string') total += p.length;
      else if (p?.text) total += String(p.text).length;
      else if (p?.image_url) total += 4000;
    }
  }
  if (Array.isArray(msg.tool_calls)) {
    for (const tc of msg.tool_calls) {
      total += (tc.function?.name?.length || 0) + (tc.function?.arguments?.length || 0) + 40;
    }
  }
  return total;
}

function estimateTokens(messages, extraOverheadTokens = 5500) {
  let chars = 0;
  for (const m of messages || []) chars += estimateMessageChars(m);
  // Conservative 2.6 chars/token ratio for code/JSON so we compact WELL before 65,536
  return Math.ceil(chars / 2.6) + extraOverheadTokens;
}

function compactToolContent(content, maxChars = 360) {
  const s = String(content || '');
  if (s.length <= maxChars) return s;
  const notice = `\n… [${s.length} chars; re-read current files if needed] …\n`;
  const head = Math.floor((maxChars - notice.length) * 0.6);
  return s.slice(0, head) + notice + s.slice(-(maxChars - notice.length - head));
}

function compactAssistantToolCalls(toolCalls, maxArgChars = 420) {
  if (!Array.isArray(toolCalls)) return toolCalls;
  return toolCalls.map((tc) => {
    const rawArgs = tc?.function?.arguments || '';
    if (rawArgs.length <= maxArgChars) return tc;
    try {
      const parsed = JSON.parse(rawArgs);
      if (parsed && typeof parsed === 'object') {
        const slim = {};
        for (const key of ['path', 'file', 'dir', 'command', 'url', 'name', 'startLine', 'endLine']) {
          if (typeof parsed[key] === 'string') slim[key] = parsed[key].slice(0, 100);
          else if (typeof parsed[key] === 'number') slim[key] = parsed[key];
        }
        const encoded = JSON.stringify(slim);
        return {
          ...tc,
          function: { ...tc.function, arguments: encoded.length <= maxArgChars ? encoded : '{}' },
        };
      }
    } catch {}
    return tc;
  });
}

// Group messages into atomic turn chunks so we never orphan a role:'tool' without its preceding assistant tool_calls
function splitIntoAtomicBlocks(msgs) {
  const blocks = [];
  let i = 0;
  while (i < msgs.length) {
    const m = msgs[i];
    if (m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length > 0) {
      const group = [m];
      let j = i + 1;
      while (j < msgs.length && msgs[j].role === 'tool') {
        group.push(msgs[j]);
        j++;
      }
      blocks.push(group);
      i = j;
    } else {
      blocks.push([m]);
      i++;
    }
  }
  return blocks;
}

function normalizeRoleAlternation(msgs) {
  const out = [];
  for (const m of msgs) {
    if (!m) continue;
    const prev = out[out.length - 1];
    if (prev && prev.role === 'user' && m.role === 'user' && typeof prev.content === 'string' && typeof m.content === 'string') {
      out[out.length - 1] = { ...prev, content: `${prev.content}\n\n${m.content}` };
      continue;
    }
    if (
      prev && prev.role === 'assistant' && m.role === 'assistant' &&
      !prev.tool_calls?.length && !m.tool_calls?.length &&
      typeof prev.content === 'string' && typeof m.content === 'string'
    ) {
      out[out.length - 1] = { ...prev, content: `${prev.content}\n\n${m.content}` };
      continue;
    }
    out.push(m);
  }
  return out;
}

/**
 * Compact conversation messages in place if estimated tokens exceed targetBudget.
 * Returns { compacted: boolean, beforeTokens, afterTokens, droppedBlocks }.
 */
function compactMessagesInPlace(messages, {
  targetBudget = 42000,
  keepRecentBlocks = 4,
  aggressive = false,
  toolSchemaTokens = 5500,
} = {}) {
  const beforeTokens = estimateTokens(messages, toolSchemaTokens);
  if (!aggressive && beforeTokens <= targetBudget) {
    return { compacted: false, beforeTokens, afterTokens: beforeTokens, droppedBlocks: 0 };
  }

  // Preserve leading system prompt + first user task message
  let headCount = 0;
  if (messages[0]?.role === 'system') headCount = 1;
  if (messages[headCount]?.role === 'user') headCount++;
  const head = messages.slice(0, headCount);
  const rest = messages.slice(headCount);
  const blocks = splitIntoAtomicBlocks(rest);

  const protectTail = Math.max(1, aggressive ? Math.min(2, keepRecentBlocks) : keepRecentBlocks);
  const tailStart = Math.max(0, blocks.length - protectTail);

  // Pass 1: Compact bulky payloads inside older blocks (0 .. tailStart - 1)
  for (let b = 0; b < tailStart; b++) {
    blocks[b] = blocks[b].map((m) => {
      if (m.role === 'tool') {
        return { ...m, content: compactToolContent(m.content, aggressive ? 200 : 360) };
      }
      if (m.role === 'assistant') {
        const next = { ...m };
        if (typeof next.content === 'string' && next.content.length > 900) {
          next.content = next.content.slice(0, 700) + '\n... [earlier commentary compacted]';
        }
        if (Array.isArray(next.tool_calls)) {
          next.tool_calls = compactAssistantToolCalls(next.tool_calls, aggressive ? 240 : 420);
        }
        return next;
      }
      return m;
    });
  }

  let rebuilt = [...head, ...blocks.flat()];
  let afterTokens = estimateTokens(rebuilt, toolSchemaTokens);
  let droppedBlocks = 0;

  // Pass 2: If still above budget, drop oldest middle blocks while preserving a compact progress breadcrumb
  const droppedNotes = [];
  while (afterTokens > targetBudget && blocks.length > protectTail) {
    const removed = blocks.shift();
    droppedBlocks++;
    for (const m of removed) {
      if (m.role === 'assistant' && Array.isArray(m.tool_calls)) {
        for (const tc of m.tool_calls) {
          let argHint = '';
          try {
            const p = JSON.parse(tc.function?.arguments || '{}');
            argHint = p.path || p.command || p.dir || p.name || '';
          } catch {}
          droppedNotes.push(`${tc.function?.name || 'tool'}(${String(argHint).slice(0, 48)})`);
        }
      }
    }
    const noteMsg = droppedNotes.length > 0
      ? [
          { role: 'assistant', content: `[Context compacted: ${droppedBlocks} earlier step(s) summarized — previously ran: ${droppedNotes.slice(-18).join(', ')}.]` },
          { role: 'user', content: 'Continue toward completion; inspect current files on disk in small line ranges if needed.' },
        ]
      : [];
    rebuilt = [...head, ...noteMsg, ...blocks.flat()];
    afterTokens = estimateTokens(rebuilt, toolSchemaTokens);
  }

  // Pass 3 (Emergency): Even if the remaining tail has a giant single tool output, trim it to guarantee < targetBudget
  if (afterTokens > targetBudget) {
    rebuilt = rebuilt.map((m, idx) => {
      if (idx < headCount) return m;
      if (m.role === 'tool' && typeof m.content === 'string' && m.content.length > 3500) {
        return { ...m, content: compactToolContent(m.content, 2400) };
      }
      if (m.role === 'assistant' && Array.isArray(m.tool_calls)) {
        return { ...m, tool_calls: compactAssistantToolCalls(m.tool_calls, 1800) };
      }
      return m;
    });
    afterTokens = estimateTokens(rebuilt, toolSchemaTokens);
  }

  if (aggressive && afterTokens > targetBudget) {
    // Keep strictly valid alternating role ordering even when the most recent tool result alone is excessive.
    const latestUser = [...rest].reverse().find(message => message.role === 'user');
    const copyPrompt = message => ({
      ...message,
      content: typeof message.content === 'string' ? compactToolContent(message.content, 5000) : message.content,
    });
    rebuilt = head.map(copyPrompt);
    rebuilt.push({ role: 'assistant', content: 'Earlier tool output exceeded the model context limit and was compacted.' });
    const resumeText = latestUser && typeof latestUser.content === 'string'
      ? `${compactToolContent(latestUser.content, 4000)}\n\nContinue from the task above and inspect the current files on disk in small ranges.`
      : 'Earlier tool output exceeded the model context. Continue from the task above and inspect the current files on disk in small ranges.';
    rebuilt.push({ role: 'user', content: resumeText });
    droppedBlocks = blocks.length;
    afterTokens = estimateTokens(rebuilt, toolSchemaTokens);
  }

  rebuilt = normalizeRoleAlternation(rebuilt);
  afterTokens = estimateTokens(rebuilt, toolSchemaTokens);
  messages.splice(0, messages.length, ...rebuilt);
  return { compacted: true, beforeTokens, afterTokens, droppedBlocks };
}

function isContextOverflowError(errOrText) {
  const s = String(errOrText?.body || errOrText?.message || errOrText || '');
  return /exceed_context_size|exceeds the available context|context length|maximum context|n_ctx|prompt is too long|too many tokens|kv cache|token limit/i.test(s);
}

module.exports = {
  estimateTokens,
  normalizeRoleAlternation,
  compactMessagesInPlace,
  isContextOverflowError,
};
