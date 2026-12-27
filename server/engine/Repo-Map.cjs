// Repo-Map.cjs — Compact Repo Map generator + Git/Pure-Node Snapshot Checkpoints & Isolated Worktrees
// Keeps 4B-9B models grounded on exact file paths, exports, and HTML IDs (~250-450 tokens)
// and provides safe rollback (/undo) + per-worker isolated staging directories even if git.exe is absent.

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');

const IGNORE_DIRS = new Set(['node_modules', '.git', '.wb-snapshots', '.wb-worktrees', 'dist', 'build', '.next', '__pycache__']);
const CODE_EXTS = new Set(['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.html', '.css', '.py', '.json']);

function findGitExe() {
  const candidates = [
    'git',
    'C:\\Program Files\\Git\\cmd\\git.exe',
    'C:\\Program Files (x86)\\Git\\cmd\\git.exe',
    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Git', 'cmd', 'git.exe'),
  ];
  // Also check Hermes tools folder if present
  const hermesTools = path.join(process.env.LOCALAPPDATA || '', 'hermes', 'tools');
  if (fs.existsSync(hermesTools)) {
    try {
      for (const d of fs.readdirSync(hermesTools)) {
        if (d.toLowerCase().startsWith('git')) {
          candidates.push(path.join(hermesTools, d, 'bin', 'git.exe'));
        }
      }
    } catch {}
  }
  for (const c of candidates) {
    try {
      execFileSync(c, ['--version'], { stdio: 'ignore' });
      return c;
    } catch {}
  }
  return null;
}

function walkFiles(dir, baseDir = dir, maxFiles = 80, out = []) {
  if (out.length >= maxFiles) return out;
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (out.length >= maxFiles) break;
    if (IGNORE_DIRS.has(e.name) || e.name.startsWith('edge-test-profile')) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      walkFiles(full, baseDir, maxFiles, out);
    } else if (CODE_EXTS.has(path.extname(e.name).toLowerCase())) {
      try {
        const stat = fs.statSync(full);
        if (stat.size <= 350 * 1024) {
          out.push({ full, rel: path.relative(baseDir, full).replace(/\\/g, '/'), size: stat.size });
        }
      } catch {}
    }
  }
  return out;
}

function extractSymbols(rel, text) {
  const ext = path.extname(rel).toLowerCase();
  const syms = [];
  if (ext === '.js' || ext === '.mjs' || ext === '.cjs' || ext === '.ts' || ext === '.tsx') {
    for (const m of text.matchAll(/export\s+(?:async\s+)?(?:function|const|let|var|class)\s+([A-Za-z0-9_$]+)/g)) {
      syms.push(m[1]);
    }
    for (const m of text.matchAll(/export\s*\{([^}]+)\}/g)) {
      for (const item of m[1].split(',')) {
        const name = item.trim().split(/\s+as\s+/i).pop().trim();
        if (name) syms.push(name);
      }
    }
    for (const m of text.matchAll(/module\.exports\s*=\s*\{([^}]+)\}/g)) {
      for (const item of m[1].split(',')) {
        const name = item.trim().split(':')[0].trim();
        if (name && /^[A-Za-z0-9_$]+$/.test(name)) syms.push(name);
      }
    }
  } else if (ext === '.html') {
    const ids = [...new Set([...text.matchAll(/\bid=["']([^"']+)["']/g)].map(m => '#' + m[1]))];
    if (ids.length) syms.push('DOM:' + ids.slice(0, 14).join(','));
  } else if (ext === '.py') {
    for (const m of text.matchAll(/^(?:def|class)\s+([A-Za-z0-9_]+)/gm)) syms.push(m[1]);
  }
  return [...new Set(syms)].slice(0, 16);
}

