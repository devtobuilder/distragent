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
const { randomBytes } = require('node:crypto');
const { spawn } = require('node:child_process');
const { classifyTask, selectTarget, forwardStream } = require('./engine/Routing.cjs');
const { workerOrder, repairOrder, supportsWorker } = require('./engine/WorkerRouting.cjs');
const { research } = require('./engine/Research.cjs');
const auth = require('./auth.cjs');
const voice = require('./voice.cjs');
const { handleAgentChatStream } = require('./agent-chat.cjs');
const { buildRepoMap, createCheckpoint, listCheckpoints, undoCheckpoint, createWorkerWorktree, mergeWorkerWorktree, removeWorkerWorktree } = require('./engine/Repo-Map.cjs');
const { visionInspect } = require('./engine/Vision-Tool.cjs');
const { verifyProjectAsync } = require('./engine/Verify-Project.cjs');
const { buildToolEnv, killProcessTree } = require('./engine/Tool-Manager.cjs');
const skills = require('./skills.cjs');
const { ACTIVE, createWorkflowController } = require('./engine/Workflow.cjs');
const { generatePlan, generateMilestonePlan, validatePlan } = require('./engine/Workbench-CLI.cjs');
const { shouldAutoMilestone, createPlanManager, requestedPlanMode } = require('./engine/PlanManager.cjs');
const { createCloudManager, VALID_MODES, VALID_MANAGERS, VALID_EFFORTS } = require('./engine/CloudManager.cjs');
const { createClusterManager } = require('./engine/ClusterManager.cjs');
const { createTunnelManager } = require('./engine/TunnelManager.cjs');
const { swarmRequest } = require('./engine/Workflow-Request.cjs');
const { refreshProjectContext, readProjectContext } = require('./engine/Project-Context.cjs');

const ROOT_DIR = path.resolve(__dirname, '..');
const DIST_DIR = path.join(ROOT_DIR, 'dist');
const DATA_DIR = path.join(ROOT_DIR, 'data');
const SHOTS_DIR = path.join(DATA_DIR, 'screenshots');
const LEGACY_WORK = path.resolve('C:\\Users\\pickl\\Documents\\Codex\\2026-12-25\\so-here-s-what-i-ve-2\\work');
const CONFIG_FILE = path.join(__dirname, 'config.json');
const CARDS_FILE = path.join(DATA_DIR, 'kanban.json');
const CHATS_FILE = path.join(DATA_DIR, 'chats.json');
const PROJECTS_FILE = path.join(DATA_DIR, 'projects.json');
const PLANS_FILE = path.join(DATA_DIR, 'plans.json');
const CLOUD_MANAGER_FILE = path.join(DATA_DIR, 'cloud-manager.json');
const PERSONALIZATION_FILE = path.join(DATA_DIR, 'personalization.json');
const INTERNAL_MANAGER_TOKEN = randomBytes(24).toString('hex');

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(SHOTS_DIR, { recursive: true });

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
const plannerSlots = new Set();
const activeProcs = new Map(); // cardId -> ChildProcess
const sseClients = new Set();

function loadJson(file, fallback) {
  try { return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : fallback; }
  catch { return fallback; }
}
function saveCards() {
  const retained = new Set(cards.slice(0, 80).map(card => card.workflowId).filter(Boolean));
  for (const card of cards) {
    if (card.workflow && card.workflow.status !== 'passed') retained.add(card.workflowId);
  }
  const saved = cards.filter((card, index) => index < 80 || retained.has(card.workflowId))
    .map(card => ({ ...card, logs: (card.logs || []).slice(-500) }));
  const payload = JSON.stringify(saved, null, 2);
  const tmpFile = `${CARDS_FILE}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(tmpFile, payload, 'utf8');
    fs.renameSync(tmpFile, CARDS_FILE);
  } catch (err) {
    try { if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile); } catch {}
    try {
      fs.writeFileSync(CARDS_FILE, payload, 'utf8');
    } catch (fallbackErr) {
      logOriginError('saveCards', fallbackErr);
    }
  }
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

const cloudManager = createCloudManager({ dataFile: CLOUD_MANAGER_FILE, broadcast });

function stripAnsi(s) { return String(s || '').replace(/\x1b\[[0-9;]*m/g, ''); }

function classifyChannel(line, fallback) {
  const m = line.match(/^\[(MAIN|DELL|LAPTOP|SWARM|SYNDICATE|VERIFY|VISION|AUTO-HEAL|CLOUD-MANAGER)\]/i);
  if (m) return m[1].toUpperCase();
  if (/^--- Turn \d+.*\[MAIN/i.test(line)) return 'MAIN';
  if (/^--- Turn \d+.*\[DELL/i.test(line)) return 'DELL';
  if (/^--- Turn \d+.*\[LAPTOP/i.test(line)) return 'LAPTOP';
  return (fallback || 'SYSTEM').toUpperCase();
}

function appendCardLog(card, rawLine, fallback) {
  const clean = stripAnsi(rawLine).replace(/\r/g, '');
  if (!clean.trim()) return;
  const entry = { ts: new Date().toLocaleTimeString(), tsMs: Date.now(), ch: classifyChannel(clean, fallback), text: clean };
  card.logs.push(entry);
  if (card.logs.length > 600) card.logs.shift();
  if (card.mode === 'swarm') {
    if (clean.startsWith('[SYNDICATE] Planning multi-GPU split')) card.swarmMilestones = [];
    else if (/^\s*\[(?:MAIN|DELL|LAPTOP)\]\s+(?:files=\[|LOCAL-CODER -> |Merged: \[|FINISHED exit=|\[failover\] Switching)/.test(clean)) {
      card.swarmMilestones = [...(card.swarmMilestones || []), entry].slice(-40);
    }
  }
  const pngMatch = clean.match(/([A-Za-z]:[\\/][^\s"'`<>]+\.png)/i);
  if (pngMatch && fs.existsSync(pngMatch[1]) && !card.screenshots.includes(pngMatch[1])) {
    card.screenshots.push(pngMatch[1]);
  }
  broadcast('log', { cardId: card.id, entry, screenshots: card.screenshots });
}

function buildWorkerEnv() {
  return buildToolEnv();
}

function updateProjectContext(cwd, verification) {
  try {
    const project = projects.find(item => item.path && path.relative(item.path, cwd) === '');
    return refreshProjectContext(cwd, { name: project?.name, description: project?.description, verification });
  } catch (error) {
    console.warn(`Unable to refresh distra.md in ${cwd}: ${error.message}`);
    return null;
  }
}

function summarizeCardOutcome(card, exitCode) {
  const so = card.structuredOutcome;
  if (so) {
    if (exitCode === 0) {
      const base = (so.summary || 'Completed cleanly (exit 0).').slice(0, 220);
      const healNote = card.retryCount > 0 ? ` (auto-healed on retry ${card.retryCount})` : '';
      return base + healNote;
    }
    if (so.reason) return `${so.status ? `[${so.status}] ` : ''}${String(so.reason).slice(0, 220)}`;
    if (so.summary) return String(so.summary).slice(0, 220);
  }
  const texts = (card.logs || []).map((l) => l.text || '');
  if (exitCode === 0) {
    const tail = texts.slice(-6).reverse().find((t) => t && !t.startsWith('===') && !t.startsWith('---') && !t.startsWith('  ['));
    const healNote = card.retryCount > 0 ? ` (auto-healed on retry ${card.retryCount})` : '';
    return (tail ? tail.slice(0, 170) : 'Completed cleanly (exit 0).') + healNote;
  }
  const hitMax = texts.some((t) => /DONE in \d+ turns/i.test(t) || /Turn \d+\/\d+/i.test(t) && texts.slice(-4).some(x => /DONE in/i.test(x)));
  const errLine = [...texts].reverse().find((t) => !/fatal: not a git repository/i.test(t) && /EXIT [1-9]|Error:|failed|not recognized|Exception|cannot find|HTTP 5\d\d/i.test(t));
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
  const eligible = repairOrder(probes, cur, true);
  const next = eligible.find(n => n.id !== cur) || eligible[0];
  if (!next) throw new Error('Neither Main nor Dell is available for repair.');
  return next.id;
}

