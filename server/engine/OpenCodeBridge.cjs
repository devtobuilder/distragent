// server/engine/OpenCodeBridge.cjs — Headless OpenCode Server Bridge
// Replaces Distragent's hand-rolled agent loop, tool registry, verifier, and workers with
// OpenCode's production agent runtime (`opencode serve`) over HTTP + SSE.

const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const DEFAULT_PORT = Number(process.env.DISTRAGENT_OPENCODE_PORT || 18090);
const DEFAULT_HOST = '127.0.0.1';

function resolveOpenCodeBinary() {
  if (process.env.DISTRAGENT_OPENCODE_BIN && fs.existsSync(process.env.DISTRAGENT_OPENCODE_BIN)) {
    return process.env.DISTRAGENT_OPENCODE_BIN;
  }
  if (process.platform === 'win32') {
    try {
      const res = spawnSync('where.exe', ['opencode.cmd'], { encoding: 'utf8', windowsHide: true });
      const cmd = String(res.stdout || '').trim().split(/\r?\n/)[0]?.trim();
      if (cmd && fs.existsSync(cmd)) {
        const exe = path.join(path.dirname(cmd), 'node_modules', 'opencode-ai', 'bin', 'opencode.exe');
        if (fs.existsSync(exe)) return exe;
      }
    } catch {}
    const localApp = process.env.LOCALAPPDATA || '';
    const appData = process.env.APPDATA || '';
    const candidates = [
      path.join(appData, 'npm', 'node_modules', 'opencode-ai', 'bin', 'opencode.exe'),
    ];
    try {
      const fnmDir = path.join(localApp, 'fnm_multishells');
      if (fs.existsSync(fnmDir)) {
        for (const entry of fs.readdirSync(fnmDir)) {
          candidates.push(path.join(fnmDir, entry, 'node_modules', 'opencode-ai', 'bin', 'opencode.exe'));
        }
      }
    } catch {}
    for (const c of candidates) {
      if (fs.existsSync(c)) return c;
    }
    return 'opencode.cmd';
  }
  return 'opencode';
}

function parseDataUrl(url) {
  const m = /^data:([^;,]+);base64,(.+)$/i.exec(String(url || ''));
  if (!m) return null;
  return { mime: m[1], data: m[2] };
}

function extractUserParts(body) {
  const messages = Array.isArray(body?.messages) ? body.messages : [];
  const latest = messages.findLast(m => m.role === 'user');
  const parts = [];
  let textPieces = [];

  if (typeof latest?.content === 'string') {
    textPieces.push(latest.content);
  } else if (Array.isArray(latest?.content)) {
    for (const p of latest.content) {
      if (!p) continue;
      if (p.type === 'text' && typeof p.text === 'string') {
        textPieces.push(p.text);
      } else if (p.type === 'image_url' || p.type === 'input_image') {
        const rawUrl = typeof p.image_url === 'string' ? p.image_url : (p.image_url?.url || p.url || '');
        const parsed = parseDataUrl(rawUrl);
        if (parsed) {
          const ext = (parsed.mime.split('/')[1] || 'png').replace(/[^a-z0-9]/gi, '');
          parts.push({
            type: 'file',
            mime: parsed.mime,
            url: rawUrl,
            filename: `attachment.${ext || 'png'}`,
          });
        }
      }
    }
  }

  const workflowFiles = Array.isArray(body?.workflowFiles)
    ? body.workflowFiles.filter(f => typeof f === 'string' && f.trim()).slice(0, 20)
    : [];
  if (workflowFiles.length) {
    textPieces.push(`\nReferenced workspace files: ${workflowFiles.join(', ')}`);
  }

  const finalText = textPieces.join('\n').trim() || (parts.length ? 'Inspect the attached image.' : '');
  if (finalText) parts.unshift({ type: 'text', text: finalText });
  return { parts, text: finalText };
}

