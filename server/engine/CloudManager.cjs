// server/engine/CloudManager.cjs — Multi-Provider Plan-Based Cloud Manager
// Supports BOTH:
//   - Google Antigravity CLI (`agy`) -> Gemini Neon (`gemini-4-neon-<effort>`) using Antigravity plan quota
//   - OpenAI Codex CLI (`codex`) -> Astra 6.3 (`gpt-6.3-astra`) using ChatGPT Plus/Pro plan login
// Strictly read-only advisory ("truly stuck only") with hard per-card and per-workflow caps.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');

const VALID_MODES = ['off', 'on_stuck', 'plan_and_stuck'];
const VALID_MANAGERS = ['gemini-neon', 'astra-6.3'];
const VALID_EFFORTS = ['low', 'medium', 'high', 'xhigh'];

const MANAGER_CATALOG = {
  'gemini-neon': {
    id: 'gemini-neon',
    label: 'Gemini Neon',
    provider: 'gemini',
    cli: 'agy',
    planLabel: 'Antigravity Plan',
  },
  'astra-6.3': {
    id: 'astra-6.3',
    label: 'Astra 6.3',
    provider: 'openai',
    cli: 'codex',
    planLabel: 'ChatGPT Plan',
  },
};

function findAgyBinary() {
  const candidates = [
    process.env.AGY_BIN,
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'agy', 'bin', 'agy.exe') : null,
    process.env.USERPROFILE ? path.join(process.env.USERPROFILE, '.local', 'bin', 'agy.exe') : null,
    process.env.HOME ? path.join(process.env.HOME, '.local', 'bin', 'agy') : null,
  ].filter(Boolean);

  for (const fp of candidates) {
    try {
      if (fs.existsSync(fp) && fs.statSync(fp).isFile()) return fp;
    } catch {}
  }

  const envPath = String(process.env.PATH || '');
  const names = process.platform === 'win32' ? ['agy.exe', 'agy.cmd', 'agy'] : ['agy'];
  for (const dir of envPath.split(path.delimiter).filter(Boolean)) {
    for (const name of names) {
      const full = path.join(dir, name);
      try {
        if (fs.existsSync(full) && fs.statSync(full).isFile()) return full;
      } catch {}
    }
  }
  return null;
}

function findCodexBinary() {
  const candidates = [
    process.env.CODEX_BIN,
    process.env.APPDATA ? path.join(process.env.APPDATA, 'npm', 'codex.cmd') : null,
  ].filter(Boolean);

  // Check persistent fnm node-versions installations on Windows
  if (process.env.APPDATA) {
    const fnmRoot = path.join(process.env.APPDATA, 'fnm', 'node-versions');
    try {
      if (fs.existsSync(fnmRoot)) {
        const versions = fs.readdirSync(fnmRoot).sort().reverse();
        for (const v of versions) {
          candidates.push(path.join(fnmRoot, v, 'installation', 'codex.cmd'));
        }
      }
    } catch {}
  }

  for (const fp of candidates) {
    try {
      if (fs.existsSync(fp) && fs.statSync(fp).isFile()) return fp;
    } catch {}
  }

  const envPath = String(process.env.PATH || '');
  const names = process.platform === 'win32' ? ['codex.cmd', 'codex.exe', 'codex'] : ['codex'];
  for (const dir of envPath.split(path.delimiter).filter(Boolean)) {
    for (const name of names) {
      const full = path.join(dir, name);
      try {
        if (fs.existsSync(full) && fs.statSync(full).isFile()) return full;
      } catch {}
    }
  }
  return null;
}