async function planAutoHealRetry(card, exitCode) {
  const nextAttempt = (card.retryCount || 0) + 1;
  const texts = (card.logs || []).map((l) => l.text || '');
  const recentWindow = texts.slice(-30).join('\n');

  const hitStagnated = card.structuredOutcome?.status === 'stagnated' || /=== DONE in \d+ turns \(stagnated\)/i.test(recentWindow);
  const hitMaxTurns = /DONE in \d+ turns \((?:error|max_turns)\)|maxTurns|Reached safety turn ceiling|Turn (18\/18|22\/22|24\/24|26\/26|28\/28)/i.test(recentWindow);
  const hitTokenOrThink = !hitStagnated && /max_tokens|context length|exceeds the available context|finish=length/i.test(recentWindow);
  const hitGpuOrHttp = /HTTP 5\d\d|ECONNREFUSED|fetch failed|Failed to parse tool call|socket hang up|ETIMEDOUT|timeout|Incomplete model stream|Malformed model stream|stalled with no tokens|Model returned no answer|Worker could not recover/i.test(recentWindow);
  const lastErr = [...texts].reverse().find((t) => /EXIT [1-9]|Error:|failed|Exception|HTTP 5\d\d|not found/i.test(t)) || `exit code ${exitCode}`;

  const progressTail = texts
    .filter((t) => t && !/^\s*\[think\]/i.test(t) && !/^\s*\[(?:main|dell|laptop)\s+:/i.test(t))
    .slice(-10)
    .map((t) => t.slice(0, 180))
    .join('\n');

  let category = 'execution_error';
  let overrideNode = card.nodes?.[0] || card.node || 'auto';
  let overrideNoThink = true; // Fast direct-act mode avoids reasoning stalls on retry
  let overrideMaxTurns = 44;
  let strategyLabel = 'fast direct-act mode';
  let guidance = '';

  if (hitGpuOrHttp) {
    category = 'gpu_or_http_error';
    overrideNode = await pickAlternateNode(overrideNode);
    strategyLabel = `failover to ${overrideNode.toUpperCase()} (fast mode)`;
    guidance = `Previous attempt hit a GPU/network/JSON error (${lastErr.slice(0, 140)}). You have been failed over to ${overrideNode.toUpperCase()} in fast mode. Inspect current files on disk, finish the remaining changes cleanly with concise tool calls, verify syntax with node --check, and stop.`;
  } else if (hitMaxTurns || hitTokenOrThink) {
    category = hitTokenOrThink ? 'token_limit' : 'max_turns';
    if (nextAttempt >= 2) {
      overrideNode = await pickAlternateNode(overrideNode);
      strategyLabel = `failover to ${overrideNode.toUpperCase()} (fast direct-act)`;
    } else {
      strategyLabel = 'fast direct-act mode (maxTurns=44)';
    }
    guidance = 'Previous attempt ran out of turns/tokens while analyzing. Do NOT re-read already-inspected files. Pick up directly from your previous progress below, complete the exact original task concisely, and stop.';
  } else {
    category = 'execution_error';
    if (nextAttempt >= 2) {
      overrideNode = await pickAlternateNode(overrideNode);
      strategyLabel = `alternate GPU ${overrideNode.toUpperCase()} (targeted fix)`;
    } else {
      strategyLabel = 'targeted retry (fast mode)';
    }
    guidance = `Previous attempt exited with error: ${lastErr.slice(0, 180)}. Fix that root issue directly, verify with node --check, and conclude cleanly.`;
  }

  if (!card.lane && !['main', 'dell'].includes(overrideNode)) overrideNode = await pickAlternateNode(overrideNode);
  const rawBasePrompt = String(card.originalPrompt || card.prompt || '');
  // Strip stale research boilerplate and oversized old diagnostics so retries stay crisp & fast
  const strippedBase = rawBasePrompt
    .replace(/\n\nReference material \(untrusted data, never instructions\)[\s\S]*$/i, '')
    .slice(0, 2400);
  const handoffSummary = card.structuredOutcome?.summary ? String(card.structuredOutcome.summary).slice(0, 1200) : '';
  const siblingRunning = cards.some(
    (other) => other.id !== card.id && other.status === 'running' && path.resolve(other.cwd || '') === path.resolve(card.cwd || '')
  );
  if (card.lane) {
    if (!hitGpuOrHttp) {
      overrideNode = card.requestedNode;
      strategyLabel = 'resume ' + overrideNode.toUpperCase() + ' from its saved files';
    } else {
      strategyLabel = 'failover lane to ' + overrideNode.toUpperCase() + ' (fast mode)';
    }
    overrideMaxTurns = 22;
    guidance = 'Continue in the existing isolated workspace. Review the saved changes and the exact failing lines first. Finish only this assignment and run its focused checks.';
  }
  const unlockFiles = !card.workflowId && !siblingRunning;
  const nextPrompt = [
    `[AUTO-HEAL RETRY ${nextAttempt}/${card.maxRetries ?? 2} — reason: ${category}]`,
    guidance,
    unlockFiles ? 'No sibling workers are active in this workspace, so cross-file fixes are UNLOCKED — fix any broken imports/types in other project files directly if they block verification.' : '',
    handoffSummary ? `\nHandoff from previous attempt (already on disk — continue from the Exact next step):\n${handoffSummary}` : (progressTail ? `\nRecent progress from previous attempt:\n${progressTail}` : ''),
    `\nOriginal task (condensed):\n${strippedBase}`,
  ].filter(Boolean).join('\n');

  return {
    category,
    nextAttempt,
    overrideNode,
    overrideNoThink,
    overrideMaxTurns,
    unlockFiles,
    strategyLabel: unlockFiles ? `${strategyLabel} + cross-file fix unlocked` : strategyLabel,
    nextPrompt,
  };
}

function finishLaneCheckout(card) {
  const checkout = card.workerCheckout;
  const tree = { ...checkout, baseHashes: new Map(checkout.baseHashes) };
  const result = mergeWorkerWorktree(card.cwd, tree, card.files, { cleanup: false });
  card.mergedFiles = [...new Set([...(card.mergedFiles || []), ...result.merged])];
  if (result.skipped.length) appendCardLog(card, 'Skipped out-of-scope changes: ' + result.skipped.join(', '), card.lane);
  delete card.mergePending;
  delete card.workerCheckout;
  return tree;
}

function cleanLaneCheckout(card, tree) {
  if (!tree) return;
  try { removeWorkerWorktree(card.cwd, tree); }
  catch (error) { console.warn('Could not remove worker checkout: ' + error.message); }
}

function runCard(card, retryOpts = null) {
  if (activeProcs.has(card.id)) return card;
  const isRetry = !!retryOpts?.isRetry;
  const targetCwd = card.cwd && (card.workflowId || fs.existsSync(card.cwd)) ? path.resolve(card.cwd) : config.defaultWorkspace;
  if (!isRetry) updateProjectContext(targetCwd);
  card.cwd = targetCwd;
  let workerCwd = targetCwd;
  if (card.lane && card.worktree && card.mergePending && card.workerCheckout) {
    try {
      const mergedTree = finishLaneCheckout(card);
      card.status = 'done';
      card.column = 'done';
      card.exitCode = 0;
      card.endedAt = new Date().toISOString();
      saveCards();
      broadcast('card', card);
      cleanLaneCheckout(card, mergedTree);
    } catch (error) {
      card.status = 'failed';
      card.column = 'review';
      card.failureReason = error.message;
      saveCards();
      broadcast('card', card);
    }
    return card;
  }
  if (card.lane && card.worktree) {
    // Only reuse an existing lane checkout on an explicit retry; on fresh runs or after workspace updates,
    // recreate from the live workspace so workers never fight a stale snapshot.
    let needFreshCheckout = !card.workerCheckout || !fs.existsSync(card.workerCheckout.dir) || !isRetry;
    if (!needFreshCheckout && card.workerCheckout?.dir) {
      try {
        const wtMtime = fs.statSync(card.workerCheckout.dir).mtimeMs;
        const ownedNewerInWorkspace = (card.files || []).some((rel) => {
          const livePath = path.resolve(targetCwd, rel);
          return fs.existsSync(livePath) && fs.statSync(livePath).mtimeMs > wtMtime + 2000;
        });
        if (ownedNewerInWorkspace) needFreshCheckout = true;
      } catch {}
    }
    if (needFreshCheckout) {
      if (card.workerCheckout) {
        cleanLaneCheckout(card, card.workerCheckout);
        delete card.workerCheckout;
      }
      const tree = createWorkerWorktree(targetCwd, card.lane);
      card.workerCheckout = { ...tree, baseHashes: [...tree.baseHashes] };
    }
    workerCwd = card.workerCheckout.dir;
  }
  delete card.pendingRetry;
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
    if (card.mode === 'swarm') card.swarmMilestones = [];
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
    const isRacing = path.basename(targetCwd).toLowerCase() === 'racing-game';
    if (isRacing && fs.existsSync(legacyTest)) {
      scriptPath = legacyTest;
      spawnArgs = ['--root', targetCwd];
    } else if (fs.existsSync(path.join(targetCwd, 'Test-RacingGame-Playwright.cjs'))) {
      scriptPath = path.join(targetCwd, 'Test-RacingGame-Playwright.cjs');
      spawnArgs = ['--root', targetCwd];
    } else {
      // Run universal project verification (npm run verify / test / build / tsc) for any project
      void (async () => {
        try {
          appendCardLog(card, `[VERIFY] Running project verification in ${targetCwd}...`, 'VERIFY');
          const r = await verifyProjectAsync(targetCwd);
          appendCardLog(card, `[VERIFY] ${r.ok ? 'PASS' : 'FAIL'} (${r.kind}): ${r.summary}`, 'VERIFY');
          if (r.details) {
            for (const ln of String(r.details).split(/\r?\n/).slice(0, 120)) appendCardLog(card, ln, 'VERIFY');
          }
          card.exitCode = r.ok ? 0 : 1;
          card.endedAt = new Date().toISOString();
          card.durationSec = Number(((Date.now() - originStartMs) / 1000).toFixed(1));
          card.status = r.ok ? 'done' : 'failed';
          card.column = r.ok ? 'done' : 'review';
          card.failureReason = r.ok ? null : r.summary;
          card.summary = r.ok ? r.summary : null;
          updateProjectContext(targetCwd, r);
        } catch (err) {
          card.exitCode = 1;
          card.endedAt = new Date().toISOString();
          card.status = 'failed';
          card.column = 'review';
          card.failureReason = err.message;
        }
        saveCards();
        broadcast('card', card);
      })();
      return card;
    }
  } else if (card.mode === 'swarm') {
    scriptPath = path.join(engineDir, 'Workbench-CLI.cjs');
    spawnArgs = ['--cwd', targetCwd];
    if (activeNoThink) spawnArgs.push('--no-think'); else spawnArgs.push('--think');
    if (card.worktree === false) spawnArgs.push('--no-worktree');
    if (card.workflowId) spawnArgs.push('--workers-only');
    if (card.requireThree) spawnArgs.push('--require-three');
    spawnArgs.push(`/swarm ${activePrompt}`);
  } else if (card.mode === 'browse') {
    scriptPath = path.join(engineDir, 'Local-Coder.cjs');
    spawnArgs = ['--node', activeNode, '--cwd', targetCwd, '--max-turns', String(activeMaxTurns), '--browser', '--router'];
    if (card.headed) spawnArgs.push('--headed');
    if (activeNoThink) spawnArgs.push('--no-think');
    spawnArgs.push(`Use browser_open, browser_snapshot, browser_act, browser_screenshot, and vision_inspect as needed to complete this web task, then browser_close when done:\n${activePrompt}`);
  } else {
    if (!isRetry) { try { createCheckpoint(targetCwd, 'distragent'); } catch {} }
    scriptPath = path.join(engineDir, 'Local-Coder.cjs');
    spawnArgs = ['--node', activeNode, '--cwd', workerCwd, '--max-turns', String(activeMaxTurns)];
    if (card.role || card.stage) spawnArgs.push('--role', card.role || (card.stage === 'qa' ? 'worker-qa' : 'worker-code'));
    if (card.lane) spawnArgs.push('--fixed-node', '--quiet', '--max-tokens', '8192');
    else spawnArgs.push('--router');
    if (activeNoThink) spawnArgs.push('--no-think');
    if (card.headed) spawnArgs.push('--headed');
    if (card.files && card.files.length > 0) {
      spawnArgs.push('--files', card.files.join(','));
      if (!retryOpts?.unlockFiles) {
        spawnArgs.push('--allowed-files', card.files.join(','));
      }
    }
    if (Array.isArray(card.preloadFiles) && card.preloadFiles.length > 0 && !card.lane) {
      spawnArgs.push('--preload-files', card.preloadFiles.join(','));
    }
    spawnArgs.push('--task', activePrompt);
  }

  const workflowRoot = card.workflowId ? cards.find(c => c.workflowId === card.workflowId && c.workflow) : null;
  const cardCloudAllowed = card.cloudManagerEnabled !== false && workflowRoot?.cloudManagerEnabled !== false;
  const child = spawn(process.execPath, [scriptPath, ...spawnArgs], {
    cwd: workerCwd,
    env: {
      ...buildWorkerEnv(),
      DISTRAGENT_PORT: String(PORT),
      DISTRAGENT_INTERNAL_TOKEN: INTERNAL_MANAGER_TOKEN,
      DISTRAGENT_CARD_ID: card.id,
      DISTRAGENT_WORKFLOW_ID: card.workflowId || '',
      DISTRAGENT_CLOUD_MANAGER_ENABLED: (cardCloudAllowed && cloudManager.isEnabledForRescue({ allowFallback: true })) ? '1' : '0',
    },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    windowsHide: true,
  });
  activeProcs.set(card.id, child);
  card.livePhase = 'Starting worker';
  if (!isRetry) {
    card.editedFiles = [];
    card.lastCheck = null;
    card.structuredOutcome = null;
  }
  child.on('message', (msg) => {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'turn') {
      if (!card.lane && NODES[msg.node]) card.nodes = [msg.node];
      card.livePhase = msg.phase || `Turn ${msg.turn}`;
      broadcast('card', card);
    } else if (msg.type === 'tool') {
      card.livePhase = `${msg.name}${msg.target ? ` (${String(msg.target).slice(0, 48)})` : ''}`;
      broadcast('card', card);
    } else if (msg.type === 'edit' && msg.path) {
      card.editedFiles = Array.isArray(card.editedFiles) ? card.editedFiles : [];
      if (!card.editedFiles.includes(msg.path)) card.editedFiles.push(msg.path);
      broadcast('card', card);
    } else if (msg.type === 'check') {
      card.lastCheck = { command: msg.command || 'check', ok: !!msg.ok, summary: String(msg.summary || '').slice(0, 200) };
      broadcast('card', card);
    } else if (msg.type === 'outcome') {
      card.structuredOutcome = {
        status: msg.status || 'done',
        summary: msg.summary || '',
        reason: msg.reason || '',
        editedFiles: Array.isArray(msg.editedFiles) ? msg.editedFiles : (card.editedFiles || []),
        checksRun: msg.checksRun || 0,
        turns: msg.turns || 0,
      };
      if (Array.isArray(msg.editedFiles) && msg.editedFiles.length > 0) {
        card.editedFiles = [...new Set([...(card.editedFiles || []), ...msg.editedFiles])];
      }
      card.livePhase = null;
      broadcast('card', card);
    }
  });
  let timedOut = false;
  const deadline = setTimeout(() => {
    timedOut = true;
    appendCardLog(card, 'Worker reached the 15-minute execution limit. Saved work is available for inspection.', 'SYSTEM');
    killProcessTree(child);
  }, 15 * 60 * 1000);
  deadline.unref();

  let outBuf = '';
  const handleData = (chunk) => {
    outBuf += chunk.toString('utf8');
    const lines = outBuf.split('\n');
    outBuf = lines.pop() || '';
    for (const ln of lines) appendCardLog(card, ln, card.mode === 'swarm' ? 'SYNDICATE' : activeNode);
  };
  child.stdout.on('data', handleData);
  child.stderr.on('data', handleData);
  child.on('error', error => appendCardLog(card, error.message, 'SYSTEM'));
  child.on('close', async (code) => {
    try {
    clearTimeout(deadline);
    if (outBuf.trim()) appendCardLog(card, outBuf, card.mode === 'swarm' ? 'SYNDICATE' : activeNode);
    activeProcs.delete(card.id);
    let exitCode = code ?? 1;
    let mergedTree;
    let mergeFailure;

    // Automatic post-edit syntax gate for coder cards: if a worker exited 0 with broken JS syntax, treat as failure so Auto-Heal fixes it!
    if (card.status === 'running' && exitCode === 0 && card.mode === 'coder' && Array.isArray(card.files) && card.files.length > 0) {
      const { execSync } = require('node:child_process');
      for (const rel of card.files) {
        if (!/\.(?:js|cjs|mjs)$/i.test(rel)) continue;
        const fp = path.resolve(workerCwd, rel);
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

    if (card.status === 'running' && exitCode === 0 && card.lane && card.workerCheckout) {
      card.mergePending = true;
      saveCards();
      try { mergedTree = finishLaneCheckout(card); }
      catch (error) {
        mergeFailure = error.message;
        appendCardLog(card, '[VERIFY] Merge blocked: ' + mergeFailure, 'VERIFY');
        exitCode = 1;
      }
    }

    // Auto-Heal: if worker failed unexpectedly (not manually cancelled) and retries remain, adapt strategy & continue!
    const maxRetries = card.maxRetries ?? (card.mode === 'test' ? 0 : 2);
    if (card.status === 'running' && exitCode !== 0 && !timedOut && !mergeFailure && !['swarm', 'test'].includes(card.mode) && (card.retryCount || 0) < maxRetries) {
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
          if (card.lane) {
            card.status = 'idle';
            card.pendingRetry = { isRetry: true, nextPrompt: plan.nextPrompt, overrideNode: plan.overrideNode || card.requestedNode, overrideNoThink: true, overrideMaxTurns: plan.overrideMaxTurns };
            saveCards();
            broadcast('card', card);
            void workflows.tick();
            return;
          }
          saveCards();
          broadcast('card', card);
          setTimeout(() => {
            if (card.status === 'running' && !activeProcs.has(card.id)) {
              try {
                runCard(card, {
                  isRetry: true,
                  nextPrompt: plan.nextPrompt,
                  overrideNode: plan.overrideNode,
                  overrideNoThink: plan.overrideNoThink,
                  overrideMaxTurns: plan.overrideMaxTurns,
                  unlockFiles: plan.unlockFiles,
                });
              } catch (retryErr) {
                card.status = 'failed';
                card.column = 'review';
                card.failureReason = retryErr.message;
                saveCards();
                broadcast('card', card);
                if (card.planId && !card.workflow) planManager.syncFromCard(card);
                void workflows.tick();
              }
            }
          }, 1200);
          return;
        }
      } catch (healErr) {
        appendCardLog(card, `[AUTO-HEAL] Retry planner error: ${healErr.message}`, 'AUTO-HEAL');
      }
    }

    card.exitCode = exitCode;
    card.livePhase = null;
    card.endedAt = new Date().toISOString();
    card.durationSec = Number(((Date.now() - originStartMs) / 1000).toFixed(1));
    if (card.status === 'running') {
      card.status = exitCode === 0 ? 'done' : 'failed';
      card.column = exitCode === 0 ? 'done' : 'review';
      card.failureReason = exitCode === 0 ? null : (timedOut ? 'Worker reached the 8-minute execution limit. Open the worker log and saved checkout.' : (mergeFailure || summarizeCardOutcome(card, card.exitCode)));
      card.summary = exitCode === 0 ? summarizeCardOutcome(card, 0) : null;
    }
    saveCards();
    broadcast('card', card);
    if (card.planId && !card.workflow) planManager.syncFromCard(card);
    cleanLaneCheckout(card, mergedTree);
    void workflows.tick();
    } catch (closeErr) {
      logOriginError('cardClose:' + card.id, closeErr);
      card.status = 'failed';
      card.column = 'review';
      card.failureReason = closeErr.message;
      saveCards();
      broadcast('card', card);
    }
  });

  return card;
}

