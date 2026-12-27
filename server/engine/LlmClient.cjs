// server/engine/LlmClient.cjs — Unified Streaming LLM Client for Local llama-server Cluster
// Shared by Chat & Worker engines: SSE streaming, think splitting, proactive & reactive compaction,
// per-chunk idle timeout + total timeout + abort signal, retry/failover, and tool-call JSON validation.

const { compactMessagesInPlace, isContextOverflowError } = require('./Context-Compactor.cjs');

function trailingTagPrefixLen(str, tag) {
  const maxCheck = Math.min(str.length, tag.length - 1);
  for (let len = maxCheck; len >= 1; len--) {
    if (str.endsWith(tag.slice(0, len))) return len;
  }
  return 0;
}

/**
 * Handles BOTH native delta.reasoning_content (routed directly by caller) AND inline <think>...</think>
 * tags cleanly during streaming. Emits immediately with ZERO mid-word holdback unless a partial
 * '<think>' or '</think>' prefix sits at the tail of the buffer.
 */
function createThinkSplitter(onThink, onContent, prefilled = false) {
  const emitThink = typeof onThink === 'function' ? onThink : () => {};
  const emitContent = typeof onContent === 'function' ? onContent : () => {};
  let inThink = prefilled;
  let pending = '';

  function pushContent(chunk) {
    if (!chunk) return;
    pending += chunk;
    while (pending.length > 0) {
      if (!inThink) {
        const openIdx = pending.indexOf('<think>');
        if (openIdx !== -1) {
          if (openIdx > 0) emitContent(pending.slice(0, openIdx));
          pending = pending.slice(openIdx + 7);
          inThink = true;
          continue;
        }
        const hold = trailingTagPrefixLen(pending, '<think>');
        const safeLen = pending.length - hold;
        if (safeLen > 0) {
          emitContent(pending.slice(0, safeLen));
          pending = pending.slice(safeLen);
        }
        break;
      } else {
        const closeIdx = pending.indexOf('</think>');
        if (closeIdx !== -1) {
          if (closeIdx > 0) emitThink(pending.slice(0, closeIdx));
          pending = pending.slice(closeIdx + 8);
          inThink = false;
          continue;
        }
        const hold = trailingTagPrefixLen(pending, '</think>');
        const safeLen = pending.length - hold;
        if (safeLen > 0) {
          emitThink(pending.slice(0, safeLen));
          pending = pending.slice(safeLen);
        }
        break;
      }
    }
  }

  function flush() {
    if (!pending) return;
    if (inThink) emitThink(pending);
    else emitContent(pending);
    pending = '';
  }

  return { pushContent, flush, nativeReasoning() { inThink = false; } };
}

/**
 * Estimate token overhead of tool JSON schemas using conservative 2.6 chars/token ratio.
 */
function estimateToolSchemaTokens(tools) {
  if (!Array.isArray(tools) || tools.length === 0) return 0;
  return Math.ceil(JSON.stringify(tools).length / 2.6) + 250;
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason || Object.assign(new Error('Aborted'), { name: 'AbortError' }));
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(signal.reason || Object.assign(new Error('Aborted'), { name: 'AbortError' }));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function resolveEndpointUrl(routerUrl, activeNode) {
  if (routerUrl) return routerUrl;
  if (!activeNode || !activeNode.host || !activeNode.port) {
    throw new Error('streamTurn requires either routerUrl or node with host and port');
  }
  return `http://${activeNode.host}:${activeNode.port}/v1/chat/completions`;
}

function getNodeKey(activeNode, routerUrl) {
  return activeNode?.key || activeNode?.id || (routerUrl ? 'router' : 'unknown');
}

/**
 * Execute a single streaming chat-completion turn against a local llama-server node or router.
 */