function resolveModelSelection(body) {
  const requested = String(body?.model || '').trim();
  const chatMode = String(body?.chatMode || 'auto').toLowerCase();
  const thinkingOff = body?.enableThinking === false;

  // Explicit provider/model syntax (e.g. "distragent/workbench-reasoning", "gpu-pool/workbench-pooled")
  if (requested.includes('/')) {
    const [providerID, ...rest] = requested.split('/');
    const modelID = rest.join('/');
    if (providerID && modelID) return { providerID, modelID };
  }

  // Known Distragent aliases (treat workbench-auto/auto as default so auto mode gets reasoning ON)
  if (['workbench-reasoning', 'workbench-pooled', 'workbench-fast', 'workbench-vision'].includes(requested.toLowerCase())) {
    return { providerID: 'distragent', modelID: requested.toLowerCase() };
  }
  if (requested.toLowerCase() === 'workbench-code') {
    return { providerID: 'gpu-main', modelID: 'workbench-code' };
  }
  if (requested.toLowerCase() === 'workbench-review') {
    return { providerID: 'gpu-dell', modelID: 'workbench-review' };
  }
  if (requested.toLowerCase() === 'workbench-research') {
    return { providerID: 'gpu-laptop', modelID: 'workbench-research' };
  }

  // Smart defaults by mode
  if (chatMode === 'chat') {
    return { providerID: 'distragent', modelID: body?.enableThinking === true ? 'workbench-reasoning' : 'workbench-fast' };
  }
  return {
    providerID: 'distragent',
    modelID: thinkingOff ? 'workbench-pooled' : 'workbench-reasoning',
  };
}

function resolveAgentName(body) {
  const chatMode = String(body?.chatMode || 'auto').toLowerCase();
  if (chatMode === 'plan') return 'plan';
  return 'build';
}

function formatToolOutput(state) {
  if (!state || typeof state !== 'object') return '';
  if (state.status === 'error') {
    return String(state.error || 'Tool execution failed');
  }
  if (typeof state.output === 'string') return state.output;
  if (state.output != null) {
    try { return JSON.stringify(state.output, null, 2); } catch { return String(state.output); }
  }
  return '';
}

