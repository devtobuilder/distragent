// server/engine/ClusterManager.cjs
// Native backend controller for switching Distragent's local GPU cluster between:
//   - pool2 : Option 1 — 2-GPU Ethernet-pooled 27B Brain (Main RTX 3080 10GB + Dell RTX 2070 8GB = 18GB VRAM, :18083)
//             while keeping Laptop Vision (:18082) & Voice (:18085) running untouched
//   - daily : 3-GPU Separate Daily Mode (Main :18080, Dell :18081, Laptop :18082 + Voice :18085)
//   - pool3 : 3-GPU Pooled 27B Brain (Main + Dell + Laptop = 26GB VRAM, Q4_K_M on :18083, for wired Laptop setups)
//
// Streams live stage + percentage progress, VRAM split, and live tok/s speed checks to Distragent over SSE.
// Automatically triggers a Windows UAC prompt ONLY when an elevated existing llama-server on :18080/:18083
// cannot be stopped normally; all newly spawned servers run non-elevated so subsequent switches need no UAC.

const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const DEFAULT_CLUSTER_ROOT = 'C:\\Users\\pickl\\Documents\\Codex\\2026-12-25\\so-here-s-what-i-ve-2';
const VALID_MODES = ['pool2', 'daily', 'pool3'];
const DELL_DIRECT_IP = '10.10.10.2';
const MAIN_DIRECT_IP = '10.10.10.1';
const DELL_RPC_PORT = 50052;
const POOL_PROFILES = {
  fast: { id: 'fast', label: 'Balanced Fast (40K ctx · ubatch 8 · 57/43)', ctxSize: 40960, microBatch: 8, tensorSplit2: '57,43' },
  max_ctx: { id: 'max_ctx', label: 'Max Context (65K ctx · ubatch 8 · 55/45)', ctxSize: 65536, microBatch: 8, tensorSplit2: '55,45' },
  exp_ub16: { id: 'exp_ub16', label: 'Experimental Prefill (40K ctx · ubatch 16)', ctxSize: 40960, microBatch: 16, tensorSplit2: '57,43' },
};

const POOL_MODELS = [
  {
    id: 'qwen3.8-27b-q3',
    label: 'Qwen3.8-27B (Q3_K_XL · 12.2 GB)',
    file: 'Qwen3.8-27B-UD-Q3_K_XL.gguf',
    minPool: 'pool2',
    isDeltaNet: true,
    sizeGb: 12.24,
    notes: '#1 for 18 GB 2-GPU Pool (keeps Laptop Vision/Voice active)',
    hfUrl: null,
  },
  {
    id: 'qwen3.8-27b-q4',
    label: 'Qwen3.8-27B (Q4_K_M · 15.4 GB)',
    file: 'Qwen3.8-27B-UD-Q4_K_M.gguf',
    minPool: 'pool3',
    isDeltaNet: true,
    sizeGb: 15.43,
    notes: '#1 overall Dec 2026 coding agent (~72.8% SWE-bench Verified · 26 GB 3-Pool)',
    hfUrl: null,
  },
  {
    id: 'gemma4-31b-q4',
    label: 'Gemma 4 31B Dense (Q4_K_M · 17.1 GB)',
    file: 'gemma-4-31B-it-Q4_K_M.gguf',
    minPool: 'pool3',
    isDeltaNet: false,
    sizeGb: 17.07,
    notes: '#2 for 26 GB 3-Pool — top LiveCodeBench logic + pure Attention (supports higher ubatch)',
    hfUrl: 'https://huggingface.co/unsloth/gemma-4-31B-it-GGUF/resolve/main/gemma-4-31B-it-Q4_K_M.gguf',
  },
  {
    id: 'gemma4-26b-a4b-q4',
    label: 'Gemma 4 26B-A4B MoE + Vision (UD-Q4_K_XL · 15.8 GB)',
    file: 'gemma-4-26B-A4B-it-UD-Q4_K_XL.gguf',
    projector: 'gemma-4-26B-A4B-it-mmproj-F16.gguf',
    projectorBytes: 1193058784,
    minPool: 'pool3',
    isDeltaNet: false,
    sizeGb: 15.84,
    notes: 'Default for 26 GB 3-Pool — fast 4B-active MoE + native Vision (--mmproj)',
    hfUrl: 'https://huggingface.co/unsloth/gemma-4-26B-A4B-it-GGUF/resolve/main/gemma-4-26B-A4B-it-UD-Q4_K_XL.gguf',
  },
];

function projectorArgs(model, workDir) {
  if (!model.projector) return [];
  const file = path.join(workDir, model.projector);
  const stat = fs.statSync(file, { throwIfNoEntry:false });
  if (!stat?.isFile() || stat.size !== model.projectorBytes) return [];
  // Leave the coordinator GPU's remaining VRAM available for KV and inference.
  return ['--mmproj', file, '--no-mmproj-offload'];
}

function poolMicroBatch(model, preset, requested, visionEnabled) {
  // llama.cpp caps non-causal image attention to one microbatch. Gemma 4
  // needs at least 70 image tokens, and 280 leaves room for wide screenshots.
  const fallback = model.isDeltaNet ? preset.microBatch : Math.max(32, preset.microBatch);
  const size = Number(requested) > 0 ? Number(requested) : fallback;
  return visionEnabled ? Math.max(280, size) : size;
}

function probeTcp(host, port, timeoutMs = 1200) {
  return new Promise((resolve) => {
    const sock = net.createConnection({ host, port });
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      try { sock.destroy(); } catch {}
      resolve(ok);
    };
    sock.setTimeout(timeoutMs);
    sock.once('connect', () => finish(true));
    sock.once('timeout', () => finish(false));
    sock.once('error', () => finish(false));
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function nowTime() {
  return new Date().toTimeString().slice(0, 8);
}

function runExec(cmd, args, { timeoutMs = 30000, cwd = undefined, env = undefined } = {}) {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    let timer = null;
    const child = spawn(cmd, args, {
      cwd,
      env: env || process.env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const resetTimer = () => {
      if (settled) return;
      if (timer) clearTimeout(timer);
      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          try { child.kill('SIGKILL'); } catch {}
          resolve({ ok: false, code: -1, stdout, stderr: stderr + '\nTimed out (no output)', timedOut: true });
        }, timeoutMs);
      }
    };
    resetTimer();

    child.stdout?.on('data', (d) => { resetTimer(); stdout += d.toString('utf8'); });
    child.stderr?.on('data', (d) => { resetTimer(); stderr += d.toString('utf8'); });
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve({ ok: false, code: -1, stdout, stderr: err.message });
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve({ ok: code === 0, code: code ?? 0, stdout, stderr });
    });
  });
}

function runPs(script, opts = {}) {
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  return runExec(
    'powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
    opts,
  );
}

async function fetchJsonWithTimeout(url, opts = {}, timeoutMs = 3000) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...opts, signal: ac.signal });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    return { ok: res.ok, status: res.status, json, text };
  } catch (err) {
    return { ok: false, status: 0, json: null, text: '', error: err.message };
  } finally {
    clearTimeout(timer);
  }
}

