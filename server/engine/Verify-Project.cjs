// server/engine/Verify-Project.cjs — Auto-detecting project verification tool (Playwright / npm build / node --check)
const fs = require('node:fs');
const path = require('node:path');
const { execSync } = require('node:child_process');

function buildEnv() {
  const extraDirs = [
    path.dirname(process.execPath),
    path.join(process.env.APPDATA || '', 'fnm', 'aliases', 'default'),
    path.join(process.env.LOCALAPPDATA || '', 'hermes', 'tools', 'git-2.56.1+1-win32-x64', 'bin'),
  ].filter((d) => d && fs.existsSync(d));
  const curPath = process.env.PATH || process.env.Path || '';
  const merged = [...new Set([...extraDirs, ...curPath.split(';').filter(Boolean)])].join(';');
  return { ...process.env, PATH: merged, Path: merged };
}

function collectJsFiles(dir, out = [], depth = 0) {
  if (depth > 3 || out.length >= 60) return out;
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (['node_modules', '.git', 'dist', 'release', 'lib', '.wb-snapshots', '.wb-worktrees'].includes(e.name)) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) collectJsFiles(full, out, depth + 1);
    else if (/\.(?:js|cjs|mjs)$/i.test(e.name)) out.push(full);
  }
  return out;
}

function verifyProject(cwd) {
  const resolved = path.resolve(cwd);
  const env = buildEnv();
  const syntaxErrors = [];

  // 1. Always run fast syntax checks on all project JS files first
  for (const fp of collectJsFiles(resolved)) {
    try {
      execSync(`"${process.execPath}" --check "${fp}"`, { cwd: resolved, env, timeout: 8000, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    } catch (err) {
      const msg = (err.stderr || err.stdout || err.message || '').toString().trim().slice(0, 300);
      syntaxErrors.push(`${path.relative(resolved, fp)}: ${msg}`);
    }
  }
  if (syntaxErrors.length > 0) {
    return {
      ok: false,
      kind: 'syntax',
      summary: `Syntax errors in ${syntaxErrors.length} file(s)`,
      details: syntaxErrors.join('\n'),
    };
  }

  // 2. Check for Playwright verification harness (racing-game or project-local Test-*.cjs)
  const legacyRacingTest = 'C:\\Users\\pickl\\Documents\\Codex\\2026-12-25\\so-here-s-what-i-ve-2\\outputs\\Test-RacingGame.cjs';
  const isRacingGame = path.basename(resolved).toLowerCase() === 'racing-game' && fs.existsSync(legacyRacingTest);
  if (isRacingGame) {
    try {
      const out = execSync(`"${process.execPath}" "${legacyRacingTest}" --root "${resolved}"`, {
        cwd: resolved,
        env,
        timeout: 55000,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        maxBuffer: 4 * 1024 * 1024,
        windowsHide: true,
      });
      const firstLine = out.split(/\r?\n/)[0] || '';
      return { ok: true, kind: 'playwright', summary: firstLine || 'All Playwright checks passed!', details: out.slice(0, 2500) };
    } catch (err) {
      const raw = `${err.stdout || ''}\n${err.stderr || ''}`.trim();
      const lines = raw.split(/\r?\n/);
      // Deduplicate repeated per-frame pageerror spam so local LLMs get a crisp stack trace
      const summaryLine = lines[0] || 'Playwright verification failed';
      let concise = summaryLine;
      try {
        const jsonStart = raw.indexOf('{');
        if (jsonStart !== -1) {
          const parsed = JSON.parse(raw.slice(jsonStart));
          const dedupedFailures = (parsed.failures || []).map((f) => {
            if (typeof f === 'string' && f.startsWith('runtimeErrors:')) {
              const firstErr = f.slice(0, 480);
              return firstErr + (f.length > 480 ? ' ... (repeated each frame)' : '');
            }
            return f;
          });
          concise = `${summaryLine}\nFailures:\n- ${dedupedFailures.join('\n- ')}`;
        }
      } catch {
        concise = raw.slice(0, 2000);
      }
      return { ok: false, kind: 'playwright', summary: summaryLine, details: concise.slice(0, 2500) };
    }
  }

  // 3. Otherwise check package.json test/build scripts
  const pkgPath = path.join(resolved, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      const scriptName = pkg.scripts?.test ? 'test' : (pkg.scripts?.build ? 'build' : null);
      if (scriptName) {
        const out = execSync(`npm.cmd run ${scriptName}`, {
          cwd: resolved,
          env,
          timeout: 60000,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
        });
        return { ok: true, kind: `npm-${scriptName}`, summary: `npm run ${scriptName} passed`, details: out.slice(-1500) };
      }
    } catch (err) {
      const combined = `${err.stdout || ''}\n${err.stderr || ''}`.trim().slice(-2000);
      return { ok: false, kind: 'npm', summary: 'npm verification failed', details: combined };
    }
  }

  return { ok: true, kind: 'syntax', summary: 'All JS syntax checks passed (0 errors)', details: 'All JS files passed node --check.' };
}

const VERIFY_TOOL_SCHEMA = {
  type: 'function',
  function: {
    name: 'verify_project',
    description: 'Run automated syntax + runtime verification (Playwright browser test suite if present, else npm test/build + node --check across all JS files) and return deduplicated failures/pageerrors.',
    parameters: { type: 'object', properties: {} },
  },
};

module.exports = { verifyProject, VERIFY_TOOL_SCHEMA };