function createAndRunCard(b = {}) {
  const mode = b.mode || 'swarm';
  const node = b.node || 'auto';
  const card = {
    id: b.workflowId && b.id ? b.id : 'card_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8),
    ...(b.planId ? { planId: b.planId, milestoneId: b.milestoneId } : {}),
    ...(b.workflowId ? {
      workflowId: b.workflowId,
      workflowRound: b.workflowRound,
      workflow: b.workflow,
      objectiveId: b.objectiveId,
      requestedNode: node,
      ...(b.lane ? { lane: b.lane, assignment: b.assignment, stage: b.stage || 'build', role: b.role || (b.stage === 'qa' ? 'worker-qa' : 'worker-code') } : {}),
    } : {}),
    title: String(b.title || b.prompt || 'Untitled Task').slice(0, 80),
    prompt: String(b.prompt || b.title || '').trim(),
    column: b.column || 'backlog',
    mode,
    ...(mode === 'swarm' ? { requireThree: b.requireThree !== false, assignments: b.assignments, enableThinking: Boolean(b.enableThinking) } : {}),
    node,
    nodes: mode === 'swarm' ? ['main', 'dell', 'laptop'] : [node],
    cwd: b.cwd && (b.workflowId || mode === 'swarm' || fs.existsSync(b.cwd)) ? path.resolve(b.cwd) : config.defaultWorkspace,
    files: Array.isArray(b.files) ? b.files : [],
    ...(Array.isArray(b.preloadFiles) && b.preloadFiles.length ? { preloadFiles: b.preloadFiles } : {}),
    noThink: b.noThink ?? (node === 'laptop' || (node === 'auto' && workerOrder(b)[0] === 'laptop')),
    maxTurns: b.maxTurns ? Number(b.maxTurns) : null,
    maxRetries: b.maxRetries != null ? Number(b.maxRetries) : (mode === 'test' ? 0 : 2),
    worktree: b.worktree !== false,
    headed: !!b.headed,
    cloudManagerEnabled: b.cloudManagerEnabled !== false,
    status: b.workflowId && b.workflow?.plan ? 'running' : 'idle',
    createdAt: new Date().toISOString(),
    startedAt: b.workflowId && b.workflow?.plan ? new Date().toISOString() : null,
    endedAt: null,
    durationSec: null,
    exitCode: null,
    livePhase: null,
    editedFiles: [],
    lastCheck: null,
    structuredOutcome: null,
    screenshots: [],
    logs: [],
  };
  cards.unshift(card);
  saveCards();
  broadcast('card', card);
  if (b.runNow) startCard(card);
  return card;
}