function createClusterManager({
  clusterRoot = DEFAULT_CLUSTER_ROOT,
  broadcast = () => {},
  onModeChanged = () => {},
  laptopAddress = '192.168.137.59',
  laptopMac = '',
  laptopLogin = 'ainode2',
  onLaptopAddress = () => {},
  execPs = runPs,
  execCmd = runExec,
  httpFetch = fetchJsonWithTimeout,
  tcpProbe = probeTcp,
} = {}) {
  const outputsDir = path.join(clusterRoot, 'outputs');
  const workDir = path.join(clusterRoot, 'work');
  const sshKey = path.join(workDir, 'workbench-ssh');
  const knownHosts = path.join(workDir, 'workbench-known-hosts');
  const pidFile = path.join(workDir, 'pool-tunnels.json');
  const dellStatusFile = path.join(workDir, 'dell-status.json');
  const laptopStatusFile = path.join(workDir, 'laptop-status.json');
  const poolLog = path.join(workDir, 'workbench-pooled.log');
  const dellRpcLog = path.join(workDir, 'dell-rpc.log');
  const laptopRpcLog = path.join(workDir, 'laptop-rpc.log');

  const state = {
    activeMode: 'unknown', // 'pool2' | 'daily' | 'pool3' | 'offline' | 'unknown'
    switching: false,
    targetMode: null,
    phase: 'idle', // 'idle' | 'stopping' | 'awaiting_uac' | 'rpc_starting' | 'loading_model' | 'verifying' | 'ready' | 'error'
    progress: 0,
    message: '',
    logs: [],
    vram: { main: null, dell: null },
    speed: null, // { promptTokPerSec, genTokPerSec, endpoint, testedAt }
    transport: null, // 'direct_tcp' | 'hybrid_tcp' | 'ssh_aesni' | null
    routes: null,
    profile: 'fast', // 'fast' | 'max_ctx' | 'exp_ub16'
    activeModelId: null,
    download: null, // { modelId, label, pct, downloadedGb, totalGb, active, error }
    network: {
      devices: { main:true, dell:false, laptop:false },
      mainDirectIpConfigured: false,
      dellDirectReachable: false,
      dellDirectEndpoint: `${DELL_DIRECT_IP}:${DELL_RPC_PORT}`,
      dellUfwHint: `sudo ufw allow in on eno1 from ${MAIN_DIRECT_IP} to ${DELL_DIRECT_IP} port ${DELL_RPC_PORT} proto tcp`,
      laptopDirectReachable: false,
      laptopDirectEndpoint: `${laptopAddress}:${DELL_RPC_PORT}`,
      laptopUfwHint: `sudo ufw allow in on wlp2s0 from 192.168.137.1 to ${laptopAddress} port ${DELL_RPC_PORT} proto tcp`,
    },
    error: null,
    updatedAt: new Date().toISOString(),
  };

  function emit() {
    state.updatedAt = new Date().toISOString();
    try { broadcast('cluster_status', getStatus()); } catch {}
  }

  function log(text, level = 'info') {
    state.logs.push({ ts: nowTime(), text: String(text), level });
    if (state.logs.length > 60) state.logs = state.logs.slice(-60);
    emit();
  }

  function setStage(phase, progress, message, extra = {}) {
    state.phase = phase;
    state.progress = Math.max(0, Math.min(100, Math.round(progress)));
    state.message = message;
    if (extra.error !== undefined) state.error = extra.error;
    log(message, phase === 'error' ? 'error' : phase === 'awaiting_uac' ? 'warn' : 'info');
  }

  function listPoolModels() {
    return POOL_MODELS.map((m) => {
      const fullPath = path.join(workDir, m.file);
      let installed = false;
      let actualGb = m.sizeGb;
      try {
        if (fs.existsSync(fullPath)) {
          const st = fs.statSync(fullPath);
          if (st.size > 100 * 1024 * 1024) {
            installed = true;
            actualGb = Number((st.size / (1024 ** 3)).toFixed(2));
          }
        }
      } catch {}
      return { ...m, installed, actualGb };
    });
  }

  function getStatus() {
    return {
      ...state,
      vram: { ...state.vram },
      speed: state.speed ? { ...state.speed } : null,
      network: {
        ...state.network,
        ...(state.routes?.dell === 'direct' ? { dellDirectReachable:true } : {}),
        ...(state.routes?.laptop === 'direct' ? { laptopDirectReachable:true } : {}),
      },
      download: state.download ? { ...state.download } : null,
      models: listPoolModels(),
      logs: state.logs.slice(-40),
    };
  }

  function downloadModel(modelId) {
    const spec = POOL_MODELS.find((m) => m.id === modelId);
    if (!spec || !spec.hfUrl) {
      throw new Error(`Model "${modelId}" does not have a download URL.`);
    }
    if (state.download?.active) {
      const err = new Error(`Already downloading ${state.download.label}.`);
      err.statusCode = 409;
      throw err;
    }
    const targetPath = path.join(workDir, spec.file);
    const partialPath = targetPath + '.partial';
    if (fs.existsSync(targetPath) && fs.statSync(targetPath).size > 500 * 1024 * 1024) {
      return getStatus();
    }

    state.download = {
      modelId: spec.id,
      label: spec.label,
      pct: 0,
      downloadedGb: 0,
      totalGb: spec.sizeGb,
      active: true,
      error: null,
    };
    log(`Starting download: ${spec.label} (${spec.sizeGb} GB) from Hugging Face…`);
    emit();

    const child = spawn(
      'curl.exe',
      ['-L', '--fail', '-C', '-', '-o', partialPath, spec.hfUrl],
      { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] },
    );
    let errText = '';
    child.stderr?.on('data', (d) => { errText = (errText + d.toString('utf8')).slice(-600); });

    const poll = setInterval(() => {
      try {
        if (fs.existsSync(partialPath)) {
          const bytes = fs.statSync(partialPath).size;
          const dlGb = Number((bytes / (1024 ** 3)).toFixed(2));
          const pct = Math.min(99, Math.round((dlGb / spec.sizeGb) * 100));
          if (state.download) {
            state.download.downloadedGb = dlGb;
            state.download.pct = pct;
            emit();
          }
        }
      } catch {}
    }, 1500);
    if (typeof poll.unref === 'function') poll.unref();

    child.on('close', (code) => {
      clearInterval(poll);
      if (code === 0 && fs.existsSync(partialPath) && fs.statSync(partialPath).size > 500 * 1024 * 1024) {
        try {
          if (fs.existsSync(targetPath)) fs.unlinkSync(targetPath);
          fs.renameSync(partialPath, targetPath);
          state.download = { ...state.download, pct: 100, downloadedGb: spec.sizeGb, active: false, error: null };
          log(`Downloaded ${spec.label} cleanly! Ready to load in Cluster & Agents.`);
        } catch (err) {
          state.download = { ...state.download, active: false, error: err.message };
          log(`Download finalize error: ${err.message}`, 'error');
        }
      } else {
        state.download = { ...state.download, active: false, error: errText.trim() || `curl exited with code ${code}` };
        log(`Download failed for ${spec.label}: ${state.download.error}`, 'error');
      }
      emit();
    });

    return getStatus();
  }

  function runSshWithStdin(target, alias, remoteCmd, stdinText, timeoutMs = 12000) {
    return new Promise((resolve) => {
      let stdout = '';
      let stderr = '';
      let settled = false;
      const child = spawn(
        'ssh.exe',
        [
          '-i', sshKey,
          '-o', `UserKnownHostsFile=${knownHosts}`,
          '-o', `HostKeyAlias=${alias}`,
          '-o', 'StrictHostKeyChecking=accept-new',
          '-o', 'BatchMode=yes',
          '-o', 'ConnectTimeout=5',
          '-T',
          target,
          remoteCmd,
        ],
        { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] },
      );
      let timer = null;
      const resetTimer = () => {
        if (settled) return;
        if (timer) clearTimeout(timer);
        if (timeoutMs > 0) {
          timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            try { child.kill('SIGKILL'); } catch {}
            resolve({ ok: false, code: -1, stdout, stderr: stderr + '\nTimed out (no output)' });
          }, timeoutMs);
        }
      };
      resetTimer();
      child.stdout?.on('data', (d) => { resetTimer(); stdout += d.toString('utf8'); });
      child.stderr?.on('data', (d) => { resetTimer(); stderr += d.toString('utf8'); });
      child.on('error', (err) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        resolve({ ok: false, code: -1, stdout, stderr: err.message });
      });
      child.on('close', (code) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        resolve({ ok: code === 0, code: code ?? 0, stdout, stderr });
      });
      try {
        child.stdin.write(stdinText);
        child.stdin.end();
      } catch {}
    });
  }

  async function resolveLaptopLease() {
    if (!/^(?:[a-f0-9]{2}-){5}[a-f0-9]{2}$/i.test(laptopMac)) return;
    const lease = await execPs(
      'Get-NetNeighbor -AddressFamily IPv4 -LinkLayerAddress "' + laptopMac + '" -ErrorAction SilentlyContinue | Where-Object { $_.IPAddress -like "192.168.137.*" -and $_.State -in "Permanent","Reachable","Stale","Delay","Probe" } | Select-Object -ExpandProperty IPAddress',
      {timeoutMs:5000});
    for (const ip of String(lease.stdout || '').trim().split(/\s+/).slice(0,5)) {
      if (!/^192\.168\.137\.\d{1,3}$/.test(ip) || ip === laptopAddress) continue;
      if (!await pinnedLogin(laptopLogin+'@'+ip,'laptop')) continue;
      laptopAddress = ip;
      state.network.laptopDirectEndpoint = ip + ':' + DELL_RPC_PORT;
      state.network.laptopUfwHint = 'sudo ufw allow in on wlp2s0 from 192.168.137.1 to '+ip+' port '+DELL_RPC_PORT+' proto tcp';
      try { onLaptopAddress(ip); } catch {}
      return true;
    }
  }

  async function pinnedLogin(target, id) {
    const check = await execCmd('ssh', ['-i',sshKey,'-o','UserKnownHostsFile='+knownHosts,
      '-o','HostKeyAlias=workbench-'+id,'-o','StrictHostKeyChecking=yes','-o','BatchMode=yes',
      '-o','ConnectTimeout=4',target,'true'], {timeoutMs:6000});
    return Boolean(check.ok);
  }

  let pendingDiscovery;
  let dellTarget;
  function refreshDevices() {
    if (pendingDiscovery) return pendingDiscovery;
    if (state.switching) return Promise.resolve();
    pendingDiscovery = (async () => {
      const previous = state.network.devices;
      async function reachable(id, target) {
        if (!await tcpProbe(target.split('@')[1],22,1400)) return false;
        return previous[id] || pinnedLogin(target,id);
      }
      const [dell,laptop] = await Promise.all([
        (async () => {
          dellTarget ||= await getDellSshTarget();
          if (await reachable('dell',dellTarget)) return true;
          dellTarget = null;
          return false;
        })().catch(()=>false),
        (async () => {
          if (await reachable('laptop',laptopLogin+'@'+laptopAddress)) return true;
          return Boolean(await resolveLaptopLease());
        })().catch(()=>false),
      ]);
      if (state.switching) return;
      state.network.devices = { main:true, dell, laptop };
      if (previous.dell !== dell || previous.laptop !== laptop) emit();
    })().finally(()=>{pendingDiscovery = null;});
    return pendingDiscovery;
  }

  async function inspectDirectEthernet() {
    const ipRes = await execPs(
      `$ips = @(Get-NetIPAddress -InterfaceAlias Ethernet -AddressFamily IPv4 -ErrorAction SilentlyContinue | Select-Object -ExpandProperty IPAddress); Write-Output ($ips -join ',')`,
      { timeoutMs: 6000 },
    );
    const ips = String(ipRes.stdout || '').trim().split(',').map((s) => s.trim()).filter(Boolean);
    const hasMainIp = ips.includes(MAIN_DIRECT_IP);
    const [dellOpen, lapOpen] = await Promise.all([
      state.routes?.dell === 'direct' || (hasMainIp && tcpProbe(DELL_DIRECT_IP, DELL_RPC_PORT, 900)),
      state.routes?.laptop === 'direct' || tcpProbe(laptopAddress, DELL_RPC_PORT, 900),
    ]);
    state.network = {
      ...state.network,
      mainDirectIpConfigured: hasMainIp,
      dellDirectReachable: dellOpen,
      laptopDirectReachable: lapOpen,
      laptopDirectEndpoint: `${laptopAddress}:${DELL_RPC_PORT}`,
    };
    emit();
    return state.network;
  }

  async function configureDirectEthernet({ sudoPassword = '' } = {}) {
    const netState = await inspectDirectEthernet();
    if (!netState.mainDirectIpConfigured) {
      // Assign static point-to-point 10.10.10.1/24 on Main's Ethernet NIC (keeps IPv6 link-local intact!)
      const inner = `
        $existing = Get-NetIPAddress -InterfaceAlias Ethernet -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object { $_.IPAddress -eq '${MAIN_DIRECT_IP}' }
        if (-not $existing) {
          New-NetIPAddress -InterfaceAlias Ethernet -IPAddress '${MAIN_DIRECT_IP}' -PrefixLength 24 -ErrorAction Stop | Out-Null
        }
      `;
      const encodedInner = Buffer.from(inner, 'utf16le').toString('base64');
      setStage('awaiting_uac', 15, `Windows Administrator approval needed to assign ${MAIN_DIRECT_IP}/24 on your direct Dell Ethernet port. Click Yes on the UAC prompt…`);
      const uacScript = `
        try {
          $p = Start-Process -FilePath 'powershell.exe' -Verb RunAs -WindowStyle Hidden -PassThru -Wait -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-EncodedCommand','${encodedInner}')
          Write-Output "UAC_EXIT=$($p.ExitCode)"
        } catch {
          Write-Output "UAC_CANCELLED=$($_.Exception.Message)"
          exit 2
        }
      `;
      const uacRes = await execPs(uacScript, { timeoutMs: 90000 });
      if (!uacRes.ok || /UAC_CANCELLED=/i.test(uacRes.stdout || '')) {
        throw new Error('Windows Administrator approval (UAC) was cancelled. Ethernet IP was not changed.');
      }
      await sleep(1000);
    }

    const ufwResults = { dell: null, laptop: null };
    if (sudoPassword && typeof sudoPassword === 'string') {
      const pwInput = `${sudoPassword}\n`;
      try {
        const dellAddr = await getDellSshTarget();
        const rDell = await runSshWithStdin(
          dellAddr,
          'workbench-dell',
          `sudo -S ufw allow in on eno1 from ${MAIN_DIRECT_IP} to ${DELL_DIRECT_IP} port ${DELL_RPC_PORT} proto tcp`,
          pwInput,
          12000,
        );
        ufwResults.dell = rDell.ok ? 'allowed' : 'auth_failed';
      } catch {
        ufwResults.dell = 'unreachable';
      }
      try {
        const rLap = await runSshWithStdin(
          `${laptopLogin}@${laptopAddress}`,
          'workbench-laptop',
          `sudo -S ufw allow in on wlp2s0 from 192.168.137.1 to ${laptopAddress} port ${DELL_RPC_PORT} proto tcp`,
          pwInput,
          12000,
        );
        ufwResults.laptop = rLap.ok ? 'allowed' : 'auth_failed';
      } catch {
        ufwResults.laptop = 'unreachable';
      }
      if (ufwResults.dell === 'auth_failed' && ufwResults.laptop === 'auth_failed') {
        throw new Error('Ubuntu sudo password was rejected on Dell & Laptop. Main 10.10.10.1/24 is configured; retry with your Ubuntu password.');
      }
    }

    const updated = await inspectDirectEthernet();
    // Ping Dell 10.10.10.2 to confirm Layer-3 link works immediately
    const pingRes = await execCmd('ping', ['-n', '1', '-w', '1000', DELL_DIRECT_IP], { timeoutMs: 4000 });
    const l3Ok = Boolean(pingRes.ok);
    const ufwSummary = sudoPassword
      ? ` Firewall updated (Dell: ${ufwResults.dell}, Laptop: ${ufwResults.laptop}).`
      : '';
    setStage(
      'idle',
      0,
      updated.dellDirectReachable
        ? `Direct Raw TCP Ethernet (${MAIN_DIRECT_IP} <-> ${DELL_DIRECT_IP}:${DELL_RPC_PORT}) is LIVE!${ufwSummary}`
        : l3Ok
        ? `Main Ethernet configured (${MAIN_DIRECT_IP}/24) and reaches Dell ${DELL_DIRECT_IP}!${ufwSummary} Click 27B Pool / 3-GPU Pool to reload over Direct Raw TCP.`
        : `Main Ethernet configured (${MAIN_DIRECT_IP}/24).${ufwSummary} Reload pool to activate Direct Raw TCP.`,
    );
    return { ok: true, l3Reachable: l3Ok, ufwResults, network: updated };
  }

  async function detectActiveMode() {
    if (state.switching) return state.activeMode;
    const [poolH, mainH, dellH] = await Promise.all([
      httpFetch('http://127.0.0.1:18083/health', {}, 1500),
      httpFetch('http://127.0.0.1:18080/health', {}, 1500),
      httpFetch('http://127.0.0.1:18081/health', {}, 1500),
    ]);
    if (state.switching) return state.activeMode;
    if (poolH.ok && poolH.json?.status === 'ok') {
      const [processInfo, props] = await Promise.all([
        execPs(
          "$listener = Get-NetTCPConnection -LocalPort 18083 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1; if ($listener) { (Get-CimInstance Win32_Process -Filter ('ProcessId=' + $listener.OwningProcess)).CommandLine }",
          { timeoutMs: 4000 },
        ),
        httpFetch('http://127.0.0.1:18083/props', {}, 1500),
      ]);
      if (state.switching) return state.activeMode;
      const rpc = (processInfo.stdout || '').match(/(?:^|\s)--rpc(?:\s+|=)(?:"([^"]+)"|([^\s"]+))/);
      const endpoints = (rpc?.[1] || rpc?.[2] || '').split(',').map(s => s.trim()).filter(Boolean);
      if (endpoints.length === 1 || endpoints.length === 2) {
        state.activeMode = endpoints.length === 2 ? 'pool3' : 'pool2';
        // The healthy listener's RPC endpoints survive a Distragent restart.
        // A busy RPC server may reject another connection while serving the pool.
        const route = (direct, port) => endpoints.includes(direct) ? 'direct'
          : endpoints.includes('127.0.0.1:' + port) ? 'ssh' : null;
        const dell = route(state.network.dellDirectEndpoint, 15052);
        const laptop = endpoints.length === 2 ? route(state.network.laptopDirectEndpoint, 25052) : null;
        state.routes = { dell, laptop };
        state.transport = !dell || (endpoints.length === 2 && !laptop) ? null
          : laptop && laptop !== dell ? 'hybrid_tcp' : dell === 'direct' ? 'direct_tcp' : 'ssh_aesni';
      } else if (state.activeMode !== 'pool2' && state.activeMode !== 'pool3') {
        state.activeMode = 'unknown';
      }
      const modelPath = props.json?.model_path;
      if (props.ok && typeof modelPath === 'string') {
        const file = modelPath.split(/[\\/]/).pop().toLowerCase();
        state.activeModelId = POOL_MODELS.find(model => model.file.toLowerCase() === file)?.id || null;
      }
    } else if ((mainH.ok && mainH.json?.status === 'ok') || (dellH.ok && dellH.json?.status === 'ok')) {
      state.activeMode = 'daily';
    } else {
      state.activeMode = 'offline';
    }
    if (!['pool2','pool3'].includes(state.activeMode)) {
      state.routes = state.transport = state.activeModelId = null;
    }
    return state.activeMode;
  }

  async function getDellSshTarget() {
    const res = await execPs(
      "$eth = Get-NetAdapter -Name Ethernet -ErrorAction SilentlyContinue | Select-Object -First 1; if ($eth) { Write-Output $eth.ifIndex }",
      { timeoutMs: 6000 },
    );
    const ifIdx = String(res.stdout || '').trim().split(/\r?\n/).pop()?.trim();
    if (!ifIdx || !/^\d+$/.test(ifIdx)) {
      throw new Error('Ethernet adapter not found for Dell link-local connection.');
    }
    return `ainode1@fe80::1a03:73ff:fe24:b269%${ifIdx}`;
  }

  async function sshRun(target, alias, remoteCmd, timeoutMs = 10000) {
    return execCmd(
      'ssh',
      [
        '-i', sshKey,
        '-o', `UserKnownHostsFile=${knownHosts}`,
        '-o', `HostKeyAlias=${alias}`,
        '-o', 'StrictHostKeyChecking=accept-new',
        '-o', 'BatchMode=yes',
        '-o', 'ConnectTimeout=5',
        target,
        remoteCmd,
      ],
      { timeoutMs },
    );
  }

  async function getListeningPids(ports) {
    const list = ports.join(',');
    const res = await execPs(
      `$pids = @(Get-NetTCPConnection -State Listen -LocalPort ${list} -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique | Where-Object { $_ -gt 0 }); Write-Output ($pids -join ',')`,
      { timeoutMs: 8000 },
    );
    return String(res.stdout || '')
      .trim()
      .split(',')
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isFinite(n) && n > 0);
  }

  async function hasUnreadableElevatedWorkers() {
    const res = await execPs(
      `$cnt = @(Get-CimInstance Win32_Process -Filter "Name = 'powershell.exe' OR Name = 'ssh.exe'" -ErrorAction SilentlyContinue | Where-Object { [string]::IsNullOrEmpty($_.CommandLine) }).Count; Write-Output $cnt`,
      { timeoutMs: 8000 },
    );
    return Number(String(res.stdout || '').trim()) > 0;
  }

  function buildTunnelFilterPs({ includeLaptop = false, includePool = true, includeDailyDell = true } = {}) {
    const patterns = [];
    if (includeDailyDell) {
      patterns.push("($_.Name -eq 'powershell.exe' -and $_.CommandLine -match 'Connect-Worker\\.ps1.*-Node\\s+Dell')");
      patterns.push("($_.Name -eq 'ssh.exe' -and $_.CommandLine -match '127\\.0\\.0\\.1:(18081|15052):|workbench-dell')");
    }
    if (includePool) {
      patterns.push("($_.Name -eq 'ssh.exe' -and $_.CommandLine -match '127\\.0\\.0\\.1:(15052|25052):')");
      patterns.push("($_.Name -eq 'powershell.exe' -and $_.CommandLine -match 'Connect-Worker\\.ps1.*-Rpc')");
    }
    if (includeLaptop) {
      patterns.push("($_.Name -eq 'powershell.exe' -and $_.CommandLine -match 'Connect-Worker\\.ps1.*-Node\\s+Laptop')");
      patterns.push("($_.Name -eq 'ssh.exe' -and $_.CommandLine -match '127\\.0\\.0\\.1:(18082|25052):')");
    }
    return patterns.join(' -or ');
  }

  async function runElevatedCleanup(deniedPids, ports = [18080, 18083], tunnelOpts = null) {
    const parts = [];
    if (deniedPids.length) {
      parts.push(`foreach ($id in @(${deniedPids.join(',')})) { Stop-Process -Id $id -Force -ErrorAction SilentlyContinue }`);
    }
    if (ports.length) {
      parts.push(`Get-NetTCPConnection -State Listen -LocalPort ${ports.join(',')} -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique | ForEach-Object { Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue }`);
    }
    const filter = tunnelOpts ? buildTunnelFilterPs(tunnelOpts) : '';
    if (filter) {
      parts.push(`Get-CimInstance Win32_Process -Filter "Name = 'powershell.exe' OR Name = 'ssh.exe'" -ErrorAction SilentlyContinue | Where-Object { $_.ProcessId -ne $PID -and (${filter}) } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`);
    }
    const innerScript = parts.join('; ');
    const encodedInner = Buffer.from(innerScript, 'utf16le').toString('base64');

    setStage(
      'awaiting_uac',
      14,
      'Windows Administrator approval needed to clear an elevated GPU server / worker tunnel. Click Yes on the UAC prompt…',
    );
    const uacScript = `
      try {
        $p = Start-Process -FilePath 'powershell.exe' -Verb RunAs -WindowStyle Hidden -PassThru -Wait -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-EncodedCommand','${encodedInner}')
        Write-Output "UAC_EXIT=$($p.ExitCode)"
      } catch {
        Write-Output "UAC_CANCELLED=$($_.Exception.Message)"
        exit 2
      }
    `;
    const uacRes = await execPs(uacScript, { timeoutMs: 90000 });
    if (!uacRes.ok || /UAC_CANCELLED=/i.test(uacRes.stdout || '')) {
      throw new Error('Windows Administrator approval (UAC) was cancelled. Click the mode button again and approve UAC to switch.');
    }
    await sleep(1500);
  }

  async function stopPidsWithUacFallback(pids, { ports = [], tunnelOpts = null, forceUacSweep = false } = {}) {
    const unique = [...new Set(pids.map((n) => Number(n)).filter((n) => Number.isFinite(n) && n > 0))];
    let denied = [];
    if (unique.length) {
      const killRes = await execPs(
        `$denied = @(); foreach ($id in @(${unique.join(',')})) { if (Get-Process -Id $id -ErrorAction SilentlyContinue) { try { Stop-Process -Id $id -Force -ErrorAction Stop } catch { $denied += $id } } }; Write-Output ($denied -join ',')`,
        { timeoutMs: 10000 },
      );
      denied = String(killRes.stdout || '')
        .trim()
        .split(',')
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isFinite(n) && n > 0);
    }

    if (denied.length > 0 || forceUacSweep) {
      await runElevatedCleanup(denied, ports, tunnelOpts);
      return { stopped: unique.length, usedUac: true };
    }

    await sleep(1000);
    return { stopped: unique.length, usedUac: false };
  }

  // Stops Distragent llama-server processes on :18080 and :18083 ONLY (never touches Hermes :18434),
  // PLUS any stale elevated worker tunnel PIDs in one single UAC prompt if needed.
  async function collectTunnelPids(opts = { includeLaptop: false, includePool: true, includeDailyDell: true }) {
    const { includeLaptop = false, includePool = true, includeDailyDell = true } = opts;
    const pids = new Set();

    if (includePool && fs.existsSync(pidFile)) {
      try {
        const oldPids = JSON.parse(fs.readFileSync(pidFile, 'utf8'));
        for (const p of (Array.isArray(oldPids) ? oldPids : [oldPids])) {
          if (Number.isFinite(Number(p)) && Number(p) > 0) pids.add(Number(p));
        }
      } catch {}
    }

    // Status files record the exact Connect-Worker.ps1 PID even when it was launched elevated
    // (where non-admin Win32_Process cannot read CommandLine).
    if ((includeDailyDell || includePool) && fs.existsSync(dellStatusFile)) {
      try {
        const st = JSON.parse(fs.readFileSync(dellStatusFile, 'utf8'));
        if (Number.isFinite(Number(st?.pid)) && Number(st.pid) > 0) pids.add(Number(st.pid));
      } catch {}
    }
    if (includeLaptop && fs.existsSync(laptopStatusFile)) {
      try {
        const st = JSON.parse(fs.readFileSync(laptopStatusFile, 'utf8'));
        if (Number.isFinite(Number(st?.pid)) && Number(st.pid) > 0) pids.add(Number(st.pid));
      } catch {}
    }

    const filter = buildTunnelFilterPs(opts);
    if (filter) {
      const scanRes = await execPs(
        `$ids = @(Get-CimInstance Win32_Process -Filter "Name = 'powershell.exe' OR Name = 'ssh.exe'" -ErrorAction SilentlyContinue | Where-Object { ${filter} } | Select-Object -ExpandProperty ProcessId); Write-Output ($ids -join ',')`,
        { timeoutMs: 12000 },
      );
      for (const s of String(scanRes.stdout || '').trim().split(',')) {
        const n = Number(s.trim());
        if (Number.isFinite(n) && n > 0) pids.add(n);
      }
    }
    return [...pids];
  }

  async function stopDistragentLocalServers(ports = [18080, 18083], tunnelOpts = null) {
    const serverPids = await getListeningPids(ports);
    const tunnelPids = tunnelOpts ? await collectTunnelPids(tunnelOpts) : [];
    const allPids = [...new Set([...serverPids, ...tunnelPids])];
    // If any elevated powershell/ssh process exists with an unreadable CommandLine, run the surgical
    // elevated cleanup once so zombie elevated Connect-Worker loops (like an old elevated Start-27B-Pool) are cleared!
    const needElevatedSweep = tunnelOpts ? await hasUnreadableElevatedWorkers() : false;
    if (!allPids.length && !needElevatedSweep) return { stopped: 0, usedUac: false };

    setStage('stopping', 12, `Stopping previous GPU server & worker tunnels${allPids.length ? ` (PID ${allPids.join(', ')})` : ''}…`);
    const result = await stopPidsWithUacFallback(allPids, { ports, tunnelOpts, forceUacSweep: needElevatedSweep });

    if (tunnelOpts?.includePool && fs.existsSync(pidFile)) {
      try { fs.unlinkSync(pidFile); } catch {}
    }

    const stillAlive = await getListeningPids(ports);
    if (stillAlive.length > 0) {
      throw new Error(`GPU server PID ${stillAlive.join(', ')} is still listening on :${ports.join('/:')}.`);
    }
    return result;
  }

  async function stopWorkerTunnels(opts = { includeLaptop: false, includePool: true, includeDailyDell: true }) {
    const pids = await collectTunnelPids(opts);
    const needElevatedSweep = await hasUnreadableElevatedWorkers();
    if (pids.length || needElevatedSweep) {
      await stopPidsWithUacFallback(pids, { tunnelOpts: opts, forceUacSweep: needElevatedSweep });
    }
    if (opts.includePool && fs.existsSync(pidFile)) {
      try { fs.unlinkSync(pidFile); } catch {}
    }
  }

  async function queryVram(dellAddr = null) {
    const mainRes = await execCmd('nvidia-smi', ['--query-gpu=name,memory.used,memory.total', '--format=csv,noheader'], { timeoutMs: 6000 });
    const mainLine = String(mainRes.stdout || '').trim().split(/\r?\n/)[0] || null;
    let dellLine = null;
    try {
      const target = dellAddr || await getDellSshTarget();
      const dellRes = await sshRun(target, 'workbench-dell', 'nvidia-smi --query-gpu=name,memory.used,memory.total --format=csv,noheader', 8000);
      dellLine = String(dellRes.stdout || '').trim().split(/\r?\n/)[0] || null;
    } catch {}
    state.vram = { main: mainLine, dell: dellLine };
    emit();
    return state.vram;
  }

  async function runSpeedBenchmark(endpoint = 'http://127.0.0.1:18083', model = 'workbench-pooled') {
    const body = JSON.stringify({
      model,
      messages: [{ role: 'user', content: 'Reply with the single word READY and nothing else.' }],
      max_tokens: 16,
      temperature: 0.0,
      chat_template_kwargs: { enable_thinking: false },
    });
    const res = await httpFetch(`${endpoint}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
    }, 60000);
    if (!res.ok || !res.json) {
      throw new Error(`Speed check failed on ${endpoint}: ${res.error || `HTTP ${res.status}`}`);
    }
    const timings = res.json.timings || {};
    const speed = {
      promptTokPerSec: timings.prompt_per_second ? Number(Number(timings.prompt_per_second).toFixed(1)) : null,
      genTokPerSec: timings.predicted_per_second ? Number(Number(timings.predicted_per_second).toFixed(1)) : null,
      endpoint,
      model,
      testedAt: new Date().toISOString(),
    };
    state.speed = speed;
    emit();
    return speed;
  }

  async function startPooledMode(threeNode, { profile = 'fast', modelId = '', microBatch, ctxSize, reasoningBudget = 4096 } = {}) {
    if (threeNode) await resolveLaptopLease();
    const visionPoolModel = POOL_MODELS.find((m) => m.id === 'gemma4-26b-a4b-q4');
    const hasVisionPoolModel = Boolean(visionPoolModel && fs.existsSync(path.join(workDir, visionPoolModel.file)));
    const defaultModelId = threeNode ? (hasVisionPoolModel ? 'gemma4-26b-a4b-q4' : 'qwen3.8-27b-q4') : 'qwen3.8-27b-q3';
    const selectedModel = POOL_MODELS.find((m) => m.id === (modelId || defaultModelId)) || POOL_MODELS.find((m) => m.id === defaultModelId);
    const modelFile = path.join(workDir, selectedModel.file);
    const visionArgs = projectorArgs(selectedModel, workDir);
    if (!fs.existsSync(modelFile)) {
      throw new Error(`Model "${selectedModel.label}" is not downloaded yet (${selectedModel.file}). Click Download first in Cluster & Agents.`);
    }

    const preset = POOL_PROFILES[profile] || POOL_PROFILES.fast;
    const effectiveCtx = Number(ctxSize) > 0 ? Number(ctxSize) : preset.ctxSize;
    // Pure Attention models (e.g. Gemma 4) support larger RPC ubatch cleanly; DeltaNet hybrid (Qwen3.8) stays safe at ubatch 8
    const effectiveUbatch = poolMicroBatch(selectedModel, preset, microBatch, visionArgs.length > 0);
    state.profile = preset.id;
    state.activeModelId = selectedModel.id;

    // 1. Stop local Distragent GPU servers (:18080 / :18083) AND any old/elevated Dell tunnels in one single UAC prompt if needed
    // (Keep Laptop Vision :18082 & Voice :18085 alive in 2-GPU mode!)
    await stopDistragentLocalServers([18080, 18083], { includeLaptop: threeNode, includePool: true, includeDailyDell: true });

    // 2. Clear remote GPU VRAM on Dell (and Laptop if 3-GPU mode)
    setStage(
      'stopping',
      20,
      threeNode
        ? 'Clearing Dell and Laptop GPU workers for 3-GPU pool…'
        : 'Clearing Dell RTX 2070 VRAM (preserving Laptop Vision & Voice)…',
    );

    const dellAddr = await getDellSshTarget();
    await sshRun(dellAddr, 'workbench-dell', "pkill -f 'llama-server|rpc-server' || true", 10000);
    if (threeNode) {
      await sshRun(`${laptopLogin}@${laptopAddress}`, 'workbench-laptop', "pkill -f 'llama-server|rpc-server' || true", 10000);
    }
    await sleep(1500);

    // 3. Launch Dell ggml-rpc-server directly with --cache (SSD tensor cache) & --host 0.0.0.0 (allows BOTH Direct Raw TCP 10.10.10.2:50052 AND AES-NI SSH fallback!)
    setStage('rpc_starting', 28, 'Starting Dell RTX 2070 RPC worker (with local SSD tensor cache)…');
    try { fs.writeFileSync(dellRpcLog, '', 'utf8'); } catch {}
    if (threeNode) {
      try { fs.writeFileSync(laptopRpcLog, '', 'utf8'); } catch {}
    }

    const remoteRpcCmd =
      'p=~/.local/share/ai-workbench; export LD_LIBRARY_PATH=$p/b12969/cudart-llama-b12969-bin-ubuntu-cuda-12.8-x64:$p/b12969/llama-b12969; ' +
      'export GGML_CUDA_DISABLE_GRAPHS=1; unset GGML_CUDA_ENABLE_UNIFIED_MEMORY; ' +
      'pkill -x ggml-rpc-server 2>/dev/null || true; ' +
      'exec "$p/b12969/llama-b12969/ggml-rpc-server" --host 0.0.0.0 --port 50052 --device CUDA0 --cache';

    const tunnelPids = [];
    const dellLogFd = fs.openSync(dellRpcLog, 'a');
    try {
      const dellSsh = spawn(
        'ssh.exe',
        [
          '-i', sshKey,
          '-o', 'IdentitiesOnly=yes',
          '-o', 'BatchMode=yes',
          '-o', 'ExitOnForwardFailure=yes',
          '-o', 'ServerAliveInterval=10',
          '-o', 'ServerAliveCountMax=3',
          '-o', 'ConnectTimeout=5',
          '-o', 'TCPKeepAlive=yes',
          '-o', 'Compression=no',
          '-c', 'aes128-gcm@openssh.com,aes128-ctr',
          '-o', `UserKnownHostsFile=${knownHosts}`,
          '-o', 'HostKeyAlias=workbench-dell',
          '-o', 'StrictHostKeyChecking=yes',
          '-T',
          '-L', '127.0.0.1:15052:127.0.0.1:50052',
          dellAddr,
          remoteRpcCmd,
        ],
        {
          detached: true,
          windowsHide: true,
          stdio: ['ignore', dellLogFd, dellLogFd],
        },
      );
      if (dellSsh.pid) tunnelPids.push(dellSsh.pid);
      dellSsh.unref();
    } finally {
      try { fs.closeSync(dellLogFd); } catch {}
    }

    if (threeNode) {
      const lapLogFd = fs.openSync(laptopRpcLog, 'a');
      try {
        const lapSsh = spawn(
          'ssh.exe',
          [
            '-i', sshKey,
            '-o', 'IdentitiesOnly=yes',
            '-o', 'BatchMode=yes',
            '-o', 'ExitOnForwardFailure=yes',
            '-o', 'ServerAliveInterval=10',
            '-o', 'ServerAliveCountMax=3',
            '-o', 'ConnectTimeout=5',
            '-o', 'TCPKeepAlive=yes',
            '-o', 'Compression=no',
            '-c', 'aes128-gcm@openssh.com,aes128-ctr',
            '-o', `UserKnownHostsFile=${knownHosts}`,
            '-o', 'HostKeyAlias=workbench-laptop',
            '-o', 'StrictHostKeyChecking=yes',
            '-T',
            '-L', '127.0.0.1:25052:127.0.0.1:50052',
            `${laptopLogin}@${laptopAddress}`,
            remoteRpcCmd,
          ],
          {
            detached: true,
            windowsHide: true,
            stdio: ['ignore', lapLogFd, lapLogFd],
          },
        );
        if (lapSsh.pid) tunnelPids.push(lapSsh.pid);
        lapSsh.unref();
      } finally {
        try { fs.closeSync(lapLogFd); } catch {}
      }
    }

    try { fs.writeFileSync(pidFile, JSON.stringify(tunnelPids), 'utf8'); } catch {}

    // 4. Wait until remote ggml-rpc-server :50052 is genuinely ready on Dell (and Laptop if 3-Pool),
    // then pick fastest route per node (Direct Raw TCP > AES-NI SSH)
    let rpcReady = false;
    let dellEndpoint = '127.0.0.1:15052';
    let laptopEndpoint = '127.0.0.1:25052';
    for (let i = 0; i < 45; i++) {
      const pct = Math.min(42, 28 + Math.floor((i / 20) * 14));
      const localPorts = await getListeningPids(threeNode ? [15052, 25052] : [15052]);
      const dellLogText = fs.existsSync(dellRpcLog) ? fs.readFileSync(dellRpcLog, 'utf8') : '';
      const lapLogText = threeNode && fs.existsSync(laptopRpcLog) ? fs.readFileSync(laptopRpcLog, 'utf8') : 'Starting RPC server';
      const expectedLocalCount = threeNode ? 2 : 1;

      if (localPorts.length >= expectedLocalCount && /Starting RPC server/i.test(dellLogText) && /Starting RPC server/i.test(lapLogText)) {
        const remoteCheck = await sshRun(dellAddr, 'workbench-dell', "ss -tln | grep -q ':50052 ' && echo READY || echo WAIT", 6000);
        const lapRemoteOk = !threeNode || /READY/.test((await sshRun(`${laptopLogin}@${laptopAddress}`, 'workbench-laptop', "ss -tln | grep -q ':50052 ' && echo READY || echo WAIT", 6000)).stdout || '');
        if (/READY/.test(remoteCheck.stdout || '') && lapRemoteOk) {
          rpcReady = true;
          const netInfo = await inspectDirectEthernet();
          const dellDirect = Boolean(netInfo.dellDirectReachable);
          const lapDirect = threeNode && Boolean(netInfo.laptopDirectReachable);
          dellEndpoint = dellDirect ? `${DELL_DIRECT_IP}:${DELL_RPC_PORT}` : '127.0.0.1:15052';
          laptopEndpoint = lapDirect ? `${laptopAddress}:${DELL_RPC_PORT}` : '127.0.0.1:25052';

          if (dellDirect && (!threeNode || lapDirect)) {
            state.transport = 'direct_tcp';
            setStage('rpc_starting', 44, threeNode
              ? `Dell (${dellEndpoint}) + Laptop (${laptopEndpoint}) RPC online via Direct Raw TCP (zero SSH overhead!).`
              : `Dell RTX 2070 RPC online via Direct Raw TCP (${dellEndpoint}, zero SSH overhead!).`);
          } else if (dellDirect || lapDirect) {
            state.transport = 'hybrid_tcp';
            setStage('rpc_starting', 44, `RPC online (Direct TCP + AES-NI SSH hybrid: Dell=${dellEndpoint}, Laptop=${laptopEndpoint}).`);
          } else {
            state.transport = 'ssh_aesni';
            setStage('rpc_starting', 44, threeNode
              ? 'Dell + Laptop RPC online via AES-NI SSH tunnels (SSD tensor cache ON).'
              : 'Dell RTX 2070 RPC online via AES-NI SSH tunnel (:50052 -> :15052, SSD cache ON).');
          }
          break;
        }
      }
      if (i > 0 && i % 4 === 0) {
        state.progress = pct;
        state.message = `Waiting for remote CUDA RPC initialization (${i}s)…`;
        emit();
      }
      await sleep(1000);
    }
    if (!rpcReady) {
      throw new Error('Remote RPC worker did not become ready in time. Check Dell/Laptop connection and retry.');
    }
    await sleep(600);

    // 5. Launch llama-server coordinator directly from Node (detached, non-elevated, zero pipe-inheritance hang!)
    const serverExe = path.join(
      process.env.LOCALAPPDATA || 'C:\\Users\\pickl\\AppData\\Local',
      'hermes', 'tools', 'llamacpp-cuda-12969-win32-x64', 'llama-server.exe',
    );
    if (!fs.existsSync(serverExe)) {
      throw new Error(`llama-server.exe not found at ${serverExe}`);
    }
    const poolStdoutLog = path.join(workDir, 'workbench-pooled.stdout.log');
    try { fs.writeFileSync(poolLog, '', 'utf8'); } catch {}
    try { fs.writeFileSync(poolStdoutLog, '', 'utf8'); } catch {}
    const transportLabel = state.transport === 'direct_tcp' ? 'Direct TCP' : state.transport === 'hybrid_tcp' ? 'Hybrid TCP/SSH' : 'AES-NI SSH';
    setStage(
      'loading_model',
      46,
      `Loading ${selectedModel.label} (${Math.round(effectiveCtx / 1024)}K ctx · ubatch ${effectiveUbatch} · ${transportLabel})…`,
    );

    const rpcEndpoints = threeNode ? `${dellEndpoint},${laptopEndpoint}` : dellEndpoint;
    // RPC devices precede CUDA0 in llama.cpp --tensor-split: Dell, Laptop, Main.
    // 35,35,30 balances both 8GB RTX 2070s evenly and frees ~1.5GB on Main (which also holds token_embd/output + Windows GUI).
    const tensorSplit = threeNode ? '35,35,30' : preset.tensorSplit2;
    // Use sharper q8_0 KV cache on 26GB 3-GPU pool at <=40K ctx; keep q4_0 for 18GB 2-GPU pool or 65K ctx headroom.
    const kvCacheType = threeNode && effectiveCtx <= 40960 ? 'q8_0' : 'q4_0';
    const serverArgs = [
      '--model', modelFile, '--alias', 'workbench-pooled',
      ...visionArgs,
      '--host', '127.0.0.1', '--port', '18083', '--ctx-size', String(effectiveCtx), '--parallel', '1',
      '--n-gpu-layers', 'all', '--fit', 'off', '--flash-attn', 'on', '--slots',
      '--cache-type-k', kvCacheType, '--cache-type-v', kvCacheType, '--jinja',
      '--batch-size', '512', '--ubatch-size', String(effectiveUbatch), '--cache-ram', '2048',
      '--threads', String(Math.max(4, Math.floor((os.cpus()?.length || 8) / 2) - 2)),
      '--ctx-checkpoints', '4', '--override-tensor', '^token_embd\\.weight$=CUDA0,^output\\.weight$=CUDA0',
      '--reasoning-budget', String(reasoningBudget), '--repeat-penalty', '1.05',
      '--cors-origins', 'localhost', '--log-verbosity', '2',
      '--rpc', rpcEndpoints, '--split-mode', 'layer', '--tensor-split', tensorSplit,
      '--chat-template-kwargs', '{"enable_thinking":false}',
    ];

    const childEnv = { ...process.env, GGML_CUDA_DISABLE_GRAPHS: '1' };
    delete childEnv.GGML_CUDA_ENABLE_UNIFIED_MEMORY;
    const outFd = fs.openSync(poolStdoutLog, 'a');
    const errFd = fs.openSync(poolLog, 'a');
    let coordPid = 0;
    try {
      const child = spawn(serverExe, serverArgs, {
        cwd: path.dirname(serverExe),
        env: childEnv,
        detached: true,
        windowsHide: true,
        stdio: ['ignore', outFd, errFd],
      });
      coordPid = child.pid || 0;
      if (coordPid) {
        try { os.setPriority(coordPid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch {}
      }
      child.unref();
    } finally {
      try { fs.closeSync(outFd); } catch {}
      try { fs.closeSync(errFd); } catch {}
    }
    if (!coordPid) {
      throw new Error('Failed to spawn 27B Pool llama-server.exe process.');
    }

    // 6. Stream real model-load progress & enforce zero silent RPC fallback
    const deadline = Date.now() + 240000;
    let ready = false;
    let lastPct = -1;
    while (Date.now() < deadline) {
      // Check coordinator is still alive
      const aliveRes = await execPs(`if (Get-Process -Id ${coordPid} -ErrorAction SilentlyContinue) { 'ALIVE' } else { 'DEAD' }`, { timeoutMs: 4000 });
      if (/DEAD/.test(aliveRes.stdout || '')) {
        const tail = fs.existsSync(poolLog) ? fs.readFileSync(poolLog, 'utf8').split(/\r?\n/).slice(-10).join(' | ') : '';
        throw new Error(`27B Pool server exited during load. ${tail}`);
      }

      if (fs.existsSync(poolLog)) {
        const rawLog = fs.readFileSync(poolLog, 'utf8');
        if (/RPC handshake failed/i.test(rawLog)) {
          await execPs(`Stop-Process -Id ${coordPid} -Force -ErrorAction SilentlyContinue`, { timeoutMs: 5000 });
          throw new Error('RPC handshake failed with Dell :15052. Aborted so model does not spill into slow system RAM.');
        }
        const matches = [...rawLog.matchAll(/"value":([0-9.]+)/g)];
        if (matches.length) {
          const frac = Math.max(0, Math.min(1, Number(matches[matches.length - 1][1])));
          const modelPct = Math.round(frac * 100);
          if (modelPct !== lastPct) {
            lastPct = modelPct;
            state.progress = Math.round(46 + frac * 44); // 46% -> 90%
            state.message = `Loading ${selectedModel.label} across ${threeNode ? 3 : 2} GPUs (${modelPct}%)…`;
            emit();
          }
        }
      }

      const h = await httpFetch('http://127.0.0.1:18083/health', {}, 2000);
      if (h.ok && h.json?.status === 'ok') {
        ready = true;
        break;
      }
      await sleep(900);
    }

    if (!ready) {
      throw new Error('Timed out waiting for 27B Pool (:18083) to finish loading.');
    }

    if (visionArgs.length) {
      const props = await httpFetch('http://127.0.0.1:18083/props', {}, 5000);
      if (props.json?.modalities?.vision !== true) {
        throw new Error('The pool loaded but did not enable the selected image projector.');
      }
      log('Pool vision enabled with the local CPU image projector.');
    }
    // 7. Verify Main + Dell VRAM split & run live speed check
    setStage('verifying', 92, 'Verifying Main + Dell VRAM split & running live token-speed check…');
    const vram = await queryVram(dellAddr);
    const dellMiBMatch = String(vram.dell || '').match(/,\s*(\d+)\s*MiB,/);
    if (dellMiBMatch && Number(dellMiBMatch[1]) < 1000) {
      throw new Error(`Dell RTX 2070 only loaded ${dellMiBMatch[1]} MiB — RPC offload did not attach properly.`);
    }

    let speedText = '';
    try {
      const sp = await runSpeedBenchmark('http://127.0.0.1:18083', 'workbench-pooled');
      speedText = ` (${sp.promptTokPerSec ?? '?'} tok/s prefill · ${sp.genTokPerSec ?? '?'} tok/s gen)`;
    } catch (benchErr) {
      // Confirm whether llama-server actually crashed during first inference (e.g. RPC ubatch OOM/abort)
      const postCheck = await httpFetch('http://127.0.0.1:18083/health', {}, 2000);
      if (!postCheck.ok || postCheck.json?.status !== 'ok') {
        throw new Error(`27B Pool crashed during first inference check (ubatch=${effectiveUbatch}, ctx=${effectiveCtx}). Try Max Context (ubatch 8). Detail: ${benchErr.message}`);
      }
      log(`Speed check skipped: ${benchErr.message}`, 'warn');
    }

    state.activeMode = threeNode ? 'pool3' : 'pool2';
    setStage('ready', 100, `${selectedModel.label} is online${visionArgs.length ? ' with vision' : ''}${speedText}`, { error: null });
  }

  async function startDailyMode() {
    await stopDistragentLocalServers([18080, 18083], { includeLaptop: false, includePool: true, includeDailyDell: true });
    setStage('stopping', 20, 'Cleared pooled GPU server & RPC tunnels.');

    setStage('loading_model', 35, 'Starting 3-GPU Daily Mode (Main :18080, Dell :18081, Laptop :18082)…');
    const dailyScript = path.join(outputsDir, 'Start-Daily.ps1');
    const res = await execPs(
      `& '${dailyScript}' -WaitHealthSeconds 0`,
      { timeoutMs: 45000 },
    );
    if (!res.ok) {
      throw new Error(`Failed to launch Daily 3-GPU mode: ${res.stderr || res.stdout}`);
    }

    const deadline = Date.now() + 90000;
    while (Date.now() < deadline) {
      const [m, d, l] = await Promise.all([
        httpFetch('http://127.0.0.1:18080/health', {}, 1500),
        httpFetch('http://127.0.0.1:18081/health', {}, 1500),
        httpFetch('http://127.0.0.1:18082/health', {}, 1500),
      ]);
      const up = [m, d, l].filter((x) => x.ok && x.json?.status === 'ok').length;
      state.progress = Math.min(92, 40 + up * 18);
      state.message = `Waiting for Daily 3-GPU nodes (${up}/3 online)…`;
      emit();
      if (m.ok && m.json?.status === 'ok' && d.ok && d.json?.status === 'ok') break;
      await sleep(1500);
    }

    setStage('verifying', 95, 'Checking VRAM and node health…');
    await queryVram();
    state.speed = null;
    state.activeMode = 'daily';
    setStage('ready', 100, 'Daily 3-GPU Mode is ONLINE (:18080 / :18081 / :18082).', { error: null });
  }

  async function switchMode(mode, opts = {}) {
    if (!VALID_MODES.includes(mode)) {
      throw new Error(`Invalid cluster mode "${mode}". Valid modes: ${VALID_MODES.join(', ')}`);
    }
    if (state.switching) {
      const err = new Error(`Cluster switch to ${state.targetMode} is already in progress.`);
      err.statusCode = 409;
      throw err;
    }

    state.switching = true;
    state.routes = state.transport = null;
    state.targetMode = mode;
    state.error = null;
    state.speed = null;
    state.logs = [];
    setStage('stopping', 5, `Switching cluster to ${mode === 'pool2' ? '27B Pool (2-GPU)' : mode === 'pool3' ? '27B Pool (3-GPU)' : 'Daily (3-GPU)'}…`);

    // Execute in background so HTTP POST returns immediately while SSE streams live progress
    void (async () => {
      try {
        if (mode === 'daily') {
          await startDailyMode();
        } else {
          await startPooledMode(mode === 'pool3', opts);
        }
        await onModeChanged(state.activeMode);
      } catch (err) {
        setStage('error', state.progress, err.message || 'Cluster switch failed', { error: err.message || String(err) });
      } finally {
        state.switching = false;
        state.targetMode = null;
        await detectActiveMode().catch(() => {});
        emit();
      }
    })();

    return getStatus();
  }

  async function benchmark() {
    const mode = await detectActiveMode();
    await queryVram();
    if (mode === 'pool2' || mode === 'pool3') {
      const speed = await runSpeedBenchmark('http://127.0.0.1:18083', 'workbench-pooled');
      return { ok: true, mode, vram: state.vram, speed };
    }
    if (mode === 'daily') {
      const speed = await runSpeedBenchmark('http://127.0.0.1:18080', 'workbench-code');
      return { ok: true, mode, vram: state.vram, speed };
    }
    throw new Error('No local GPU inference server is online to benchmark.');
  }

  async function reconnectNode(nodeId) {
    const id = String(nodeId || '').toLowerCase().trim();
    if (id === 'pool') {
      return switchMode('pool2', { profile: state.profile || 'fast' });
    }
    if (id === 'main' || id === 'dell') {
      return switchMode('daily');
    }
    if (id === 'laptop') {
      setStage('rpc_starting', 30, 'Reconnecting Laptop Vision (:18082) & Voice (:18085) tunnels…');
      await stopWorkerTunnels({ includeLaptop: true, includePool: false, includeDailyDell: false });
      const connector = path.join(outputsDir, 'Connect-Worker.ps1');
      const lapLog = path.join(workDir, 'laptop-daily.log');
      const voiceScript = path.join(outputsDir, 'Start-Laptop-Voice.ps1');
      const psCmd = `
        $si = ([wmiclass]"Win32_ProcessStartup").CreateInstance()
        $si.ShowWindow = 0
        $pc = [wmiclass]"Win32_Process"
        $cmd = 'powershell.exe -NoProfile -ExecutionPolicy Bypass -File "${connector}" -Node Laptop -LaptopAddress "${laptopAddress}" -Serve -AutoReconnect -LogPath "${lapLog}"'
        $pc.Create($cmd, '${clusterRoot}', $si) | Out-Null
        if (Test-Path -LiteralPath '${voiceScript}') { & '${voiceScript}' -LaptopAddress '${laptopAddress}' -Detached | Out-Null }
      `;
      await execPs(psCmd, { timeoutMs: 20000 });
      await sleep(2500);
      await detectActiveMode().catch(() => {});
      setStage('ready', 100, 'Laptop Vision & Voice reconnect triggered.');
      return getStatus();
    }
    throw new Error(`Unknown node "${nodeId}".`);
  }

  // Initial passive detection on boot
  void refreshDevices().then(detectActiveMode).then(() => {
    if (!state.switching) return inspectDirectEthernet();
  }).catch(() => {});

  return {
    getStatus,
    refreshDevices,
    detectActiveMode,
    inspectDirectEthernet,
    configureDirectEthernet,
    switchMode,
    reconnectNode,
    downloadModel,
    listPoolModels,
    benchmark,
    queryVram,
    VALID_MODES,
    POOL_PROFILES,
    POOL_MODELS,
  };
}

module.exports = { createClusterManager, VALID_MODES, POOL_PROFILES, POOL_MODELS, projectorArgs, poolMicroBatch };