async function streamTurn({
  node,
  routerUrl,
  messages,
  tools = [],
  temperature = 0.2,
  maxTokens = 8192,
  enableThinking = false,
  thinkBudgetChars = 10000,
  proseBudgetChars = 0,
  idleTimeoutMs = 60000,
  totalTimeoutMs = 240000,
  signal,
  onThink,
  onContent,
  onToolDelta,
  onCompact,
  onPrefillProgress,
  pickAlternateNode,
  profileForNode,
} = {}) {
  const t0 = Date.now();
  const toolList = Array.isArray(tools) ? tools : [];
  const toolSchemaTokens = estimateToolSchemaTokens(toolList);

  if (signal?.aborted) {
    throw signal.reason || Object.assign(new Error('Request aborted'), { name: 'AbortError' });
  }

  let activeNode = node || null;
  let actualKey;

  // 1. Proactively compact messages in place using the target node's actual context window (Laptop is 32K, Main/Dell are 65K)
  const initialKey = getNodeKey(activeNode, routerUrl);
  const nodeCtx = Number(activeNode?.contextSize) || (initialKey === 'laptop' ? 32768 : 65536);
  const proactiveBudget = Math.max(12000, Math.min(56000, nodeCtx - 4000) - maxTokens);
  const comp = compactMessagesInPlace(messages, {
    targetBudget: proactiveBudget,
    keepRecentBlocks: 5,
    toolSchemaTokens,
  });
  if (comp.compacted && typeof onCompact === 'function') {
    onCompact(comp);
  }

  const attempted = new Set();
  const switchNode = async error => {
    if (!pickAlternateNode) return false;
    const alt = await Promise.resolve(pickAlternateNode(activeNode, error, [...attempted])).catch(() => null);
    if (!alt || attempted.has(getNodeKey(alt))) {
      return false;
    }
    activeNode = alt;
    return true;
  };
  let totalTimedOut = false;
  const totalAbort = new AbortController();
  const onOuterAbort = () => totalAbort.abort(signal.reason || Object.assign(new Error('Aborted'), { name: 'AbortError' }));
  if (signal) {
    signal.addEventListener('abort', onOuterAbort, { once: true });
  }
  const totalTimer = totalTimeoutMs > 0
    ? setTimeout(() => {
        totalTimedOut = true;
        totalAbort.abort(new Error(`LLM turn exceeded total timeout (${Math.round(totalTimeoutMs / 1000)}s)`));
      }, totalTimeoutMs)
    : null;

  try {
    // 2. Fetch with up to 3 attempts (context overflow recovery & transient 5xx/network failover)
    let upstreamRes = null;
    let lastErr = null;
    const maxAttempts = 3;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      if (signal?.aborted) {
        throw signal.reason || Object.assign(new Error('Request aborted'), { name: 'AbortError' });
      }
      if (totalTimedOut) {
        throw new Error(`LLM turn exceeded total timeout (${Math.round(totalTimeoutMs / 1000)}s)`);
      }

      const url = resolveEndpointUrl(routerUrl, activeNode);
      attempted.add(getNodeKey(activeNode, routerUrl));
      const profile = profileForNode?.(activeNode);
      if (profile) {
        enableThinking = profile.enabled;
        thinkBudgetChars = profile.budget;
        temperature = profile.temperature;
      }
      const body = {
        model: activeNode?.model || 'workbench-auto',
        messages,
        stream: true,
        temperature,
        max_tokens: maxTokens,
        repeat_penalty: 1.05,
        chat_template_kwargs: { enable_thinking: Boolean(enableThinking) },
      };
      if (toolList.length > 0) {
        body.tools = toolList;
        body.tool_choice = 'auto';
      }

      const attemptAbort = new AbortController();
      const onTotalForAttempt = () => attemptAbort.abort(totalAbort.signal.reason);
      totalAbort.signal.addEventListener('abort', onTotalForAttempt, { once: true });
      let connectIdleTimedOut = false;
      const connectTimer = idleTimeoutMs > 0
        ? setTimeout(() => {
            connectIdleTimedOut = true;
            attemptAbort.abort(new Error(`LLM response idle timeout after ${Math.round(idleTimeoutMs / 1000)}s`));
          }, idleTimeoutMs)
        : null;

      // Poll llama-server /slots while waiting for prompt prefill so large prompts show live progress
      let prefillPoll = null;
      const slotsUrl = typeof onPrefillProgress === 'function' && activeNode?.host && activeNode?.port
        ? `http://${activeNode.host}:${activeNode.port}/slots`
        : null;
      if (slotsUrl) {
        let lastReported = -1;
        prefillPoll = setInterval(async () => {
          try {
            const sr = await fetch(slotsUrl, { signal: AbortSignal.timeout(1500) });
            if (!sr.ok) return;
            const slots = await sr.json().catch(() => null);
            const slot = Array.isArray(slots) ? slots[0] : slots;
            if (!slot?.is_processing) return;
            const total = Number(slot.n_prompt_tokens) || 0;
            const processed = Number(slot.n_prompt_tokens_processed) || 0;
            const decoded = Number(slot.next_token?.[0]?.n_decoded) || 0;
            if (total > 0 && decoded === 0 && processed !== lastReported) {
              lastReported = processed;
              const pct = Math.min(99, Math.round((processed / total) * 100));
              onPrefillProgress({ processed, total, pct, node: activeNode?.key || activeNode?.id || 'local' });
            }
          } catch {}
        }, 4000);
        if (typeof prefillPoll.unref === 'function') prefillPoll.unref();
      }
      const stopPrefillPoll = () => { if (prefillPoll) { clearInterval(prefillPoll); prefillPoll = null; } };

      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal: attemptAbort.signal,
        });
        if (res.ok) {
          stopPrefillPoll();
          clearTimeout(connectTimer);
          totalAbort.signal.removeEventListener('abort', onTotalForAttempt);
          upstreamRes = res;
          actualKey = (routerUrl && res.headers?.get('x-workbench-node')) || getNodeKey(activeNode, routerUrl);
          break;
        }

        stopPrefillPoll();
        const errText = await res.text().catch(() => `HTTP ${res.status}`);
        clearTimeout(connectTimer);
        totalAbort.signal.removeEventListener('abort', onTotalForAttempt);
        const nodeKey = getNodeKey(activeNode, routerUrl);
        lastErr = new Error(`LLM ${nodeKey} HTTP ${res.status}`);
        lastErr.status = res.status;
        lastErr.body = errText;

        // Context overflow recovery (HTTP 400/413/422/500 or matching overflow text)
        if (isContextOverflowError(errText) || (res.status === 400 && /context|token|n_ctx|exceed/i.test(errText))) {
          if (attempt < maxAttempts) {
            const em = compactMessagesInPlace(messages, {
              targetBudget: Math.max(10000, Math.min(24000, nodeCtx - maxTokens - 4000) - (attempt - 1) * 5000),
              keepRecentBlocks: Math.max(1, 3 - attempt),
              aggressive: true,
              toolSchemaTokens,
            });
            if (typeof onCompact === 'function') onCompact(em);
            continue;
          }
          throw lastErr;
        }

        // Transient server error -> optional failover + retry (never abort retries just because no alternate GPU is idle)
        if (res.status >= 500 || res.status === 429 || res.status === 408) {
          if (attempt < maxAttempts) {
            await switchNode(lastErr);
            const backoffMs = Math.min(1200 * attempt, Math.max(25, Math.floor((totalTimeoutMs || 10000) / 10)));
            await sleep(backoffMs, totalAbort.signal);
            continue;
          }
          throw lastErr;
        }

        // Non-retryable 4xx
        throw lastErr;
      } catch (err) {
        stopPrefillPoll();
        clearTimeout(connectTimer);
        totalAbort.signal.removeEventListener('abort', onTotalForAttempt);

        if (signal?.aborted) {
          throw signal.reason || Object.assign(new Error('Request aborted'), { name: 'AbortError' });
        }
        if (totalTimedOut) {
          throw new Error(`LLM turn exceeded total timeout (${Math.round(totalTimeoutMs / 1000)}s)`);
        }

        lastErr = connectIdleTimedOut
          ? new Error(`LLM response idle timeout after ${Math.round(idleTimeoutMs / 1000)}s`)
          : err;

        // Do not retry non-retryable 4xx errors we already threw above
        if (lastErr.status && lastErr.status >= 400 && lastErr.status < 500 && lastErr.status !== 408 && lastErr.status !== 429 && !isContextOverflowError(lastErr)) {
          throw lastErr;
        }

        if (attempt < maxAttempts) {
          await switchNode(lastErr);
          const backoffMs = Math.min(1200 * attempt, Math.max(25, Math.floor((totalTimeoutMs || 10000) / 10)));
          await sleep(backoffMs, totalAbort.signal);
          continue;
        }
        throw lastErr;
      }
    }

    if (!upstreamRes || !upstreamRes.body) {
      throw lastErr || new Error('LLM upstream returned no response body');
    }

    // 3. Stream SSE chunks with per-chunk idle timeout & optional think budget cap
    let content = '';
    let reasoning = '';
    let finishReason = null;
    let thinkCapped = false;
    let chunks = 0;
    const toolMap = new Map(); // index -> { id, name, arguments }

    let idleTimedOut = false;
    const reader = upstreamRes.body.getReader();
    const cancelReader = () => {
      try { reader.cancel().catch(() => {}); } catch {}
    };

    const onTotalDuringStream = () => cancelReader();
    totalAbort.signal.addEventListener('abort', onTotalDuringStream, { once: true });

    let idleTimer = null;
    const resetIdleTimer = () => {
      if (idleTimer) clearTimeout(idleTimer);
      if (idleTimeoutMs > 0) {
        idleTimer = setTimeout(() => {
          idleTimedOut = true;
          cancelReader();
        }, idleTimeoutMs);
      }
    };

    const emitThink = (delta) => {
      if (!delta || thinkCapped) return;
      reasoning += delta;
      if (typeof onThink === 'function') onThink(delta);
      if (enableThinking && thinkBudgetChars > 0 && reasoning.length >= thinkBudgetChars && !content && toolMap.size === 0) {
        thinkCapped = true;
        cancelReader();
      }
    };

    const emitContent = (delta) => {
      if (!delta || thinkCapped) return;
      content += delta;
      if (typeof onContent === 'function') onContent(delta);
      // Cap runaway plain-text monologues when tools are active and the model hasn't invoked any tool yet
      if (proseBudgetChars > 0 && toolList.length > 0 && content.length >= proseBudgetChars && toolMap.size === 0) {
        thinkCapped = true;
        cancelReader();
      }
    };

    // With reasoning_format=none these templates put the opening tag in the prompt.
    const prefilled = enableThinking && ['main', 'laptop'].includes(actualKey) &&
      ['workbench-code', 'workbench-research', 'workbench-vision'].includes(activeNode?.model);
    const splitter = createThinkSplitter(emitThink, emitContent, prefilled);
    const dec = new TextDecoder();
    let buf = '';

    const processLine = (rawLine) => {
      const line = rawLine.trim();
      if (!line.startsWith('data:')) return;
      const payload = line.slice(5).trim();
      if (!payload || payload === '[DONE]') return;
      let j;
      try { j = JSON.parse(payload); } catch { throw new Error('Malformed model stream'); }
      if (j.error) throw new Error('Upstream model reported a streaming error');
      const choice = j.choices?.[0];
      if (!choice) return;
      if (choice.finish_reason) finishReason = choice.finish_reason;
      const d = choice.delta;
      if (!d) return;

      if (d.reasoning_content || d.content || (Array.isArray(d.tool_calls) && d.tool_calls.length > 0)) {
        chunks++;
      }

      if (d.reasoning_content) {
        splitter.nativeReasoning();
        emitThink(d.reasoning_content);
      }
      if (d.content && !thinkCapped) splitter.pushContent(d.content);

      if (Array.isArray(d.tool_calls) && !thinkCapped) {
        splitter.flush();
        for (const tc of d.tool_calls) {
          const idx = tc.index ?? 0;
          let entry;
          if (!toolMap.has(idx)) {
            entry = {
              id: tc.id || `call_${Date.now()}_${idx}`,
              name: tc.function?.name || '',
              arguments: tc.function?.arguments || '',
            };
            toolMap.set(idx, entry);
          } else {
            entry = toolMap.get(idx);
            if (tc.id) entry.id = tc.id;
            if (tc.function?.name && tc.function.name !== entry.name) entry.name += tc.function.name;
            if (tc.function?.arguments) entry.arguments += tc.function.arguments;
          }
          if (typeof onToolDelta === 'function' && entry.name) {
            onToolDelta({
              id: entry.id,
              name: entry.name,
              count: toolMap.size,
              chars: entry.arguments.length,
            });
          }
        }
      }
    };

    resetIdleTimer();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        resetIdleTimer();
        buf += dec.decode(value, { stream: true });
        let nl;
        while ((nl = buf.indexOf('\n')) !== -1) {
          const line = buf.slice(0, nl);
          buf = buf.slice(nl + 1);
          processLine(line);
          if (thinkCapped) break;
        }
        if (thinkCapped) break;
      }
      buf += dec.decode();
      if (!thinkCapped && buf.trim()) {
        processLine(buf);
      }
    } catch (streamErr) {
      cancelReader();
      if (!thinkCapped) {
        if (idleTimedOut) {
          throw new Error(`LLM stream stalled with no tokens for ${Math.round(idleTimeoutMs / 1000)}s`);
        }
        if (totalTimedOut) {
          throw new Error(`LLM turn exceeded total timeout (${Math.round(totalTimeoutMs / 1000)}s)`);
        }
        if (signal?.aborted) {
          throw signal.reason || Object.assign(new Error('Request aborted'), { name: 'AbortError' });
        }
        throw streamErr;
      }
    } finally {
      if (idleTimer) clearTimeout(idleTimer);
      totalAbort.signal.removeEventListener('abort', onTotalDuringStream);
    }

    if (idleTimedOut && !thinkCapped) {
      throw new Error(`LLM stream stalled with no tokens for ${Math.round(idleTimeoutMs / 1000)}s`);
    }
    if (totalTimedOut && !thinkCapped) {
      throw new Error(`LLM turn exceeded total timeout (${Math.round(totalTimeoutMs / 1000)}s)`);
    }
    if (signal?.aborted && !thinkCapped) {
      throw signal.reason || Object.assign(new Error('Request aborted'), { name: 'AbortError' });
    }

    splitter.flush();

    if (!thinkCapped && finishReason && !['stop', 'length', 'tool_calls'].includes(finishReason)) throw new Error('Unexpected model stop condition');
    if (!thinkCapped && !finishReason) throw new Error('Incomplete model stream: missing finish reason');
    if (!thinkCapped && finishReason !== 'length' && !content.trim() && !toolMap.size) {
      throw new Error('Model returned no answer or tool calls');
    }

    // 4. Validate collected tool calls' JSON arguments (preserve complete earlier calls even if a trailing call truncated at length)
    const validToolCalls = [];
    const brokenToolCalls = [];
    const toolEntries = [...toolMap.values()];
    for (let idx = 0; idx < toolEntries.length; idx++) {
      const tc = toolEntries[idx];
      const isTrailingTruncated = finishReason === 'length' && idx === toolEntries.length - 1;
      if (!tc.name) {
        brokenToolCalls.push({ tc, error: 'Incomplete tool call' });
        continue;
      }
      try {
        const parsed = tc.arguments && tc.arguments.trim() ? JSON.parse(tc.arguments) : {};
        if (isTrailingTruncated && (!tc.arguments || !tc.arguments.trim())) {
          brokenToolCalls.push({ tc, error: 'Incomplete tool call' });
          continue;
        }
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          validToolCalls.push({ tc, parsed, cleanJson: JSON.stringify(parsed) });
        } else {
          brokenToolCalls.push({ tc, error: 'Tool arguments must be a JSON object' });
        }
      } catch (parseErr) {
        brokenToolCalls.push({ tc, error: isTrailingTruncated ? 'Incomplete tool call' : parseErr.message });
      }
    }

    const elapsedSec = Math.max(0.001, (Date.now() - t0) / 1000);
    return {
      content,
      reasoning,
      validToolCalls,
      brokenToolCalls,
      finishReason: thinkCapped ? 'think_capped' : finishReason,
      thinkCapped,
      stats: {
        sec: Number(elapsedSec.toFixed(2)),
        chunks,
        tps: Number((chunks / elapsedSec).toFixed(1)),
        nodeKey: actualKey,
      },
    };
  } finally {
    if (totalTimer) clearTimeout(totalTimer);
    if (signal) signal.removeEventListener('abort', onOuterAbort);
  }
}

module.exports = {
  createThinkSplitter,
  estimateToolSchemaTokens,
  streamTurn,
};