function defaultExecFile(bin, args, opts = {}) {
  return new Promise((resolve) => {
    const env = { ...process.env, ...(opts.env || {}) };
    if (opts.stripOpenAiApiKey) {
      delete env.OPENAI_API_KEY;
    }
    const isCmdShim = process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(bin);
    const execBin = isCmdShim ? (process.env.ComSpec || 'cmd.exe') : bin;
    const execArgs = isCmdShim ? ['/d', '/s', '/c', bin, ...args] : args;

    const child = execFile(execBin, execArgs, {
      cwd: opts.cwd || process.cwd(),
      timeout: opts.timeoutMs || 105000,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
      env,
    }, (err, stdout, stderr) => {
      resolve({
        ok: !err,
        code: err ? (typeof err.code === 'number' ? err.code : 1) : 0,
        stdout: String(stdout || ''),
        stderr: String(stderr || ''),
        errMsg: err ? err.message : '',
      });
    });

    if (opts.stdinText != null && child.stdin) {
      try {
        child.stdin.write(String(opts.stdinText));
        child.stdin.end();
      } catch {}
    }
  });
}

function extractPayload(stdout) {
  const raw = String(stdout || '').trim();
  if (!raw) return { text: '', parsed: null, error: null };
  let obj = null;
  try {
    obj = JSON.parse(raw);
  } catch {
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    if (start !== -1 && end > start) {
      try { obj = JSON.parse(raw.slice(start, end + 1)); } catch {}
    }
  }
  if (!obj || typeof obj !== 'object') {
    return { text: raw, parsed: null, error: null };
  }
  const statusStr = String(obj.status || '').toUpperCase();
  const structuredError = obj.error || obj.short_error || (obj.is_error ? (obj.message || obj.result || 'Cloud CLI returned error status') : null)
    || (statusStr && ['ERROR', 'FAILED', 'FAILURE'].includes(statusStr) ? (obj.message || `Cloud CLI status: ${statusStr}`) : null);
  if (structuredError) {
    const errStr = typeof structuredError === 'string' ? structuredError : JSON.stringify(structuredError);
    return { text: '', parsed: obj, error: errStr };
  }
  const textCandidate =
    obj.result ?? obj.response ?? obj.text ?? obj.output ?? obj.message ?? obj.content ?? null;
  if (typeof textCandidate === 'string') {
    let nested = null;
    const cleaned = textCandidate.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
    if (cleaned.startsWith('{') && cleaned.endsWith('}')) {
      try { nested = JSON.parse(cleaned); } catch {}
    }
    return { text: textCandidate.trim(), parsed: nested || obj, error: null };
  }
  if (textCandidate && typeof textCandidate === 'object') {
    return { text: JSON.stringify(textCandidate), parsed: textCandidate, error: null };
  }
  return { text: JSON.stringify(obj), parsed: obj, error: null };
}

function parseQuotaResetMs(errText) {
  const s = String(errText || '');
  const m = s.match(/resets?\s+in\s+(?:(\d+)\s*h)?\s*(?:(\d+)\s*m)?\s*(?:(\d+)\s*s)?/i);
  if (m && (m[1] || m[2] || m[3])) {
    const ms = (Number(m[1] || 0) * 3600 + Number(m[2] || 0) * 60 + Number(m[3] || 0)) * 1000;
    if (ms >= 60_000 && ms <= 24 * 3600_000) return ms;
  }
  return 30 * 60_000;
}

function parseAgyUsageLines(stdout) {
  const rows = [];
  for (const line of String(stdout || '').split(/\r?\n/)) {
    const parts = line.split('\t').map((s) => s.trim()).filter(Boolean);
    if (parts.length >= 3) {
      rows.push({
        group: parts[0],
        window: parts[1],
        remaining: parts[2],
        resetsAt: parts[3] || null,
      });
    }
  }
  return rows;
}

function resolveAgyModelId(effort) {
  const level = VALID_EFFORTS.includes(effort) ? effort : 'medium';
  return `gemini-4-neon-${level}`;
}

