// Local-Swarm.cjs — Parallel 3-GPU Syndicate Runner (Main :18080, Dell :18081, Laptop :18082)
// Features:
//   - Automatic pre-run .wb-snapshots checkpoint (safe rollback via Repo-Map / wb /undo)
//   - Optional --worktree isolation (each GPU edits its own worktree, merges ONLY owned files back)
//   - Strict per-worker file ownership enforcement when --*-files is provided
//
// Usage:
//   node Local-Swarm.cjs --cwd C:\path\to\project [--worktree] [--no-think]
//     --main "task 1" --main-files "src/a.js"
//     --dell "task 2" --dell-files "src/b.js"
//     --laptop "task 3" --laptop-files "src/c.js"

const { spawn } = require('node:child_process');
const path = require('node:path');
const { createCheckpoint, createWorkerWorktree, mergeWorkerWorktree } = require('./Repo-Map.cjs');

if (process.send) {
  process.once('disconnect', () => process.exit(1));
  process.channel?.unref();
}

const args = process.argv.slice(2);
let cwd = process.cwd();
let useWorktree = false;
let noCheckpoint = false;
const tasks = [];
const nodeFiles = {};
const extraFlags = [];

for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--cwd' && args[i + 1]) { cwd = path.resolve(args[++i]); continue; }
  if (a === '--worktree') { useWorktree = true; continue; }
  if (a === '--no-checkpoint') { noCheckpoint = true; continue; }
  if (['--main', '--dell', '--laptop'].includes(a) && args[i + 1]) {
    tasks.push({ node: a.slice(2), prompt: args[++i] });
    continue;
  }
  if (['--main-files', '--dell-files', '--laptop-files'].includes(a) && args[i + 1]) {
    nodeFiles[a.slice(2, -6)] = args[++i];
    continue;
  }
  extraFlags.push(a);
}

if (tasks.length === 0) {
  console.log('Usage: node Local-Swarm.cjs --cwd <dir> [--worktree] [--main "task"] [--dell "task"] [--laptop "task"] [--no-think]');
  process.exit(1);
}

const COLORS = { main: '\x1b[36m', dell: '\x1b[33m', laptop: '\x1b[35m' };
const RESET = '\x1b[0m';
const coderScript = path.join(__dirname, 'Local-Coder.cjs');

if (!noCheckpoint) {
  try {
    const snap = createCheckpoint(cwd, 'swarm');
    console.log(`\x1b[2m[SWARM] Checkpoint saved: ${snap.id} (${snap.fileCount} files)\x1b[0m`);
  } catch (e) {
    console.log(`\x1b[33m[SWARM] Checkpoint skipped: ${e.message}\x1b[0m`);
  }
}

Promise.all(tasks.map(t => new Promise((resolve) => {
  const tag = `${COLORS[t.node]}[${t.node.toUpperCase()}]${RESET}`;
  const t0 = Date.now();
  const ownedList = nodeFiles[t.node]
    ? nodeFiles[t.node].split(',').map(s => s.trim()).filter(Boolean)
    : [];

  let workCwd = cwd;
  let wt = null;
  if (useWorktree) {
    wt = createWorkerWorktree(cwd, t.node);
    workCwd = wt.dir;
    console.log(`${tag} Isolated ${wt.mode} worktree: ${wt.dir}`);
  }

  // Remap preloaded files into worktree path if isolated
  const mappedFiles = ownedList.map(f => {
    const rel = path.isAbsolute(f) ? path.relative(cwd, f) : f;
    return path.resolve(workCwd, rel);
  });
  const fileFlags = mappedFiles.length ? ['--files', mappedFiles.join(',')] : [];
  const lockFlags = mappedFiles.length ? ['--allowed-files', mappedFiles.join(',')] : [];

  const child = spawn(process.execPath, [
    coderScript, '--node', t.node, '--cwd', workCwd, '--quiet',
    ...fileFlags, ...lockFlags, ...extraFlags, t.prompt,
  ], {
    cwd: workCwd,
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });

  const prefixLines = (buf) => {
    for (const line of buf.toString().split(/\r?\n/)) {
      if (line.trim()) console.log(`${tag} ${line}`);
    }
  };
  child.stdout.on('data', prefixLines);
  child.stderr.on('data', prefixLines);
  child.once('error', error => console.error(`${tag} ${error.message}`));
  child.on('close', (code) => {
    const sec = ((Date.now() - t0) / 1000).toFixed(1);
    let mergeInfo = null;
    if (wt && code === 0) {
      try {
        mergeInfo = mergeWorkerWorktree(cwd, wt, ownedList);
        console.log(`${tag} Merged: [${mergeInfo.merged.join(', ')}]${mergeInfo.skipped.length ? ` (blocked out-of-scope: ${mergeInfo.skipped.join(', ')})` : ''}`);
      } catch (error) {
        code = 1;
        console.error(`${tag} Merge failed: ${error.message}`);
      }
    } else if (wt) {
      console.error(`${tag} Unmerged worker files saved at ${wt.dir}`);
    }
    console.log(`${tag} FINISHED exit=${code} (${sec}s)`);
    resolve({ node: t.node, code, sec, mergeInfo });
  });
}))).then((results) => {
  console.log('\n=== SWARM SUMMARY ===');
  for (const r of results) console.log(`  ${r.node}: exit=${r.code} (${r.sec}s)`);
  process.exitCode = results.every(r => r.code === 0) ? 0 : 1;
}).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