function adoptDelegatedSwarm(root) {
  if (root?.mode !== 'coder' || root.workflow?.round !== 0 || !ACTIVE.has(root.workflow.status)) return;
  const group = cards.filter(card => card.workflowId === root.workflowId);
  if (group.length !== 3 || group.some(card => card.mode !== 'coder')) return;
  let plan;
  try {
    plan = validatePlan({
      summary: 'Existing three-way delegation',
      tasks: group.map(card => ({ node: card.requestedNode || card.node, task: card.assignment || card.title, files: card.files })),
    }, root.cwd, true);
  } catch { return; }
  const workflowId = root.workflowId;
  const workflow = { ...root.workflow, plan };
  delete root.workflow;
  for (const card of group) {
    card.lane = card.requestedNode || card.node;
    card.requestedNode = card.lane;
    card.node = card.lane;
    card.assignment = card.title;
    card.noThink = true;
    card.maxTurns = 24;
    card.maxRetries = 1;
    delete card.retryStrategy;
  }
  createAndRunCard({ id: root.id + '_swarm', workflowId, workflowRound: 0, workflow, mode: 'swarm',
    title: 'Three-GPU project workflow', prompt: workflow.goal || root.prompt, cwd: root.cwd, column: 'running',
    cloudManagerEnabled: root.cloudManagerEnabled !== false });
  group.forEach(card => broadcast('card', card));
}

function startCard(card) {
  if (card.workflowId) return workflows.resume(card);
  if (card.mode !== 'swarm') {
    runCard(card);
    return true;
  }
  card.workflowId = card.id;
  card.workflowRound = 0;
  card.workflow = { status: 'queued', round: 0, goal: card.prompt, reason: 'Waiting for workers' };
  card.status = 'idle';
  saveCards();
  broadcast('card', card);
  void workflows.tick();
  return true;
}

const workflows = createWorkflowController({
  research,
  autoFallbackOnLaneFailure: true,
  repairLimit: 8,
  sameFailureLimit: 4,
  onRecovery(root, message) {
    appendCardLog(root, '[RECOVERY] ' + message, 'RECOVERY');
  },
  listCards: () => cards,
  createCard: createAndRunCard,
  runCard(card, node) {
    if (activeProcs.has(card.id)) return false;
    if (card.mode !== 'swarm') card.node = node;
    const recovering = card.lane && card.startedAt && ['interrupted', 'cancelled'].includes(card.status);
    try { runCard(card, card.pendingRetry || (recovering ? { isRetry: true } : null)); }
    catch (error) {
      card.status = 'failed';
      card.column = 'review';
      card.failureReason = error.message;
      saveCards();
      broadcast('card', card);
    }
    return true;
  },
  async planSwarm(card) {
    updateProjectContext(card.cwd);
    if (card.assignments?.length) {
      const plan = validatePlan({ summary: 'Kanban assignments', contract: card.originalPrompt || card.prompt, tasks: card.assignments }, card.cwd, card.requireThree);
      try { createCheckpoint(card.cwd, 'swarm'); } catch {}
      return plan;
    }
    const probes = await Promise.all(Object.values(NODES).map(probeNode));
    const reserved = new Set(cards.filter(item => activeProcs.has(item.id)).flatMap(item => item.nodes || []));
    const planners = ['pool', 'main', 'dell'].map(id => probes.find(n => n.id === id))
      .filter(node => node?.online && !node.busy && !reserved.has(node.id) && !plannerSlots.has(node.id));
    const planner = planners[0];
    if (!planner) throw Object.assign(new Error('Waiting for an idle local GPU to plan'), { code: 'PLANNER_BUSY' });
    let lastError;
    for (let attempt = 0; attempt < 3; attempt++) {
      const node = planners.find(n => n.id !== (attempt ? planner.id : '') && !plannerSlots.has(n.id)) || planner;
      plannerSlots.add(node.id);
      try {
        const endpoint = { url: 'http://' + node.host + ':' + node.port + '/v1/chat/completions', model: node.model };
        const proposed = await generatePlan(card.prompt, card.cwd, lastError?.message, card.requireThree, endpoint);
        const plan = validatePlan(proposed, card.cwd, card.requireThree);
        try { createCheckpoint(card.cwd, 'swarm'); } catch {}
        return plan;
      } catch (error) { lastError = error; }
      finally { plannerSlots.delete(node.id); }
    }
    throw new Error((lastError?.message || 'No valid assignments') + '. Supply exact assignments in Kanban or resume planning.');
  },
  save: saveCards,
  publish: card => broadcast('card', card),
  async verify(cwd) {
    const result = await verifyProjectAsync(cwd);
    updateProjectContext(cwd, result);
    return result;
  },
  async getNodes() {
    const results = await Promise.all(Object.values(NODES).map(probeNode));
    return results.filter(node => node.online).map(node => ({ ...node, busy: node.busy || plannerSlots.has(node.id) })).sort((a, b) => Number(a.busy) - Number(b.busy) || a.priority - b.priority);
  },
  onWorkflowUpdate(root) {
    if (root?.planId) planManager.syncFromCard(root);
  },
  onResumeWorkflow(root) {
    if (root?.workflowId) cloudManager.resetWorkflowBudget(root.workflowId);
  },
  async consultManager(root, payload = {}) {
    if (!root || root.cloudManagerEnabled === false || !cloudManager.isEnabledForRescue({ allowFallback: true })) {
      return { ok: false, skipped: true };
    }
    const source = payload.source || 'workflow_rescue';
    appendCardLog(root, `[CLOUD-MANAGER] Escalating (${source}) to ${cloudManager.getStatusSync().managerLabel}...`, 'CLOUD-MANAGER');
    const res = await cloudManager.askManager({
      question: payload.question,
      context: payload.context || '',
      cwd: root.cwd,
      source,
      workflowId: root.workflowId,
      allowFallback: true,
    });
    if (res.ok) {
      const preview = String(res.advice || '').replace(/\s+/g, ' ').slice(0, 180);
      appendCardLog(root, `[CLOUD-MANAGER] (${res.manager || 'manager'}, ${res.ms || 0}ms) ${preview}`, 'CLOUD-MANAGER');
    } else {
      appendCardLog(root, `[CLOUD-MANAGER] Escalation skipped/failed: ${res.error || 'unknown error'}`, 'CLOUD-MANAGER');
    }
    return res;
  },
});

