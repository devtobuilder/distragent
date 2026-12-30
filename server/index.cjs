// server/index.cjs — Distragent Unified Server (:18000)
// Powered by headless OpenCode (`server/engine/OpenCodeBridge.cjs`) + 3-GPU Cluster & `/v1` Router.
// Preserves:
//   - Built React SPA (dist/) with Voice, Remote HTTPS Auth + Tunnel, Projects, Diff Review, Kanban
//   - 3-GPU Cluster Manager (`ClusterManager.cjs`) & OpenAI-compatible `/v1` Router
//   - Headless OpenCode agent engine for all Chat + Kanban execution (zero hand-rolled agent loop)

const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { spawn, execFile, execFileSync } = require('node:child_process');

const auth = require('./auth.cjs');
const voice = require('./voice.cjs');
const skills = require('./skills.cjs');
const { classifyTask, selectTarget, forwardStream } = require('./engine/Routing.cjs');
const { createClusterManager } = require('./engine/ClusterManager.cjs');
const { createTunnelManager } = require('./engine/TunnelManager.cjs');
const { createApiKeyStore } = require('./engine/ApiKeys.cjs');
const { getDefaultTraceStore, forkChatMessages } = require('./engine/TraceStore.cjs');
const { createOpenCodeBridge } = require('./engine/OpenCodeBridge.cjs');

const ROOT_DIR = path.resolve(__dirname, '..');
const DIST_DIR = path.join(ROOT_DIR, 'dist');
const DATA_DIR = path.join(ROOT_DIR, 'data');
const SHOTS_DIR = path.join(DATA_DIR, 'screenshots');
const LEGACY_WORK = path.resolve('C:\\Users\\pickl\\Documents\\Codex\\2026-12-25\\so-here-s-what-i-ve-2\\work');
const CONFIG_FILE = path.join(__dirname, 'config.json');
const CARDS_FILE = path.join(DATA_DIR, 'kanban.json');
const CHATS_FILE = path.join(DATA_DIR, 'chats.json');
const PROJECTS_FILE = path.join(DATA_DIR, 'projects.json');
const PERSONALIZATION_FILE = path.join(DATA_DIR, 'personalization.json');
const bootId = randomBytes(12).toString('hex');
let restarting = false;
let activeWrites = 0;

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(SHOTS_DIR, { recursive: true });

const apiKeys = createApiKeyStore({ dataFile: path.join(DATA_DIR, 'api-keys.json') });
const traceStore = getDefaultTraceStore();

const ERRORS_LOG = path.join(DATA_DIR, 'origin-errors.log');
function logOriginError(kind, err) {
  const detail = err?.stack || err?.message || String(err);
  const line = `[${new Date().toISOString()}] [${kind}] ${detail}\n`;
  try { fs.appendFileSync(ERRORS_LOG, line, 'utf8'); } catch {}
  try { console.error(line.trim()); } catch {}
}
process.on('uncaughtException', (err) => logOriginError('uncaughtException', err));
process.on('unhandledRejection', (err) => logOriginError('unhandledRejection', err));

const config = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
config.defaultWorkspace = path.resolve(ROOT_DIR, process.env.DISTRAGENT_WORKSPACE ||
  (config.defaultWorkspace && fs.existsSync(config.defaultWorkspace)
    ? config.defaultWorkspace
    : path.join(DATA_DIR, 'workspace')));
fs.mkdirSync(config.defaultWorkspace, { recursive: true });
const PORT = Number(process.env.DISTRAGENT_PORT || process.argv[2] || config.port || 18000);
const HOST = process.env.DISTRAGENT_HOST || '127.0.0.1';
const NODES = Object.fromEntries(config.nodes.map(n => [n.id, n]));

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.json': 'application/json; charset=utf-8',
  '.ico': 'image/x-icon',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.webm': 'audio/webm',
  '.flac': 'audio/flac',
  '.gif': 'image/gif',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
};

// ---- Persistent State ----
let cards = [];
let chats = [];
let projects = [];
let personalization = {};
const sseClients = new Set();

