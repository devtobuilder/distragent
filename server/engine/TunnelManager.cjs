// server/engine/TunnelManager.cjs
// Native Cloudflare Tunnel manager for Distragent (:18000)
// Supports:
//   - 'quick': instant free HTTPS URL via `cloudflared tunnel --url http://127.0.0.1:<port>`
//   - 'named': permanent custom-domain tunnel via `cloudflared tunnel run --token <token>`
// Broadcasts live status + hosted HTTPS URL over SSE (`tunnel_status`).

const fs = require('node:fs');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');

function killProcessTree(proc) {
  if (!proc || !proc.pid) return;
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    } else {
      try { process.kill(-proc.pid, 'SIGKILL'); } catch { proc.kill('SIGKILL'); }
    }
  } catch {}
}

function nowTime() {
  return new Date().toTimeString().slice(0, 8);
}

function findCloudflaredBinary() {
  const candidates = [
    process.env.CLOUDFLARED_PATH,
    'C:\\Program Files (x86)\\cloudflared\\cloudflared.exe',
    'C:\\Program Files\\cloudflared\\cloudflared.exe',
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'cloudflared', 'cloudflared.exe') : null,
    process.env.USERPROFILE ? path.join(process.env.USERPROFILE, 'cloudflared.exe') : null,
  ].filter(Boolean);

  for (const p of candidates) {
    try {
      if (fs.existsSync(p) && fs.statSync(p).isFile()) return p;
    } catch {}
  }

  try {
    const out = execFileSync(process.platform === 'win32' ? 'where.exe' : 'which', ['cloudflared'], {
      encoding: 'utf8',
      timeout: 3000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const first = String(out || '').trim().split(/\r?\n/)[0]?.trim();
    if (first && fs.existsSync(first)) return first;
  } catch {}

  return null;
}

function normalizeUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (/^https?:\/\//i.test(s)) return s.replace(/\/+$/, '');
  return 'https://' + s.replace(/^\/+|\/+$/g, '');
}

async function probeQuickTunnel(url) {
  try {
    const response = await fetch(`${url}/health`, {
      redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(4000),
    });
    if (![200, 503].includes(response.status)) return false;
    return (await response.json()).app === 'Distragent';
  } catch {
    return false;
  }
}

function createTunnelManager({
  port = 18000,
  dataFile = path.resolve(__dirname, '..', '..', 'data', 'tunnel.json'),
  broadcast = () => {},
  isAuthInitialized = () => true,
  findBinary = findCloudflaredBinary,
  spawnProc = spawn,
  killTree = killProcessTree,
  probePublicOrigin = probeQuickTunnel,
} = {}) {
  let savedConfig = { token: '', customHostname: '', lastMode: 'quick' };
  try {
    if (fs.existsSync(dataFile)) {
      const parsed = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
      savedConfig = {
        token: String(parsed?.token || ''),
        customHostname: String(parsed?.customHostname || ''),
        lastMode: parsed?.lastMode === 'named' ? 'named' : 'quick',
      };
    }
  } catch {}

  function saveConfig() {
    try {
      fs.mkdirSync(path.dirname(dataFile), { recursive: true });
      fs.writeFileSync(dataFile, JSON.stringify(savedConfig, null, 2), 'utf8');
    } catch {}
  }

  let activeChild = null;
  let stoppingExplicitly = false;

  const state = {
    status: 'stopped', // 'stopped' | 'starting' | 'running' | 'stopping' | 'error'
    running: false,
    mode: savedConfig.lastMode || 'quick',
    url: null,
    pid: null,
    startedAt: null,
    error: null,
    logs: [],
    binaryPath: findBinary(),
  };

  function getStatus() {
    return {
      status: state.status,
      running: state.running,
      mode: state.mode,
      url: state.url,
      pid: state.pid,
      startedAt: state.startedAt,
      error: state.error,
      cloudflaredInstalled: Boolean(state.binaryPath),
      binaryPath: state.binaryPath,
      hasSavedToken: Boolean(savedConfig.token),
      customHostname: savedConfig.customHostname || '',
      logs: state.logs.slice(-30),
    };
  }

  function emit() {
    try { broadcast('tunnel_status', getStatus()); } catch {}
  }

  function pushLog(text, level = 'info') {
    const clean = String(text || '').trim();
    if (!clean) return;
    // Never leak tunnel tokens into logs
    const safe = savedConfig.token ? clean.split(savedConfig.token).join('***TOKEN***') : clean;
    state.logs.push({ ts: nowTime(), text: safe.slice(0, 300), level });
    if (state.logs.length > 50) state.logs = state.logs.slice(-50);
  }

  async function watchQuickTunnel(child, url) {
    let failures = 0;
    const current = () => activeChild === child && !stoppingExplicitly;
    while (current()) {
      const ready = await probePublicOrigin(url).catch(() => false);
      if (!current()) return;
      if (ready) {
        failures = 0;
        if (!state.running || state.url !== url) {
          state.status = 'running';
          state.running = true;
          state.url = url;
          state.error = null;
          pushLog(`Tunnel ONLINE: ${url}`);
          emit();
        }
      } else {
        failures++;
        if ((state.running && failures >= 2) || failures === 10) {
          const message = 'Waiting for Cloudflare DNS and the public connection to Distragent.';
          state.status = 'starting';
          state.running = false;
          state.url = null;
          state.error = message;
          pushLog(message, 'warn');
          emit();
        }
      }
      await delay(state.running ? 15000 : 1800, undefined, { ref: false });
    }
  }

  function updateConfig({ token, customHostname, clearToken = false } = {}) {
    if (clearToken) {
      savedConfig.token = '';
    } else if (typeof token === 'string' && token.trim()) {
      savedConfig.token = token.trim();
    }
    if (typeof customHostname === 'string') {
      savedConfig.customHostname = customHostname.trim() ? normalizeUrl(customHostname) : '';
    }
    saveConfig();
    emit();
    return getStatus();
  }

  async function start({ mode = 'quick', token = '', customHostname = '', saveToken = true } = {}) {
    const targetMode = mode === 'named' ? 'named' : 'quick';

    if (!isAuthInitialized()) {
      const err = new Error('Set your Remote Login password first (on the left) before opening a public Cloudflare Tunnel.');
      err.statusCode = 400;
      throw err;
    }

    if (activeChild && (state.status === 'running' || state.status === 'starting')) {
      return getStatus();
    }

    state.binaryPath = findBinary();
    if (!state.binaryPath) {
      const err = new Error('cloudflared is not installed. Install it via `winget install Cloudflare.cloudflared` and try again.');
      err.statusCode = 503;
      throw err;
    }

    let useToken = '';
    if (targetMode === 'named') {
      useToken = String(token || '').trim() || savedConfig.token;
      if (!useToken) {
        const err = new Error('Paste your Cloudflare Tunnel token (from Cloudflare Zero Trust) or switch to Instant Quick Tunnel.');
        err.statusCode = 400;
        throw err;
      }
      if (saveToken && String(token || '').trim()) {
        savedConfig.token = useToken;
      }
      if (typeof customHostname === 'string' && customHostname.trim()) {
        savedConfig.customHostname = normalizeUrl(customHostname);
      }
    }
    savedConfig.lastMode = targetMode;
    saveConfig();

    stoppingExplicitly = false;
    state.status = 'starting';
    state.running = false;
    state.mode = targetMode;
    state.url = targetMode === 'named' && savedConfig.customHostname ? savedConfig.customHostname : null;
    state.error = null;
    state.logs = [];
    state.startedAt = new Date().toISOString();

    const args = targetMode === 'named'
      ? ['tunnel', '--no-autoupdate', 'run', '--token', useToken]
      : ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`];

    pushLog(
      targetMode === 'named'
        ? 'Starting named Cloudflare Tunnel…'
        : `Starting instant Cloudflare Quick Tunnel -> http://127.0.0.1:${port}…`,
    );
    emit();

    const child = spawnProc(state.binaryPath, args, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    activeChild = child;
    state.pid = child.pid || null;
    emit();

    let quickCandidate = null;
    const handleLine = (rawLine) => {
      if (activeChild !== child || stoppingExplicitly) return;
      const line = String(rawLine || '').trim();
      if (!line) return;

      // Capture quick tunnel trycloudflare.com URL
      const quickMatch = line.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
      if (targetMode === 'quick' && quickMatch && !quickCandidate) {
        quickCandidate = quickMatch[0];
        pushLog('Cloudflare assigned a Quick Tunnel address. Checking public reachability.');
        emit();
        void watchQuickTunnel(child, quickCandidate);
        return;
      }

      // Named tunnel connection established
      if (targetMode === 'named' && /Registered tunnel connection/i.test(line)) {
        state.status = 'running';
        state.running = true;
        pushLog('Named Cloudflare Tunnel connected to edge.');
        emit();
        return;
      }

      if (/ERR|failed|error|unauthorized|invalid token/i.test(line)) {
        pushLog(line, 'warn');
        emit();
      }
    };

    const attachStream = (stream) => {
      if (!stream) return;
      let buf = '';
      stream.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        let idx;
        while ((idx = buf.indexOf('\n')) !== -1) {
          handleLine(buf.slice(0, idx));
          buf = buf.slice(idx + 1);
        }
      });
    };
    attachStream(child.stdout);
    attachStream(child.stderr);

    child.on('error', (err) => {
      if (activeChild !== child) return;
      activeChild = null;
      state.status = 'error';
      state.running = false;
      state.url = null;
      state.pid = null;
      state.error = err.message;
      pushLog(`Tunnel error: ${err.message}`, 'error');
      emit();
    });

    child.on('close', (code) => {
      if (activeChild !== child) return;
      activeChild = null;
      state.pid = null;
      state.running = false;
      if (stoppingExplicitly) {
        state.status = 'stopped';
        state.url = null;
        state.error = null;
        pushLog('Cloudflare Tunnel stopped.');
      } else {
        state.status = 'error';
        state.url = null;
        state.error = state.error || `cloudflared exited unexpectedly (code ${code ?? 'unknown'}).`;
        pushLog(state.error, 'error');
      }
      stoppingExplicitly = false;
      emit();
    });

    // Wait briefly (up to 12s) so quick-tunnel URL is often already populated in the HTTP response
    const waitUntil = Date.now() + 12000;
    while (Date.now() < waitUntil && state.status === 'starting' && activeChild === child) {
      await new Promise((r) => setTimeout(r, 250));
    }

    return getStatus();
  }

  async function stop() {
    if (!activeChild) {
      state.status = 'stopped';
      state.running = false;
      state.url = null;
      state.pid = null;
      state.error = null;
      emit();
      return getStatus();
    }
    stoppingExplicitly = true;
    state.status = 'stopping';
    pushLog('Stopping Cloudflare Tunnel…');
    emit();
    const child = activeChild;
    try { killTree(child); } catch {}
    const waitUntil = Date.now() + 5000;
    while (Date.now() < waitUntil && activeChild === child) {
      await new Promise((r) => setTimeout(r, 150));
    }
    activeChild = null;
    state.status = 'stopped';
    state.running = false;
    state.url = null;
    state.pid = null;
    state.error = null;
    stoppingExplicitly = false;
    emit();
    return getStatus();
  }

  return {
    getStatus,
    updateConfig,
    start,
    stop,
  };
}

module.exports = { createTunnelManager, findCloudflaredBinary };
