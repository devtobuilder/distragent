const fs = require('node:fs');
const path = require('node:path');
const { fileURLToPath } = require('node:url');
const { createHash, randomUUID } = require('node:crypto');
const { stripTypeScriptTypes } = require('node:module');
const { restoreTool } = require('./Tool-Manager.cjs');

function locate(cwd, text) {
  const root = fs.realpathSync(cwd);
  const matches = text.matchAll(/(file:\/\/\/[^\r\n]+?|(?:[A-Za-z]:[\\/]|\/)[^:\r\n]+?|(?:[\w.-]+[\\/])*[\w.-]+)\.([cm]?[jt]sx?)(?::|\()(\d+)/gi);
  for (const [raw, base, ext, line] of matches) {
    try {
      const name = base + '.' + ext;
      const file = name.startsWith('file:///') ? fileURLToPath(name) : path.resolve(root, name);
      const rel = path.relative(root, file);
      if (path.isAbsolute(rel) || rel.split(path.sep).some(p => p.startsWith('.') || p === 'node_modules')) continue;
      const stat = fs.lstatSync(file);
      const real = fs.realpathSync(file);
      const sameReal = process.platform === 'win32' ? real.toLowerCase() === file.toLowerCase() : real === file;
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > 1024 * 1024 || !sameReal) continue;
      return { file, rel: rel.replace(/\\/g, '/'), line: Number(line) };
    } catch {}
  }
  return null;
}

function diagnose(cwd, result) {
  const text = [result.summary, result.details].join('\n').replace(/\x1b\[[\d;]*m/g, '');
  const syntax = text.match(/(?:SyntaxError(?: \[[^\]]+\])?|error TS1\d{3}):[^\r\n]*/i);
  const pkg = text.match(/Cannot find (?:package|module) ['"]((?:@[a-zA-Z0-9][\w.-]*\/)?[a-zA-Z0-9][\w.-]*)(?:\/[^'"]*)?['"]/i);
  const cli = text.match(/(?:^|\n)\s*(?:sh: (?:\d+: )?|spawn )?['"]?([a-zA-Z][\w.-]*)['"]?(?: is not recognized as |: (?:command )?not found| ENOENT)/im);
  const browser = /browserType\.launch: Executable doesn't exist.*chrom/i.test(text);
  const location = locate(cwd, text);
  const category = syntax ? 'syntax' : browser ? 'browser' : pkg ? 'dependency' : cli ? 'tool'
    : /error TS\d+:/.test(text) ? 'type' : /AssertionError|ERR_ASSERTION|test failed|failing tests/i.test(text) ? 'test' : result.kind || 'unknown';
  const tool = browser ? 'chromium' : pkg?.[1] || cli?.[1];
  const error = syntax?.[0] || pkg?.[0] || cli?.[0] || text.match(/(?:\b\w*Error:|error TS\d+|ERR_[A-Z_]+)[^\r\n]*/)?.[0] ||
    text.match(/(?:✖|not ok \d+)[^\r\n]*/)?.[0] ||
    text.split('\n').slice(1).find(l => l.trim() && !/^\s*(?:>|#|ℹ|duration|at )/.test(l)) || result.summary;
  const message = String(error).trim().replace(/\s*\(?\d+(?:\.\d+)?\s*(?:ms|seconds?)\)?/gi, '')
    .replace(/\b\d{4}-\d\d-\d\dT[\d:.]+Z/g, '').replace(/\s+/g, ' ').slice(0, 230);
  const key = createHash('sha256').update(JSON.stringify([category, location?.rel, tool, message])).digest('hex').slice(0, 24);
  return { category, tool, location, key, message };
}

function parseError(source) {
  if (!stripTypeScriptTypes) return null;
  try { stripTypeScriptTypes(source); return null; }
  catch (err) {
    if (err.code !== 'ERR_INVALID_TYPESCRIPT_SYNTAX') return null;
    return { line: Number(/^:(\d+)/.exec(err.stack)?.[1]), message: err.message };
  }
}

// Require a matching parser diagnostic and a clean parse of the entire candidate.
// Limit changes to a standalone closing delimiter. Never remove statements or tests.
function fixDelimiter(location) {
  if (!location || !/\.[cm]?ts$/i.test(location.file) || !stripTypeScriptTypes) return false;
  const { file, line } = location;
  const original = fs.readFileSync(file, 'utf8');
  if (original.includes('\ufffd')) return false;
  const error = parseError(original);
  if (error?.line !== line || !/^Expected ';', got '[)\]]'/.test(error.message)) return false;
  const lines = original.split('\n');
  const target = lines[line - 1];
  if (!/^\s*}[)\]][,;]?\s*$/.test(target)) return false;
  lines[line - 1] = target.replace(/}[)\]][,;]?/, '};');
  const candidate = lines.join('\n');
  try { stripTypeScriptTypes(candidate); } catch { return false; }
  const tmp = file + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(tmp, candidate, { flag: 'wx', mode: fs.statSync(file).mode });
    if (fs.readFileSync(file, 'utf8') !== original) return false;
    fs.renameSync(tmp, file);
    return true;
  } finally { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); }
}

async function recoverCheck(cwd, initial, verify, { active = () => true, attempted = new Set(), install = restoreTool, record = () => {} } = {}) {
  let result = initial;
  for (let step = 0; step < 3 && !result.ok && active(); step++) {
    const d = diagnose(cwd, result);
    const label = d.location ? d.location.rel + ':' + d.location.line : d.tool;
    const targetKey = d.category === 'syntax' ? label : d.tool;
    if (!targetKey) break;
    const id = d.category + ':' + targetKey;
    if (attempted.has(id) || !['syntax', 'browser', 'tool', 'dependency'].includes(d.category)) break;
    attempted.add(id);
    let action;
    try {
      if (d.category === 'syntax') {
        if (!fixDelimiter(d.location)) break;
        action = 'Corrected and parsed ' + label;
      } else {
        const installed = await install(cwd, d);
        if (!installed.ok) {
          record({ id, ok: false, action: installed.error || 'Could not restore ' + d.tool });
          break;
        }
        action = installed.action;
      }
    } catch (err) {
      record({ id, ok: false, action: 'Recovery failed for ' + label + ' (' + (err.code || 'unavailable') + ')' });
      break;
    }
    record({ id, ok: true, action });
    if (!active()) break;
    result = await verify(cwd);
  }
  return result;
}

module.exports = { diagnose, recoverCheck, parseError, fixDelimiter };