function loadJson(file, fallback) {
  try { return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : fallback; }
  catch { return fallback; }
}
function saveCards() {
  const saved = cards.slice(0, 80).map(card => ({ ...card, logs: (card.logs || []).slice(-500) }));
  const payload = JSON.stringify(saved, null, 2);
  const tmpFile = `${CARDS_FILE}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(tmpFile, payload, 'utf8');
    fs.renameSync(tmpFile, CARDS_FILE);
  } catch {
    try { if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile); } catch {}
    try { fs.writeFileSync(CARDS_FILE, payload, 'utf8'); } catch (e) { logOriginError('saveCards', e); }
  }
}
function saveChats() {
  try { fs.writeFileSync(CHATS_FILE, JSON.stringify(chats.slice(0, 50), null, 2), 'utf8'); } catch {}
}
function saveProjects() {
  try { fs.writeFileSync(PROJECTS_FILE, JSON.stringify(projects, null, 2), 'utf8'); } catch {}
}
function savePersonalization() {
  try { fs.writeFileSync(PERSONALIZATION_FILE, JSON.stringify(personalization, null, 2), 'utf8'); } catch {}
}

cards = loadJson(CARDS_FILE, []);
for (const c of cards) {
  if (c.status === 'running') { c.status = 'interrupted'; c.column = 'review'; }
}
saveCards();
chats = loadJson(CHATS_FILE, []);
projects = loadJson(PROJECTS_FILE, [
  { id: 'proj_workspace', name: path.basename(config.defaultWorkspace), path: config.defaultWorkspace, description: 'Default workspace for local projects', createdAt: new Date().toISOString() },
  { id: 'proj_distragent', name: 'Distragent', path: ROOT_DIR, description: 'Distributed local AI syndicate app', createdAt: new Date().toISOString() },
]);
saveProjects();
personalization = loadJson(PERSONALIZATION_FILE, {
  enabled: true,
  nickname: '',
  aboutUser: '',
  preset: 'balanced',
  customInstructions: 'Be clear, practical, and natural. Keep spoken responses concise and conversational.',
  voiceId: 'af_heart',
  speechSpeed: 1.0,
  autoSpeakInChat: false,
});
savePersonalization();

function broadcast(event, data) {
  const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of sseClients) {
    try { res.write(frame); } catch { sseClients.delete(res); }
  }
}

// ---- Headless OpenCode Engine Bridge ----
const openCode = createOpenCodeBridge({
  dataDir: DATA_DIR,
  traceStore,
  logError: logOriginError,
});

// ---- 3-GPU Cluster & Cloudflare Tunnel Managers ----
const laptopLeaseFile = path.join(DATA_DIR, 'laptop-link.json');
const laptopLink = fs.existsSync(laptopLeaseFile) ? JSON.parse(fs.readFileSync(laptopLeaseFile, 'utf8')) : {};
const clusterManager = createClusterManager({
  broadcast,
  laptopAddress: laptopLink.address || config.laptopAddress,
  laptopMac: laptopLink.mac || config.laptopMac,
  onLaptopAddress(address) {
    const next = { ...laptopLink, address, mac: laptopLink.mac || config.laptopMac };
    fs.writeFileSync(laptopLeaseFile + '.tmp', JSON.stringify(next, null, 2));
    fs.renameSync(laptopLeaseFile + '.tmp', laptopLeaseFile);
    Object.assign(laptopLink, next);
  },
});

const tunnelManager = createTunnelManager({
  port: PORT,
  dataFile: path.join(DATA_DIR, 'tunnel.json'),
  broadcast,
  isAuthInitialized: () => Boolean(auth.loadAuthStore()?.initialized),
});

process.on('exit', () => {
  try { openCode.dispose(); } catch {}
  try { void tunnelManager.stop(); } catch {}
});

// ---- Kanban Cards Powered by OpenCode ----
function appendCardLog(card, rawLine, ch = 'OPENCODE') {
  const clean = String(rawLine || '').replace(/\x1b\[[0-9;]*m/g, '').replace(/\r/g, '');
  if (!clean.trim()) return;
  const entry = { ts: new Date().toLocaleTimeString(), tsMs: Date.now(), ch, text: clean };
  card.logs = card.logs || [];
  card.logs.push(entry);
  if (card.logs.length > 600) card.logs.shift();
  broadcast('log', { cardId: card.id, entry, screenshots: card.screenshots || [] });
}

function launchCard(card) {
  const targetCwd = card.cwd && fs.existsSync(card.cwd) ? path.resolve(card.cwd) : config.defaultWorkspace;
  card.cwd = targetCwd;
  card.status = 'running';
  card.column = 'running';
  card.startedAt = new Date().toISOString();
  card.endedAt = null;
  card.durationSec = null;
  card.failureReason = null;
  card.summary = null;
  card.logs = [];
  card.screenshots = card.screenshots || [];
  saveCards();
  broadcast('card', card);

  const startedMs = Date.now();
  void openCode.runKanbanCard(card, {
    onLog: (line, ch) => appendCardLog(card, line, ch),
    onFinish: ({ ok, cancelled, summary, error }) => {
      card.endedAt = new Date().toISOString();
      card.durationSec = Math.max(1, Math.round((Date.now() - startedMs) / 1000));
      if (cancelled) {
        card.status = 'cancelled';
        card.column = 'review';
        card.failureReason = error || 'Cancelled';
      } else if (ok) {
        card.status = 'done';
        card.column = 'done';
        card.exitCode = 0;
        card.summary = summary || 'Completed via OpenCode.';
      } else {
        card.status = 'failed';
        card.column = 'review';
        card.exitCode = 1;
        card.failureReason = error || 'OpenCode task failed';
      }
      saveCards();
      broadcast('card', card);
    },
  });
  return card;
}

function createCard(spec = {}) {
  const card = {
    id: 'card_' + Date.now().toString(36) + '_' + randomBytes(3).toString('hex'),
    title: String(spec.title || spec.prompt || 'Untitled Task').trim().slice(0, 120),
    prompt: String(spec.prompt || spec.title || '').trim(),
    mode: spec.mode === 'plan' ? 'plan' : 'coder',
    node: spec.node || 'auto',
    noThink: Boolean(spec.noThink),
    cwd: spec.cwd && fs.existsSync(spec.cwd) ? path.resolve(spec.cwd) : config.defaultWorkspace,
    status: 'idle',
    column: spec.column || 'todo',
    logs: [],
    screenshots: [],
    createdAt: new Date().toISOString(),
  };
  cards.unshift(card);
  saveCards();
  broadcast('card', card);
  if (spec.runNow !== false) launchCard(card);
  return card;
}

// ---- GPU Probing, Slot Monitor & OpenAI /v1 Routing ----
async function probeNode(node) {
  const t0 = Date.now();
  const base = `http://${node.host}:${node.port}`;
  try {
    const h = await fetch(`${base}/health`, { signal: AbortSignal.timeout(1200) });
    if (!h.ok) return { ...node, online: false, busy: false, pingMs: null, slots: null };
    let busy = false;
    let slotInfo = null;
    try {
      const s = await fetch(`${base}/slots`, { signal: AbortSignal.timeout(1200) });
      if (s.ok) {
        const slots = await s.json();
        const allSlots = Array.isArray(slots) ? slots : [slots];
        const s0 = allSlots.find(slot => !slot?.is_processing) || allSlots[0];
        busy = allSlots.length > 0 && allSlots.every(slot => slot?.is_processing);
        slotInfo = {
          is_processing: busy,
          n_ctx: s0?.n_ctx || null,
          n_decoded: s0?.next_token?.[0]?.n_decoded ?? s0?.n_decoded ?? 0,
        };
      }
    } catch {}
    let supportsVision = node.vision;
    let toolsSupported;
    try {
      const p = await fetch(`${base}/props`, { signal: AbortSignal.timeout(1000) });
      if (p.ok) {
        const props = await p.json();
        toolsSupported = props?.chat_template_caps?.supports_tools !== false && props?.chat_template_caps?.supports_tool_calls !== false;
        if (props?.modalities && typeof props.modalities.vision === 'boolean') supportsVision = props.modalities.vision;
      }
    } catch {}
    return {
      ...node,
      online: true,
      busy,
      vision: supportsVision,
      toolsSupported,
      contextSize: slotInfo?.n_ctx || (node.id === 'laptop' ? 32768 : 65536),
      pingMs: Date.now() - t0,
      slots: slotInfo,
    };
  } catch {
    return { ...node, online: false, busy: false, pingMs: null, slots: null };
  }
}

function startSlotProgressMonitor({ slotsUrl, onActivity, intervalMs = 2500 } = {}) {
  if (!slotsUrl) return { stop() {} };
  let stopped = false;
  let lastProcessed = -1;
  let lastDecoded = -1;
  const timer = setInterval(async () => {
    if (stopped) return;
    try {
      const r = await fetch(slotsUrl, { signal: AbortSignal.timeout(1500) });
      if (!r.ok || stopped) return;
      const slots = await r.json().catch(() => null);
      const slot = Array.isArray(slots) ? slots[0] : slots;
      if (!slot?.is_processing || stopped) return;
      const processed = Number(slot.n_prompt_tokens_processed) || 0;
      const decoded = Number(slot.next_token?.[0]?.n_decoded) || 0;
      if (processed > lastProcessed || decoded > lastDecoded) {
        lastProcessed = processed;
        lastDecoded = decoded;
        onActivity?.();
      }
    } catch {}
  }, intervalMs);
  timer.unref?.();
  return { stop() { stopped = true; clearInterval(timer); } };
}

function hasImageContent(body) {
  if (!body || !Array.isArray(body.messages)) return false;
  for (const m of body.messages) {
    if (Array.isArray(m.content)) {
      for (const part of m.content) {
        if (part && (part.type === 'image_url' || part.type === 'input_image' || part.image_url)) return true;
      }
    }
  }
  return false;
}

async function resolveTarget(requestedModel, isVision, options) {
  const probes = await Promise.all(Object.values(NODES).map(probeNode));
  return selectTarget(probes, requestedModel, isVision, options);
}

// ---- Git Diff & Workspace Helpers ----
function findGitBin() {
  const candidates = [
    path.join(process.env.LOCALAPPDATA || '', 'hermes', 'tools', 'git-2.56.1+1-win32-x64', 'bin', 'git.exe'),
    'C:\\Program Files\\Git\\cmd\\git.exe',
    'C:\\Program Files\\Git\\bin\\git.exe',
  ];
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return 'git';
}

