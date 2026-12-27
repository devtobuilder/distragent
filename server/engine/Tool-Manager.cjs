// server/engine/Tool-Manager.cjs — Self-Service Tool & Package Installer for Local LLMs
// Enables local agents (Chat, Kanban Workers, 3-GPU Swarm) to inspect installed tooling
// and autonomously install project packages, persistent CLI tools, Windows binaries,
// Python packages, Playwright browsers, and custom SKILL.md playbooks on demand.

const fs = require('node:fs');
const path = require('node:path');
const { execSync, execFileSync, execFile, spawn } = require('node:child_process');

function killProcessTree(child) {
  if (!child || !child.pid) return;
  if (process.platform === 'win32') {
    // Run taskkill synchronously BEFORE child.kill so the parent PID still exists for /T tree traversal.
    try {
      execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
        windowsHide: true,
        timeout: 4000,
        stdio: 'ignore',
      });
      return;
    } catch {}
  }
  try { child.kill('SIGKILL'); } catch {}
}

function runCmdAsync(command, { cwd, env, timeoutMs = 180000, maxBuffer = 6 * 1024 * 1024 } = {}) {
  return new Promise((resolve) => {
    const child = spawn(command, {
      cwd,
      env,
      shell: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (ok, code, errMsg = '') => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok, code, stdout, stderr, errMsg });
    };
    const timer = setTimeout(() => {
      killProcessTree(child);
      finish(false, 124, `Command timed out after ${Math.round(timeoutMs / 1000)}s`);
    }, timeoutMs);
    child.stdout.on('data', (d) => {
      stdout += d.toString('utf8');
      if (stdout.length > maxBuffer) stdout = stdout.slice(-maxBuffer);
    });
    child.stderr.on('data', (d) => {
      stderr += d.toString('utf8');
      if (stderr.length > maxBuffer) stderr = stderr.slice(-maxBuffer);
    });
    child.on('error', (err) => finish(false, 1, err.message));
    child.on('close', (code) => finish(code === 0, code ?? 1));
  });
}

function runFileAsync(file, args, { cwd, env, timeoutMs = 180000, maxBuffer = 6 * 1024 * 1024 } = {}) {
  return new Promise((resolve) => {
    const child = spawn(file, args, {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (ok, code, errMsg = '') => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok, code, stdout, stderr, errMsg });
    };
    const timer = setTimeout(() => {
      killProcessTree(child);
      finish(false, 124, `Command timed out after ${Math.round(timeoutMs / 1000)}s`);
    }, timeoutMs);
    child.stdout.on('data', (d) => {
      stdout += d.toString('utf8');
      if (stdout.length > maxBuffer) stdout = stdout.slice(-maxBuffer);
    });
    child.stderr.on('data', (d) => {
      stderr += d.toString('utf8');
      if (stderr.length > maxBuffer) stderr = stderr.slice(-maxBuffer);
    });
    child.on('error', (err) => finish(false, 1, err.message));
    child.on('close', (code) => finish(code === 0, code ?? 1));
  });
}

const ROOT_DIR = path.resolve(__dirname, '..', '..');
const DATA_DIR = path.join(ROOT_DIR, 'data');
const TOOLS_DIR = path.join(DATA_DIR, 'tools');
const NPM_TOOLS_DIR = path.join(TOOLS_DIR, 'npm-tools');
const NPM_TOOLS_NODE_MODULES = path.join(NPM_TOOLS_DIR, 'node_modules');
const NPM_TOOLS_BIN = path.join(NPM_TOOLS_NODE_MODULES, '.bin');
const REGISTRY_FILE = path.join(TOOLS_DIR, 'installed-tools.json');

fs.mkdirSync(TOOLS_DIR, { recursive: true });
fs.mkdirSync(NPM_TOOLS_DIR, { recursive: true });

