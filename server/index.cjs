// server/index.cjs — Distragent Unified Server (:18000)
// Serves:
//   - Built React SPA (dist/) with Open WebUI-inspired design + Kanban + Sub-Agents + Vision + Browser
//   - Secure local + remote HTTPS authentication (server/auth.cjs)
//   - OpenAI-compatible 3-GPU Router (/v1/chat/completions, /v1/models) & A2A Agent Cards (/.well-known/agent.json)
//   - Full Kanban board CRUD + live sub-agent runner + SSE event stream (/api/kanban, /api/chats, /api/events)
//   - Repo Map, Snapshots (/undo), Screenshots Gallery, and 1-click Vision QA

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const auth = require('./auth.cjs');
const voice = require('./voice.cjs');
const { handleAgentChatStream } = require('./agent-chat.cjs');
const { buildRepoMap, createCheckpoint, listCheckpoints, undoCheckpoint } = require('./engine/Repo-Map.cjs');
const { visionInspect } = require('./engine/Vision-Tool.cjs');
const { verifyProject } = require('./engine/Verify-Project.cjs');
const skills = require('./skills.cjs');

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

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(SHOTS_DIR, { recursive: true });

const config = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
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

// ---- Persistent Kanban Cards & Chat History ----
let cards = [];
let chats = [];
let projects = [];
let personalization = {};
const activeProcs = new Map(); // cardId -> ChildProcess
const sseClients = new Set();

function loadJson(file, fallback) {
  try { return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : fallback; }
  catch { return fallback; }
}
function saveCards() {
  try {
    const trimmed = cards.slice(0, 80).map(c => ({ ...c, logs: (c.logs || []).slice(-500) }));
    fs.writeFileSync(CARDS_FILE, JSON.stringify(trimmed, null, 2), 'utf8');
  } catch {}
}
function saveChats() {
  try { fs.writeFileSync(CHATS_FILE, JSON.stringify(chats.slice(0, 50), null, 2), 'utf8'); }
  catch {}
}
function saveProjects() {
  try { fs.writeFileSync(PROJECTS_FILE, JSON.stringify(projects, null, 2), 'utf8'); }
  catch {}
}
function savePersonalization() {
  try { fs.writeFileSync(PERSONALIZATION_FILE, JSON.stringify(personalization, null, 2), 'utf8'); }
  catch {}
}