function runGitAsync(args, cwd, timeoutMs = 10000) {
  return new Promise((resolve) => {
    execFile(findGitBin(), args, { cwd, timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      resolve({ ok: !err, stdout: String(stdout || ''), stderr: String(stderr || err?.message || '') });
    });
  });
}

async function getWorkspaceGitDiff(cwd, { file = '' } = {}) {
  const resolved = path.resolve(String(cwd || config.defaultWorkspace));
  if (!fs.existsSync(resolved) || !fs.existsSync(path.join(resolved, '.git'))) {
    return { ok: true, isGitRepo: false, cwd: resolved, files: [], diff: '', summary: 'Not a git repository.' };
  }
  const statusRes = await runGitAsync(['status', '--porcelain=v1'], resolved);
  if (!statusRes.ok) {
    return { ok: false, isGitRepo: true, cwd: resolved, files: [], diff: '', error: statusRes.stderr || 'git status failed' };
  }
  const files = statusRes.stdout.split(/\r?\n/).filter(Boolean).map((line) => ({
    status: line.slice(0, 2).trim() || 'M',
    path: line.slice(3).trim().replace(/^"|"$/g, ''),
  }));
  const safeFile = String(file || '').trim();
  let diffArgs = ['diff'];
  if (safeFile) {
    const abs = path.resolve(resolved, safeFile);
    const rel = path.relative(resolved, abs);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      return { ok: false, isGitRepo: true, cwd: resolved, files, diff: '', error: 'File path escapes workspace.' };
    }
    diffArgs = ['diff', '--', rel.replace(/\\/g, '/')];
  }
  const diffRes = await runGitAsync(diffArgs, resolved, 12000);
  let diffText = diffRes.stdout || '';
  if (!diffText && safeFile) {
    const match = files.find(f => f.path === safeFile && f.status === '??');
    if (match) {
      try {
        const lines = fs.readFileSync(path.resolve(resolved, safeFile), 'utf8').split(/\r?\n/).slice(0, 300);
        diffText = `--- /dev/null\n+++ b/${safeFile}\n@@ -0,0 +1,${lines.length} @@\n` + lines.map(l => '+' + l).join('\n');
      } catch {}
    }
  }
  return { ok: true, isGitRepo: true, cwd: resolved, files, diff: diffText.slice(0, 120000), truncated: diffText.length > 120000 };
}

async function revertWorkspaceFile(cwd, relFile) {
  const resolved = path.resolve(String(cwd || config.defaultWorkspace));
  const target = path.resolve(resolved, String(relFile || ''));
  const rel = path.relative(resolved, target);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return { ok: false, error: 'File path escapes workspace.' };
  if (!fs.existsSync(path.join(resolved, '.git'))) return { ok: false, error: 'Not a git repository.' };
  const r = await runGitAsync(['checkout', '--', rel.replace(/\\/g, '/')], resolved);
  return { ok: r.ok, path: rel.replace(/\\/g, '/'), error: r.ok ? null : (r.stderr || 'git checkout failed') };
}

function isInside(rootDir, targetPath) {
  const rel = path.relative(path.resolve(rootDir), path.resolve(targetPath));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function listWorkspaceFiles(cwd, maxFiles = 200) {
  const skip = new Set(['.git', 'node_modules', 'target', 'dist', 'build', 'out', '.venv', 'venv', '__pycache__', '.next']);
  const out = [];
  const walk = (dir, depth = 0) => {
    if (depth > 4 || out.length >= maxFiles) return;
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (skip.has(e.name) || out.length >= maxFiles) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full, depth + 1);
      else if (e.isFile()) {
        try {
          const st = fs.statSync(full);
          const rel = path.relative(cwd, full).replace(/\\/g, '/');
          out.push({ rel, size: st.size < 1024 ? `${st.size}B` : `${(st.size / 1024).toFixed(1)}KB`, exports: '' });
        } catch {}
      }
    }
  };
  walk(cwd, 0);
  return out;
}

function listScreenshots() {
  const dirs = [SHOTS_DIR, path.join(LEGACY_WORK, 'screenshots'), LEGACY_WORK];
  const seen = new Set();
  const found = [];
  for (const d of dirs) {
    if (!fs.existsSync(d)) continue;
    for (const f of fs.readdirSync(d)) {
      if (!/\.(png|jpg|jpeg|webp)$/i.test(f)) continue;
      const full = path.join(d, f);
      if (seen.has(full.toLowerCase())) continue;
      seen.add(full.toLowerCase());
      try {
        const st = fs.statSync(full);
        if (st.isFile()) found.push({ name: f, path: full, size: st.size, mtime: st.mtimeMs });
      } catch {}
    }
  }
  return found.sort((a, b) => b.mtime - a.mtime).slice(0, 30);
}

// ---- HTTP Helpers ----
function readRawBody(req, maxBytes = 25 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > maxBytes) { reject(new Error('Audio payload too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > 32 * 1024 * 1024) { reject(new Error('Body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); }
      catch (e) { reject(new Error('Invalid JSON: ' + e.message)); }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, data, extraHeaders = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
    ...extraHeaders,
  });
  res.end(JSON.stringify(data));
}

function isAuthorized(req) {
  const remote = auth.isRemoteRequest(req);
  if (!remote && config.allowLocalhostBypass !== false) return true;
  if (auth.verifySessionCookie(req)) return true;
  if (apiKeys.verifyBearer(req)) return true;
  return false;
}

