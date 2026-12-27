// server/engine/Verify-Project.cjs — Auto-detecting project verification tool (verify/test/build/Playwright/tsc/node --check)
const fs = require('node:fs');
const path = require('node:path');
const { execSync } = require('node:child_process');
const { buildToolEnv, runCmdAsync, runFileAsync } = require('./Tool-Manager.cjs');

function formatVerifyOutput(raw, maxLen = 4400) {
  const s = String(raw || '').trim();
  if (s.length <= maxLen) return s;
  const headLen = Math.floor(maxLen * 0.56);
  const tailLen = maxLen - headLen - 60;
  return `${s.slice(0, headLen)}\n... [truncated ${s.length - headLen - tailLen} middle chars] ...\n${s.slice(-tailLen)}`;
}

function buildEnv() {
  return buildToolEnv();
}

const SKIP_VERIFY_DIRS = new Set([
  'node_modules', '.git', 'dist', 'build', 'release', 'lib', '.next', '.wrangler',
  'coverage', 'test-results', 'playwright-report', '.wb-snapshots', '.wb-worktrees',
]);

function isWatchOrServerScript(cmd) {
  const s = String(cmd || '').trim();
  if (!s || /no test specified/i.test(s)) return true;
  if (/(?:^|\s)(?:--watch|-w)(?:\s|$)/i.test(s)) return true;
  if (/\b(?:nodemon|webpack-dev-server|storybook\s+dev|next\s+dev|nuxt\s+dev|wrangler\s+dev|http\.server)\b/i.test(s)) return true;
  if (/\bvite\b/i.test(s) && !/\bvite\b[^\n]*\bbuild\b/i.test(s)) return true;
  return false;
}

function collectJsFiles(dir, out = [], depth = 0) {
  if (depth > 4 || out.length >= 80) return out;
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (SKIP_VERIFY_DIRS.has(e.name) || e.name.startsWith('edge-test-profile')) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) collectJsFiles(full, out, depth + 1);
    else if (/\.(?:js|cjs|mjs)$/i.test(e.name)) out.push(full);
  }
  return out;
}

function collectNonMetaFiles(dir, out = [], depth = 0) {
  if (depth > 4 || out.length >= 80) return out;
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (e.name.startsWith('.') || SKIP_VERIFY_DIRS.has(e.name) || ['distra.md', 'PLAN.md'].includes(e.name)) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) collectNonMetaFiles(full, out, depth + 1);
    else out.push(full);
  }
  return out;
}