function createCloudManager({
  dataFile,
  broadcast,
  execFileImpl = defaultExecFile,
  findAgyImpl = findAgyBinary,
  findCodexImpl = findCodexBinary,
  now = Date.now,
} = {}) {
  const state = {
    mode: 'on_stuck',         // 'off' | 'on_stuck' | 'plan_and_stuck'
    manager: 'gemini-neon',   // 'gemini-neon' | 'astra-6.3'
    effort: 'medium',         // 'low' | 'medium' | 'high' | 'xhigh'
    maxCallsPerCard: 1,
    maxCallsPerWorkflow: 2,
    timeoutSec: 95,
    totalCalls: 0,
    recentCalls: [],
    quotaUntil: {},
  };

  const cardCalls = new Map();
  const workflowCalls = new Map();
  let cachedAuth = {
    ts: 0,
    agy: { authenticated: null, usage: [], error: null },
    codex: { authenticated: null, statusText: '', error: null },
  };

  function load() {
    if (!dataFile) return;
    try {
      if (fs.existsSync(dataFile)) {
        const saved = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
        if (VALID_MODES.includes(saved.mode)) state.mode = saved.mode;
        if (VALID_MANAGERS.includes(saved.manager)) state.manager = saved.manager;
        if (VALID_EFFORTS.includes(saved.effort)) state.effort = saved.effort;
        if (Number.isFinite(Number(saved.maxCallsPerCard))) state.maxCallsPerCard = Math.max(1, Math.min(3, Number(saved.maxCallsPerCard)));
        if (Number.isFinite(Number(saved.maxCallsPerWorkflow))) state.maxCallsPerWorkflow = Math.max(1, Math.min(5, Number(saved.maxCallsPerWorkflow)));
        if (Number.isFinite(Number(saved.timeoutSec))) state.timeoutSec = Math.max(20, Math.min(180, Number(saved.timeoutSec)));
        if (Number.isFinite(Number(saved.totalCalls))) state.totalCalls = Math.max(0, Number(saved.totalCalls));
        if (Array.isArray(saved.recentCalls)) state.recentCalls = saved.recentCalls.slice(-20);
        for (const id of VALID_MANAGERS) {
          const until = saved.quotaUntil?.[id];
          if (Number.isSafeInteger(until) && until > now() && until <= 8640000000000000) state.quotaUntil[id] = until;
        }
      }
    } catch {}
  }

  function save() {
    if (!dataFile) return;
    try {
      fs.mkdirSync(path.dirname(dataFile), { recursive: true });
      const payload = JSON.stringify(state, null, 2);
      const tmp = `${dataFile}.${process.pid}.tmp`;
      try {
        fs.writeFileSync(tmp, payload, 'utf8');
        fs.renameSync(tmp, dataFile);
      } catch {
        try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch {}
        fs.writeFileSync(dataFile, payload, 'utf8');
      }
    } catch {}
  }

  function quotaStatus(id) {
    const until = state.quotaUntil[id];
    return until > now()
      ? { degraded: true, degradedReason: 'Cloud quota exhausted', retryAt: new Date(until).toISOString() }
      : { degraded: false, degradedReason: null, retryAt: null };
  }

  function getStatusSync() {
    const agyBin = findAgyImpl();
    const codexBin = findCodexImpl();
    const activeMeta = MANAGER_CATALOG[state.manager] || MANAGER_CATALOG['gemini-neon'];
    const activeInstalled = state.manager === 'astra-6.3' ? Boolean(codexBin) : Boolean(agyBin);
    return {
      mode: state.mode,
      manager: state.manager,
      managerLabel: activeMeta.label,
      effort: state.effort,
      maxCallsPerCard: state.maxCallsPerCard,
      maxCallsPerWorkflow: state.maxCallsPerWorkflow,
      timeoutSec: state.timeoutSec,
      totalCalls: state.totalCalls,
      recentCalls: state.recentCalls.slice(-10).reverse(),
      installed: activeInstalled,
      ...quotaStatus(state.manager),
      providers: {
        'gemini-neon': {
          ...MANAGER_CATALOG['gemini-neon'],
          ...quotaStatus('gemini-neon'),
          installed: Boolean(agyBin),
          binPath: agyBin,
          modelId: resolveAgyModelId(state.effort),
          authenticated: cachedAuth.agy.authenticated,
          usage: cachedAuth.agy.usage,
          error: cachedAuth.agy.error,
        },
        'astra-6.3': {
          ...MANAGER_CATALOG['astra-6.3'],
          ...quotaStatus('astra-6.3'),
          installed: Boolean(codexBin),
          binPath: codexBin,
          modelId: 'gpt-6.3-astra',
          authenticated: cachedAuth.codex.authenticated,
          statusText: cachedAuth.codex.statusText,
          error: cachedAuth.codex.error,
        },
      },
    };
  }

  function publish() {
    save();
    if (typeof broadcast === 'function') {
      broadcast('cloud_manager', getStatusSync());
    }
  }

  async function refreshProviderStatus(force = false) {
    if (!force && Date.now() - cachedAuth.ts < 60000 && cachedAuth.ts > 0) {
      return cachedAuth;
    }
    const agyBin = findAgyImpl();
    const codexBin = findCodexImpl();
    const [agyRes, codexRes] = await Promise.all([
      agyBin ? execFileImpl(agyBin, ['usage'], { timeoutMs: 12000 }) : Promise.resolve(null),
      codexBin ? execFileImpl(codexBin, ['login', 'status'], { timeoutMs: 10000, stripOpenAiApiKey: true }) : Promise.resolve(null),
    ]);

    if (!agyBin) {
      cachedAuth.agy = { authenticated: false, usage: [], error: 'Antigravity CLI (agy) not installed' };
    } else {
      const rows = parseAgyUsageLines(agyRes?.stdout);
      const ok = Boolean(agyRes?.ok && rows.length > 0);
      cachedAuth.agy = {
        authenticated: ok,
        usage: rows,
        error: ok ? null : (agyRes?.stderr || agyRes?.errMsg || 'Run `agy login` to authenticate').trim().slice(0, 180),
      };
    }

    if (!codexBin) {
      cachedAuth.codex = { authenticated: false, statusText: '', error: 'OpenAI Codex CLI (codex) not installed' };
    } else {
      const text = `${codexRes?.stdout || ''}\n${codexRes?.stderr || ''}`.trim();
      const ok = Boolean(codexRes?.ok && /logged in/i.test(text));
      cachedAuth.codex = {
        authenticated: ok,
        statusText: text.split(/\r?\n/)[0] || '',
        error: ok ? null : (text || 'Run `codex login` with your ChatGPT account').slice(0, 180),
      };
    }
    cachedAuth.ts = Date.now();
    return cachedAuth;
  }

  async function getStatus({ includeUsage = false, forceUsage = false } = {}) {
    if (includeUsage) await refreshProviderStatus(forceUsage);
    return getStatusSync();
  }

  function updateConfig(patch = {}) {
    if (VALID_MODES.includes(patch.mode)) state.mode = patch.mode;
    if (VALID_MANAGERS.includes(patch.manager)) state.manager = patch.manager;
    if (VALID_EFFORTS.includes(patch.effort)) state.effort = patch.effort;
    if (patch.maxCallsPerCard != null) state.maxCallsPerCard = Math.max(1, Math.min(3, Number(patch.maxCallsPerCard) || 1));
    if (patch.maxCallsPerWorkflow != null) state.maxCallsPerWorkflow = Math.max(1, Math.min(5, Number(patch.maxCallsPerWorkflow) || 2));
    if (patch.timeoutSec != null) state.timeoutSec = Math.max(20, Math.min(180, Number(patch.timeoutSec) || 95));
    publish();
    return getStatusSync();
  }

  function isProviderReady(id) {
    if (quotaStatus(id).degraded) return false;
    return id === 'astra-6.3' ? Boolean(findCodexImpl()) : Boolean(findAgyImpl());
  }

  function alternateManager(id) {
    return id === 'gemini-neon' ? 'astra-6.3' : 'gemini-neon';
  }

  function isEnabledForRescue({ allowFallback = false } = {}) {
    if (!(state.mode === 'on_stuck' || state.mode === 'plan_and_stuck')) return false;
    if (!quotaStatus(state.manager).degraded) return true;
    return allowFallback && isProviderReady(alternateManager(state.manager));
  }

  function isEnabledForPlan({ allowFallback = false } = {}) {
    if (state.mode !== 'plan_and_stuck') return false;
    if (!quotaStatus(state.manager).degraded) return true;
    return allowFallback && isProviderReady(alternateManager(state.manager));
  }

  function resetWorkflowBudget(workflowId) {
    if (workflowId) workflowCalls.delete(workflowId);
  }

  async function askManager({
    question,
    context = '',
    cwd = process.cwd(),
    source = 'manual',
    cardId = null,
    workflowId = null,
    jsonSchema = null,
    managerOverride = null,
    effortOverride = null,
    force = false,
    allowFallback = false,
  } = {}) {
    const t0 = Date.now();
    const primaryManager = VALID_MANAGERS.includes(managerOverride) ? managerOverride : state.manager;
    const chosenEffort = VALID_EFFORTS.includes(effortOverride) ? effortOverride : state.effort;

    if (!force && state.mode === 'off') {
      return { ok: false, advice: '', manager: primaryManager, error: 'Cloud Manager is turned OFF.', ms: Date.now() - t0 };
    }

    if (!force && cardId) {
      const used = cardCalls.get(cardId) || 0;
      if (used >= state.maxCallsPerCard) {
        return {
          ok: false,
          blocked: true,
          advice: '',
          manager: primaryManager,
          error: `Cloud Manager limit (${state.maxCallsPerCard} call/lane) reached for this worker. Apply the existing advice now.`,
          ms: Date.now() - t0,
        };
      }
    }
    if (!force && workflowId) {
      const used = workflowCalls.get(workflowId) || 0;
      if (used >= state.maxCallsPerWorkflow) {
        return {
          ok: false,
          blocked: true,
          advice: '',
          manager: primaryManager,
          error: `Cloud Manager limit (${state.maxCallsPerWorkflow} calls/workflow) reached for this workflow.`,
          ms: Date.now() - t0,
        };
      }
    }

    const candidates = [primaryManager];
    if (allowFallback && !managerOverride) {
      const alt = alternateManager(primaryManager);
      if (!candidates.includes(alt) && isProviderReady(alt)) candidates.push(alt);
    }

    const promptText = [
      'You are acting as a concise Senior Engineering Manager advising local 4B-9B coding agents in Distragent.',
      'Do NOT edit files or run destructive commands. Respond with concrete, exact, actionable steps (specific file paths, line numbers, code fixes, or root cause) in <= 12 concise bullet points.',
      context ? `\nWorkspace & Failure Context:\n${String(context).slice(0, 6500)}` : '',
      `\nQuestion / Problem:\n${String(question || '').slice(0, 2500)}`,
    ].filter(Boolean).join('\n');

    let lastFailure = null;
    for (const chosenManager of candidates) {
      const meta = MANAGER_CATALOG[chosenManager] || MANAGER_CATALOG['gemini-neon'];
      const quota = quotaStatus(chosenManager);
      if (quota.degraded) {
        lastFailure = {
          ok: false, blocked: true, advice: '', manager: chosenManager, ...quota,
          error: 'Cloud quota exhausted. Local work can continue. Retry after ' + quota.retryAt, ms: 0,
        };
        continue;
      }

      let schemaFile = null;
      let outFile = null;
      try {
        if (jsonSchema) {
          schemaFile = path.join(os.tmpdir(), `distra-mgr-schema-${process.pid}-${Date.now()}.json`);
          fs.writeFileSync(schemaFile, typeof jsonSchema === 'string' ? jsonSchema : JSON.stringify(jsonSchema), 'utf8');
        }

        const safeCwd = cwd && fs.existsSync(cwd) ? path.resolve(cwd) : process.cwd();
        let res;

        if (chosenManager === 'astra-6.3') {
          const codexBin = findCodexImpl();
          if (!codexBin) {
            lastFailure = { ok: false, advice: '', manager: chosenManager, error: 'OpenAI Codex CLI (codex) is not installed.', ms: Date.now() - t0 };
            continue;
          }
          outFile = path.join(os.tmpdir(), `distra-codex-out-${process.pid}-${Date.now()}.txt`);
          const args = [
            'exec',
            '--model', 'gpt-6.3-astra',
            '--effort', chosenEffort,
            '--sandbox', 'read-only',
            '--ephemeral',
            '--skip-git-repo-check',
            '--ignore-user-config',
            '--color', 'never',
            '--cd', safeCwd,
            '--output-last-message', outFile,
          ];
          if (schemaFile) args.push('--output-schema', schemaFile);
          args.push('-'); // read prompt cleanly from stdin (avoids Windows cmd arg escaping issues!)

          res = await execFileImpl(codexBin, args, {
            cwd: safeCwd,
            timeoutMs: (state.timeoutSec + 20) * 1000,
            stripOpenAiApiKey: true, // ensure ChatGPT plan login is used, never API key billing
            stdinText: promptText,
          });
          if (res.ok && fs.existsSync(outFile)) {
            const fileOut = fs.readFileSync(outFile, 'utf8').trim();
            if (fileOut) res.stdout = fileOut;
          }
        } else {
          const agyBin = findAgyImpl();
          if (!agyBin) {
            lastFailure = { ok: false, advice: '', manager: chosenManager, error: 'Antigravity CLI (agy) is not installed.', ms: Date.now() - t0 };
            continue;
          }
          const agyModel = resolveAgyModelId(chosenEffort);
          const args = [
            '--print', promptText,
            '--model', agyModel,
            '--effort', chosenEffort,
            '--output-format', 'json',
            '--disable-slash-commands',
            '--print-timeout', `${state.timeoutSec || 95}s`,
          ];
          if (schemaFile) args.push('--json-schema', schemaFile);

          res = await execFileImpl(agyBin, args, {
            cwd: safeCwd,
            timeoutMs: (state.timeoutSec + 15) * 1000,
          });
        }

        const ms = Date.now() - t0;
        const quotaRx = /\b(?:quota (?:has been )?(?:reached|exceeded|exhausted)|insufficient_quota|resource_exhausted|(?:usage|rate) limit (?:reached|exceeded)|too many requests|HTTP 429)\b/i;
        if (!res.ok) {
          const errText = (res.stderr || res.errMsg || res.stdout || `${meta.cli} exited ${res.code}`).trim().slice(0, 400);
          if (quotaRx.test(errText)) {
            state.quotaUntil[chosenManager] = now() + parseQuotaResetMs(errText);
          }
          state.recentCalls.push({
            ts: new Date().toISOString(),
            manager: chosenManager,
            effort: chosenEffort,
            source,
            ms,
            ok: false,
            summary: errText.slice(0, 120),
          });
          state.recentCalls = state.recentCalls.slice(-20);
          publish();
          lastFailure = { ok: false, advice: '', manager: chosenManager, effort: chosenEffort, error: errText, ms, ...quotaStatus(chosenManager) };
          continue;
        }

        const { text, parsed, error: payloadError } = extractPayload(res.stdout);
        if (payloadError || !text) {
          const errText = (payloadError || `${meta.label} returned an empty response.`).slice(0, 400);
          if (quotaRx.test(errText)) {
            state.quotaUntil[chosenManager] = now() + parseQuotaResetMs(errText);
          }
          state.recentCalls.push({
            ts: new Date().toISOString(),
            manager: chosenManager,
            effort: chosenEffort,
            source,
            ms,
            ok: false,
            summary: errText.slice(0, 120),
          });
          state.recentCalls = state.recentCalls.slice(-20);
          publish();
          lastFailure = { ok: false, advice: '', manager: chosenManager, effort: chosenEffort, error: errText, ms, ...quotaStatus(chosenManager) };
          continue;
        }

        if (cardId) cardCalls.set(cardId, (cardCalls.get(cardId) || 0) + 1);
        if (workflowId) workflowCalls.set(workflowId, (workflowCalls.get(workflowId) || 0) + 1);
        state.totalCalls++;
        state.recentCalls.push({
          ts: new Date().toISOString(),
          manager: chosenManager,
          effort: chosenEffort,
          source,
          ms,
          ok: true,
          summary: String(question || source).slice(0, 100),
        });
        state.recentCalls = state.recentCalls.slice(-20);
        publish();
        return { ok: true, advice: text.slice(0, 8000), parsed, manager: chosenManager, effort: chosenEffort, ms };
      } finally {
        if (schemaFile) { try { fs.unlinkSync(schemaFile); } catch {} }
        if (outFile) { try { fs.unlinkSync(outFile); } catch {} }
      }
    }

    return lastFailure || { ok: false, advice: '', manager: primaryManager, error: 'No Cloud Manager provider available.', ms: Date.now() - t0 };
  }

  async function draftMilestonePlan(goal, cwd, repoMap = '', workspaceNotes = '') {
    const schema = {
      type: 'object',
      additionalProperties: false,
      required: ['title', 'summary', 'milestones'],
      properties: {
        title: { type: 'string' },
        summary: { type: 'string' },
        milestones: {
          type: 'array',
          minItems: 2,
          maxItems: 5,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['title', 'goal', 'mode', 'enableThinking', 'acceptanceCriteria'],
            properties: {
              title: { type: 'string' },
              goal: { type: 'string' },
              mode: { type: 'string', enum: ['swarm', 'coder'] },
              enableThinking: { type: 'boolean' },
              acceptanceCriteria: { type: 'string' },
            },
          },
        },
      },
    };
    const question = [
      'Break this project into 2 to 5 small, sequential, independently verifiable milestones for a local 3-GPU cluster (MAIN 9B, DELL 9B, LAPTOP 4B).',
      'Rules: (1) order foundation -> core -> UI/integration -> verification; (2) keep each milestone 2-5 files; (3) use mode="swarm" for 3-way parallel milestones and "coder" for 1-2 file sequential milestones; (4) set enableThinking=true ONLY for math/physics/DSP milestones; (5) acceptanceCriteria MUST be verifiable offline in a single finite command (node --test / vitest run / npm run build / tsc --noEmit / in-process handler.fetch) — NEVER require live foreground servers (wrangler dev, vite, curl localhost:*) or cloud deployments (wrangler deploy).',
      `PROJECT GOAL:\n${goal}`,
    ].join('\n\n');
    const context = [repoMap, workspaceNotes ? `distra.md:\n${workspaceNotes}` : ''].filter(Boolean).join('\n\n');
    const res = await askManager({
      question,
      context,
      cwd,
      source: 'milestone_plan',
      jsonSchema: schema,
      allowFallback: true,
    });
    if (!res.ok) return { ok: false, error: res.error };
    const plan = res.parsed;
    if (!plan || !Array.isArray(plan.milestones) || plan.milestones.length < 2) {
      return { ok: false, error: 'Cloud Manager returned invalid milestone schema.' };
    }
    return { ok: true, plan, manager: res.manager, ms: res.ms };
  }

  load();

  return {
    getStatus,
    getStatusSync,
    refreshProviderStatus,
    updateConfig,
    isEnabledForRescue,
    isEnabledForPlan,
    resetWorkflowBudget,
    askManager,
    draftMilestonePlan,
  };
}

module.exports = {
  VALID_MODES,
  VALID_MANAGERS,
  VALID_EFFORTS,
  MANAGER_CATALOG,
  findAgyBinary,
  findCodexBinary,
  extractPayload,
  parseAgyUsageLines,
  resolveAgyModelId,
  createCloudManager,
};