function buildRepoMap(cwd, maxChars = 2400) {
  const files = walkFiles(cwd);
  const lines = [`REPO MAP (${cwd}):`];
  for (const f of files) {
    // Skip minified vendor bundles in symbol parsing
    if (f.rel.includes('lib/') && f.size > 80000) {
      lines.push(`- ${f.rel} (${Math.round(f.size / 1024)}KB vendor)`);
      continue;
    }
    let syms = [];
    try {
      const txt = fs.readFileSync(f.full, 'utf8');
      syms = extractSymbols(f.rel, txt);
    } catch {}
    const symText = syms.length ? ` -> exports: ${syms.join(', ')}` : '';
    const line = `- ${f.rel} (${f.size}B)${symText}`;
    if (lines.join('\n').length + line.length > maxChars) break;
    lines.push(line);
  }
  return lines.join('\n');
}

// ---- Pure-Node Checkpoint / Undo (always works, zero git dependency required) ----
function createCheckpoint(cwd, label = 'run') {
  const snapRoot = path.join(cwd, '.wb-snapshots');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const id = `${stamp}_${label.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 32)}`;
  const dest = path.join(snapRoot, id);
  fs.mkdirSync(dest, { recursive: true });

  const files = walkFiles(cwd, cwd, 120);
  const manifest = [];
  for (const f of files) {
    if (f.rel.startsWith('lib/') && f.size > 100000) continue;
    const outPath = path.join(dest, f.rel);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.copyFileSync(f.full, outPath);
    manifest.push(f.rel);
  }
  fs.writeFileSync(path.join(dest, '_manifest.json'), JSON.stringify({ id, label, createdAt: new Date().toISOString(), files: manifest }, null, 2));

  // Keep only last 12 snapshots to save disk
  const all = fs.readdirSync(snapRoot).sort();
  while (all.length > 12) {
    const old = all.shift();
    fs.rmSync(path.join(snapRoot, old), { recursive: true, force: true });
  }
  return { id, path: dest, fileCount: manifest.length };
}

function listCheckpoints(cwd) {
  const snapRoot = path.join(cwd, '.wb-snapshots');
  if (!fs.existsSync(snapRoot)) return [];
  return fs.readdirSync(snapRoot).sort().reverse().map(id => {
    try { return JSON.parse(fs.readFileSync(path.join(snapRoot, id, '_manifest.json'), 'utf8')); }
    catch { return { id, files: [] }; }
  });
}

function undoCheckpoint(cwd, checkpointId = null) {
  const list = listCheckpoints(cwd);
  if (list.length === 0) throw new Error('No .wb-snapshots checkpoints found in ' + cwd);
  const target = checkpointId ? list.find(c => c.id === checkpointId) : list[0];
  if (!target) throw new Error(`Checkpoint "${checkpointId}" not found.`);
  const srcDir = path.join(cwd, '.wb-snapshots', target.id);
  let restored = 0;
  for (const rel of target.files) {
    const src = path.join(srcDir, rel);
    const dst = path.join(cwd, rel);
    if (fs.existsSync(src)) {
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(src, dst);
      restored++;
    }
  }
  return { id: target.id, restored };
}

// ---- Isolated worker workspace ----
const WORKER_IGNORES = new Set([...IGNORE_DIRS, 'test-results', 'playwright-report', 'coverage']);

function workerFiles(dir, base = dir, files = []) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return files; }
  for (const entry of entries) {
    if (WORKER_IGNORES.has(entry.name) || entry.name.startsWith('edge-test-profile')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) workerFiles(full, base, files);
    else if (entry.isFile()) files.push(path.relative(base, full).split(path.sep).join('/'));
  }
  return files;
}