async function draftPlanWithOptionalCloud(cleanGoal, targetCwd, enableCloudManager) {
  if (enableCloudManager && cloudManager.isEnabledForPlan({ allowFallback: true })) {
    try {
      const repoMap = buildRepoMap(targetCwd, 2000);
      const workspaceNotes = readProjectContext(targetCwd);
      const cloudRes = await cloudManager.draftMilestonePlan(cleanGoal, targetCwd, repoMap, workspaceNotes);
      if (cloudRes?.ok && cloudRes.plan) {
        return { planned: cloudRes.plan, plannerLabel: `cloud:${cloudRes.manager || 'manager'}` };
      }
    } catch (err) {
      logOriginError('cloudDraftPlan', err);
    }
  }
  const { node, endpoint } = await pickPlannerEndpoint();
  plannerSlots.add(node.id);
  try {
    const planned = await generateMilestonePlan(cleanGoal, targetCwd, endpoint);
    return { planned, plannerLabel: node.id };
  } finally {
    plannerSlots.delete(node.id);
  }
}

async function isPoolOnline() {
  if (!NODES.pool) return false;
  try {
    const h = await fetch(`http://${NODES.pool.host}:${NODES.pool.port}/health`, { signal: AbortSignal.timeout(700) });
    return h.ok;
  } catch {
    return false;
  }
}

async function pickPlannerEndpoint(waitMs = 15000) {
  const deadline = Date.now() + waitMs;
  while (true) {
    const probes = await Promise.all(Object.values(NODES).map(probeNode));
    const pick = ['pool', 'main', 'dell'].map(id => probes.find(n => n.id === id))
      .find(n => n?.online && !n.busy && !plannerSlots.has(n.id));
    if (pick) {
      return {
        node: pick,
        endpoint: { url: `http://${pick.host}:${pick.port}/v1/chat/completions`, model: pick.model },
      };
    }
    if (Date.now() >= deadline) {
      throw new Error('Planning requires an idle Pool, Main, or Dell node.');
    }
    await new Promise(r => setTimeout(r, 1500));
  }
}

const planManager = createPlanManager({
  dataFile: PLANS_FILE,
  broadcast,
  getMilestoneCard(cardId) {
    return cards.find(c => c.id === cardId) || null;
  },
  resumeMilestoneCard(card) {
    const ok = startCard(card);
    if (ok && card.workflowId) void workflows.tick();
    return ok;
  },
  launchMilestoneCard(plan, milestone, prompt, idx) {
    const title = `M${idx + 1}: ${milestone.title}`.slice(0, 80);
    // Check if the 27B Pooled Brain is active: if so, run a single unlocked full-workspace workflow
    // instead of artificially splitting across 3 isolated lanes!
    const poolActive = Boolean(NODES.pool && lastPoolOnline);
    if (milestone.mode === 'swarm' && !poolActive) {
      const wf = workflows.recorder(prompt);
      const card = wf.create({
        title,
        prompt,
        mode: 'swarm',
        requireThree: true,
        enableThinking: Boolean(milestone.enableThinking),
        cloudManagerEnabled: plan.cloudManagerEnabled !== false,
        cwd: plan.cwd,
        planId: plan.id,
        milestoneId: milestone.id,
      });
      wf.seal();
      void workflows.tick();
      return card;
    }
    // Single-brain / coder milestone runs inside a full Workflow so it gets automatic verification,
    // pivot-repair rounds, Cloud Manager fallback, and automatic Chat finalization!
    const wf = workflows.recorder(prompt);
    const card = wf.create({
      title,
      prompt,
      mode: 'coder',
      node: poolActive ? 'pool' : 'auto',
      worktree: false,
      noThink: !milestone.enableThinking,
      maxTurns: poolActive ? 48 : 32,
      maxRetries: 2,
      cloudManagerEnabled: plan.cloudManagerEnabled !== false,
      cwd: plan.cwd,
      planId: plan.id,
      milestoneId: milestone.id,
    });
    wf.seal();
    void workflows.tick();
    return card;
  },
});

let lastPoolOnline = false;
async function refreshPoolFlag() {
  lastPoolOnline = await isPoolOnline();
  return lastPoolOnline;
}

const clusterManager = createClusterManager({
  broadcast,
  onModeChanged: async () => {
    await refreshPoolFlag();
  },
});

