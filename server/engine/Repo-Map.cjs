// Repo-Map.cjs — Compact Repo Map generator + Git/Pure-Node Snapshot Checkpoints & Isolated Worktrees
// Keeps 4B-9B models grounded on exact file paths, exports, and HTML IDs (~250-450 tokens)
// and provides safe rollback (/undo) + per-worker isolated staging directories even if git.exe is absent.

const fs = require('node:fs');
const path = require('node:path');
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
      const stat = fs.statSync(full);
      if (stat.size <= 350 * 1024) {
        out.push({ full, rel: path.relative(baseDir, full).replace(/\\/g, '/'), size: stat.size });
      }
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

// ---- Isolated Worker Worktree (uses git worktree if repo is git, else clean isolated staging dir) ----
function createWorkerWorktree(cwd, workerName) {
  const wtRoot = path.join(cwd, '.wb-worktrees');
  const wtDir = path.join(wtRoot, `${workerName}_${Date.now()}`);
  fs.mkdirSync(wtDir, { recursive: true });

  const git = findGitExe();
  const isGitRepo = git && fs.existsSync(path.join(cwd, '.git'));
  if (isGitRepo) {
    try {
      execFileSync(git, ['-C', cwd, 'worktree', 'add', '--detach', wtDir, 'HEAD'], { stdio: 'pipe' });
      // Copy any uncommitted workspace modifications into the worktree so worker sees live state
      const liveFiles = walkFiles(cwd, cwd, 120);
      for (const f of liveFiles) {
        const dst = path.join(wtDir, f.rel);
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.copyFileSync(f.full, dst);
      }
      return { mode: 'git', dir: wtDir, workerName, git, baseHashes: snapshotHashes(wtDir) };
    } catch {}
  }

  // Pure-Node isolated workspace copy (fast, skips node_modules & large vendor libs via junction/copy)
  const files = walkFiles(cwd, cwd, 150);
  for (const f of files) {
    const dst = path.join(wtDir, f.rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(f.full, dst);
  }
  return { mode: 'copy', dir: wtDir, workerName, git: null, baseHashes: snapshotHashes(wtDir) };
}

function snapshotHashes(dir) {
  const map = new Map();
  for (const f of walkFiles(dir, dir, 150)) {
    try { map.set(f.rel, fs.readFileSync(f.full, 'utf8')); } catch {}
  }
  return map;
}

function mergeWorkerWorktree(cwd, wt, allowedFiles = []) {
  const allowedSet = new Set(allowedFiles.map(f => path.relative(cwd, path.resolve(cwd, f)).replace(/\\/g, '/').toLowerCase()));
  const after = snapshotHashes(wt.dir);
  const merged = [];
  const skipped = [];

  for (const [rel, content] of after.entries()) {
    const prev = wt.baseHashes.get(rel);
    if (prev === content) continue; // unchanged
    if (allowedSet.size > 0 && !allowedSet.has(rel.toLowerCase())) {
      skipped.push(rel);
      continue;
    }
    const dst = path.join(cwd, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.writeFileSync(dst, content, 'utf8');
    merged.push(rel);
  }

  // Cleanup worktree
  if (wt.mode === 'git' && wt.git) {
    try { execFileSync(wt.git, ['-C', cwd, 'worktree', 'remove', '--force', wt.dir], { stdio: 'ignore' }); } catch {}
  }
  try { fs.rmSync(wt.dir, { recursive: true, force: true }); } catch {}
  return { merged, skipped };
}

module.exports = {
  findGitExe,
  buildRepoMap,
  createCheckpoint,
  listCheckpoints,
  undoCheckpoint,
  createWorkerWorktree,
  mergeWorkerWorktree,
};

if (require.main === module) {
  const dir = path.resolve(process.argv[2] || process.cwd());
  console.log(buildRepoMap(dir));
}