function fileDigest(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function createWorkerWorktree(cwd, workerName) {
  const wtRoot = path.join(cwd, '.wb-worktrees');
  fs.mkdirSync(wtRoot, { recursive: true });
  const wtDir = fs.mkdtempSync(path.join(wtRoot, workerName + '-'));
  const git = fs.existsSync(path.join(cwd, '.git')) && findGitExe();
  let mode = 'copy';
  if (git) {
    try {
      execFileSync(git, ['-C', cwd, 'worktree', 'add', '--detach', wtDir, 'HEAD'], { stdio: 'pipe' });
      mode = 'git';
    } catch {}
  }

  const liveFiles = workerFiles(cwd);
  if (mode === 'git') {
    const live = new Set(liveFiles);
    for (const rel of workerFiles(wtDir)) {
      if (!live.has(rel)) fs.unlinkSync(path.join(wtDir, rel));
    }
  }

  const baseHashes = new Map();
  for (const rel of liveFiles) {
    const source = path.join(cwd, rel);
    const dest = path.join(wtDir, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(source, dest);
    baseHashes.set(rel, fileDigest(dest));
  }
  const dependencies = path.join(cwd, 'node_modules');
  if (fs.existsSync(dependencies)) {
    try { fs.symlinkSync(dependencies, path.join(wtDir, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir'); }
    catch { /* Workers can inspect and edit source without installed dependencies. */ }
  }
  return { mode, dir: wtDir, workerName, git, baseHashes };
}

function mergeWorkerWorktree(cwd, wt, allowedFiles = [], { cleanup = true } = {}) {
  function key(rel) { return process.platform === 'win32' ? rel.toLowerCase() : rel; }
  const allowed = new Set(allowedFiles.map(file => key(path.relative(cwd, path.resolve(cwd, file)).split(path.sep).join('/'))));
  const baseByKey = new Map();
  for (const [k, v] of wt.baseHashes.entries()) baseByKey.set(key(k), v);
  const workerPaths = workerFiles(wt.dir);
  const files = new Set([...workerPaths, ...wt.baseHashes.keys()]);
  const after = new Set(workerPaths);
  const afterByKey = new Set(workerPaths.map(key));
  const merged = [];
  const skipped = [];
  const changes = [];

  for (const rel of files) {
    const relKey = key(rel);
    // Ignore server-managed context/plan files unless explicitly owned
    if (!allowed.size && (relKey === 'distra.md' || relKey === 'plan.md')) continue;
    const source = path.join(wt.dir, rel);
    const dest = path.join(cwd, rel);
    const base = wt.baseHashes.has(rel) ? wt.baseHashes.get(rel) : baseByKey.get(relKey);
    const existsInWorker = after.has(rel);
    // On Windows case-renames, skip synthetic delete of old casing when new casing exists
    if (!existsInWorker && afterByKey.has(relKey)) continue;
    const incoming = existsInWorker ? fileDigest(source) : undefined;
    if (base === incoming) continue;
    if (allowed.size && !allowed.has(relKey)) {
      skipped.push(rel);
      continue;
    }
    const live = fs.existsSync(dest) ? fileDigest(dest) : undefined;
    if (live === incoming) continue;
    if (live !== base) throw new Error('Concurrent changes to ' + rel + '. Worker files are saved at ' + wt.dir);
    changes.push({ rel, source, dest, incoming });
  }
  for (const { rel, source, dest, incoming } of changes) {
    if (incoming === undefined) {
      try { fs.unlinkSync(dest); } catch {}
    } else {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(source, dest);
    }
    merged.push(rel);
  }

  if (cleanup) {
    try { removeWorkerWorktree(cwd, wt); } catch {}
  }
  return { merged, skipped };
}

function removeWorkerWorktree(cwd, wt) {
  if (wt.mode === 'git') {
    try { execFileSync(wt.git, ['-C', cwd, 'worktree', 'remove', '--force', wt.dir], { stdio: 'ignore' }); }
    catch {}
  }
  try {
    fs.rmSync(wt.dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 });
  } catch {}
}

module.exports = {
  findGitExe,
  buildRepoMap,
  createCheckpoint,
  listCheckpoints,
  undoCheckpoint,
  createWorkerWorktree,
  mergeWorkerWorktree,
  removeWorkerWorktree,
};

if (require.main === module) {
  const dir = path.resolve(process.argv[2] || process.cwd());
  console.log(buildRepoMap(dir));
}