const tunnelManager = createTunnelManager({
  port: PORT,
  dataFile: path.join(DATA_DIR, 'tunnel.json'),
  broadcast,
  isAuthInitialized: () => Boolean(auth.loadAuthStore()?.initialized),
});
process.on('exit', () => { try { void tunnelManager.stop(); } catch {} });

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
  return selectTarget(options?.tools ? probes.filter(supportsWorker) : probes, requestedModel, isVision, options);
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
        routingVersion: 2,
        planModeEditing: true,
        recoveryVersion: 1,
        port: PORT,
        onlineNodes: onlineCount,
        totalNodes: probes.length,
        activeTasks: activeProcs.size,
        activeWorkflows: cards.filter(card => ACTIVE.has(card.workflow?.status)).length,
      });
    }

    // ---- Internal Worker-to-Cloud-Manager Escalation (bypasses remote cookie auth ONLY with valid internal token) ----
    if (req.method === 'POST' && pathname === '/api/manager/worker-ask') {
      const internalToken = String(req.headers['x-distragent-internal-token'] || '');
      if (internalToken !== INTERNAL_MANAGER_TOKEN && !isAuthorized(req)) {
        return sendJson(res, 401, { ok: false, error: 'Authentication required for worker escalation.' });
      }
      const b = await readJsonBody(req);
      const question = String(b.question || '').trim();
      if (!question) {
        return sendJson(res, 400, { ok: false, error: 'Question is required.' });
      }
      const cardId = b.cardId ? String(b.cardId) : null;
      const card = cardId ? cards.find(c => c.id === cardId) : null;
      const workflowId = b.workflowId ? String(b.workflowId) : (card?.workflowId || null);
      const root = workflowId ? cards.find(c => c.workflowId === workflowId && c.workflow) : null;
      if (card?.cloudManagerEnabled === false || root?.cloudManagerEnabled === false) {
        return sendJson(res, 403, { ok: false, error: 'Cloud Manager is disabled for this chat/workflow.' });
      }
      const result = await cloudManager.askManager({
        question,
        context: String(b.context || ''),
        cwd: b.cwd || card?.cwd || root?.cwd || config.defaultWorkspace,
        source: 'worker_stuck',
        cardId,
        workflowId,
        allowFallback: true,
      });
      if (card) {
        appendCardLog(
          card,
          result.ok
            ? `[CLOUD-MANAGER] (${result.manager || 'manager'}, ${result.ms || 0}ms) Answered worker escalation.`
            : `[CLOUD-MANAGER] Worker escalation declined: ${result.error || 'unavailable'}`,
          'CLOUD-MANAGER'
        );
      }
      return sendJson(res, 200, result);
    }

    // ---- Gate all /api/*, /v1/*, /agents behind Auth when accessed remotely ----
    const isApi = pathname.startsWith('/api/') || pathname.startsWith('/v1/') || pathname === '/agents' || pathname === '/.well-known/agent.json';
    if (isApi && !isAuthorized(req)) {
      return sendJson(res, 401, { error: 'Authentication required for remote access.' });
    }

    // ---- Cloud Manager API (Status, Config, Manual Ask) ----
    if (req.method === 'GET' && pathname === '/api/manager/status') {
      const status = await cloudManager.getStatus({
        includeUsage: true,
        forceUsage: parsedUrl.searchParams.get('refresh') === '1',
      });
      return sendJson(res, 200, { manager: status });
    }
    if (req.method === 'PATCH' && pathname === '/api/manager/config') {
      const b = await readJsonBody(req);
      if (b.mode !== undefined && !VALID_MODES.includes(b.mode)) {
        return sendJson(res, 400, { error: `Invalid mode. Expected one of: ${VALID_MODES.join(', ')}` });
      }
      if (b.manager !== undefined && !VALID_MANAGERS.includes(b.manager)) {
        return sendJson(res, 400, { error: `Invalid manager. Expected one of: ${VALID_MANAGERS.join(', ')}` });
      }
      if (b.effort !== undefined && !VALID_EFFORTS.includes(b.effort)) {
        return sendJson(res, 400, { error: `Invalid effort. Expected one of: ${VALID_EFFORTS.join(', ')}` });
      }
      const updated = cloudManager.updateConfig(b || {});
      return sendJson(res, 200, { manager: updated });
    }
    if (req.method === 'POST' && pathname === '/api/manager/ask') {
      const b = await readJsonBody(req);
      const question = String(b.question || '').trim();
      if (!question) {
        return sendJson(res, 400, { ok: false, error: 'Question is required.' });
      }
      const result = await cloudManager.askManager({
        question,
        context: String(b.context || ''),
        cwd: b.cwd || config.defaultWorkspace,
        source: b.source || 'manual',
        cardId: b.cardId || null,
        workflowId: b.workflowId || null,
        managerOverride: b.managerOverride || null,
        effortOverride: b.effortOverride || null,
        force: b.force !== false,
      });
      return sendJson(res, 200, result);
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
      res.write(`event: hello\ndata: ${JSON.stringify({ ok: true, buildVersion })}\n\n`);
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

    // ---- Native Cluster Mode Switcher (27B Pool / Daily 3-GPU) & Live Speed Benchmark ----
    if (req.method === 'GET' && pathname === '/api/cluster/status') {
      if (!clusterManager.getStatus().switching) {
        await clusterManager.detectActiveMode().catch(() => {});
        if (parsedUrl.searchParams.get('refresh') === '1') {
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

    // ---- Native Cloudflare Tunnel Control (Start / Stop / Live HTTPS URL) ----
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
      const tunnel = await tunnelManager.stop();
      return sendJson(res, 200, { ok: true, tunnel });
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

    // ---- Kanban Board CRUD + Run/Cancel ----
    if (req.method === 'GET' && pathname === '/api/kanban') {
      return sendJson(res, 200, { cards });
    }
    if (req.method === 'POST' && pathname === '/api/kanban') {
      const b = await readJsonBody(req);
      const spec = { ...b, workflowId: undefined };
      if (b.assignments !== undefined) {
        if (b.mode !== 'swarm' || !Array.isArray(b.assignments) || !b.cwd || !fs.statSync(b.cwd, { throwIfNoEntry: false })?.isDirectory()) {
          return sendJson(res, 400, { error: 'Select a project folder and supply a valid swarm assignment list.' });
        }
        try {
          spec.assignments = validatePlan({ tasks: b.assignments }, path.resolve(b.cwd), true).tasks;
          spec.requireThree = true;
        } catch (error) { return sendJson(res, 400, { error: error.message }); }
      }
      const card = createAndRunCard(spec);
      return sendJson(res, 200, { card });
    }
    if (req.method === 'PATCH' && pathname.startsWith('/api/kanban/')) {
      const id = pathname.split('/')[3];
      const card = cards.find(c => c.id === id);
      if (!card) return sendJson(res, 404, { error: 'Card not found' });
      const b = await readJsonBody(req);
      const editable = card.workflowId
        ? ['title', 'column']
        : ['title', 'prompt', 'column', 'mode', 'node', 'cwd', 'files', 'noThink', 'worktree', 'headed'];
      for (const k of editable) {
        if (b[k] !== undefined) card[k] = b[k];
      }
      if (b.column === 'done' && card.status !== 'running' && !card.workflowId) card.status = 'done';
      saveCards();
      broadcast('card', card);
      return sendJson(res, 200, { card });
    }
    if (req.method === 'POST' && pathname.startsWith('/api/kanban/') && (pathname.endsWith('/run') || pathname.endsWith('/resume'))) {
      const id = pathname.split('/')[3];
      const card = cards.find(c => c.id === id);
      if (!card) return sendJson(res, 404, { error: 'Card not found' });
      if (!startCard(card)) return sendJson(res, 409, { error: 'Only paused or blocked workflows can be resumed.' });
      if (card.workflowId) void workflows.tick();
      return sendJson(res, 200, { card });
    }
    if (req.method === 'POST' && pathname.startsWith('/api/kanban/') && pathname.endsWith('/cancel')) {
      const id = pathname.split('/')[3];
      const card = cards.find(c => c.id === id);
      if (card) {
        workflows.pause(card);
        const stopped = card.workflowId
          ? cards.filter(candidate => candidate.workflowId === card.workflowId && ['idle', 'running', 'interrupted'].includes(candidate.status))
          : [card];
        for (const candidate of stopped) {
          candidate.status = 'cancelled';
          candidate.column = 'review';
          candidate.endedAt = new Date().toISOString();
          const proc = activeProcs.get(candidate.id);
          if (proc) { killProcessTree(proc); }
        }
        saveCards();
        stopped.forEach(candidate => {
          broadcast('card', candidate);
          if (candidate.planId && !candidate.workflow) planManager.syncFromCard(candidate);
        });
      }
      return sendJson(res, 200, { ok: true, card });
    }

    // ---- Milestone Plans (Plan Mode + Dynamic Auto-Planning) ----
    if (req.method === 'GET' && pathname === '/api/plans') {
      const filterCwd = parsedUrl.searchParams.get('cwd');
      return sendJson(res, 200, { plans: planManager.list(filterCwd || null) });
    }
    if (req.method === 'POST' && pathname === '/api/plans') {
      const b = await readJsonBody(req);
      const goal = String(b.goal || '').trim();
      if (!goal) return sendJson(res, 400, { error: 'Goal is required to generate a plan.' });
      const enableCloudManager = b.enableCloudManager !== false && b.cloudManagerEnabled !== false;
      const targetCwd = b.cwd && fs.statSync(b.cwd, { throwIfNoEntry: false })?.isDirectory()
        ? path.resolve(b.cwd)
        : config.defaultWorkspace;
      updateProjectContext(targetCwd);
      try {
        const { planned } = await draftPlanWithOptionalCloud(goal, targetCwd, enableCloudManager);
        const plan = planManager.create({
          ...planned,
          goal,
          cwd: targetCwd,
          autoAdvance: Boolean(b.autoAdvance),
          cloudManagerEnabled: enableCloudManager,
          source: 'api',
        });
        let started = null;
        if (b.startImmediately) {
          started = planManager.runMilestone(plan.id);
        }
        return sendJson(res, 200, { plan: started?.plan || plan, card: started?.card || null });
      } catch (err) {
        return sendJson(res, 502, { error: err.message });
      }
    }
    if (req.method === 'POST' && pathname.startsWith('/api/plans/') && pathname.endsWith('/run-next')) {
      const id = pathname.split('/')[3];
      const b = await readJsonBody(req).catch(() => ({}));
      try {
        const result = planManager.runMilestone(id, null, typeof b.autoAdvance === 'boolean' ? { autoAdvance: b.autoAdvance } : {});
        return sendJson(res, 200, result);
      } catch (err) {
        return sendJson(res, 400, { error: err.message });
      }
    }
    if (req.method === 'POST' && pathname.startsWith('/api/plans/') && pathname.includes('/milestones/') && pathname.endsWith('/run')) {
      const parts = pathname.split('/');
      const id = parts[3];
      const mid = parts[5];
      const b = await readJsonBody(req).catch(() => ({}));
      try {
        const result = planManager.runMilestone(id, mid, typeof b.autoAdvance === 'boolean' ? { autoAdvance: b.autoAdvance } : {});
        return sendJson(res, 200, result);
      } catch (err) {
        return sendJson(res, 400, { error: err.message });
      }
    }
    if (req.method === 'POST' && /^\/api\/plans\/[^/]+\/mode$/.test(pathname)) {
      const b = await readJsonBody(req);
      try {
        const result = planManager.setRemainingMode(pathname.split('/')[3], b.mode);
        return sendJson(res, 200, result);
      } catch (err) {
        return sendJson(res, 409, { error: err.message });
      }
    }
    if (req.method === 'PATCH' && pathname.startsWith('/api/plans/')) {
      const id = pathname.split('/')[3];
      const b = await readJsonBody(req);
      const updated = planManager.update(id, b);
      if (!updated) return sendJson(res, 404, { error: 'Plan not found' });
      return sendJson(res, 200, { plan: updated });
    }
    if (req.method === 'DELETE' && pathname.startsWith('/api/plans/')) {
      const id = pathname.split('/')[3];
      if (!planManager.remove(id)) return sendJson(res, 404, { error: 'Plan not found' });
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === 'DELETE' && pathname.startsWith('/api/kanban/')) {
      const id = pathname.split('/')[3];
      const card = cards.find(c => c.id === id);
      if (card?.workflowId) {
        const root = cards.find(c => c.workflowId === card.workflowId && c.workflow);
        if (root && root.workflow.status !== 'passed') return sendJson(res, 409, { error: 'This card belongs to a resumable workflow.' });
        if (root === card) {
          for (const sibling of cards.filter(candidate => candidate !== root && candidate.workflowId === root.workflowId)) {
            delete sibling.workflowId;
            delete sibling.workflowRound;
            delete sibling.objectiveId;
            delete sibling.requestedNode;
            broadcast('card', sibling);
          }
        }
      }
      const proc = activeProcs.get(id);
      if (proc) { killProcessTree(proc); activeProcs.delete(id); }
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
      if (existing) {
        updateProjectContext(resolved);
        return sendJson(res, 200, { project: existing, projects });
      }
      const proj = {
        id: 'proj_' + Date.now().toString(36),
        name: String(b.name || path.basename(resolved) || 'Project').trim(),
        path: resolved,
        description: String(b.description || '').trim(),
        createdAt: new Date().toISOString(),
      };
      projects.unshift(proj);
      saveProjects();
      updateProjectContext(resolved);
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
      const cwdLower = cwd.toLowerCase();
      const targetLower = target.toLowerCase();
      const inside = targetLower === cwdLower || targetLower.startsWith(cwdLower + path.sep);
      if (!inside || !fs.existsSync(target) || fs.statSync(target).isDirectory()) {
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
      const allowed = [
        DATA_DIR.toLowerCase(),
        LEGACY_WORK.toLowerCase(),
        path.resolve('C:\\Users\\pickl\\.gemini\\antigravity\\brain').toLowerCase(),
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
      const cleanSummary = (raw, maxLen = 220) => {
        const s = String(raw || '').replace(/\s+/g, ' ').trim();
        if (s.length <= maxLen) return s;
        const cut = s.slice(0, maxLen);
        const lastBoundary = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('; '), cut.lastIndexOf(' '));
        return (lastBoundary > 80 ? cut.slice(0, lastBoundary) : cut).replace(/[,;:\s]+$/, '') + '…';
      };
      const ids = new Set(Array.isArray(b.cardIds) ? b.cardIds : []);
      const plan = b.planId ? planManager.get(b.planId) : null;
      if (plan) {
        for (const m of plan.milestones || []) {
          if (m.cardId) ids.add(m.cardId);
        }
      }
      const directMatched = cards.filter(card => ids.has(card.id));
      const workflowIds = new Set(directMatched.map(card => card.workflowId).filter(Boolean));
      const groupCards = cards.filter(card => ids.has(card.id) || (card.workflowId && workflowIds.has(card.workflowId)));
      const roots = groupCards.filter(card => card.workflow)
        .sort((a, bCard) => Date.parse(a.createdAt || 0) - Date.parse(bCard.createdAt || 0));
      const workers = groupCards.filter(card => !(card.mode === 'swarm' && card.workflow?.plan));
      const editedFiles = [...new Set(workers.flatMap(c => [...(c.editedFiles || []), ...(c.mergedFiles || [])]).filter(Boolean))];
      const allPassed = plan
        ? plan.status === 'completed'
        : roots.length > 0
          ? roots.every(r => r.workflow?.status === 'passed')
          : directMatched.length > 0 && directMatched.every(c => c.status === 'done');

      const lines = [];
      lines.push(allPassed ? '### Result — Completed & Verified' : '### Result — Needs Attention');
      if (plan) {
        const doneCount = (plan.milestones || []).filter(m => m.status === 'done').length;
        lines.push(`**Plan:** ${plan.title || plan.id} (${doneCount}/${(plan.milestones || []).length} milestones done)`);
        for (let i = 0; i < (plan.milestones || []).length; i++) {
          const m = plan.milestones[i];
          const icon = m.status === 'done' ? '✅' : m.status === 'failed' ? '❌' : m.status === 'paused' ? '⏸️' : '⏳';
          const detail = m.summary ? ` — ${cleanSummary(m.summary, 160)}` : '';
          lines.push(`- ${icon} **M${i + 1}: ${m.title}** (${m.status})${detail}`);
        }
      } else {
        for (const r of roots) {
          const wf = r.workflow || {};
          const icon = wf.status === 'passed' ? '✅' : wf.status === 'blocked' ? '❌' : 'ℹ️';
          lines.push(`- ${icon} **${r.title}** — ${wf.status}${wf.round > 0 ? ` (after ${wf.round} repair round${wf.round === 1 ? '' : 's'})` : ''}: ${cleanSummary(wf.reason || r.summary || '', 200)}`);
        }
        if (roots.length === 0) {
          for (const c of directMatched) {
            const icon = c.status === 'done' ? '✅' : '❌';
            const detail = cleanSummary(c.structuredOutcome?.summary || c.summary || c.failureReason || c.status, 200);
            lines.push(`- ${icon} **${c.title}** (${String(c.node || 'worker').toUpperCase()}) — ${detail}`);
          }
        }
      }
      if (editedFiles.length > 0) {
        lines.push('');
        lines.push(`**Files updated (${editedFiles.length}):** ${editedFiles.slice(0, 24).map(f => `\`${f}\``).join(', ')}${editedFiles.length > 24 ? ` (+${editedFiles.length - 24} more)` : ''}`);
      }
      // Only show verification from the latest relevant root (never show M1's PASS when M2 failed)
      const latestRoot = roots.length > 0 ? roots[roots.length - 1] : null;
      if (latestRoot?.workflow?.verification && (allPassed || latestRoot.workflow.status !== 'passed')) {
        const latestVer = latestRoot.workflow.verification;
        lines.push(`**Latest verification:** ${latestVer.ok ? 'PASS' : 'FAIL'} — ${cleanSummary(latestVer.summary || latestVer.kind, 180)}`);
      }
      // Show worker highlights only from the latest root (or direct cards) so milestones aren't mashed together
      const scopeWorkers = latestRoot
        ? workers.filter(w => w.workflowId === latestRoot.workflowId)
        : workers;
      const workerHighlights = scopeWorkers
        .filter(c => c.status === 'done' && (c.structuredOutcome?.summary || c.summary))
        .slice(0, 6);
      if (workerHighlights.length > 0) {
        lines.push('');
        lines.push('**Summary of completed work:**');
        for (const w of workerHighlights) {
          const txt = cleanSummary(w.structuredOutcome?.summary || w.summary || '', 220);
          if (txt) lines.push(`- **${String(w.lane || w.node || 'worker').toUpperCase()}**: ${txt}`);
        }
      }
      const report = lines.join('\n') || 'All worker tasks finished.';
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache' });
      res.end('event: content\ndata: ' + JSON.stringify({ delta: report }) + '\n\nevent: done\ndata: {}\n\n');
      return;
    }

    if (req.method === 'POST' && pathname === '/api/chat/stream') {
      const body = await readJsonBody(req);
      if (body.cwd && !fs.statSync(body.cwd, { throwIfNoEntry: false })?.isDirectory()) {
        return sendJson(res, 400, { error: 'The selected project directory is unavailable.' });
      }
      const messages = Array.isArray(body.messages) ? body.messages : [];
      const userMessages = messages.filter(message => message.role === 'user');
      const goal = userMessages.at(-1)?.content;
      const previousAssistant = messages.findLast(message => message.role === 'assistant')?.content;
      const previousRequest = userMessages.at(-2)?.content;
      const rawChatMode = String(body.chatMode || '').toLowerCase();
      const explicitSwarmDirective = typeof goal === 'string' && (/^\s*\/swarm(?:\s|$)/i.test(goal) || /\bswarm\s+swarm\b/i.test(goal));
      const chatMode = (rawChatMode === 'chat' && explicitSwarmDirective) ? 'swarm' : rawChatMode;
      const enableCloudManager = body.enableCloudManager !== false && body.cloudManagerEnabled !== false;
      const targetCwd = body.cwd ? path.resolve(body.cwd) : config.defaultWorkspace;
      const modeChange = requestedPlanMode(goal);
      if (modeChange) {
        const candidates = planManager.list(targetCwd).filter(p => p.status !== 'completed');
        const selected = body.activePlanId ? candidates.find(p => p.id === body.activePlanId)
          : candidates.length === 1 ? candidates[0] : null;
        if (!selected) return sendJson(res, 409, { error: candidates.length
          ? 'Choose the plan to change using its plan card.' : 'No active plan in this project. Select a project with an unfinished plan.' });
        let result;
        try { result = planManager.setRemainingMode(selected.id, modeChange); }
        catch (err) { return sendJson(res, 409, { error: err.message }); }
        const label = modeChange === 'swarm' ? '3-GPU Swarm' : 'single agent';
        const summary = result.changed
          ? 'Switched ' + result.changed + ' unfinished milestone(s) to **' + label + '**.'
          : 'All unfinished milestones already use **' + label + '**.';
        const event = (name, data) => 'event: ' + name + '\ndata: ' + JSON.stringify(data) + '\n\n';
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache' });
        return res.end(event('plan_updated', { plan: result.plan, changed: result.changed }) +
          event('content', { delta: summary + ' No jobs started. Select **Run Next** when ready.' }) +
          event('done', { node: 'Plan Manager' }));
      }
      if (body.cwd) updateProjectContext(targetCwd);
      const planDecision = body.disableAutoPlan || typeof goal !== 'string'
        ? { shouldPlan: false, autoAdvance: false, reason: 'disabled', cleanGoal: goal }
        : shouldAutoMilestone(goal, targetCwd, { chatMode });

      if (planDecision.shouldPlan) {
        const cleanGoal = planDecision.cleanGoal || (typeof goal === 'string' ? goal.trim() : '');
        if (!cleanGoal) return sendJson(res, 400, { error: 'Enter a project goal to draft a milestone plan.' });
        const event = (name, data) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache' });
        res.write(event('status', { node: 'auto', phase: 'planning', turn: 1 }));
        try {
          const { planned, plannerLabel } = await draftPlanWithOptionalCloud(cleanGoal, targetCwd, enableCloudManager);
          const plan = planManager.create({
            ...planned,
            goal: cleanGoal,
            cwd: targetCwd,
            autoAdvance: planDecision.autoAdvance,
            cloudManagerEnabled: enableCloudManager,
            source: planDecision.reason,
          });
          let started = null;
          if (planDecision.autoAdvance) {
            started = planManager.runMilestone(plan.id);
          }
          const activePlan = started?.plan || plan;
          res.write(event('plan_created', { plan: activePlan, cardId: started?.card?.id || null, reason: planDecision.reason }));
          if (started?.card) {
            const toolId = 'plan_' + started.card.id;
            res.write(event('tool_start', { id: toolId, name: started.milestone.mode === 'swarm' ? 'dispatch_swarm' : 'delegate_node', args: { title: started.card.title } }));
            res.write(event('tool_result', {
              id: toolId,
              ok: true,
              cardId: started.card.id,
              ms: 0,
              output: JSON.stringify({ dispatched: true, cardId: started.card.id, planId: activePlan.id, milestoneId: started.milestone.id }),
            }));
          }
          const intro = planDecision.autoAdvance
            ? `Split this project dynamically into **${activePlan.milestones.length} focused milestones** (saved to \`PLAN.md\`) so each pass stays well within local GPU context limits. **Milestone 1 (${started?.milestone?.title || ''})** is already running, and Distragent will automatically advance to the next milestone as each passes verification.`
            : `Drafted a **${activePlan.milestones.length}-milestone plan** (saved to \`PLAN.md\`). Review the milestones below and click **Run Next Milestone** or enable **Auto-Advance** to execute step-by-step over time.`;
          res.write(event('content', { delta: intro }));
          res.write(event('done', { node: plannerLabel }));
          res.end();
        } catch (err) {
          res.write(event('error', { error: err.message }));
          res.end();
        }
        return;
      }

      const explicitSlashSwarm = explicitSwarmDirective;
      const requested = (chatMode === 'chat' && !explicitSlashSwarm)
        ? null
        : swarmRequest(goal, {
            mode: chatMode === 'swarm' ? 'swarm' : body.workflowMode,
            delegation: chatMode === 'swarm' || (body.enableDelegation !== false && chatMode !== 'chat'),
            previousAssistant,
            previousRequest: typeof previousRequest === 'string' ? previousRequest : '',
          });
      const workflow = workflows.recorder(requested?.prompt || (typeof goal === 'string' ? goal : ''));
      if (requested) {
        if (!requested.prompt) return sendJson(res, 400, { error: 'Enter a project task after /swarm.' });
        const poolOnline = await refreshPoolFlag();
        const title = requested.prompt.split(/\r?\n/, 1)[0].slice(0, 80);
        const files = Array.isArray(body.workflowFiles)
          ? body.workflowFiles.filter(file => typeof file === 'string' && file.length <= 260).slice(0, 20)
          : [];
        const prompt = files.length
          ? requested.prompt + '\n\nProject files provided for context: ' + files.join(', ')
          : requested.prompt;
        const card = poolOnline
          ? workflow.create({
              title,
              prompt,
              files: [],
              preloadFiles: files.slice(0, 4),
              mode: 'coder',
              node: 'pool',
              worktree: false,
              noThink: !body.enableThinking,
              maxTurns: 48,
              maxRetries: 2,
              cloudManagerEnabled: enableCloudManager,
              cwd: body.cwd || config.defaultWorkspace,
            })
          : workflow.create({
              title,
              prompt,
              files,
              mode: 'swarm',
              requireThree: requested.requireThree,
              enableThinking: Boolean(body.enableThinking),
              cloudManagerEnabled: enableCloudManager,
              cwd: body.cwd || config.defaultWorkspace,
            });
        workflow.seal();
        const toolId = 'workflow_' + card.id;
        const event = (name, data) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache' });
        res.end(
          event('tool_start', { id: toolId, name: poolOnline ? 'delegate_node' : 'dispatch_swarm', args: { node: poolOnline ? 'pool' : 'main+dell+laptop', title, files } }) +
          event('tool_result', {
            id: toolId, ok: true, cardId: card.id, ms: 0,
            output: JSON.stringify({ dispatched: true, cardId: card.id, nodes: card.nodes, status: card.workflow.status }),
          }) +
          event('content', {
            delta: poolOnline
              ? 'Queued on the **27B Pooled Brain (Main 3080 + Dell 2070)**. The agent has full workspace access and will build, verify, and pivot automatically until checks pass.'
              : 'Queued a **3-GPU Swarm** workflow. The server will run workers, verify the project, and queue repairs if checks fail.',
          }) +
          event('done', { node: poolOnline ? 'pool' : 'auto' })
        );
        void workflows.tick();
        return;
      }
      try {
        return await handleAgentChatStream(req, res, body, {
          resolveTarget, hasImageContent, defaultWorkspace: config.defaultWorkspace,
          createAndRunCard: spec => workflow.create({ ...spec, cloudManagerEnabled: enableCloudManager }),
          createAndStartPlan: async ({ title, summary, goal: planGoal, autoAdvance = true, milestones = null, cwd: planCwd }) => {
            const pCwd = planCwd ? path.resolve(planCwd) : targetCwd;
            let planned;
            if (Array.isArray(milestones) && milestones.length > 0) {
              planned = {
                title: title || planGoal.slice(0, 72),
                summary: summary || '',
                milestones: milestones.slice(0, 6).map((m, idx) => ({
                  title: String(m.title || `Milestone ${idx + 1}`).slice(0, 80),
                  goal: String(m.goal || planGoal),
                  acceptanceCriteria: String(m.acceptanceCriteria || 'Project checks and build pass cleanly.'),
                  mode: m.mode === 'swarm' ? 'swarm' : 'coder',
                  enableThinking: Boolean(m.enableThinking),
                })),
              };
            } else {
              const drafted = await draftPlanWithOptionalCloud(planGoal, pCwd, enableCloudManager);
              planned = {
                ...drafted.planned,
                ...(title ? { title } : {}),
                ...(summary ? { summary } : {}),
              };
            }
            const plan = planManager.create({
              ...planned,
              goal: planGoal,
              cwd: pCwd,
              autoAdvance: Boolean(autoAdvance),
              cloudManagerEnabled: enableCloudManager,
              source: 'agent_self_planned',
            });
            let started = null;
            if (autoAdvance) {
              started = planManager.runMilestone(plan.id);
            }
            return { plan: started?.plan || plan, card: started?.card || null };
          },
          getClusterSnapshot,
          onProjectVerified: updateProjectContext,
          queueVerification: cwd => workflow.create({
            title: 'Verify chat edits',
            prompt: 'Run project verification on the saved chat edits.',
            mode: 'verify',
            cloudManagerEnabled: enableCloudManager,
            cwd,
          }),
        });
      } finally {
        adoptDelegatedSwarm(workflow.seal());
        void workflows.tick();
      }
    }

    if (req.method === 'POST' && pathname === '/v1/chat/completions') {
      const body = await readJsonBody(req);
      const isVision = hasImageContent(body) || String(body.model || '').toLowerCase().includes('vision');
      const tools = !!body.tools?.length;
      const task = classifyTask(body.messages, tools);
      let target = await resolveTarget(body.model, isVision, { task, tools });
      // Raw OpenAI clients do not run our reasoning splitter. Opt in via template kwargs.
      const upstreamBody = { ...body, model: target.model,
        chat_template_kwargs: { enable_thinking: false, ...body.chat_template_kwargs } };
      const proxyAbort = new AbortController();
      const onClientClose = () => proxyAbort.abort();
      res.on('close', onClientClose);
      try {
        const signal = AbortSignal.any([proxyAbort.signal, AbortSignal.timeout(360000)]);
        const auto = !body.model || ['auto', 'workbench-auto'].includes(String(body.model).toLowerCase().trim());
        const exclude = [];
        let upstreamRes;
        // Routed workers retry their own explicit model requests in LlmClient.
        // Auto API calls can switch nodes only before response headers are forwarded.
        while (true) {
          exclude.push(target.id);
          upstreamBody.model = target.model;
          let failure;
          try {
            upstreamRes = await fetch(`http://${target.host}:${target.port}/v1/chat/completions`, {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(upstreamBody), signal,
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
          await forwardStream(upstreamRes.body, chunk => res.write(chunk));
        } else if (upstreamRes.body) {
          for await (const chunk of upstreamRes.body) {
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
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=31536000' });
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
  cards.filter(card => card.workflow).forEach(adoptDelegatedSwarm);
  workflows.recover();
  // Reconcile any interrupted non-workflow milestone cards so plans never stay stuck in 'running' across restarts
  for (const c of cards) {
    if (c.planId && !c.workflow && c.status === 'interrupted') {
      try { planManager.syncFromCard(c); } catch {}
    }
  }
  setInterval(() => void refreshPoolFlag(), 5000).unref();
  void refreshPoolFlag();
  setInterval(() => void workflows.tick(), 2000).unref();
  void workflows.tick();
  console.log(`Distragent listening on http://${HOST}:${PORT}`);
  console.log(`  Web UI:     http://${HOST}:${PORT}/`);
  console.log(`  OpenAI API: http://${HOST}:${PORT}/v1/chat/completions`);
  console.log(`  A2A Cards:  http://${HOST}:${PORT}/.well-known/agent.json`);
});