// ---- HTTP Server ----
const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
    });
    res.end();
    return;
  }

  const parsedUrl = new URL(req.url || '/', `http://${HOST}:${PORT}`);
  const pathname = parsedUrl.pathname;

  try {
    if (restarting && pathname !== '/health') {
      return sendJson(res, 503, { error: 'Distragent is restarting.' });
    }
    if (req.method !== 'GET' && req.method !== 'HEAD' && pathname !== '/api/backend/restart') {
      activeWrites++;
      res.once('close', () => { activeWrites--; });
    }

    // ---- Auth Endpoints ----
    if (req.method === 'GET' && pathname === '/api/auth/status') {
      const store = auth.loadAuthStore();
      const remote = auth.isRemoteRequest(req);
      const session = auth.verifySessionCookie(req);
      return sendJson(res, 200, {
        initialized: !!store.initialized,
        remote,
        authenticated: !!session || (!remote && config.allowLocalhostBypass !== false),
        username: session?.u || (store.initialized ? store.username : 'admin'),
        defaultWorkspace: config.defaultWorkspace,
      });
    }
    if (req.method === 'POST' && pathname === '/api/auth/setup') {
      const store = auth.loadAuthStore();
      if (store.initialized && !isAuthorized(req)) {
        return sendJson(res, 403, { error: 'Already configured. Sign in to change password.' });
      }
      const { username, password } = await readJsonBody(req);
      const saved = auth.setCredentials(username, password);
      const token = auth.signSession(saved.username);
      const isHttps = req.headers['x-forwarded-proto'] === 'https';
      return sendJson(res, 200, { ok: true, username: saved.username }, { 'Set-Cookie': auth.makeCookieHeader(token, isHttps) });
    }
    if (req.method === 'POST' && pathname === '/api/auth/login') {
      const { username, password } = await readJsonBody(req);
      const ip = String(req.headers['cf-connecting-ip'] || req.socket?.remoteAddress || 'local');
      if (!auth.verifyCredentials(username, password, ip)) {
        return sendJson(res, 401, { error: 'Invalid username or password.' });
      }
      const token = auth.signSession(username || 'admin');
      const isHttps = req.headers['x-forwarded-proto'] === 'https';
      return sendJson(res, 200, { ok: true, username }, { 'Set-Cookie': auth.makeCookieHeader(token, isHttps) });
    }
    if (req.method === 'POST' && pathname === '/api/auth/logout') {
      return sendJson(res, 200, { ok: true }, { 'Set-Cookie': auth.makeCookieHeader('', false, true) });
    }

    // ---- Health ----
    if (req.method === 'GET' && pathname === '/health') {
      const [probes, ocStatus] = await Promise.all([
        Promise.all(Object.values(NODES).map(probeNode)),
        openCode.getStatus(),
      ]);
      const onlineCount = probes.filter(p => p.online).length;
      return sendJson(res, onlineCount > 0 || ocStatus.healthy ? 200 : 503, {
        status: onlineCount > 0 ? 'ok' : 'offline',
        app: 'Distragent',
        engine: 'opencode',
        agentInteractionVersion: 3,
        bootId,
        port: PORT,
        onlineNodes: onlineCount,
        totalNodes: probes.length,
        opencode: ocStatus,
      });
    }

    if (req.method === 'POST' && pathname === '/api/backend/restart') {
      if (!isAuthorized(req)) return sendJson(res, 401, { error: 'Sign in to restart Distragent.' });
      if (req.headers['x-distragent-action'] !== 'restart-backend' ||
          (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin')) {
        return sendJson(res, 403, { error: 'Restart must be requested from the Distragent interface.' });
      }
      const cluster = clusterManager.getStatus();
      if (activeWrites || cluster.switching || cluster.download?.active || cluster.phase === 'rpc_starting') {
        return sendJson(res, 409, { error: 'Wait for active requests, downloads, or cluster changes before restarting.' });
      }
      restarting = true;
      const log = path.join(DATA_DIR, 'backend-restart.log');
      try {
        const helper = spawn(process.execPath, [path.join(__dirname, 'engine', 'Restart-Origin.cjs'), __filename, String(PORT), HOST, log], {
          cwd: ROOT_DIR, detached: true, windowsHide: true, stdio: 'ignore',
        });
        await new Promise((resolve, reject) => { helper.once('spawn', resolve); helper.once('error', reject); });
        helper.unref();
      } catch (err) {
        restarting = false;
        return sendJson(res, 500, { error: `Could not schedule restart: ${err.message}` });
      }
      res.once('finish', () => {
        setTimeout(() => {
          openCode.dispose();
          server.close();
          server.closeAllConnections();
          process.exit(0);
        }, 450);
      });
      res.setHeader('Connection', 'close');
      return sendJson(res, 202, { ok: true, bootId });
    }

    // ---- Auth Gate for Remote API Requests ----
    const isApi = pathname.startsWith('/api/') || pathname.startsWith('/v1/') || pathname === '/agents' || pathname === '/.well-known/agent.json';
    if (isApi && !isAuthorized(req)) {
      return sendJson(res, 401, { error: 'Authentication required for remote access.' });
    }

    // ---- OpenCode Engine Status & Providers ----
    if (req.method === 'GET' && pathname === '/api/opencode/status') {
      return sendJson(res, 200, { opencode: await openCode.getStatus() });
    }
    if (req.method === 'GET' && pathname === '/api/opencode/providers') {
      return sendJson(res, 200, { providers: await openCode.listProviders() });
    }

    // ---- SSE Live Stream ----
    if (req.method === 'GET' && pathname === '/api/events') {
      req.setTimeout(0);
      res.setTimeout(0);
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      let buildVersion = null;
      try {
        const idxPath = path.join(DIST_DIR, 'index.html');
        if (fs.existsSync(idxPath)) buildVersion = String(Math.floor(fs.statSync(idxPath).mtimeMs));
      } catch {}
      res.write(`event: hello\ndata: ${JSON.stringify({ ok: true, buildVersion, engine: 'opencode' })}\n\n`);
      res.write(`event: cluster_status\ndata: ${JSON.stringify(clusterManager.getStatus())}\n\n`);
      res.write(`event: tunnel_status\ndata: ${JSON.stringify(tunnelManager.getStatus())}\n\n`);
      sseClients.add(res);
      const ping = setInterval(() => {
        if (res.writableEnded) { clearInterval(ping); return; }
        try { res.write(': ping\n\n'); } catch { clearInterval(ping); sseClients.delete(res); }
      }, 15000);
      res.on('close', () => { clearInterval(ping); sseClients.delete(res); });
      return;
    }

    // ---- 3-GPU Cluster Switcher & Benchmark ----
    if (req.method === 'GET' && pathname === '/api/cluster/status') {
      if (!clusterManager.getStatus().switching) {
        await clusterManager.detectActiveMode().catch(() => {});
        if (parsedUrl.searchParams.get('refresh') === '1') {
          await clusterManager.refreshDevices().catch(() => {});
          await clusterManager.inspectDirectEthernet().catch(() => {});
        }
      }
      return sendJson(res, 200, { cluster: clusterManager.getStatus() });
    }
    if (req.method === 'POST' && pathname === '/api/cluster/reconnect') {
      const b = await readJsonBody(req);
      try {
        const status = await clusterManager.reconnectNode(b?.nodeId || 'pool');
        return sendJson(res, 202, { ok: true, cluster: status });
      } catch (err) {
        return sendJson(res, err.statusCode || 400, { error: err.message, cluster: clusterManager.getStatus() });
      }
    }
    if (req.method === 'POST' && pathname === '/api/cluster/switch') {
      const b = await readJsonBody(req);
      try {
        const status = await clusterManager.switchMode(String(b.mode || 'pool2').trim(), {
          profile: typeof b.profile === 'string' ? b.profile.trim() : 'fast',
          modelId: typeof b.modelId === 'string' ? b.modelId.trim() : '',
          microBatch: b.microBatch ? Number(b.microBatch) : undefined,
          ctxSize: b.ctxSize ? Number(b.ctxSize) : undefined,
          reasoningBudget: b.reasoningBudget ? Number(b.reasoningBudget) : 4096,
        });
        return sendJson(res, 202, { ok: true, cluster: status });
      } catch (err) {
        return sendJson(res, err.statusCode || 400, { error: err.message, cluster: clusterManager.getStatus() });
      }
    }
    if (req.method === 'POST' && pathname === '/api/cluster/download-model') {
      const b = await readJsonBody(req);
      try {
        const status = clusterManager.downloadModel(String(b?.modelId || '').trim());
        return sendJson(res, 202, { ok: true, cluster: status });
      } catch (err) {
        return sendJson(res, err.statusCode || 400, { error: err.message, cluster: clusterManager.getStatus() });
      }
    }
    if (req.method === 'POST' && pathname === '/api/cluster/optimize-network') {
      const b = await readJsonBody(req);
      try {
        const result = await clusterManager.configureDirectEthernet({
          sudoPassword: typeof b?.sudoPassword === 'string' ? b.sudoPassword : '',
        });
        return sendJson(res, 200, { ...result, cluster: clusterManager.getStatus() });
      } catch (err) {
        return sendJson(res, 400, { error: err.message, cluster: clusterManager.getStatus() });
      }
    }
    if (req.method === 'POST' && pathname === '/api/cluster/benchmark') {
      try {
        const result = await clusterManager.benchmark();
        return sendJson(res, 200, { ...result, cluster: clusterManager.getStatus() });
      } catch (err) {
        return sendJson(res, 503, { error: err.message, cluster: clusterManager.getStatus() });
      }
    }

    // ---- Cloudflare Remote Tunnel ----
    if (req.method === 'GET' && pathname === '/api/tunnel/status') {
      return sendJson(res, 200, { tunnel: tunnelManager.getStatus() });
    }
    if (req.method === 'POST' && pathname === '/api/tunnel/start') {
      const b = await readJsonBody(req);
      try {
        const tunnel = await tunnelManager.start({
          mode: b?.mode === 'named' ? 'named' : 'quick',
          token: typeof b?.token === 'string' ? b.token : '',
          customHostname: typeof b?.customHostname === 'string' ? b.customHostname : '',
          saveToken: b?.saveToken !== false,
        });
        return sendJson(res, 200, { ok: true, tunnel });
      } catch (err) {
        return sendJson(res, err.statusCode || 400, { error: err.message, tunnel: tunnelManager.getStatus() });
      }
    }
    if (req.method === 'POST' && pathname === '/api/tunnel/stop') {
      return sendJson(res, 200, { ok: true, tunnel: await tunnelManager.stop() });
    }
    if (req.method === 'POST' && pathname === '/api/tunnel/config') {
      const b = await readJsonBody(req);
      const tunnel = tunnelManager.updateConfig({
        token: typeof b?.token === 'string' ? b.token : undefined,
        customHostname: typeof b?.customHostname === 'string' ? b.customHostname : undefined,
        clearToken: Boolean(b?.clearToken),
      });
      return sendJson(res, 200, { ok: true, tunnel });
    }

    // ---- Kanban Board (Powered by OpenCode) ----
    if (req.method === 'GET' && pathname === '/api/kanban') {
      return sendJson(res, 200, { cards });
    }
    if (req.method === 'POST' && pathname === '/api/kanban') {
      const b = await readJsonBody(req);
      return sendJson(res, 200, { card: createCard(b) });
    }
    if (req.method === 'PATCH' && pathname.startsWith('/api/kanban/')) {
      const id = pathname.split('/')[3];
      const card = cards.find(c => c.id === id);
      if (!card) return sendJson(res, 404, { error: 'Card not found' });
      const b = await readJsonBody(req);
      for (const k of ['title', 'prompt', 'column', 'mode', 'node', 'cwd', 'noThink']) {
        if (b[k] !== undefined) card[k] = b[k];
      }
      if (b.column === 'done' && card.status !== 'running') card.status = 'done';
      saveCards();
      broadcast('card', card);
      return sendJson(res, 200, { card });
    }
    if (req.method === 'POST' && pathname.startsWith('/api/kanban/') && (pathname.endsWith('/run') || pathname.endsWith('/resume'))) {
      const id = pathname.split('/')[3];
      const card = cards.find(c => c.id === id);
      if (!card) return sendJson(res, 404, { error: 'Card not found' });
      launchCard(card);
      return sendJson(res, 200, { card });
    }
    if (req.method === 'POST' && pathname.startsWith('/api/kanban/') && pathname.endsWith('/cancel')) {
      const id = pathname.split('/')[3];
      const card = cards.find(c => c.id === id);
      if (card) {
        openCode.cancelKanbanCard(id);
        card.status = 'cancelled';
        card.column = 'review';
        card.endedAt = new Date().toISOString();
        saveCards();
        broadcast('card', card);
      }
      return sendJson(res, 200, { ok: true, card });
    }
    if (req.method === 'DELETE' && pathname.startsWith('/api/kanban/')) {
      const id = pathname.split('/')[3];
      openCode.cancelKanbanCard(id);
      cards = cards.filter(c => c.id !== id);
      saveCards();
      broadcast('card_deleted', { id });
      return sendJson(res, 200, { ok: true });
    }

    // ---- Projects & Remote Folder Browser ----
    if (req.method === 'GET' && pathname === '/api/projects') {
      return sendJson(res, 200, { projects });
    }
    if (req.method === 'POST' && pathname === '/api/projects') {
      const b = await readJsonBody(req);
      const rawPath = String(b.path || '').trim();
      if (!rawPath) return sendJson(res, 400, { error: 'Project folder path is required.' });
      const resolved = path.resolve(rawPath);
      if (!fs.existsSync(resolved)) {
        if (b.createIfMissing) fs.mkdirSync(resolved, { recursive: true });
        else return sendJson(res, 400, { error: `Folder does not exist: ${resolved}` });
      }
      const existing = projects.find(p => path.resolve(p.path).toLowerCase() === resolved.toLowerCase());
      if (existing) return sendJson(res, 200, { project: existing, projects });
      const proj = {
        id: 'proj_' + Date.now().toString(36),
        name: String(b.name || path.basename(resolved) || 'Project').trim(),
        path: resolved,
        description: String(b.description || '').trim(),
        createdAt: new Date().toISOString(),
      };
      projects.unshift(proj);
      saveProjects();
      return sendJson(res, 200, { project: proj, projects });
    }
    if (req.method === 'DELETE' && pathname.startsWith('/api/projects/')) {
      const id = pathname.split('/')[3];
      projects = projects.filter(p => p.id !== id);
      saveProjects();
      return sendJson(res, 200, { ok: true, projects });
    }
    if (req.method === 'GET' && pathname === '/api/fs/list') {
      const homeDir = os.homedir() || 'C:\\Users\\pickl';
      const rawPath = String(parsedUrl.searchParams.get('path') || '').trim();
      const target = rawPath ? path.resolve(rawPath) : homeDir;
      if (!fs.existsSync(target) || !fs.statSync(target).isDirectory()) {
        return sendJson(res, 404, { error: `Folder not found: ${target}` });
      }
      const folders = [];
      let entries = [];
      try { entries = fs.readdirSync(target, { withFileTypes: true }); }
      catch (err) { return sendJson(res, 403, { error: `Cannot read folder: ${err.message}` }); }
      for (const e of entries) {
        if (!e.isDirectory() || e.name.startsWith('$') || e.name === 'System Volume Information' || e.name === 'Recovery') continue;
        const full = path.join(target, e.name);
        let hasGit = false, hasPkg = false;
        try { hasGit = fs.existsSync(path.join(full, '.git')); hasPkg = fs.existsSync(path.join(full, 'package.json')); } catch {}
        folders.push({ name: e.name, path: full, hasGit, hasPkg, hidden: e.name.startsWith('.') });
      }
      folders.sort((a, b) => (a.hidden - b.hidden) || a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
      const parent = path.dirname(target);
      const quickRoots = [
        { label: 'Home', path: homeDir },
        { label: 'Documents', path: path.join(homeDir, 'Documents') },
        { label: 'Desktop', path: path.join(homeDir, 'Desktop') },
        { label: 'C:\\', path: 'C:\\' },
      ].filter(r => fs.existsSync(r.path));
      for (const drv of ['D:\\', 'E:\\', 'F:\\']) {
        if (fs.existsSync(drv)) quickRoots.push({ label: drv, path: drv });
      }
      return sendJson(res, 200, { currentPath: target, parentPath: parent !== target ? parent : null, quickRoots, folders: folders.slice(0, 250) });
    }
    if (req.method === 'POST' && pathname === '/api/fs/mkdir') {
      const b = await readJsonBody(req);
      const parentPath = path.resolve(String(b.parentPath || '').trim() || os.homedir());
      const rawName = String(b.name || '').trim();
      if (!rawName || /[<>:"/\\|?*]/.test(rawName) || rawName === '.' || rawName === '..') {
        return sendJson(res, 400, { error: 'Invalid folder name.' });
      }
      if (!fs.existsSync(parentPath) || !fs.statSync(parentPath).isDirectory()) {
        return sendJson(res, 404, { error: `Parent folder not found: ${parentPath}` });
      }
      const created = path.join(parentPath, rawName);
      if (!isInside(parentPath, created)) return sendJson(res, 400, { error: 'Invalid folder path.' });
      fs.mkdirSync(created, { recursive: true });
      return sendJson(res, 200, { ok: true, path: created, name: rawName });
    }
    if (req.method === 'POST' && pathname === '/api/projects/pick-folder') {
      if (auth.isRemoteRequest(req)) {
        return sendJson(res, 400, { error: 'Folder picker dialog is only available on the local desktop.' });
      }
      const psScript = "Add-Type -AssemblyName System.Windows.Forms; $f = New-Object System.Windows.Forms.FolderBrowserDialog; $f.Description = 'Select Project Folder for Distragent'; $f.ShowNewFolderButton = $true; if ($f.ShowDialog() -eq 'OK') { Write-Output $f.SelectedPath }";
      try {
        const picked = execFileSync('powershell.exe', ['-NoProfile', '-STA', '-Command', psScript], { encoding: 'utf8', timeout: 60000 }).trim();
        return sendJson(res, 200, { path: picked || null });
      } catch (e) {
        return sendJson(res, 500, { error: 'Could not open folder picker: ' + e.message });
      }
    }
    if (req.method === 'GET' && pathname === '/api/project-file') {
      const cwd = path.resolve(parsedUrl.searchParams.get('cwd') || config.defaultWorkspace);
      const rel = String(parsedUrl.searchParams.get('rel') || '').trim().replace(/^[/\\]+/, '');
      if (!rel) return sendJson(res, 400, { error: 'Missing rel path' });
      const allowedRoots = [config.defaultWorkspace, ROOT_DIR, ...projects.map(p => p.path)].filter(Boolean);
      let target;
      try {
        const root = fs.realpathSync(cwd);
        if (!allowedRoots.some(dir => { try { return isInside(fs.realpathSync(dir), root); } catch { return false; } })) {
          throw new Error('Unknown workspace');
        }
        target = fs.realpathSync(path.resolve(root, rel));
        if (!isInside(root, target) || !fs.statSync(target).isFile()) throw new Error('Unknown file');
      } catch {
        return sendJson(res, 404, { error: 'Media file not found in project.' });
      }
      const ext = path.extname(target).toLowerCase();
      const mime = MIME[ext] || 'application/octet-stream';
      const stat = fs.statSync(target);
      res.writeHead(200, { 'Content-Type': mime, 'Content-Length': stat.size, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache' });
      fs.createReadStream(target).pipe(res);
      return;
    }
    if (req.method === 'GET' && pathname === '/api/file-content') {
      const cwd = path.resolve(parsedUrl.searchParams.get('cwd') || config.defaultWorkspace);
      const rel = String(parsedUrl.searchParams.get('rel') || '').trim();
      const target = path.resolve(cwd, rel);
      if (!isInside(cwd, target) || !fs.existsSync(target) || fs.statSync(target).isDirectory()) {
        return sendJson(res, 404, { error: 'File not found in project.' });
      }
      const raw = fs.readFileSync(target, 'utf8');
      return sendJson(res, 200, { rel, content: raw.slice(0, 24000), truncated: raw.length > 24000 });
    }

    // ---- Chats & OpenCode Streaming ----
    if (req.method === 'GET' && pathname === '/api/chats') {
      return sendJson(res, 200, { chats });
    }
    if (req.method === 'POST' && pathname === '/api/chats') {
      const chat = await readJsonBody(req);
      const idx = chats.findIndex(c => c.id === chat.id);
      if (idx >= 0) chats[idx] = chat; else chats.unshift(chat);
      saveChats();
      broadcast('chat_saved', { chat, clientId: String(req.headers['x-distragent-chat-client'] || '').slice(0, 64) });
      return sendJson(res, 200, { ok: true, chat });
    }
    const forkMatch = /^\/api\/chats\/([^/]+)\/fork$/.exec(pathname);
    if (req.method === 'POST' && forkMatch) {
      const chatId = decodeURIComponent(forkMatch[1]);
      const b = await readJsonBody(req).catch(() => ({}));
      const source = chats.find(c => c.id === chatId);
      if (!source) return sendJson(res, 404, { error: 'Chat not found.' });
      const forked = forkChatMessages(source, b?.upToIndex);
      chats.unshift(forked);
      saveChats();
      broadcast('chat_saved', { id: forked.id, chat: forked });
      return sendJson(res, 201, { chat: forked });
    }
    if (req.method === 'DELETE' && pathname.startsWith('/api/chats/')) {
      const id = pathname.split('/')[3];
      void openCode.deleteChatSession(id);
      chats = chats.filter(c => c.id !== id);
      saveChats();
      broadcast('chat_deleted', { id });
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === 'POST' && pathname === '/api/chat/stream') {
      const body = await readJsonBody(req);
      if (body.cwd && !fs.statSync(body.cwd, { throwIfNoEntry: false })?.isDirectory()) {
        return sendJson(res, 400, { error: 'The selected project directory is unavailable.' });
      }
      return await openCode.handleChatStream(req, res, body, {
        defaultWorkspace: config.defaultWorkspace,
        personalization,
      });
    }
    if (req.method === 'POST' && pathname === '/api/chat/cancel') {
      const { turnId } = await readJsonBody(req);
      openCode.cancelChatTurn(turnId);
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === 'POST' && pathname === '/api/chat/steer') {
      const body = await readJsonBody(req);
      const text = typeof body.text === 'string' ? body.text.trim() : '';
      if (!text) return sendJson(res, 400, { error: 'Steering text required.' });
      const ok = body.turnId ? await openCode.steerChatTurn(body.turnId, text) : false;
      return sendJson(res, ok ? 202 : 409, ok ? { accepted: 'opencode' } : { error: 'No active turn to steer.' });
    }
    if (req.method === 'GET' && pathname === '/api/chat/tasks') {
      return sendJson(res, 200, { task: null, queue: [] });
    }
    if ((req.method === 'POST' || req.method === 'DELETE') && pathname === '/api/chat/queue') {
      return sendJson(res, 200, { queue: [] });
    }

    // ---- Git Diff, Tokens, Traces ----
    if (req.method === 'GET' && pathname === '/api/git/diff') {
      const cwd = parsedUrl.searchParams.get('cwd') || config.defaultWorkspace;
      const file = parsedUrl.searchParams.get('file') || '';
      const out = await getWorkspaceGitDiff(cwd, { file });
      return sendJson(res, out.ok ? 200 : 400, out);
    }
    if (req.method === 'POST' && pathname === '/api/git/revert') {
      const b = await readJsonBody(req);
      const out = await revertWorkspaceFile(b?.cwd || config.defaultWorkspace, b?.file);
      return sendJson(res, out.ok ? 200 : 400, out);
    }
    if (req.method === 'GET' && pathname === '/api/tokens') {
      return sendJson(res, 200, { tokens: apiKeys.listKeys() });
    }
    if (req.method === 'POST' && pathname === '/api/tokens') {
      const b = await readJsonBody(req);
      return sendJson(res, 201, { token: apiKeys.createKey({ name: b?.name, scopes: b?.scopes }) });
    }
    const tokenDel = /^\/api\/tokens\/([^/]+)$/.exec(pathname);
    if (req.method === 'DELETE' && tokenDel) {
      const removed = apiKeys.revokeKey(decodeURIComponent(tokenDel[1]));
      return sendJson(res, removed ? 200 : 404, removed ? { ok: true } : { error: 'Token not found.' });
    }
    if (req.method === 'GET' && pathname === '/api/traces') {
      return sendJson(res, 200, { traces: traceStore.listTraces() });
    }
    const traceMatch = /^\/api\/traces\/([^/]+)$/.exec(pathname);
    if (req.method === 'GET' && traceMatch) {
      return sendJson(res, 200, traceStore.readTrace(decodeURIComponent(traceMatch[1]), {
        offset: Number(parsedUrl.searchParams.get('offset')) || 0,
        limit: Number(parsedUrl.searchParams.get('limit')) || 200,
      }));
    }

    // ---- Lightweight Workspace Info, Screenshots & Images ----
    if (req.method === 'GET' && pathname === '/api/repo-map') {
      const cwd = parsedUrl.searchParams.get('cwd') || config.defaultWorkspace;
      if (!fs.existsSync(cwd)) return sendJson(res, 404, { error: 'Directory not found: ' + cwd });
      return sendJson(res, 200, { cwd, files: listWorkspaceFiles(cwd) });
    }
    if (req.method === 'GET' && pathname === '/api/snapshots') {
      return sendJson(res, 200, { cwd: parsedUrl.searchParams.get('cwd') || config.defaultWorkspace, snapshots: [] });
    }
    if (req.method === 'GET' && pathname === '/api/plans') {
      return sendJson(res, 200, { plans: [] });
    }
    if (req.method === 'GET' && pathname === '/api/manager/status') {
      return sendJson(res, 200, { manager: { enabled: false, mode: 'off', providers: {} } });
    }
    if (req.method === 'GET' && pathname === '/api/screenshots') {
      return sendJson(res, 200, { screenshots: listScreenshots() });
    }
    if (req.method === 'GET' && pathname === '/api/image') {
      const fp = parsedUrl.searchParams.get('path') || '';
      const resolved = path.resolve(fp);
      const allowed = [
        DATA_DIR.toLowerCase(),
        LEGACY_WORK.toLowerCase(),
        path.resolve(config.defaultWorkspace).toLowerCase(),
        ...projects.map(p => path.resolve(p.path).toLowerCase()),
      ];
      if (!allowed.some(r => resolved.toLowerCase().startsWith(r)) || !fs.existsSync(resolved)) {
        return sendJson(res, 404, { error: 'Image not accessible' });
      }
      const ext = path.extname(resolved).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'image/png', 'Cache-Control': 'no-cache' });
      res.end(fs.readFileSync(resolved));
      return;
    }

    // ---- 100% Local Voice (Whisper STT + TTS) ----
    if (req.method === 'GET' && pathname === '/api/voice/status') {
      return sendJson(res, 200, await voice.getVoiceStatus());
    }
    if (req.method === 'POST' && pathname === '/api/voice/warm') {
      void voice.warmDictation();
      return sendJson(res, 202, { ok: true });
    }
    if (req.method === 'POST' && pathname === '/api/voice/stt') {
      const wavBuf = await readRawBody(req);
      if (!wavBuf || wavBuf.length < 100) return sendJson(res, 400, { error: 'Empty audio recording.' });
      return sendJson(res, 200, await voice.transcribeWavBuffer(wavBuf, { preview: req.headers['x-dictation-preview'] === '1' }));
    }
    if (req.method === 'POST' && pathname === '/api/voice/tts') {
      const b = await readJsonBody(req);
      const { wav, ms, voice: usedVoice, engine } = await voice.synthesizeSpeech(
        b.text || '',
        b.voice || personalization.voiceId || 'af_heart',
        b.speed || personalization.speechSpeed || 1.0
      );
      res.writeHead(200, {
        'Content-Type': 'audio/wav',
        'Content-Length': wav.length,
        'X-Voice-Ms': String(ms),
        'X-Voice-Id': usedVoice,
        'X-Voice-Engine': engine,
        'Cache-Control': 'no-cache',
      });
      res.end(wav);
      return;
    }

    // ---- Skills & Personalization ----
    if (req.method === 'GET' && pathname === '/api/skills') {
      return sendJson(res, 200, { skills: skills.listSkills(), tools: skills.getInstalledToolsStatus() });
    }
    if (req.method === 'POST' && pathname === '/api/skills') {
      return sendJson(res, 200, { ok: true, skills: skills.saveCustomSkill((await readJsonBody(req)) || {}) });
    }
    if (req.method === 'PATCH' && pathname.startsWith('/api/skills/')) {
      const id = decodeURIComponent(pathname.split('/')[3] || '');
      const b = await readJsonBody(req);
      return sendJson(res, 200, { ok: true, skills: skills.setSkillEnabled(id, b?.enabled !== false) });
    }
    if (req.method === 'GET' && pathname === '/api/personalization') {
      return sendJson(res, 200, { personalization });
    }
    if (req.method === 'POST' && pathname === '/api/personalization') {
      personalization = { ...personalization, ...(await readJsonBody(req)) };
      savePersonalization();
      return sendJson(res, 200, { ok: true, personalization });
    }

    // ---- A2A Agent Cards & OpenAI-Compatible 3-GPU Router (/v1) ----
    if (req.method === 'GET' && (pathname === '/.well-known/agent.json' || pathname === '/agents')) {
      const probes = await Promise.all(Object.values(NODES).map(probeNode));
      const agentCards = probes.map(p => ({
        name: p.name,
        hostLabel: p.hostLabel,
        id: p.id,
        protocol: 'a2a-local/1.0',
        endpoint: `http://${HOST}:${PORT}/v1/chat/completions`,
        directEndpoint: `http://${p.host}:${p.port}/v1`,
        model: p.vision && p.id === 'laptop' ? 'workbench-vision' : p.model,
        aliases: p.aliases,
        gpu: p.gpu,
        capabilities: { streaming: true, tools: true, vision: p.vision, skills: p.capabilities },
        status: !p.online ? 'offline' : (p.busy ? 'busy' : 'idle'),
        pingMs: p.pingMs,
        slots: p.slots,
      }));
      if (pathname === '/.well-known/agent.json') {
        return sendJson(res, 200, {
          name: 'Distragent 3-GPU Syndicate (OpenCode Engine)',
          description: 'Local multi-GPU cluster powered by OpenCode.',
          url: `http://${HOST}:${PORT}`,
          version: '2.0.0',
          agents: agentCards,
        });
      }
      return sendJson(res, 200, { agents: agentCards, activeTasks: cards.filter(c => c.status === 'running').length });
    }

    if (req.method === 'GET' && pathname === '/v1/models') {
      const probes = await Promise.all(Object.values(NODES).map(probeNode));
      const online = probes.filter(p => p.online);
      const now = Math.floor(Date.now() / 1000);
      const data = [
        { id: 'workbench-auto', object: 'model', created: now, owned_by: 'distragent' },
        ...(online.length ? [
          { id: 'workbench-reasoning', object: 'model', created: now, owned_by: 'distragent', reasoning: true },
          { id: 'workbench-fast', object: 'model', created: now, owned_by: 'distragent' },
        ] : []),
        ...online.flatMap(p => {
          const list = [{ id: p.model, object: 'model', created: now, owned_by: p.id, gpu: p.gpu, vision: p.vision }];
          if (p.vision && p.model !== 'workbench-vision') {
            list.push({ id: 'workbench-vision', object: 'model', created: now, owned_by: p.id, gpu: p.gpu, vision: true });
          }
          return list;
        }),
      ];
      return sendJson(res, 200, { object: 'list', data });
    }

    if (req.method === 'POST' && pathname === '/v1/chat/completions') {
      const body = await readJsonBody(req);
      const reqModel = String(body.model || '').toLowerCase().trim();
      const isVision = hasImageContent(body) || reqModel.includes('vision');
      const tools = !!body.tools?.length;
      const isFastAlias = reqModel === 'workbench-fast';
      const isReasoningAlias = reqModel === 'workbench-reasoning' || reqModel === 'workbench-thinking';
      const task = isFastAlias ? 'chat' : isReasoningAlias ? 'complex' : classifyTask(body.messages, tools);
      const routingModel = (isFastAlias || isReasoningAlias) ? 'auto' : body.model;
      let target = await resolveTarget(routingModel, isVision, { task, tools: isFastAlias ? false : tools });
      const wantsThinking = isReasoningAlias ||
        (typeof body.reasoning_effort === 'string' && !['none', 'off', 'false'].includes(body.reasoning_effort.toLowerCase())) ||
        body.chat_template_kwargs?.enable_thinking === true;
      const upstreamBody = {
        ...body,
        model: target.model,
        chat_template_kwargs: { enable_thinking: wantsThinking, ...body.chat_template_kwargs },
      };
      const proxyAbort = new AbortController();
      const onClientClose = () => proxyAbort.abort();
      res.on('close', onClientClose);
      const idleAbort = new AbortController();
      const proxyIdleMs = 120000;
      let proxyIdleTimer = null;
      let proxySlotMonitor = null;
      const resetProxyIdle = () => {
        if (proxyIdleTimer) clearTimeout(proxyIdleTimer);
        proxyIdleTimer = setTimeout(() => {
          idleAbort.abort(new Error(`Upstream model stalled with no output for ${Math.round(proxyIdleMs / 1000)}s`));
        }, proxyIdleMs);
      };
      try {
        const signal = AbortSignal.any([proxyAbort.signal, idleAbort.signal]);
        const auto = !body.model || ['auto', 'workbench-auto', 'workbench-reasoning', 'workbench-fast'].includes(reqModel);
        const exclude = [];
        let upstreamRes;
        while (true) {
          exclude.push(target.id);
          upstreamBody.model = target.model;
          let failure;
          if (proxySlotMonitor) { proxySlotMonitor.stop(); proxySlotMonitor = null; }
          resetProxyIdle();
          proxySlotMonitor = startSlotProgressMonitor({
            slotsUrl: `http://${target.host}:${target.port}/slots`,
            onActivity: resetProxyIdle,
          });
          try {
            upstreamRes = await fetch(`http://${target.host}:${target.port}/v1/chat/completions`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(upstreamBody),
              signal,
            });
            if (upstreamRes.status < 500 && ![408, 429].includes(upstreamRes.status)) break;
          } catch (error) { failure = error; }
          const alt = auto && !signal.aborted && exclude.length < config.nodes.length
            ? await resolveTarget('auto', isVision, { task, tools, exclude }).catch(() => null) : null;
          if (!alt) {
            if (failure) throw failure;
            break;
          }
          await upstreamRes?.body?.cancel().catch(() => {});
          upstreamRes = null;
          target = alt;
        }
        const headers = {
          'Content-Type': upstreamRes.headers.get('content-type') || 'application/json',
          'Access-Control-Allow-Origin': '*',
          'X-Workbench-Node': target.id,
          'X-Workbench-GPU': target.gpu,
        };
        if (body.stream) { headers['Cache-Control'] = 'no-cache'; headers['Connection'] = 'keep-alive'; }
        res.writeHead(upstreamRes.status, headers);
        if (body.stream && upstreamRes.ok) {
          await forwardStream(upstreamRes.body, chunk => {
            if (proxySlotMonitor) { proxySlotMonitor.stop(); proxySlotMonitor = null; }
            resetProxyIdle();
            res.write(chunk);
          });
        } else if (upstreamRes.body) {
          for await (const chunk of upstreamRes.body) {
            if (proxySlotMonitor) { proxySlotMonitor.stop(); proxySlotMonitor = null; }
            resetProxyIdle();
            if (res.writableEnded || proxyAbort.signal.aborted) break;
            res.write(chunk);
          }
        }
        if (!res.writableEnded) res.end();
      } catch (proxyErr) {
        if (!proxyAbort.signal.aborted && !res.headersSent) {
          sendJson(res, 502, { error: proxyErr.message });
        } else if (!res.writableEnded && !proxyAbort.signal.aborted) {
          if (body.stream) res.end('\n\ndata: {"error":{"message":"Upstream stream interrupted"}}\n\n');
          else res.destroy();
        }
      } finally {
        if (proxySlotMonitor) { proxySlotMonitor.stop(); proxySlotMonitor = null; }
        if (proxyIdleTimer) clearTimeout(proxyIdleTimer);
        res.off('close', onClientClose);
      }
      return;
    }

    // ---- Static React SPA Serving (dist/) ----
    const safeRel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    let filePath = path.join(DIST_DIR, safeRel);
    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      filePath = path.join(DIST_DIR, 'index.html');
    }
    if (fs.existsSync(filePath)) {
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME[ext] || 'application/octet-stream',
        'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=31536000',
      });
      res.end(fs.readFileSync(filePath));
      return;
    }

    sendJson(res, 404, { error: 'Dist build missing. Run `npm run build` first.' });
  } catch (err) {
    sendJson(res, 500, { error: err.message });
  }
});

server.requestTimeout = 0;
server.keepAliveTimeout = 65000;
server.headersTimeout = 70000;

server.listen(PORT, HOST, () => {
  setInterval(() => void clusterManager.refreshDevices().catch(() => {}), 15000).unref();
  void openCode.ensureStarted()
    .then((info) => console.log(`  OpenCode:   ${info.url} (ready)`))
    .catch((err) => console.warn(`  OpenCode:   deferred startup (${err.message})`));
  console.log(`Distragent listening on http://${HOST}:${PORT}`);
  console.log(`  Web UI:     http://${HOST}:${PORT}/`);
  console.log(`  OpenAI API: http://${HOST}:${PORT}/v1/chat/completions`);
  console.log(`  A2A Cards:  http://${HOST}:${PORT}/.well-known/agent.json`);
});