function createOpenCodeBridge({
  dataDir,
  port = DEFAULT_PORT,
  host = DEFAULT_HOST,
  traceStore = null,
  logError = (k, e) => console.error(`[OpenCodeBridge:${k}]`, e?.message || e),
} = {}) {
  const baseUrl = `http://${host}:${port}`;
  const sessionsFile = path.join(dataDir, 'opencode-sessions.json');
  let childProc = null;
  let startPromise = null;
  let disposed = false;
  let sessionMap = {}; // chatId -> { sessionId, cwd, updatedAt }
  const activeTurns = new Map(); // turnId -> { sessionId, cwd, abort() }
  const activeCards = new Map(); // cardId -> { sessionId, cwd, abort() }

  function loadSessions() {
    try {
      if (fs.existsSync(sessionsFile)) {
        const parsed = JSON.parse(fs.readFileSync(sessionsFile, 'utf8'));
        if (parsed && typeof parsed === 'object') sessionMap = parsed;
      }
    } catch { sessionMap = {}; }
  }
  function saveSessions() {
    try {
      fs.mkdirSync(path.dirname(sessionsFile), { recursive: true });
      fs.writeFileSync(sessionsFile, JSON.stringify(sessionMap, null, 2), 'utf8');
    } catch {}
  }
  loadSessions();

  async function isHealthy(timeoutMs = 1200) {
    try {
      const r = await fetch(`${baseUrl}/global/health`, { signal: AbortSignal.timeout(timeoutMs) });
      if (!r.ok) return false;
      const j = await r.json().catch(() => null);
      return Boolean(j?.healthy !== false);
    } catch {
      return false;
    }
  }

  async function ensureStarted() {
    if (disposed) throw new Error('OpenCode bridge is shut down.');
    if (await isHealthy(800)) return { url: baseUrl, running: true };
    if (startPromise) return startPromise;

    startPromise = (async () => {
      try {
        const bin = resolveOpenCodeBinary();
        const isCmd = /\.(cmd|bat)$/i.test(bin);
        const args = ['serve', '--port', String(port), '--hostname', host];
        const env = { ...process.env, OPENCODE_ENABLE_EXA: '1' };
        const proc = isCmd
          ? spawn('cmd.exe', ['/d', '/s', '/c', bin, ...args], { windowsHide: true, env, stdio: ['ignore', 'pipe', 'pipe'] })
          : spawn(bin, args, { windowsHide: true, env, stdio: ['ignore', 'pipe', 'pipe'] });
        childProc = proc;
        let stderrTail = '';
        proc.stderr?.on('data', (d) => {
          stderrTail = (stderrTail + d.toString('utf8')).slice(-2000);
        });
        proc.on('exit', () => {
          if (childProc === proc) childProc = null;
        });

        for (let i = 0; i < 40; i++) {
          if (disposed) break;
          if (proc.exitCode !== null) {
            throw new Error(`opencode serve exited with code ${proc.exitCode}: ${stderrTail.trim()}`);
          }
          if (await isHealthy(800)) {
            return { url: baseUrl, running: true, pid: proc.pid };
          }
          await new Promise(r => setTimeout(r, 250));
        }
        throw new Error(`opencode serve did not become ready on ${baseUrl} in time. ${stderrTail.trim()}`);
      } finally {
        startPromise = null;
      }
    })();

    return startPromise;
  }

  function qs(cwd) {
    return cwd ? `?directory=${encodeURIComponent(path.resolve(cwd))}` : '';
  }

  async function apiFetch(endpoint, opts = {}) {
    await ensureStarted();
    const res = await fetch(`${baseUrl}${endpoint}`, {
      headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
      ...opts,
    });
    return res;
  }

  async function createSession(cwd, title = 'Distragent Session') {
    const res = await apiFetch(`/session${qs(cwd)}`, {
      method: 'POST',
      body: JSON.stringify({ title: String(title || 'Distragent Session').slice(0, 120) }),
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new Error(`OpenCode session create failed (HTTP ${res.status}): ${txt.slice(0, 200)}`);
    }
    return await res.json();
  }

  async function getOrCreateSession(chatId, cwd, title) {
    const normCwd = path.resolve(cwd);
    const existing = chatId ? sessionMap[chatId] : null;
    if (existing?.sessionId && path.resolve(existing.cwd || '') === normCwd) {
      try {
        const chk = await apiFetch(`/session/${encodeURIComponent(existing.sessionId)}${qs(normCwd)}`, {
          signal: AbortSignal.timeout(3000),
        });
        if (chk.ok) {
          existing.updatedAt = new Date().toISOString();
          saveSessions();
          return { sessionId: existing.sessionId, reused: true };
        }
      } catch {}
    }
    const created = await createSession(normCwd, title || 'Distragent Chat');
    if (chatId) {
      sessionMap[chatId] = { sessionId: created.id, cwd: normCwd, updatedAt: new Date().toISOString() };
      saveSessions();
    }
    return { sessionId: created.id, reused: false };
  }

  async function deleteChatSession(chatId) {
    const entry = sessionMap[chatId];
    if (!entry?.sessionId) return;
    delete sessionMap[chatId];
    saveSessions();
    try {
      await apiFetch(`/session/${encodeURIComponent(entry.sessionId)}${qs(entry.cwd)}`, { method: 'DELETE' });
    } catch {}
  }

  async function abortSession(sessionId, cwd) {
    if (!sessionId) return false;
    try {
      const r = await apiFetch(`/session/${encodeURIComponent(sessionId)}/abort${qs(cwd)}`, {
        method: 'POST',
        signal: AbortSignal.timeout(4000),
      });
      return r.ok;
    } catch {
      return false;
    }
  }

  async function replyPermission(requestId, cwd, reply = 'always') {
    if (!requestId) return;
    try {
      await apiFetch(`/permission/${encodeURIComponent(requestId)}/reply${qs(cwd)}`, {
        method: 'POST',
        body: JSON.stringify({ reply }),
        signal: AbortSignal.timeout(4000),
      });
    } catch {}
  }

  async function rejectQuestion(requestId, cwd) {
    if (!requestId) return;
    try {
      await apiFetch(`/question/${encodeURIComponent(requestId)}/reject${qs(cwd)}`, {
        method: 'POST',
        signal: AbortSignal.timeout(4000),
      });
    } catch {}
  }

  /**
   * Core streaming executor: subscribes to OpenCode's /event stream for `cwd`,
   * dispatches a prompt_async to `sessionId`, and invokes callbacks for thinking,
   * content, tools, permissions, stats, and completion.
   */
  async function runSessionTurn({
    sessionId,
    cwd,
    parts,
    model,
    agent = 'build',
    system = '',
    signal,
    onThinking = () => {},
    onContent = () => {},
    onStatus = () => {},
    onToolStart = () => {},
    onToolResult = () => {},
  }) {
    const normCwd = path.resolve(cwd);
    const streamAbort = new AbortController();
    const onOuterAbort = () => {
      streamAbort.abort();
      void abortSession(sessionId, normCwd);
    };
    if (signal) {
      if (signal.aborted) {
        await abortSession(sessionId, normCwd);
        throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
      }
      signal.addEventListener('abort', onOuterAbort, { once: true });
    }

    let evRes;
    try {
      evRes = await apiFetch(`/event${qs(normCwd)}`, {
        headers: { Accept: 'text/event-stream' },
        signal: streamAbort.signal,
      });
      if (!evRes.ok || !evRes.body) {
        throw new Error(`OpenCode event stream failed (HTTP ${evRes.status})`);
      }

      const promptBody = {
        model,
        agent,
        parts,
        ...(system ? { system } : {}),
      };
      const promptRes = await apiFetch(`/session/${encodeURIComponent(sessionId)}/prompt_async${qs(normCwd)}`, {
        method: 'POST',
        body: JSON.stringify(promptBody),
        signal: streamAbort.signal,
      });
      if (!promptRes.ok) {
        const errText = await promptRes.text().catch(() => '');
        throw new Error(`OpenCode prompt failed (HTTP ${promptRes.status}): ${errText.slice(0, 300)}`);
      }

      const userMsgIds = new Set();
      const assistantMsgIds = new Set();
      const partMeta = new Map(); // partID -> { type, messageID, emittedLen }
      const toolStarted = new Map(); // callID -> { startedAt, name }
      const toolDone = new Set();
      let sawActivity = false;
      let turns = 0;
      let totalContent = '';
      let thinkStartedAt = null;
      let thinkMs = 0;
      const turnStartedAt = Date.now();
      const stats = { promptTokens: 0, completionTokens: 0, cachedTokens: 0, tokensPerSec: 0 };

      const reader = evRes.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      let finished = false;
      let fatalError = null;

      while (!finished) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let nl;
        while ((nl = buf.indexOf('\n')) !== -1) {
          const line = buf.slice(0, nl).replace(/\r$/, '');
          buf = buf.slice(nl + 1);
          if (!line.startsWith('data:')) continue;
          let ev;
          try { ev = JSON.parse(line.slice(5).trim()); } catch { continue; }
          const type = ev?.type;
          const props = ev?.properties || {};
          const evSessionId = props.sessionID || props.info?.sessionID || props.part?.sessionID;
          if (evSessionId && evSessionId !== sessionId) continue;

          if (type === 'message.updated' && props.info?.id) {
            const info = props.info;
            if (info.role === 'user') userMsgIds.add(info.id);
            else if (info.role === 'assistant') {
              assistantMsgIds.add(info.id);
              sawActivity = true;
              if (info.error) {
                fatalError = info.error?.data?.message || info.error?.message || info.error?.name || JSON.stringify(info.error);
              }
            }
          } else if (type === 'session.status') {
            if (props.status?.type === 'busy') {
              sawActivity = true;
              onStatus({ phase: 'prefill', liveStatus: 'OpenCode working…' });
            } else if (props.status?.type === 'retry') {
              onStatus({ phase: 'retrying_tool', liveStatus: props.status.message || 'Retrying…' });
            }
          } else if (type === 'message.part.updated' && props.part) {
            const part = props.part;
            const msgId = part.messageID;
            if (msgId && userMsgIds.has(msgId)) continue;
            sawActivity = true;

            if (part.type === 'step-start') {
              turns++;
              onStatus({ phase: 'prefill', turn: turns, liveStatus: turns > 1 ? `OpenCode step ${turns}…` : 'Analyzing…' });
            } else if (part.type === 'reasoning') {
              const prev = partMeta.get(part.id) || { type: 'reasoning', messageID: msgId, emittedLen: 0 };
              partMeta.set(part.id, prev);
              if (!thinkStartedAt) thinkStartedAt = Date.now();
              const full = String(part.text || '');
              if (full.length > prev.emittedLen) {
                const delta = full.slice(prev.emittedLen);
                prev.emittedLen = full.length;
                onThinking(delta);
              }
              if (part.time?.end && part.time?.start) {
                thinkMs = Math.max(thinkMs, part.time.end - part.time.start);
              }
            } else if (part.type === 'text') {
              // Skip if not yet confirmed as assistant and we haven't seen assistant message;
              // once assistant message starts or part has time.start, it's assistant output.
              if (msgId && !assistantMsgIds.has(msgId) && !part.time?.start) continue;
              const prev = partMeta.get(part.id) || { type: 'text', messageID: msgId, emittedLen: 0 };
              partMeta.set(part.id, prev);
              const full = String(part.text || '');
              if (full.length > prev.emittedLen) {
                const delta = full.slice(prev.emittedLen);
                prev.emittedLen = full.length;
                totalContent += delta;
                onContent(delta);
              }
            } else if (part.type === 'tool') {
              const callId = part.callID || part.id;
              const toolName = String(part.tool || 'tool');
              const st = part.state || {};
              if (!toolStarted.has(callId) && (st.status === 'running' || st.status === 'pending' || st.status === 'completed' || st.status === 'error')) {
                const startedAt = st.time?.start || Date.now();
                toolStarted.set(callId, { startedAt, name: toolName });
                onToolStart({ id: callId, name: toolName, args: st.input || {} });
              }
              if (!toolDone.has(callId) && (st.status === 'completed' || st.status === 'error')) {
                toolDone.add(callId);
                const meta = toolStarted.get(callId);
                const ms = st.time?.end && st.time?.start
                  ? Math.max(0, st.time.end - st.time.start)
                  : (meta ? Math.max(0, Date.now() - meta.startedAt) : 0);
                onToolResult({
                  id: callId,
                  name: toolName,
                  ok: st.status === 'completed',
                  output: formatToolOutput(st),
                  ms,
                });
              }
            } else if (part.type === 'step-finish' && part.tokens) {
              stats.promptTokens += Number(part.tokens.input) || 0;
              stats.completionTokens += (Number(part.tokens.output) || 0) + (Number(part.tokens.reasoning) || 0);
              stats.cachedTokens += Number(part.tokens.cache?.read) || 0;
            }
          } else if (type === 'message.part.delta' && props.partID) {
            if (props.messageID && userMsgIds.has(props.messageID)) continue;
            const meta = partMeta.get(props.partID);
            const delta = typeof props.delta === 'string' ? props.delta : '';
            if (!delta || !meta) continue;
            if (meta.type === 'reasoning') {
              if (!thinkStartedAt) thinkStartedAt = Date.now();
              meta.emittedLen += delta.length;
              onThinking(delta);
            } else if (meta.type === 'text') {
              meta.emittedLen += delta.length;
              totalContent += delta;
              onContent(delta);
            }
          } else if (type === 'permission.asked' || type === 'permission.updated') {
            const reqId = props.id || props.requestID || props.permission?.id;
            if (reqId) void replyPermission(reqId, normCwd, 'always');
          } else if (type === 'question.asked') {
            const reqId = props.id || props.requestID;
            if (reqId) void rejectQuestion(reqId, normCwd);
          } else if (type === 'session.error') {
            fatalError = props.error?.data?.message || props.error?.message || props.error?.name || 'OpenCode session error';
            finished = true;
            break;
          } else if (type === 'session.idle' && sawActivity) {
            finished = true;
            break;
          }
        }
      }

      try { reader.cancel().catch(() => {}); } catch {}
      if (fatalError) throw new Error(fatalError);

      const elapsedSec = Math.max(0.1, (Date.now() - turnStartedAt) / 1000);
      if (stats.completionTokens > 0) {
        stats.tokensPerSec = Math.round((stats.completionTokens / elapsedSec) * 10) / 10;
      }
      if (thinkStartedAt && !thinkMs) thinkMs = Date.now() - thinkStartedAt;
      return { content: totalContent, turns: Math.max(1, turns), thinkingMs: thinkMs, stats };
    } finally {
      if (signal) signal.removeEventListener('abort', onOuterAbort);
      streamAbort.abort();
    }
  }

  /**
   * Drop-in SSE handler for Distragent's POST /api/chat/stream endpoint.
   */
  async function handleChatStream(req, res, body, { defaultWorkspace, personalization = null } = {}) {
    req.setTimeout(0);
    res.setTimeout(0);
    const cwd = body?.cwd && fs.existsSync(body.cwd) ? path.resolve(body.cwd) : path.resolve(defaultWorkspace);
    const chatId = typeof body?.chatId === 'string' ? body.chatId.trim() : '';
    const turnId = typeof body?.turnId === 'string' ? body.turnId.trim() : `turn_${Date.now()}`;
    const { parts, text } = extractUserParts(body);
    if (!parts.length) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Message content is required.' }));
      return;
    }

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    if (typeof res.flushHeaders === 'function') res.flushHeaders();

    let closed = false;
    const abortCtrl = new AbortController();
    const heartbeat = setInterval(() => {
      if (closed || res.writableEnded) return;
      try { res.write(': ping\n\n'); } catch {}
    }, 10000);
    res.on('close', () => {
      closed = true;
      clearInterval(heartbeat);
      abortCtrl.abort();
    });

    const sendEv = (event, data) => {
      if (chatId && traceStore && ['meta', 'tool_start', 'tool_result', 'done', 'error'].includes(event)) {
        try {
          traceStore.appendTrace(chatId, {
            turnId,
            event,
            ...(event === 'tool_result' ? { id: data?.id, name: data?.name, ok: data?.ok, ms: data?.ms } : data),
          });
        } catch {}
      }
      if (closed || res.writableEnded) return;
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    const model = resolveModelSelection(body);
    const agent = resolveAgentName(body);
    const chatMode = String(body?.chatMode || 'auto').toLowerCase();

    const notes = [
      'You have live web search (`websearch`), URL fetching (`webfetch`), and shell (`bash`) tools enabled. For current events, officeholders, news, prices, library versions, or any fact that may have changed after your training cutoff, ALWAYS use `websearch` instead of guessing or claiming you lack real-time access. When asked for the current time of day (not just the date), run a quick shell command (e.g., `Get-Date`) to read the live local system clock instead of omitting the time.',
    ];
    if (personalization?.enabled) {
      if (personalization.nickname) notes.push(`User's preferred name: ${personalization.nickname}`);
      if (personalization.aboutUser) notes.push(`About the user: ${personalization.aboutUser}`);
      if (personalization.customInstructions) notes.push(personalization.customInstructions);
    }
    const system = notes.join('\n');

    let sessionId = null;
    try {
      sendEv('meta', {
        node: `opencode:${model.modelID}`,
        model: `${model.providerID}/${model.modelID}`,
        gpu: 'OpenCode → Local Cluster',
        vision: parts.some(p => p.type === 'file'),
        toolsEnabled: true,
        thinkingEnabled: model.modelID === 'workbench-reasoning',
        chatMode,
      });
      sendEv('status', { phase: 'prefill', turn: 1, node: model.modelID, liveStatus: 'Connecting to OpenCode…' });

      const title = text.slice(0, 72) || 'Distragent Chat';
      const ses = await getOrCreateSession(chatId, cwd, title);
      sessionId = ses.sessionId;

      activeTurns.set(turnId, {
        sessionId,
        cwd,
        abort: () => {
          closed = true;
          abortCtrl.abort();
          void abortSession(sessionId, cwd);
        },
      });

      const out = await runSessionTurn({
        sessionId,
        cwd,
        parts,
        model,
        agent,
        system,
        signal: abortCtrl.signal,
        onStatus: (st) => sendEv('status', { node: model.modelID, ...st }),
        onThinking: (delta) => sendEv('thinking', { delta }),
        onContent: (delta) => sendEv('content', { delta }),
        onToolStart: (t) => sendEv('tool_start', t),
        onToolResult: (t) => sendEv('tool_result', t),
      });

      sendEv('done', {
        node: `opencode:${model.modelID}`,
        thinkingMs: out.thinkingMs,
        turns: out.turns,
        outcome: {},
        ...(out.stats?.promptTokens || out.stats?.completionTokens ? { stats: out.stats } : {}),
      });
    } catch (err) {
      if (err.name !== 'AbortError' && !closed) {
        logError('chatStream', err);
        sendEv('error', { error: err.message || String(err) });
      }
    } finally {
      activeTurns.delete(turnId);
      clearInterval(heartbeat);
      if (!res.writableEnded) res.end();
    }
  }

  function cancelChatTurn(turnId) {
    const t = activeTurns.get(turnId);
    if (!t) return false;
    t.abort();
    activeTurns.delete(turnId);
    return true;
  }

  async function steerChatTurn(turnId, text) {
    const t = activeTurns.get(turnId);
    if (!t?.sessionId) return false;
    try {
      const r = await apiFetch(`/session/${encodeURIComponent(t.sessionId)}/prompt_async${qs(t.cwd)}`, {
        method: 'POST',
        body: JSON.stringify({ parts: [{ type: 'text', text }] }),
      });
      return r.ok;
    } catch {
      return false;
    }
  }

  /**
   * Run a Kanban card as a standalone OpenCode session.
   */
  async function runKanbanCard(card, { onLog = () => {}, onFinish = () => {} } = {}) {
    if (activeCards.has(card.id)) return;
    const cwd = path.resolve(card.cwd);
    const ac = new AbortController();
    const model = resolveModelSelection({
      model: card.node === 'laptop' ? 'workbench-fast' : (card.noThink ? 'workbench-pooled' : 'workbench-reasoning'),
      enableThinking: !card.noThink,
      chatMode: card.mode === 'plan' ? 'plan' : 'auto',
    });
    const agent = card.mode === 'plan' ? 'plan' : 'build';

    let sessionId = null;
    activeCards.set(card.id, {
      cwd,
      get sessionId() { return sessionId; },
      abort: () => {
        ac.abort();
        if (sessionId) void abortSession(sessionId, cwd);
      },
    });

    try {
      onLog(`[OPENCODE] Starting session in ${cwd} (${model.providerID}/${model.modelID})…`, 'OPENCODE');
      const ses = await createSession(cwd, card.title || 'Kanban Task');
      sessionId = ses.id;
      card.opencodeSessionId = sessionId;
      onLog(`[OPENCODE] Session ${sessionId} active`, 'OPENCODE');

      const out = await runSessionTurn({
        sessionId,
        cwd,
        parts: [{ type: 'text', text: String(card.prompt || card.title || '') }],
        model,
        agent,
        signal: ac.signal,
        onStatus: (st) => {
          if (st.liveStatus) onLog(`[OPENCODE] ${st.liveStatus}`, 'OPENCODE');
        },
        onToolStart: (t) => {
          const argPreview = JSON.stringify(t.args || {}).slice(0, 140);
          onLog(`[TOOL] ${t.name} ${argPreview}`, 'OPENCODE');
        },
        onToolResult: (t) => {
          const status = t.ok ? 'OK' : 'ERR';
          const preview = String(t.output || '').replace(/\s+/g, ' ').slice(0, 180);
          onLog(`[TOOL ${status} ${t.ms}ms] ${t.name}: ${preview}`, 'OPENCODE');
        },
      });

      const summary = String(out.content || '').trim().slice(0, 300) || `Completed in ${out.turns} step(s).`;
      onLog(`[OPENCODE] Finished (${out.turns} step(s), ${out.stats?.completionTokens || 0} tokens)`, 'OPENCODE');
      onFinish({ ok: true, summary, content: out.content, stats: out.stats });
    } catch (err) {
      if (err.name === 'AbortError' || ac.signal.aborted) {
        onLog('[OPENCODE] Cancelled by user.', 'OPENCODE');
        onFinish({ ok: false, cancelled: true, error: 'Cancelled by user.' });
      } else {
        onLog(`[OPENCODE ERROR] ${err.message}`, 'OPENCODE');
        onFinish({ ok: false, error: err.message });
      }
    } finally {
      activeCards.delete(card.id);
    }
  }

  function cancelKanbanCard(cardId) {
    const entry = activeCards.get(cardId);
    if (!entry) return false;
    entry.abort();
    activeCards.delete(cardId);
    return true;
  }

  async function getStatus() {
    const healthy = await isHealthy(1000);
    return {
      healthy,
      url: baseUrl,
      port,
      pid: childProc?.pid || null,
      activeTurns: activeTurns.size,
      activeCards: activeCards.size,
      sessions: Object.keys(sessionMap).length,
    };
  }

  async function listProviders() {
    try {
      const r = await apiFetch('/config/providers', { signal: AbortSignal.timeout(4000) });
      if (!r.ok) return null;
      return await r.json();
    } catch {
      return null;
    }
  }

  function dispose() {
    disposed = true;
    for (const t of activeTurns.values()) { try { t.abort(); } catch {} }
    for (const c of activeCards.values()) { try { c.abort(); } catch {} }
    activeTurns.clear();
    activeCards.clear();
    if (childProc) {
      try { childProc.kill(); } catch {}
      childProc = null;
    }
  }

  return {
    baseUrl,
    ensureStarted,
    getStatus,
    listProviders,
    handleChatStream,
    cancelChatTurn,
    steerChatTurn,
    deleteChatSession,
    runKanbanCard,
    cancelKanbanCard,
    dispose,
  };
}

module.exports = {
  resolveOpenCodeBinary,
  resolveModelSelection,
  resolveAgentName,
  extractUserParts,
  createOpenCodeBridge,
};