const SYSTEM_BROWSERS = [
  { id: 'chrome', name: 'Google Chrome', path: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe' },
  { id: 'chrome-x86', name: 'Google Chrome (x86)', path: 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe' },
  { id: 'edge', name: 'Microsoft Edge', path: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe' },
  { id: 'edge-x64', name: 'Microsoft Edge (x64)', path: 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe' },
];

function getExtraToolPaths() {
  const dirs = [
    TOOLS_DIR,
    NPM_TOOLS_BIN,
    path.dirname(process.execPath),
    path.join(process.env.APPDATA || '', 'fnm', 'aliases', 'default'),
    path.join(process.env.LOCALAPPDATA || '', 'hermes', 'tools', 'git-2.56.1+1-win32-x64', 'bin'),
    path.join(process.env.LOCALAPPDATA || '', 'hermes', 'tools', 'node-26.15.1-win32-x64'),
    'C:\\Program Files\\Git\\cmd',
    'C:\\Program Files\\Git\\bin',
  ];
  // Also include any extracted tool subdirectories containing executables under data/tools/
  try {
    for (const e of fs.readdirSync(TOOLS_DIR, { withFileTypes: true })) {
      if (!e.isDirectory() || e.name === 'npm-tools') continue;
      const sub = path.join(TOOLS_DIR, e.name);
      dirs.push(sub);
      const subBin = path.join(sub, 'bin');
      if (fs.existsSync(subBin)) dirs.push(subBin);
    }
  } catch {}
  return [...new Set(dirs.filter(d => d && fs.existsSync(d)))];
}

function buildToolEnv(extraEnv = {}) {
  const extraDirs = getExtraToolPaths();
  const curPath = process.env.PATH || process.env.Path || '';
  const mergedPath = [...new Set([...extraDirs, ...curPath.split(';').filter(Boolean)])].join(';');
  const curNodePath = process.env.NODE_PATH || '';
  const nodePathParts = [
    NPM_TOOLS_NODE_MODULES,
    path.join(ROOT_DIR, 'node_modules'),
    ...curNodePath.split(';').filter(Boolean),
  ].filter(d => d && fs.existsSync(d));
  const mergedNodePath = [...new Set(nodePathParts)].join(';');
  return {
    ...process.env,
    CI: 'true',
    PATH: mergedPath,
    Path: mergedPath,
    NODE_PATH: mergedNodePath,
    ...extraEnv,
  };
}

function loadRegistry() {
  try {
    if (fs.existsSync(REGISTRY_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(REGISTRY_FILE, 'utf8'));
      return Array.isArray(parsed) ? parsed : [];
    }
  } catch {}
  return [];
}

function saveRegistry(items) {
  try {
    fs.mkdirSync(TOOLS_DIR, { recursive: true });
    fs.writeFileSync(REGISTRY_FILE, JSON.stringify(items, null, 2), 'utf8');
  } catch {}
}

function recordInstalledTool(entry) {
  const items = loadRegistry();
  const key = String(entry.id || entry.name || '').toLowerCase();
  const idx = items.findIndex(x => String(x.id || x.name || '').toLowerCase() === key);
  const record = {
    id: entry.id || key,
    name: entry.name || entry.id,
    source: entry.source || 'custom',
    category: entry.category || 'Installed',
    desc: entry.desc || `Installed via ${entry.source || 'tool-manager'}`,
    path: entry.path || null,
    installedAt: new Date().toISOString(),
  };
  if (idx >= 0) items[idx] = { ...items[idx], ...record };
  else items.push(record);
  saveRegistry(items);
  return record;
}

function findCommandOnPath(cmd, env = buildToolEnv()) {
  const clean = String(cmd || '').trim().replace(/[^a-zA-Z0-9._+-]/g, '');
  if (!clean) return null;
  // Direct check in TOOLS_DIR and NPM_TOOLS_BIN first
  for (const dir of [TOOLS_DIR, NPM_TOOLS_BIN]) {
    for (const ext of ['', '.exe', '.cmd', '.bat']) {
      const full = path.join(dir, clean + ext);
      if (fs.existsSync(full) && fs.statSync(full).isFile()) return full;
    }
  }
  try {
    const out = execFileSync('where.exe', [clean], {
      env,
      encoding: 'utf8',
      timeout: 4000,
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    });
    const first = out.split(/\r?\n/).map(s => s.trim()).find(Boolean);
    return first || null;
  } catch {
    return null;
  }
}

function findRealPython(env = buildToolEnv()) {
  const candidates = ['python', 'python3', 'py'];
  for (const c of candidates) {
    const found = findCommandOnPath(c, env);
    if (!found) continue;
    // Ignore Windows Store alias stub if it doesn't actually execute Python
    try {
      const ver = execFileSync(found, ['--version'], {
        env,
        encoding: 'utf8',
        timeout: 5000,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      }).trim();
      if (/^Python\s+\d+\.\d+/i.test(ver)) return { exe: found, version: ver };
    } catch {}
  }
  return null;
}

function detectSystemBrowsers() {
  return SYSTEM_BROWSERS.filter(b => fs.existsSync(b.path));
}

function listCustomInstalledTools() {
  const reg = loadRegistry();
  const seen = new Set(reg.map(r => String(r.id).toLowerCase()));
  const extra = [];
  // Include any packages in data/tools/npm-tools/package.json
  const npmPkgFile = path.join(NPM_TOOLS_DIR, 'package.json');
  if (fs.existsSync(npmPkgFile)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(npmPkgFile, 'utf8'));
      for (const [dep, ver] of Object.entries(pkg.dependencies || {})) {
        if (seen.has(dep.toLowerCase())) continue;
        seen.add(dep.toLowerCase());
        extra.push({
          id: dep,
          name: dep,
          category: 'Shared NPM',
          installed: true,
          desc: `Shared tool package (${ver}) in data/tools/npm-tools`,
        });
      }
    } catch {}
  }
  return [
    ...reg.map(r => ({
      id: r.id,
      name: r.name,
      category: r.category || 'Installed',
      installed: true,
      desc: r.desc,
    })),
    ...extra,
  ];
}

function checkTools(cwd, { names = [] } = {}) {
  const env = buildToolEnv();
  const browsers = detectSystemBrowsers();
  const python = findRealPython(env);
  const resolvedCwd = cwd ? path.resolve(cwd) : process.cwd();

  const base = {
    node: process.version,
    npm: findCommandOnPath('npm.cmd', env) || findCommandOnPath('npm', env),
    git: findCommandOnPath('git', env),
    winget: findCommandOnPath('winget', env),
    python: python ? `${python.version} (${python.exe})` : null,
    browsers: browsers.map(b => ({ id: b.id, path: b.path })),
    sharedToolsDir: TOOLS_DIR,
    sharedNpmDir: NPM_TOOLS_DIR,
    playwrightAvailable: [
      path.join(resolvedCwd, 'node_modules', '@playwright', 'test'),
      path.join(resolvedCwd, 'node_modules', 'playwright-core'),
      path.join(NPM_TOOLS_NODE_MODULES, 'playwright-core'),
      path.join(NPM_TOOLS_NODE_MODULES, '@playwright', 'test'),
      path.join(ROOT_DIR, 'node_modules', 'playwright-core'),
      'C:\\Users\\pickl\\racing-game\\node_modules\\playwright-core',
    ].some(p => fs.existsSync(p)),
    installedCustomTools: listCustomInstalledTools().map(t => t.id),
  };

  if (Array.isArray(names) && names.length > 0) {
    base.requested = {};
    for (const raw of names) {
      const n = String(raw || '').trim();
      if (!n) continue;
      const bin = findCommandOnPath(n, env);
      const inProjectNpm = fs.existsSync(path.join(resolvedCwd, 'node_modules', n));
      const inSharedNpm = fs.existsSync(path.join(NPM_TOOLS_NODE_MODULES, n));
      base.requested[n] = {
        available: !!(bin || inProjectNpm || inSharedNpm),
        binary: bin,
        inProjectNodeModules: inProjectNpm,
        inSharedNpmTools: inSharedNpm,
      };
    }
  }

  return base;
}

// Never turn a name copied from an error into a shell command or an arbitrary download.
const cliPackages = new Map([
  ['tsc', 'typescript'], ['vite', 'vite'], ['vitest', 'vitest'], ['tsx', 'tsx'],
  ['wrangler', 'wrangler'], ['eslint', 'eslint'], ['prettier', 'prettier'],
  ['playwright', '@playwright/test'], ['jest', 'jest'], ['esbuild', 'esbuild'],
]);
const sharedCli = new Map([['tsc', 'typescript@5.9.3'], ['prettier', 'prettier@3.5.3']]);
const installing = new Map();

async function restoreTool(cwd, { tool, category }, { run = runCmdAsync, shared = installTool } = {}) {
  const fail = error => ({ ok: false, error });
  const dir = path.resolve(cwd);
  if (process.env.DISTRAGENT_AUTO_INSTALL === '0') return fail('Automatic tool setup is disabled.');
  if (!/^(?:@[a-z0-9][a-z0-9_.-]*\/)?[a-z0-9][a-z0-9_.-]*$/i.test(tool || '')) return fail('Invalid tool name.');
  const manifest = path.join(dir, 'package.json');
  const pkg = fs.existsSync(manifest) ? JSON.parse(fs.readFileSync(manifest, 'utf8')) : {};
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  const name = category === 'tool' ? cliPackages.get(tool) || tool : tool;
  const local = file => fs.existsSync(path.join(dir, 'node_modules', file));
  const binary = '.bin/' + tool + (process.platform === 'win32' ? '.cmd' : '');
  const available = () => category === 'tool' ? local(binary) : local(name + '/package.json');
  if (category === 'browser' && tool === 'chromium') {
    const cli = ['playwright', '@playwright/test', 'playwright-core'].find(p => local(p + '/cli.js'));
    if (!cli) return fail('A local Playwright installation is required to provision Chromium.');
    const r = await runFileAsync(process.execPath, [path.join(dir, 'node_modules', cli, 'cli.js'), 'install', 'chromium'],
      { cwd: dir, env: buildToolEnv(), timeoutMs: 180000 });
    return r.ok ? { ok: true, action: 'Installed Chromium using the project Playwright CLI' } : fail('Chromium installation failed.');
  }
  if (available()) return fail(name + ' is already installed. Check resolution, exports and PATH.');
  if (!Object.hasOwn(deps, name)) {
    if (category !== 'tool' || !sharedCli.has(tool)) return fail('No declared package or trusted CLI mapping for ' + tool);
    if (findCommandOnPath(tool)) return fail(tool + ' is already on PATH.');
    if (!installing.has(tool)) installing.set(tool, shared(dir, {
      source: 'npm_global', packages: [sharedCli.get(tool)], ignoreScripts: true,
    }).finally(() => installing.delete(tool)));
    const result = await installing.get(tool);
    return result.ok && findCommandOnPath(tool) ? { ok: true, action: 'Provisioned shared ' + tool } : fail('Shared tool setup failed for ' + tool);
  }
  if (pkg.workspaces || ['yarn.lock', 'pnpm-lock.yaml', 'bun.lock', 'bun.lockb'].some(file => fs.existsSync(path.join(dir, file)))) {
    return fail('Use the existing workspace package manager to restore ' + name);
  }
  const lockFile = path.join(dir, 'package-lock.json');
  const lock = fs.existsSync(lockFile) ? JSON.parse(fs.readFileSync(lockFile, 'utf8')) : {};
  const entry = lock.packages?.['node_modules/' + name];
  const version = entry?.version || deps[name];
  if (!/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(version) ||
      (entry && (!entry.integrity || !/^https:\/\/registry\.npmjs\.org\//.test(entry.resolved || '')))) {
    return fail('No pinned registry version for ' + name);
  }
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const command = npm + ' install --no-save --ignore-scripts --prefer-offline --no-audit --no-fund --include=dev -- ' + name + '@' + version;
  const result = await run(command, { cwd: dir, env: buildToolEnv(), timeoutMs: 120000 });
  return result.ok && available() ? { ok: true, action: 'Restored ' + name + '@' + version }
    : fail('Failed to restore ' + name + ' (exit ' + result.code + ')');
}

function sanitizePackageList(packages) {
  const arr = Array.isArray(packages)
    ? packages
    : String(packages || '').split(/[\s,]+/);
  return arr
    .map(s => String(s || '').trim())
    .filter(s => s && /^(?:@[a-zA-Z0-9][\w.-]*\/)?[a-zA-Z0-9][\w.-]*(?:@[\w.+-]+)?$/.test(s));
}

function ensureNpmToolsPackageJson() {
  fs.mkdirSync(NPM_TOOLS_DIR, { recursive: true });
  const pkgPath = path.join(NPM_TOOLS_DIR, 'package.json');
  if (!fs.existsSync(pkgPath)) {
    fs.writeFileSync(pkgPath, JSON.stringify({
      name: 'distragent-shared-tools',
      private: true,
      description: 'Persistent shared npm CLI/runtime tools installed by Distragent local LLMs',
      dependencies: {},
    }, null, 2), 'utf8');
  }
}

async function installTool(cwd, args = {}) {
  const source = String(args.source || 'npm_project').trim().toLowerCase();
  const timeoutMs = Math.min(300000, Math.max(15000, (Number(args.timeoutSec) || 180) * 1000));
  const resolvedCwd = cwd ? path.resolve(cwd) : process.cwd();
  const env = buildToolEnv();

  if (source === 'npm_project') {
    const pkgs = sanitizePackageList(args.packages);
    if (!pkgs.length) return { ok: false, error: 'packages array/string is required for npm_project (e.g. ["three", "vite"])' };
    fs.mkdirSync(resolvedCwd, { recursive: true });
    const pkgJson = path.join(resolvedCwd, 'package.json');
    if (!fs.existsSync(pkgJson)) {
      await runCmdAsync('npm.cmd init -y', { cwd: resolvedCwd, env, timeoutMs: 30000 });
    }
    const flag = args.dev ? '--save-dev' : '--save';
    const cmd = `npm.cmd install ${flag} --no-audit --no-fund ${pkgs.join(' ')}`;
    const r = await runCmdAsync(cmd, { cwd: resolvedCwd, env, timeoutMs });
    if (r.ok) {
      return { ok: true, source, cwd: resolvedCwd, packages: pkgs, dev: !!args.dev, output: r.stdout.trim().slice(-2000) };
    }
    return { ok: false, source, packages: pkgs, error: `${r.stdout}\n${r.stderr}\n${r.errMsg}`.trim().slice(-2500) };
  }

  if (source === 'npm_global') {
    const pkgs = sanitizePackageList(args.packages);
    if (!pkgs.length) return { ok: false, error: 'packages array/string is required for npm_global (e.g. ["playwright-core", "typescript"])' };
    ensureNpmToolsPackageJson();
    const cmd = 'npm.cmd install --save --no-audit --no-fund ' + (args.ignoreScripts ? '--ignore-scripts ' : '') + pkgs.join(' ');
    const r = await runCmdAsync(cmd, { cwd: NPM_TOOLS_DIR, env, timeoutMs });
    if (r.ok) {
      for (const p of pkgs) {
        const cleanId = p.replace(/@[^/]+$/, '') || p;
        recordInstalledTool({
          id: cleanId,
          name: cleanId,
          source: 'npm_global',
          category: 'Shared NPM',
          desc: args.description || `Shared npm tool (${p}) available on PATH & NODE_PATH`,
          path: NPM_TOOLS_DIR,
        });
      }
      return {
        ok: true,
        source,
        installDir: NPM_TOOLS_DIR,
        binDir: NPM_TOOLS_BIN,
        packages: pkgs,
        output: r.stdout.trim().slice(-2000),
      };
    }
    return { ok: false, source, packages: pkgs, error: `${r.stdout}\n${r.stderr}\n${r.errMsg}`.trim().slice(-2500) };
  }

  if (source === 'winget') {
    const pkgs = sanitizePackageList(args.packages);
    if (!pkgs.length) return { ok: false, error: 'packages is required for winget (exact winget ID recommended, e.g. ["jqlang.jq"] or ["Gyan.FFmpeg"])' };
    const wingetExe = findCommandOnPath('winget', env);
    if (!wingetExe) return { ok: false, error: 'winget.exe is not available on this machine.' };
    const results = [];
    for (const id of pkgs) {
      const r = await runFileAsync(wingetExe, [
        'install', '--id', id, '-e', '--silent',
        '--accept-package-agreements', '--accept-source-agreements', '--disable-interactivity',
      ], { env, timeoutMs });
      const msg = `${r.stdout}\n${r.stderr}\n${r.errMsg}`.trim();
      if (r.ok || /already installed|no available upgrade/i.test(msg)) {
        recordInstalledTool({
          id,
          name: id,
          source: 'winget',
          category: 'System CLI',
          desc: args.description || `Installed via winget (${id})`,
        });
        results.push({ id, ok: true, alreadyInstalled: !r.ok, output: msg.slice(-800) });
      } else {
        results.push({ id, ok: false, error: msg.slice(-1200) });
      }
    }
    return { ok: results.every(r => r.ok), source, results };
  }

  if (source === 'pip') {
    const pkgs = sanitizePackageList(args.packages);
    if (!pkgs.length) return { ok: false, error: 'packages is required for pip (e.g. ["pillow", "numpy"])' };
    const py = findRealPython(env);
    if (!py) {
      return {
        ok: false,
        source,
        error: 'Real Python runtime is not installed (only Windows Store alias found). Call install_tool with source="winget" and packages=["Python.Python.3.12"] first.',
      };
    }
    const r = await runFileAsync(py.exe, ['-m', 'pip', 'install', '--user', ...pkgs], { cwd: resolvedCwd, env, timeoutMs });
    if (r.ok) {
      for (const p of pkgs) {
        recordInstalledTool({ id: `pip:${p}`, name: p, source: 'pip', category: 'Python', desc: args.description || `Python package (${p})` });
      }
      return { ok: true, source, python: py.version, packages: pkgs, output: r.stdout.trim().slice(-2000) };
    }
    return { ok: false, source, packages: pkgs, error: `${r.stdout}\n${r.stderr}\n${r.errMsg}`.trim().slice(-2500) };
  }

  if (source === 'url_binary') {
    const url = String(args.url || '').trim();
    if (!/^https:\/\//i.test(url)) return { ok: false, error: 'url_binary requires an https:// URL.' };
    const rawName = String(args.binName || path.basename(new URL(url).pathname) || 'tool.exe').replace(/[^a-zA-Z0-9._-]/g, '');
    if (!rawName) return { ok: false, error: 'Invalid binName.' };
    const res = await fetch(url, {
      headers: { 'User-Agent': 'Distragent-ToolManager/1.0' },
      signal: AbortSignal.timeout(Math.min(timeoutMs, 120000)),
    });
    if (!res.ok) return { ok: false, error: `HTTP ${res.status} downloading ${url}` };
    const buf = Buffer.from(await res.arrayBuffer());
    const lowerUrl = url.toLowerCase();

    if (lowerUrl.endsWith('.zip') || rawName.toLowerCase().endsWith('.zip')) {
      const slug = rawName.replace(/\.zip$/i, '') || `tool_${Date.now()}`;
      const zipPath = path.join(TOOLS_DIR, `${slug}.zip`);
      const extractDir = path.join(TOOLS_DIR, slug);
      fs.writeFileSync(zipPath, buf);
      fs.rmSync(extractDir, { recursive: true, force: true });
      fs.mkdirSync(extractDir, { recursive: true });
      execFileSync('powershell.exe', [
        '-NoProfile', '-Command',
        `Expand-Archive -Path '${zipPath.replace(/'/g, "''")}' -DestinationPath '${extractDir.replace(/'/g, "''")}' -Force`,
      ], { timeout: 60000, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      fs.rmSync(zipPath, { force: true });
      // Discover any .exe files inside extractDir
      const exes = [];
      const walk = (d, depth = 0) => {
        if (depth > 3) return;
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
          const full = path.join(d, e.name);
          if (e.isDirectory()) walk(full, depth + 1);
          else if (e.name.toLowerCase().endsWith('.exe')) exes.push(full);
        }
      };
      walk(extractDir);
      // Copy top-level executables into TOOLS_DIR if uniquely named so they're directly on PATH
      for (const exe of exes.slice(0, 6)) {
        const dest = path.join(TOOLS_DIR, path.basename(exe));
        if (!fs.existsSync(dest)) fs.copyFileSync(exe, dest);
      }
      recordInstalledTool({
        id: slug,
        name: slug,
        source: 'url_binary',
        category: 'CLI Binary',
        desc: args.description || `Extracted CLI binary from ${url}`,
        path: extractDir,
      });
      return { ok: true, source, extractDir, executables: exes.map(e => path.basename(e)), bytes: buf.length };
    } else {
      const outPath = path.join(TOOLS_DIR, rawName);
      fs.writeFileSync(outPath, buf);
      recordInstalledTool({
        id: rawName.replace(/\.exe$/i, ''),
        name: rawName,
        source: 'url_binary',
        category: 'CLI Binary',
        desc: args.description || `Downloaded binary from ${url}`,
        path: outPath,
      });
      return { ok: true, source, path: outPath, bytes: buf.length };
    }
  }

  if (source === 'playwright_browser') {
    const browsers = detectSystemBrowsers();
    if (browsers.length > 0 && !args.forceDownload) {
      return {
        ok: true,
        source,
        reusedSystemBrowser: true,
        browsers,
        note: 'System Chrome/Edge is already installed locally! Configure Playwright with executablePath or channel:"chrome" for instant zero-download WebGL testing.',
      };
    }
    const r = await runCmdAsync('npx.cmd playwright install chromium', {
      cwd: fs.existsSync(path.join(resolvedCwd, 'node_modules', 'playwright-core')) ? resolvedCwd : NPM_TOOLS_DIR,
      env,
      timeoutMs,
    });
    if (r.ok) {
      recordInstalledTool({ id: 'playwright-chromium', name: 'Playwright Chromium', source: 'playwright_browser', category: 'Browser', desc: 'Bundled Playwright Chromium browser' });
      return { ok: true, source, output: r.stdout.trim().slice(-2000) };
    }
    return { ok: false, source, error: `${r.stdout}\n${r.stderr}\n${r.errMsg}`.trim().slice(-2500) };
  }

  return {
    ok: false,
    error: `Unknown source "${source}". Use: npm_project, npm_global, winget, pip, url_binary, or playwright_browser.`,
  };
}

const TOOL_MANAGER_SCHEMAS = [
  {
    type: 'function',
    function: {
      name: 'check_tools',
      description: 'Check installed runtimes, package managers (npm, winget, git, python), system browsers (Chrome/Edge), Playwright, and specific CLI/npm tools before deciding what to install.',
      parameters: {
        type: 'object',
        properties: {
          names: {
            type: 'array',
            items: { type: 'string' },
            description: 'Optional list of CLI binary or npm package names to check (e.g. ["three", "vite", "vitest", "tsc", "ffmpeg"])',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'install_tool',
      description: 'Install packages, CLI tools, binaries, or Playwright browsers locally on demand (up to 300s timeout). Supports npm_project (project deps), npm_global (shared persistent CLI tools on PATH/NODE_PATH), winget (Windows CLIs), pip (Python packages), url_binary (HTTPS .exe/.zip into data/tools), and playwright_browser.',
      parameters: {
        type: 'object',
        properties: {
          source: {
            type: 'string',
            enum: ['npm_project', 'npm_global', 'winget', 'pip', 'url_binary', 'playwright_browser'],
            description: 'Installation backend to use',
          },
          packages: {
            type: 'array',
            items: { type: 'string' },
            description: 'Package names or winget IDs (e.g. ["three", "vite"] for npm_project, ["playwright-core"] for npm_global, ["Gyan.FFmpeg"] for winget)',
          },
          dev: {
            type: 'boolean',
            description: 'For npm_project: install as devDependencies (--save-dev)',
          },
          url: {
            type: 'string',
            description: 'For url_binary: direct https:// URL to a .exe or .zip release asset',
          },
          binName: {
            type: 'string',
            description: 'For url_binary: target filename (e.g. "tool.exe" or "tool.zip")',
          },
          description: {
            type: 'string',
            description: 'Short description saved in Distragent tools registry',
          },
          forceDownload: {
            type: 'boolean',
            description: 'For playwright_browser: force Chromium download even if local Chrome/Edge is already installed',
          },
          timeoutSec: {
            type: 'integer',
            description: 'Optional timeout in seconds (15..300, default 180)',
          },
        },
        required: ['source'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'save_skill',
      description: 'Save or update a reusable local agent playbook (SKILL.md) in Distragent/skills so future sessions remember newly installed tools or workflows.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Slug ID (e.g. "ffmpeg-media-pipeline")' },
          name: { type: 'string', description: 'Human-readable skill title' },
          description: { type: 'string', description: '1-line summary shown in system prompt index' },
          tags: { type: 'array', items: { type: 'string' }, description: 'Keywords/tags' },
          content: { type: 'string', description: 'Markdown instructions/playbook' },
        },
        required: ['id', 'name', 'description', 'content'],
      },
    },
  },
];

module.exports = {
  TOOLS_DIR,
  NPM_TOOLS_DIR,
  NPM_TOOLS_NODE_MODULES,
  NPM_TOOLS_BIN,
  REGISTRY_FILE,
  killProcessTree,
  runCmdAsync,
  runFileAsync,
  getExtraToolPaths,
  buildToolEnv,
  detectSystemBrowsers,
  listCustomInstalledTools,
  checkTools,
  restoreTool,
  installTool,
  TOOL_MANAGER_SCHEMAS,
};