cards = loadJson(CARDS_FILE, [
  {
    id: 'card_welcome',
    title: 'Verify 3-GPU racing-game test suite',
    prompt: 'Run the 16-check Playwright verification suite on C:\\Users\\pickl\\racing-game and report status.',
    column: 'backlog', // backlog | running | review | done
    mode: 'test',      // swarm | coder | browse | test
    node: 'main',
    nodes: ['main'],
    cwd: config.defaultWorkspace,
    files: [],
    noThink: true,
    worktree: true,
    headed: false,
    status: 'idle',
    createdAt: new Date().toISOString(),
    startedAt: null,
    endedAt: null,
    durationSec: null,
    exitCode: null,
    screenshots: [],
    logs: [],
  },
]);
for (const c of cards) {
  if (c.status === 'running') { c.status = 'interrupted'; c.column = 'review'; }
}
saveCards();
chats = loadJson(CHATS_FILE, []);
projects = loadJson(PROJECTS_FILE, [
  { id: 'proj_racing', name: 'racing-game', path: config.defaultWorkspace, description: '3D Three.js arcade racing game', createdAt: new Date().toISOString() },
  { id: 'proj_distragent', name: 'Distragent', path: ROOT_DIR, description: 'Distributed local AI syndicate app', createdAt: new Date().toISOString() },
]);
saveProjects();
personalization = loadJson(PERSONALIZATION_FILE, {
  enabled: true,
  nickname: '',
  aboutUser: 'I build local AI systems and games on a 3-GPU Windows/Ubuntu cluster.',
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

function stripAnsi(s) { return String(s || '').replace(/\x1b\[[0-9;]*m/g, ''); }

function classifyChannel(line, fallback) {
  const m = line.match(/^\[(MAIN|DELL|LAPTOP|SWARM|SYNDICATE|VERIFY|VISION|AUTO-HEAL)\]/i);
  if (m) return m[1].toUpperCase();
  if (/^--- Turn \d+.*\[MAIN/i.test(line)) return 'MAIN';
  if (/^--- Turn \d+.*\[DELL/i.test(line)) return 'DELL';
  if (/^--- Turn \d+.*\[LAPTOP/i.test(line)) return 'LAPTOP';
  return (fallback || 'SYSTEM').toUpperCase();
}

function appendCardLog(card, rawLine, fallback) {
  const clean = stripAnsi(rawLine).replace(/\r/g, '');
  if (!clean.trim()) return;
  const entry = { ts: new Date().toLocaleTimeString(), ch: classifyChannel(clean, fallback), text: clean };
  card.logs.push(entry);
  if (card.logs.length > 600) card.logs.shift();
  const pngMatch = clean.match(/([A-Za-z]:[\\/][^\s"'`<>]+\.png)/i);
  if (pngMatch && fs.existsSync(pngMatch[1]) && !card.screenshots.includes(pngMatch[1])) {
    card.screenshots.push(pngMatch[1]);
  }
  broadcast('log', { cardId: card.id, entry, screenshots: card.screenshots });
}

function buildWorkerEnv() {
  const extraDirs = skills.getExtraToolPaths();
  const curPath = process.env.PATH || process.env.Path || '';
  const merged = [...new Set([...extraDirs, ...curPath.split(';').filter(Boolean)])].join(';');
  return { ...process.env, PATH: merged, Path: merged };
}

function summarizeCardOutcome(card, exitCode) {
  const texts = (card.logs || []).map((l) => l.text || '');
  if (exitCode === 0) {
    const tail = texts.slice(-6).reverse().find((t) => t && !t.startsWith('===') && !t.startsWith('---') && !t.startsWith('  ['));
    const healNote = card.retryCount > 0 ? ` (auto-healed on retry ${card.retryCount})` : '';
    return (tail ? tail.slice(0, 170) : 'Completed cleanly (exit 0).') + healNote;
  }
  const hitMax = texts.some((t) => /DONE in \d+ turns/i.test(t) || /Turn \d+\/\d+/i.test(t) && texts.slice(-4).some(x => /DONE in/i.test(x)));
  const errLine = [...texts].reverse().find((t) => /EXIT [1-9]|Error:|failed|not recognized|Exception|cannot find|HTTP 5\d\d/i.test(t));
  if (hitMax && errLine) {
    return `Reached max turns (exit ${exitCode}). Last error: ${errLine.replace(/^\s*<=\s*/, '').slice(0, 160)}`;
  }
  if (hitMax) return `Reached max turns without final completion (exit ${exitCode}).`;
  if (errLine) return `Exit ${exitCode}: ${errLine.replace(/^\s*<=\s*/, '').slice(0, 180)}`;
  return `Worker exited with code ${exitCode}. Inspect logs below for details.`;
}

async function pickAlternateNode(currentNode) {
  const probes = await Promise.all(Object.values(NODES).map(probeNode));
  const cur = String(currentNode || '').toLowerCase();
  const others = probes
    .filter((p) => p.online && p.id !== cur)
    .sort((a, b) => (a.busy - b.busy) || (a.priority - b.priority));
  return others[0]?.id || cur || 'main';
}

async function planAutoHealRetry(card, exitCode) {
  const nextAttempt = (card.retryCount || 0) + 1;
  const texts = (card.logs || []).map((l) => l.text || '');
  const recentWindow = texts.slice(-30).join('\n');

  const hitMaxTurns = /DONE in \d+ turns|maxTurns|Turn (18\/18|24\/24|28\/28)/i.test(recentWindow);
  const hitTokenOrThink = /budget reached|max_tokens|context length|exceeds the available context|finish=length/i.test(recentWindow);
  const hitGpuOrHttp = /HTTP 5\d\d|ECONNREFUSED|fetch failed|Failed to parse tool call|socket hang up|ETIMEDOUT|timeout/i.test(recentWindow);
  const lastErr = [...texts].reverse().find((t) => /EXIT [1-9]|Error:|failed|Exception|HTTP 5\d\d|not found/i.test(t)) || `exit code ${exitCode}`;

  const progressTail = texts
    .filter((t) => t && !/^\s*\[think\]/i.test(t) && !/^\s*\[(?:main|dell|laptop)\s+:/i.test(t))
    .slice(-10)
    .map((t) => t.slice(0, 180))
    .join('\n');

  let category = 'execution_error';
  let overrideNode = card.node || 'auto';
  let overrideNoThink = true; // Fast direct-act mode avoids reasoning stalls on retry
  let overrideMaxTurns = 28;
  let strategyLabel = 'fast direct-act mode';
  let guidance = '';

  if (hitGpuOrHttp) {
    category = 'gpu_or_http_error';
    overrideNode = await pickAlternateNode(card.node);
    strategyLabel = `failover to ${overrideNode.toUpperCase()} (fast mode)`;
    guidance = `Previous attempt hit a GPU/network/JSON error (${lastErr.slice(0, 140)}). You have been failed over to ${overrideNode.toUpperCase()} in fast mode. Inspect current files on disk, finish the remaining changes cleanly with concise tool calls, verify syntax with node --check, and stop.`;
  } else if (hitMaxTurns || hitTokenOrThink) {
    category = hitTokenOrThink ? 'token_limit' : 'max_turns';
    if (nextAttempt >= 2) {
      overrideNode = await pickAlternateNode(card.node);
      strategyLabel = `failover to ${overrideNode.toUpperCase()} (fast direct-act)`;
    } else {
      strategyLabel = 'fast direct-act mode (maxTurns=28)';
    }
    guidance = 'Previous attempt ran out of turns/tokens while analyzing. Do NOT re-read already-inspected files. Pick up directly from your previous progress below, complete the exact original task concisely, and stop.';
  } else {
    category = 'execution_error';
    if (nextAttempt >= 2) {
      overrideNode = await pickAlternateNode(card.node);
      strategyLabel = `alternate GPU ${overrideNode.toUpperCase()} (targeted fix)`;
    } else {
      strategyLabel = 'targeted retry (fast mode)';
    }
    guidance = `Previous attempt exited with error: ${lastErr.slice(0, 180)}. Fix that root issue directly, verify with node --check, and conclude cleanly.`;
  }

  const basePrompt = card.originalPrompt || card.prompt;
  const nextPrompt = [
    `[AUTO-HEAL RETRY ${nextAttempt}/${card.maxRetries ?? 2} — reason: ${category}]`,
    guidance,
    progressTail ? `\nRecent progress from previous attempt:\n${progressTail}` : '',
    `\nOriginal task:\n${basePrompt}`,
  ].filter(Boolean).join('\n');

  return {
    category,
    nextAttempt,
    overrideNode,
    overrideNoThink,
    overrideMaxTurns,
    strategyLabel,
    nextPrompt,
  };
}

function runCard(card, retryOpts = null) {
  if (activeProcs.has(card.id)) return card;
  const isRetry = !!retryOpts?.isRetry;
  const targetCwd = card.cwd && fs.existsSync(card.cwd) ? path.resolve(card.cwd) : config.defaultWorkspace;
  card.cwd = targetCwd;
  card.column = 'running';
  card.status = 'running';
  if (!isRetry) {
    card.originalPrompt = card.originalPrompt || card.prompt;
    card.startedAt = new Date().toISOString();
    card.retryCount = 0;
    card.maxRetries = card.mode === 'test' ? 0 : (card.maxRetries ?? 2);
    card.retryStrategy = null;
    card.failureReason = null;
    card.summary = null;
    card.logs = [];
  }
  card.endedAt = null;
  card.durationSec = null;
  card.exitCode = null;
  const activeNode = retryOpts?.overrideNode || card.node || 'auto';
  const activeNoThink = retryOpts?.overrideNoThink !== undefined ? retryOpts.overrideNoThink : (card.noThink === true);
  const activeMaxTurns = retryOpts?.overrideMaxTurns || card.maxTurns || 24;
  const activePrompt = retryOpts?.nextPrompt || card.originalPrompt || card.prompt;
  if (retryOpts?.overrideNode && card.mode !== 'swarm') {
    card.node = retryOpts.overrideNode;
  }
  card.nodes = card.mode === 'swarm' ? ['main', 'dell', 'laptop'] : [activeNode];
  saveCards();
  broadcast('card', card);

  const originStartMs = card.startedAt ? new Date(card.startedAt).getTime() : Date.now();
  const engineDir = path.join(__dirname, 'engine');
  let scriptPath = path.join(engineDir, 'Local-Coder.cjs');
  let spawnArgs = [];

  if (card.mode === 'test') {
    const legacyTest = 'C:\\Users\\pickl\\Documents\\Codex\\2026-12-25\\so-here-s-what-i-ve-2\\outputs\\Test-RacingGame.cjs';
    scriptPath = fs.existsSync(legacyTest) ? legacyTest : path.join(targetCwd, 'Test-RacingGame-Playwright.cjs');
    spawnArgs = ['--root', targetCwd];
  } else if (card.mode === 'swarm') {
    scriptPath = path.join(engineDir, 'Workbench-CLI.cjs');
    spawnArgs = ['--cwd', targetCwd];
    if (activeNoThink) spawnArgs.push('--no-think'); else spawnArgs.push('--think');
    if (card.worktree === false) spawnArgs.push('--no-worktree');
    spawnArgs.push(`/swarm ${activePrompt}`);
  } else if (card.mode === 'browse') {
    scriptPath = path.join(engineDir, 'Local-Coder.cjs');
    spawnArgs = ['--node', activeNode === 'auto' ? 'main' : activeNode, '--cwd', targetCwd, '--max-turns', String(activeMaxTurns), '--browser', '--router'];
    if (card.headed) spawnArgs.push('--headed');
    if (activeNoThink) spawnArgs.push('--no-think');
    spawnArgs.push(`Use browser_open, browser_snapshot, browser_act, browser_screenshot, and vision_inspect as needed to complete this web task, then browser_close when done:\n${activePrompt}`);
  } else {
    if (!isRetry) { try { createCheckpoint(targetCwd, 'distragent'); } catch {} }
    scriptPath = path.join(engineDir, 'Local-Coder.cjs');
    spawnArgs = ['--node', activeNode, '--cwd', targetCwd, '--max-turns', String(activeMaxTurns), '--router'];
    if (activeNoThink) spawnArgs.push('--no-think');
    if (card.headed) spawnArgs.push('--headed');
    if (card.files && card.files.length > 0) {
      spawnArgs.push('--files', card.files.join(','));
      spawnArgs.push('--allowed-files', card.files.join(','));
    }
    spawnArgs.push(activePrompt);
  }

  const child = spawn(process.execPath, [scriptPath, ...spawnArgs], {
    cwd: targetCwd,
    env: buildWorkerEnv(),
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  activeProcs.set(card.id, child);

  let outBuf = '';
  const handleData = (chunk) => {
    outBuf += chunk.toString('utf8');
    const lines = outBuf.split('\n');
    outBuf = lines.pop() || '';
    for (const ln of lines) appendCardLog(card, ln, card.mode === 'swarm' ? 'SYNDICATE' : activeNode);
  };
  child.stdout.on('data', handleData);
  child.stderr.on('data', handleData);
  child.on('close', async (code) => {
    if (outBuf.trim()) appendCardLog(card, outBuf, card.mode === 'swarm' ? 'SYNDICATE' : activeNode);
    activeProcs.delete(card.id);
    let exitCode = code ?? 1;

    // Automatic post-edit syntax gate for coder cards: if a worker exited 0 with broken JS syntax, treat as failure so Auto-Heal fixes it!
    if (card.status === 'running' && exitCode === 0 && card.mode === 'coder' && Array.isArray(card.files) && card.files.length > 0) {
      const { execSync } = require('node:child_process');
      for (const rel of card.files) {
        if (!/\.(?:js|cjs|mjs)$/i.test(rel)) continue;
        const fp = path.resolve(targetCwd, rel);
        if (!fs.existsSync(fp)) continue;
        try {
          execSync(`"${process.execPath}" --check "${fp}"`, { cwd: targetCwd, env: buildWorkerEnv(), timeout: 8000, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
        } catch (synErr) {
          const msg = (synErr.stderr || synErr.stdout || synErr.message || '').toString().trim().slice(0, 300);
          appendCardLog(card, `[VERIFY] Syntax error detected in ${rel}: ${msg}`, 'VERIFY');
          exitCode = 1;
          break;
        }
      }
    }

    // Auto-Heal: if worker failed unexpectedly (not manually cancelled) and retries remain, adapt strategy & continue!
    const maxRetries = card.maxRetries ?? (card.mode === 'test' ? 0 : 2);
    if (card.status === 'running' && exitCode !== 0 && card.mode !== 'test' && (card.retryCount || 0) < maxRetries) {
      try {
        const plan = await planAutoHealRetry(card, exitCode);
        // Re-check card wasn't cancelled while planning
        if (card.status === 'running') {
          card.retryCount = plan.nextAttempt;
          card.retryStrategy = `${plan.category} → ${plan.strategyLabel}`;
          appendCardLog(
            card,
            `[AUTO-HEAL] Attempt ${plan.nextAttempt}/${maxRetries} (${plan.category}): switching to ${plan.strategyLabel}…`,
            'AUTO-HEAL'
          );
          saveCards();
          broadcast('card', card);
          setTimeout(() => {
            if (card.status === 'running' && !activeProcs.has(card.id)) {
              runCard(card, {
                isRetry: true,
                nextPrompt: plan.nextPrompt,
                overrideNode: plan.overrideNode,
                overrideNoThink: plan.overrideNoThink,
                overrideMaxTurns: plan.overrideMaxTurns,
              });
            }
          }, 1200);
          return;
        }
      } catch (healErr) {
        appendCardLog(card, `[AUTO-HEAL] Retry planner error: ${healErr.message}`, 'AUTO-HEAL');
      }
    }

    card.exitCode = exitCode;
    card.endedAt = new Date().toISOString();
    card.durationSec = Number(((Date.now() - originStartMs) / 1000).toFixed(1));
    if (card.status === 'running') {
      card.status = exitCode === 0 ? 'done' : 'failed';
      card.column = exitCode === 0 ? 'done' : 'review';
      card.failureReason = exitCode === 0 ? null : summarizeCardOutcome(card, card.exitCode);
      card.summary = exitCode === 0 ? summarizeCardOutcome(card, 0) : null;
    }
    saveCards();
    broadcast('card', card);
  });

  return card;
}

function createAndRunCard(b = {}) {
  const mode = b.mode || 'swarm';
  const node = b.node || (mode === 'swarm' ? 'auto' : 'main');
  const card = {
    id: 'card_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 5),
    title: String(b.title || b.prompt || 'Untitled Task').slice(0, 80),
    prompt: String(b.prompt || b.title || '').trim(),
    column: b.column || 'backlog',
    mode,
    node,
    nodes: mode === 'swarm' ? ['main', 'dell', 'laptop'] : [node],
    cwd: b.cwd && fs.existsSync(b.cwd) ? path.resolve(b.cwd) : config.defaultWorkspace,
    files: Array.isArray(b.files) ? b.files : [],
    noThink: b.noThink === true,
    maxTurns: b.maxTurns ? Number(b.maxTurns) : null,
    maxRetries: b.maxRetries != null ? Number(b.maxRetries) : (mode === 'test' ? 0 : 2),
    worktree: b.worktree !== false,
    headed: !!b.headed,
    status: 'idle',
    createdAt: new Date().toISOString(),
    startedAt: null,
    endedAt: null,
    durationSec: null,
    exitCode: null,
    screenshots: [],
    logs: [],
  };
  cards.unshift(card);
  saveCards();
  broadcast('card', card);
  if (b.runNow) runCard(card);
  return card;
}

async function getClusterSnapshot(includeRecentCards = true) {
  const probes = await Promise.all(Object.values(NODES).map(probeNode));
  const nodes = probes.map(p => ({
    id: p.id,
    gpu: p.gpu,
    model: p.vision ? 'workbench-vision' : p.model,
    status: !p.online ? 'offline' : (p.busy ? 'busy' : 'idle'),
    pingMs: p.pingMs,
    vision: !!p.vision,
  }));
  const recentCards = includeRecentCards
    ? cards.slice(0, 10).map(c => ({
        id: c.id,
        title: c.title,
        mode: c.mode,
        node: c.node,
        nodes: c.nodes,
        status: c.status,
        column: c.column,
        files: c.files,
        durationSec: c.durationSec,
        lastLogs: (c.logs || []).slice(-3).map(l => `[${l.ch}] ${l.text.slice(0, 140)}`),
      }))
    : undefined;
  return { nodes, activeWorkers: activeProcs.size, recentCards };
}

// ---- GPU Probing & OpenAI Routing ----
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
        const s0 = Array.isArray(slots) ? slots[0] : slots;
        busy = !!s0?.is_processing;
        slotInfo = {
          is_processing: busy,
          n_ctx: s0?.n_ctx || null,
          n_decoded: s0?.next_token?.[0]?.n_decoded ?? s0?.n_decoded ?? 0,
        };
      }
    } catch {}
    let supportsVision = node.vision;
    try {
      const p = await fetch(`${base}/props`, { signal: AbortSignal.timeout(1000) });
      if (p.ok) {
        const props = await p.json();
        if (props?.modalities && typeof props.modalities.vision === 'boolean') supportsVision = props.modalities.vision;
      }
    } catch {}
    return { ...node, online: true, busy, vision: supportsVision, pingMs: Date.now() - t0, slots: slotInfo };
  } catch {
    return { ...node, online: false, busy: false, pingMs: null, slots: null };
  }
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

async function resolveTarget(requestedModel, isVision) {
  const probes = await Promise.all(Object.values(NODES).map(probeNode));
  const byId = Object.fromEntries(probes.map(p => [p.id, p]));
  if (isVision) {
    const vNodes = probes.filter(p => p.online && p.vision);
    if (vNodes.length > 0) return vNodes.find(p => !p.busy) || vNodes[0];
    if (byId.laptop?.online) return byId.laptop;
    throw new Error('No vision-capable local GPU node is online.');
  }
  const req = String(requestedModel || 'auto').toLowerCase().trim();
  if (req && req !== 'auto' && req !== 'workbench-auto') {
    const exact = probes.find(p => (p.aliases || []).includes(req) || p.id === req || p.model === req);
    if (exact && exact.online) return exact;
    const fb = probes.filter(p => p.online).sort((a, b) => (a.busy - b.busy) || (a.priority - b.priority))[0];
    if (fb) return fb;
    throw new Error(`Requested model "${requestedModel}" is offline.`);
  }
  const online = probes.filter(p => p.online).sort((a, b) => (a.busy - b.busy) || (a.priority - b.priority));
  if (!online.length) throw new Error('All local GPU nodes are offline.');
  return online[0];
}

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

function isAuthorized(req) {
  const remote = auth.isRemoteRequest(req);
  if (!remote && config.allowLocalhostBypass !== false) return true;
  if (auth.verifySessionCookie(req)) return true;
  return false;
}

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
    // ---- Auth Endpoints (Always Accessible) ----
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
      const ok = auth.verifyCredentials(username, password, ip);
      if (!ok) return sendJson(res, 401, { error: 'Invalid username or password.' });
      const token = auth.signSession(username || 'admin');
      const isHttps = req.headers['x-forwarded-proto'] === 'https';
      return sendJson(res, 200, { ok: true, username }, { 'Set-Cookie': auth.makeCookieHeader(token, isHttps) });
    }
    if (req.method === 'POST' && pathname === '/api/auth/logout') {
      return sendJson(res, 200, { ok: true }, { 'Set-Cookie': auth.makeCookieHeader('', false, true) });
    }

    // ---- Health Endpoint (safe summary) ----
    if (req.method === 'GET' && pathname === '/health') {
      const probes = await Promise.all(Object.values(NODES).map(probeNode));
      const onlineCount = probes.filter(p => p.online).length;
      return sendJson(res, onlineCount > 0 ? 200 : 503, {
        status: onlineCount > 0 ? 'ok' : 'offline',
        app: 'Distragent',
        port: PORT,
        onlineNodes: onlineCount,
        totalNodes: probes.length,
        activeTasks: activeProcs.size,
      });
    }

    // ---- Gate all /api/*, /v1/*, /agents behind Auth when accessed remotely ----
    const isApi = pathname.startsWith('/api/') || pathname.startsWith('/v1/') || pathname === '/agents' || pathname === '/.well-known/agent.json';
    if (isApi && !isAuthorized(req)) {
      return sendJson(res, 401, { error: 'Authentication required for remote access.' });
    }

    // ---- SSE Live Stream ----
    if (req.method === 'GET' && pathname === '/api/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
      });
      res.write(`event: hello\ndata: ${JSON.stringify({ ok: true })}\n\n`);
      sseClients.add(res);
      req.on('close', () => sseClients.delete(res));
      return;
    }

    // ---- Kanban Board CRUD + Run/Cancel ----
    if (req.method === 'GET' && pathname === '/api/kanban') {
      return sendJson(res, 200, { cards });
    }
    if (req.method === 'POST' && pathname === '/api/kanban') {
      const b = await readJsonBody(req);
      const card = createAndRunCard(b);
      return sendJson(res, 200, { card });
    }
    if (req.method === 'PATCH' && pathname.startsWith('/api/kanban/')) {
      const id = pathname.split('/')[3];
      const card = cards.find(c => c.id === id);
      if (!card) return sendJson(res, 404, { error: 'Card not found' });
      const b = await readJsonBody(req);
      for (const k of ['title', 'prompt', 'column', 'mode', 'node', 'cwd', 'files', 'noThink', 'worktree', 'headed']) {
        if (b[k] !== undefined) card[k] = b[k];
      }
      if (b.column === 'done' && card.status !== 'running') card.status = 'done';
      saveCards();
      broadcast('card', card);
      return sendJson(res, 200, { card });
    }
    if (req.method === 'POST' && pathname.startsWith('/api/kanban/') && pathname.endsWith('/run')) {
      const id = pathname.split('/')[3];
      const card = cards.find(c => c.id === id);
      if (!card) return sendJson(res, 404, { error: 'Card not found' });
      runCard(card);
      return sendJson(res, 200, { card });
    }
    if (req.method === 'POST' && pathname.startsWith('/api/kanban/') && pathname.endsWith('/cancel')) {
      const id = pathname.split('/')[3];
      const proc = activeProcs.get(id);
      const card = cards.find(c => c.id === id);
      if (proc) { try { proc.kill('SIGKILL'); } catch {} activeProcs.delete(id); }
      if (card) {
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
      const proc = activeProcs.get(id);
      if (proc) { try { proc.kill('SIGKILL'); } catch {} activeProcs.delete(id); }
      cards = cards.filter(c => c.id !== id);
      saveCards();
      broadcast('card_deleted', { id });
      return sendJson(res, 200, { ok: true });
    }

    // ---- Projects (Antigravity-style Workspace Folders) ----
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
    // ---- Virtual Folder Explorer (works remotely on Mobile/Web & Desktop!) ----
    if (req.method === 'GET' && pathname === '/api/fs/list') {
      const os = require('node:os');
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
        if (!e.isDirectory()) continue;
        if (e.name.startsWith('$') || e.name === 'System Volume Information' || e.name === 'Recovery') continue;
        const full = path.join(target, e.name);
        let hasGit = false, hasPkg = false;
        try {
          hasGit = fs.existsSync(path.join(full, '.git'));
          hasPkg = fs.existsSync(path.join(full, 'package.json'));
        } catch {}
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

      return sendJson(res, 200, {
        currentPath: target,
        parentPath: parent !== target ? parent : null,
        quickRoots,
        folders: folders.slice(0, 250),
      });
    }

    if (req.method === 'POST' && pathname === '/api/fs/mkdir') {
      const b = await readJsonBody(req);
      const parentPath = path.resolve(String(b.parentPath || '').trim() || require('node:os').homedir());
      const rawName = String(b.name || '').trim();
      if (!rawName || /[<>:"/\\|?*]/.test(rawName) || rawName === '.' || rawName === '..') {
        return sendJson(res, 400, { error: 'Invalid folder name.' });
      }
      if (!fs.existsSync(parentPath) || !fs.statSync(parentPath).isDirectory()) {
        return sendJson(res, 404, { error: `Parent folder not found: ${parentPath}` });
      }
      const created = path.join(parentPath, rawName);
      if (!created.toLowerCase().startsWith(parentPath.toLowerCase())) {
        return sendJson(res, 400, { error: 'Invalid folder path.' });
      }
      fs.mkdirSync(created, { recursive: true });
      return sendJson(res, 200, { ok: true, path: created, name: rawName });
    }

    if (req.method === 'POST' && pathname === '/api/projects/pick-folder') {
      if (auth.isRemoteRequest(req)) {
        return sendJson(res, 400, { error: 'Folder picker dialog is only available on the local desktop. Enter the folder path manually when remote.' });
      }
      const { execFileSync } = require('node:child_process');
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
      const target = path.resolve(cwd, rel);
      const allowedRoots = [
        path.resolve(config.defaultWorkspace).toLowerCase(),
        ROOT_DIR.toLowerCase(),
        ...projects.map(p => path.resolve(p.path).toLowerCase()),
      ];
      const insideAllowed = allowedRoots.some(r => target.toLowerCase().startsWith(r + path.sep) || target.toLowerCase() === r);
      if (!insideAllowed || !target.toLowerCase().startsWith(cwd.toLowerCase()) || !fs.existsSync(target) || fs.statSync(target).isDirectory()) {
        return sendJson(res, 404, { error: 'Media file not found in project.' });
      }
      const ext = path.extname(target).toLowerCase();
      const mime = MIME[ext] || 'application/octet-stream';
      const stat = fs.statSync(target);
      const range = req.headers.range;
      if (range && /^bytes=\d*-\d*$/.test(range)) {
        const [sStr, eStr] = range.replace('bytes=', '').split('-');
        const start = sStr ? parseInt(sStr, 10) : 0;
        const end = eStr ? Math.min(stat.size - 1, parseInt(eStr, 10)) : stat.size - 1;
        if (start > end || start >= stat.size) {
          res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
          res.end();
          return;
        }
        res.writeHead(206, {
          'Content-Type': mime,
          'Content-Range': `bytes ${start}-${end}/${stat.size}`,
          'Accept-Ranges': 'bytes',
          'Content-Length': (end - start) + 1,
          'Cache-Control': 'no-cache',
        });
        fs.createReadStream(target, { start, end }).pipe(res);
        return;
      }
      res.writeHead(200, {
        'Content-Type': mime,
        'Content-Length': stat.size,
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'no-cache',
      });
      fs.createReadStream(target).pipe(res);
      return;
    }

    if (req.method === 'GET' && pathname === '/api/file-content') {
      const cwd = path.resolve(parsedUrl.searchParams.get('cwd') || config.defaultWorkspace);
      const rel = String(parsedUrl.searchParams.get('rel') || '').trim();
      const target = path.resolve(cwd, rel);
      if (!target.toLowerCase().startsWith(cwd.toLowerCase()) || !fs.existsSync(target) || fs.statSync(target).isDirectory()) {
        return sendJson(res, 404, { error: 'File not found in project.' });
      }
      const raw = fs.readFileSync(target, 'utf8');
      return sendJson(res, 200, { rel, content: raw.slice(0, 24000), truncated: raw.length > 24000 });
    }

    // ---- Chat Threads Persistence ----
    if (req.method === 'GET' && pathname === '/api/chats') {
      return sendJson(res, 200, { chats });
    }
    if (req.method === 'POST' && pathname === '/api/chats') {
      const chat = await readJsonBody(req);
      const idx = chats.findIndex(c => c.id === chat.id);
      if (idx >= 0) chats[idx] = chat; else chats.unshift(chat);
      saveChats();
      return sendJson(res, 200, { ok: true, chat });
    }
    if (req.method === 'DELETE' && pathname.startsWith('/api/chats/')) {
      const id = pathname.split('/')[3];
      chats = chats.filter(c => c.id !== id);
      saveChats();
      return sendJson(res, 200, { ok: true });
    }

    // ---- Repo Map, Snapshots, Screenshots, Vision ----
    if (req.method === 'GET' && pathname === '/api/repo-map') {
      const cwd = parsedUrl.searchParams.get('cwd') || config.defaultWorkspace;
      if (!fs.existsSync(cwd)) return sendJson(res, 404, { error: 'Directory not found: ' + cwd });
      const text = buildRepoMap(cwd, 4500);
      const files = text.split('\n').slice(1).map(ln => {
        const m = ln.match(/^- ([^\s]+) \(([^)]+)\)(?: -> exports: (.+))?$/);
        return m ? { rel: m[1], size: m[2], exports: m[3] || '' } : { rel: ln, size: '', exports: '' };
      });
      return sendJson(res, 200, { cwd, files });
    }
    if (req.method === 'GET' && pathname === '/api/snapshots') {
      const cwd = parsedUrl.searchParams.get('cwd') || config.defaultWorkspace;
      return sendJson(res, 200, { cwd, snapshots: listCheckpoints(cwd) });
    }
    if (req.method === 'POST' && pathname === '/api/snapshots/undo') {
      const b = await readJsonBody(req);
      const result = undoCheckpoint(b.cwd || config.defaultWorkspace, b.id || null);
      return sendJson(res, 200, { ok: true, ...result });
    }
    if (req.method === 'GET' && pathname === '/api/screenshots') {
      return sendJson(res, 200, { screenshots: listScreenshots() });
    }
    if (req.method === 'GET' && pathname === '/api/image') {
      const fp = parsedUrl.searchParams.get('path') || '';
      const resolved = path.resolve(fp);
      const allowed = [DATA_DIR.toLowerCase(), LEGACY_WORK.toLowerCase(), path.resolve('C:\\Users\\pickl\\.gemini\\antigravity\\brain').toLowerCase()];
      if (!allowed.some(r => resolved.toLowerCase().startsWith(r)) || !fs.existsSync(resolved)) {
        return sendJson(res, 404, { error: 'Image not accessible' });
      }
      const ext = path.extname(resolved).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'image/png', 'Cache-Control': 'no-cache' });
      res.end(fs.readFileSync(resolved));
      return;
    }
    if (req.method === 'POST' && pathname === '/api/vision') {
      const b = await readJsonBody(req);
      const r = await visionInspect({
        imagePath: b.imagePath,
        prompt: b.prompt || 'Describe what is visible and list any visual bugs, layout overlaps, or clipping issues.',
        jsonMode: !!b.jsonMode,
        cwd: b.cwd || config.defaultWorkspace,
      });
      return sendJson(res, 200, r);
    }

    // ---- 100% Local Voice (Laptop CUDA GPU primary + Main CPU fallback) ----
    if (req.method === 'GET' && pathname === '/api/voice/status') {
      return sendJson(res, 200, await voice.getVoiceStatus());
    }
    if (req.method === 'POST' && pathname === '/api/voice/stt') {
      const wavBuf = await readRawBody(req);
      if (!wavBuf || wavBuf.length < 100) return sendJson(res, 400, { error: 'Empty audio recording.' });
      const result = await voice.transcribeWavBuffer(wavBuf);
      return sendJson(res, 200, result);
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

    // ---- Skills & Installed Power-Tools Management ----
    if (req.method === 'GET' && pathname === '/api/skills') {
      return sendJson(res, 200, { skills: skills.listSkills(), tools: skills.getInstalledToolsStatus() });
    }
    if (req.method === 'POST' && pathname === '/api/skills') {
      const b = await readJsonBody(req);
      const list = skills.saveCustomSkill(b || {});
      return sendJson(res, 200, { ok: true, skills: list });
    }
    if (req.method === 'PATCH' && pathname.startsWith('/api/skills/')) {
      const id = decodeURIComponent(pathname.split('/')[3] || '');
      const b = await readJsonBody(req);
      const list = skills.setSkillEnabled(id, b?.enabled !== false);
      return sendJson(res, 200, { ok: true, skills: list });
    }

    // ---- GPT-Style Personalization Settings ----
    if (req.method === 'GET' && pathname === '/api/personalization') {
      return sendJson(res, 200, { personalization });
    }
    if (req.method === 'POST' && pathname === '/api/personalization') {
      const b = await readJsonBody(req);
      personalization = { ...personalization, ...b };
      savePersonalization();
      return sendJson(res, 200, { ok: true, personalization });
    }

    // ---- A2A Agent Cards & OpenAI-Compatible Proxy ----
    if (req.method === 'GET' && (pathname === '/.well-known/agent.json' || pathname === '/agents')) {
      const probes = await Promise.all(Object.values(NODES).map(probeNode));
      const agentCards = probes.map(p => ({
        name: p.name,
        hostLabel: p.hostLabel,
        id: p.id,
        protocol: 'a2a-local/1.0',
        endpoint: `http://${HOST}:${PORT}/v1/chat/completions`,
        directEndpoint: `http://${p.host}:${p.port}/v1`,
        model: p.vision ? 'workbench-vision' : p.model,
        aliases: p.aliases,
        gpu: p.gpu,
        capabilities: { streaming: true, tools: true, vision: p.vision, skills: p.capabilities },
        status: !p.online ? 'offline' : (p.busy ? 'busy' : 'idle'),
        pingMs: p.pingMs,
        slots: p.slots,
      }));
      if (pathname === '/.well-known/agent.json') {
        return sendJson(res, 200, {
          name: 'Distragent 3-GPU Syndicate',
          description: '100% local multi-GPU distributed AI agent cluster.',
          url: `http://${HOST}:${PORT}`,
          version: '1.0.0',
          agents: agentCards,
        });
      }
      return sendJson(res, 200, { agents: agentCards, activeTasks: activeProcs.size });
    }

    if (req.method === 'GET' && pathname === '/v1/models') {
      const probes = await Promise.all(Object.values(NODES).map(probeNode));
      const now = Math.floor(Date.now() / 1000);
      const data = [
        { id: 'workbench-auto', object: 'model', created: now, owned_by: 'distragent' },
        ...probes.filter(p => p.online).flatMap(p => {
          const list = [{ id: p.model, object: 'model', created: now, owned_by: p.id, gpu: p.gpu, vision: p.vision }];
          if (p.vision && p.model !== 'workbench-vision') {
            list.push({ id: 'workbench-vision', object: 'model', created: now, owned_by: p.id, gpu: p.gpu, vision: true });
          }
          return list;
        }),
      ];
      return sendJson(res, 200, { object: 'list', data });
    }

    if (req.method === 'POST' && pathname === '/api/chat/finalize-workers') {
      const b = await readJsonBody(req);
      const cardIds = Array.isArray(b.cardIds) ? b.cardIds : [];
      const matched = cardIds.map(id => cards.find(c => c.id === id)).filter(Boolean);

      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      const sendEv = (event, data) => {
        if (!res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      };

      try {
        const target = await resolveTarget(b.model || 'workbench-auto', false);
        const reports = matched.map(c => {
          const cleanLogs = (c.logs || [])
            .map(l => l.text || '')
            .filter(t => t && !/^\s*\[think\]/i.test(t) && !/^\s*\[main|dell|laptop\s+:/i.test(t))
            .slice(-16)
            .join('\n');
          return [
            `### Node: ${String(c.node || 'auto').toUpperCase()} — ${c.title}`,
            `- Card ID: ${c.id}`,
            `- Status: ${c.status} (exit ${c.exitCode ?? 'n/a'}, ${c.durationSec ?? '?'}s)`,
            `- Files: ${(c.files || []).join(', ') || 'unspecified'}`,
            c.failureReason ? `- Failure Reason: ${c.failureReason}` : (c.summary ? `- Summary: ${c.summary}` : ''),
            `- Recent Worker Output:\n${cleanLogs.slice(-1800) || '(no output)'}`,
          ].filter(Boolean).join('\n');
        }).join('\n\n');

        const dispatchedNodeNames = [...new Set(matched.map(c => String(c.node || 'auto').toUpperCase()))].join(', ');
        const verifyCwd = b.cwd && fs.existsSync(b.cwd) ? b.cwd : (matched[0]?.cwd || config.defaultWorkspace);
        let liveVerifyBlock = '';
        if (matched.some(c => c.mode === 'coder' || c.mode === 'swarm')) {
          try {
            const vr = verifyProject(verifyCwd);
            liveVerifyBlock = `\n\n### Automatic Post-Run Project Verification (${vr.kind})\n- Result: ${vr.ok ? 'PASS' : 'FAIL'}\n- Summary: ${vr.summary}\n- Details:\n${String(vr.details || '').slice(0, 1800)}`;
          } catch {}
        }

        const sys = [
          'You are Distragent, the lead orchestrator of a 3-GPU local cluster.',
          `All ${matched.length} delegated worker card(s) from this turn (${dispatchedNodeNames}) have now finished running.`,
          'Write a crisp, deterministic final wrap-up report for the user:',
          `1. Report ONLY on the ${matched.length} card(s) listed below (${dispatchedNodeNames}). NEVER say other cluster nodes "returned no output" or "failed" if they were not dispatched in this batch!`,
          '2. Summarize concretely what each listed card changed or verified based on its actual worker output.',
          '3. Report the Automatic Post-Run Project Verification result honestly (if PASS, confirm zero runtime/syntax errors; if FAIL, cite the exact failing check/error line).',
          '4. Clearly flag any listed card that exited non-zero (failed) with its exact reason.',
          '5. Conclude with a clear, practical next step. Be concise and factual.',
        ].join('\n');

        const userMsg = `Original user goal:\n${b.originalPrompt || '(see delegated tasks)'}\n\nCompleted GPU Worker Reports:\n\n${reports}${liveVerifyBlock}`;

        sendEv('meta', { node: target.id, model: target.model });
        const upstreamRes = await fetch(`http://${target.host}:${target.port}/v1/chat/completions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: target.model,
            stream: true,
            temperature: 0.25,
            max_tokens: 1200,
            chat_template_kwargs: { enable_thinking: false },
            messages: [
              { role: 'system', content: sys },
              { role: 'user', content: userMsg },
            ],
          }),
        });
        if (!upstreamRes.ok) throw new Error(`GPU ${target.id} HTTP ${upstreamRes.status}`);

        const reader = upstreamRes.body.getReader();
        const dec = new TextDecoder();
        let buf = '';
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let nl;
          while ((nl = buf.indexOf('\n')) !== -1) {
            const line = buf.slice(0, nl).trim();
            buf = buf.slice(nl + 1);
            if (!line.startsWith('data:')) continue;
            const raw = line.slice(5).trim();
            if (raw === '[DONE]') continue;
            try {
              const j = JSON.parse(raw);
              const d = j.choices?.[0]?.delta;
              if (d?.content) sendEv('content', { delta: d.content });
            } catch {}
          }
        }
        sendEv('done', { node: target.id });
      } catch (err) {
        sendEv('error', { error: err.message });
      } finally {
        if (!res.writableEnded) res.end();
      }
      return;
    }

    if (req.method === 'POST' && pathname === '/api/chat/stream') {
      const body = await readJsonBody(req);
      return await handleAgentChatStream(req, res, body, {
        resolveTarget,
        hasImageContent,
        defaultWorkspace: config.defaultWorkspace,
        createAndRunCard,
        getClusterSnapshot,
      });
    }

    if (req.method === 'POST' && pathname === '/v1/chat/completions') {
      const body = await readJsonBody(req);
      const isVision = hasImageContent(body) || String(body.model || '').toLowerCase().includes('vision');
      const target = await resolveTarget(body.model, isVision);
      const upstreamBody = { ...body, model: target.model };
      const upstreamRes = await fetch(`http://${target.host}:${target.port}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(upstreamBody),
      });
      const headers = {
        'Content-Type': upstreamRes.headers.get('content-type') || 'application/json',
        'Access-Control-Allow-Origin': '*',
        'X-Workbench-Node': target.id,
        'X-Workbench-GPU': target.gpu,
      };
      if (body.stream) { headers['Cache-Control'] = 'no-cache'; headers['Connection'] = 'keep-alive'; }
      res.writeHead(upstreamRes.status, headers);
      if (upstreamRes.body) {
        for await (const chunk of upstreamRes.body) res.write(chunk);
      }
      res.end();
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
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=31536000' });
      res.end(fs.readFileSync(filePath));
      return;
    }

    sendJson(res, 404, { error: 'Dist build missing. Run `npm run build` first.' });
  } catch (err) {
    sendJson(res, 500, { error: err.message });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Distragent listening on http://${HOST}:${PORT}`);
  console.log(`  Web UI:     http://${HOST}:${PORT}/`);
  console.log(`  OpenAI API: http://${HOST}:${PORT}/v1/chat/completions`);
  console.log(`  A2A Cards:  http://${HOST}:${PORT}/.well-known/agent.json`);
});