function deduplicatePlaywrightOutput(raw) {
  const lines = String(raw || '').split(/\r?\n/);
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
  return { summaryLine, details: concise.slice(0, 2500) };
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

  // 3. Otherwise check package.json verify -> test -> build scripts (or project-local verify.cjs)
  const localVerifyScript = path.join(resolved, 'verify.cjs');
  const pkgPath = path.join(resolved, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      const scripts = pkg.scripts || {};
      const hasRealTest = scripts.test && !/no test specified/i.test(scripts.test);
      const scriptName = scripts.verify
        ? 'verify'
        : (hasRealTest ? 'test' : (scripts.build ? 'build' : null));
      if (scriptName) {
        const out = execSync(`npm.cmd run ${scriptName}`, {
          cwd: resolved,
          env,
          timeout: 150000,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
          maxBuffer: 6 * 1024 * 1024,
          windowsHide: true,
        });
        return { ok: true, kind: `npm-${scriptName}`, summary: `npm run ${scriptName} passed`, details: formatVerifyOutput(out, 3200) };
      }
    } catch (err) {
      const combined = formatVerifyOutput(`${err.stdout || ''}\n${err.stderr || ''}`, 4400);
      return { ok: false, kind: 'npm', summary: 'npm verification failed', details: combined };
    }
  }
  if (fs.existsSync(localVerifyScript)) {
    try {
      const out = execSync(`"${process.execPath}" "${localVerifyScript}"`, {
        cwd: resolved,
        env,
        timeout: 120000,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        maxBuffer: 4 * 1024 * 1024,
        windowsHide: true,
      });
      return { ok: true, kind: 'verify-script', summary: 'verify.cjs passed', details: formatVerifyOutput(out, 3200) };
    } catch (err) {
      const combined = formatVerifyOutput(`${err.stdout || ''}\n${err.stderr || ''}`, 4400);
      return { ok: false, kind: 'verify-script', summary: 'verify.cjs failed', details: combined };
    }
  }
  if (fs.existsSync(path.join(resolved, 'tsconfig.json'))) {
    try {
      const out = execSync('npx.cmd tsc --noEmit', {
        cwd: resolved,
        env,
        timeout: 60000,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      return { ok: true, kind: 'tsc', summary: 'TypeScript check passed', details: out.slice(-1500) || 'tsc --noEmit exited 0' };
    } catch (err) {
      const combined = `${err.stdout || ''}\n${err.stderr || ''}`.trim().slice(-2500);
      return { ok: false, kind: 'tsc', summary: 'TypeScript check failed', details: combined };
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

async function verifyProjectAsync(cwd) {
  const resolved = path.resolve(cwd);
  const env = buildEnv();
  const syntaxErrors = [];

  const jsFiles = collectJsFiles(resolved);
  for (const fp of jsFiles) {
    const r = await runFileAsync(process.execPath, ['--check', fp], { cwd: resolved, env, timeoutMs: 8000 });
    if (!r.ok) {
      const msg = (r.stderr || r.stdout || r.errMsg || '').trim().slice(0, 300);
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

  const legacyRacingTest = 'C:\\Users\\pickl\\Documents\\Codex\\2026-12-25\\so-here-s-what-i-ve-2\\outputs\\Test-RacingGame.cjs';
  const isRacingGame = path.basename(resolved).toLowerCase() === 'racing-game' && fs.existsSync(legacyRacingTest);
  if (isRacingGame) {
    const r = await runFileAsync(process.execPath, [legacyRacingTest, '--root', resolved], { cwd: resolved, env, timeoutMs: 55000 });
    const raw = `${r.stdout}\n${r.stderr}\n${r.errMsg}`.trim();
    if (r.ok) {
      const firstLine = r.stdout.split(/\r?\n/)[0] || '';
      return { ok: true, kind: 'playwright', summary: firstLine || 'All Playwright checks passed!', details: r.stdout.slice(0, 2500) };
    }
    const { summaryLine, details } = deduplicatePlaywrightOutput(raw);
    return { ok: false, kind: 'playwright', summary: summaryLine, details };
  }

  const localVerifyScript = path.join(resolved, 'verify.cjs');
  const pkgPath = path.join(resolved, 'package.json');
  let pkg = null;
  if (fs.existsSync(pkgPath)) {
    try {
      pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    } catch (err) {
      return { ok: false, kind: 'npm', summary: 'package.json parse failed', details: err.message };
    }
  }
  const scripts = pkg?.scripts || {};
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';

  // Priority: package.json scripts.verify -> scripts.test (when real & non-watch) -> project-local verify.cjs -> scripts.build -> tsconfig tsc
  if (scripts.verify && !isWatchOrServerScript(scripts.verify)) {
    const r = await runCmdAsync(`${npm} run verify`, { cwd: resolved, env, timeoutMs: 240000 });
    if (r.ok) return { ok: true, kind: 'npm-verify', summary: 'npm run verify passed', details: formatVerifyOutput(r.stdout, 3200) };
    return { ok: false, kind: r.code === 124 ? 'timeout' : 'npm', summary: 'npm run verify failed', details: formatVerifyOutput(`${r.stdout}\n${r.stderr}\n${r.errMsg}`, 6800) };
  }
  if (scripts.test && !isWatchOrServerScript(scripts.test)) {
    const r = await runCmdAsync(`${npm} run test`, { cwd: resolved, env, timeoutMs: 240000 });
    if (r.ok) return { ok: true, kind: 'npm-test', summary: 'npm run test passed', details: formatVerifyOutput(r.stdout, 3200) };
    return { ok: false, kind: r.code === 124 ? 'timeout' : 'npm', summary: 'npm run test failed', details: formatVerifyOutput(`${r.stdout}\n${r.stderr}\n${r.errMsg}`, 6800) };
  }
  if (fs.existsSync(localVerifyScript)) {
    const r = await runFileAsync(process.execPath, [localVerifyScript], { cwd: resolved, env, timeoutMs: 120000 });
    if (r.ok) return { ok: true, kind: 'verify-script', summary: 'verify.cjs passed', details: formatVerifyOutput(r.stdout, 3200) };
    return { ok: false, kind: r.code === 124 ? 'timeout' : 'verify-script', summary: 'verify.cjs failed', details: formatVerifyOutput(`${r.stdout}\n${r.stderr}\n${r.errMsg}`, 6800) };
  }
  if (scripts.build && !isWatchOrServerScript(scripts.build)) {
    const r = await runCmdAsync(`${npm} run build`, { cwd: resolved, env, timeoutMs: 240000 });
    if (r.ok) return { ok: true, kind: 'npm-build', summary: 'npm run build passed', details: formatVerifyOutput(r.stdout, 3200) };
    return { ok: false, kind: r.code === 124 ? 'timeout' : 'npm', summary: 'npm run build failed', details: formatVerifyOutput(`${r.stdout}\n${r.stderr}\n${r.errMsg}`, 6800) };
  }
  if (fs.existsSync(path.join(resolved, 'tsconfig.json'))) {
    const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
    const r = await runCmdAsync(`${npx} --no-install tsc --noEmit`, { cwd: resolved, env, timeoutMs: 60000 });
    if (r.ok) return { ok: true, kind: 'tsc', summary: 'TypeScript check passed', details: r.stdout.slice(-1500) || 'tsc --noEmit exited 0' };
    return { ok: false, kind: 'tsc', summary: 'TypeScript check failed', details: `${r.stdout}\n${r.stderr}\n${r.errMsg}`.trim().slice(-2500) };
  }

  if (!jsFiles.length) {
    const projectFiles = collectNonMetaFiles(resolved);
    if (!projectFiles.length) {
      return { ok: false, kind: 'unconfigured', summary: 'No project verification is configured', details: 'Add a verify script in package.json or a project-local verify.cjs.' };
    }
    const BINARY_EXTS = /\.(?:png|jpe?g|gif|webp|ico|wav|mp3|ogg|flac|glb|gltf|bin|woff2?|ttf|eot|pdf|zip|exe|dll|wasm)$/i;
    const fileErrors = [];
    for (const fp of projectFiles) {
      const rel = path.relative(resolved, fp);
      try {
        const st = fs.statSync(fp);
        if (st.size === 0) { fileErrors.push(`${rel}: file is empty`); continue; }
        if (BINARY_EXTS.test(fp)) continue;
        const raw = fs.readFileSync(fp, 'utf8');
        if (!raw.trim()) fileErrors.push(`${rel}: file is empty`);
        else if (/\.json$/i.test(fp) && !/(?:tsconfig|jsconfig).*\.json$/i.test(path.basename(fp))) JSON.parse(raw);
      } catch (err) {
        fileErrors.push(`${rel}: ${err.message}`);
      }
    }
    if (fileErrors.length > 0) {
      return { ok: false, kind: 'files', summary: `Validation failed in ${fileErrors.length} file(s)`, details: fileErrors.join('\n') };
    }
    return {
      ok: true,
      kind: 'files',
      summary: `Config/static files validated (${projectFiles.length} file${projectFiles.length === 1 ? '' : 's'})`,
      details: `Validated non-empty files: ${projectFiles.map(fp => path.relative(resolved, fp).replace(/\\/g, '/')).join(', ')}`,
    };
  }
  return { ok: true, kind: 'syntax', summary: 'JavaScript syntax check passed', details: `node --check passed for ${jsFiles.length} JavaScript files.` };
}

module.exports = { verifyProject, verifyProjectAsync, VERIFY_TOOL_SCHEMA };
