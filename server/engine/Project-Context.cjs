const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const FILE = 'distra.md';
const START = '<!-- distra:generated:start -->';
const END = '<!-- distra:generated:end -->';
const OMIT = new Set(['node_modules', 'dist', 'build', 'coverage', 'release', 'vendor', 'test-results', 'test-artifacts']);
const CONFIG = /^(?:package\.json|tsconfig(?:\.\w+)?\.json|vite\.config\.[\w.]+|vitest\.config\.[\w.]+|playwright\.config\.[\w.]+|README(?:\.\w+)?|PLAN\.md|AGENTS\.md|CLAUDE\.md|verify\.cjs|pyproject\.toml|Cargo\.toml|go\.mod|Makefile|index\.html)$/i;

function readRegularFile(file, maxBytes) {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  return stat?.isFile() && stat.size <= maxBytes ? fs.readFileSync(file, 'utf8') : null;
}

function singleLine(value, length = 180) {
  return String(value || '').replace(/<!--|-->/g, '').replace(/[\r\n]+/g, ' ').trim().slice(0, length);
}

function projectFiles(folder) {
  return fs.readdirSync(folder, { withFileTypes: true })
    .filter(entry => !entry.name.startsWith('.') && !OMIT.has(entry.name.toLowerCase()))
    .sort((a, b) => a.name.localeCompare(b.name));
}

function generatedContext(cwd, { name, description, verification }, current) {
  const entries = projectFiles(cwd);
  const dirs = entries.filter(entry => entry.isDirectory()).slice(0, 16);
  const layout = dirs.map(entry => {
    const names = ['src', 'app', 'tests', 'test', 'lib', 'server', 'client'].includes(entry.name.toLowerCase())
      ? projectFiles(path.join(cwd, entry.name)).filter(child => child.isDirectory()).slice(0, 12).map(child => child.name + '/')
      : [];
    return `- \`${entry.name}/\`${names.length ? ' — ' + names.map(child => `\`${child}\``).join(', ') : ''}`;
  });
  const files = entries.filter(entry => entry.isFile() && CONFIG.test(entry.name)).map(entry => `\`${entry.name}\``);
  const documentation = entries.filter(entry => entry.isFile() && /^(?:README|PLAN)\.md$/i.test(entry.name)).map(entry => {
    const source = readRegularFile(path.join(cwd, entry.name), 128000) || '';
    const headings = [...source.matchAll(/^#{1,3}\s+(.+)$/gm)].slice(0, 5).map(match => singleLine(match[1], 60));
    return headings.length ? `- \`${entry.name}\` — ${headings.join(' / ')}` : '';
  }).filter(Boolean);
  let pkg;
  try { pkg = JSON.parse(readRegularFile(path.join(cwd, 'package.json'), 256000) || 'null'); } catch {}
  const scripts = ['verify', 'build', 'test', 'test:unit', 'test:e2e', 'lint', 'typecheck']
    .filter(script => typeof pkg?.scripts?.[script] === 'string' && !/no test specified/i.test(pkg.scripts[script]));
  const primary = scripts.includes('verify') ? 'npm run verify'
    : files.includes('`verify.cjs`') ? 'node verify.cjs'
      : scripts.includes('test') ? 'npm test' : scripts.includes('build') ? 'npm run build' : '';
  const previousCheck = current.match(/^- Latest recorded check: (.+)$/m)?.[1];
  const check = verification
    ? `${verification.ok ? 'PASS' : 'FAIL'} — ${singleLine(verification.summary)}`
    : previousCheck;
  const projectName = singleLine(name || pkg?.name || path.basename(cwd));
  const about = singleLine(description || pkg?.description, 300);
  return [
    START,
    '## Current project',
    '',
    `- Name: ${projectName}`,
    about ? `- Description: ${about}` : '',
    files.length ? '- Project files: ' + files.join(', ') : '',
    primary ? `- Primary check: \`${primary}\`` : '',
    scripts.length ? '- Available npm scripts: ' + scripts.map(script => `\`npm run ${script}\``).join(', ') : '',
    check ? '- Latest recorded check: ' + check : '',
    layout.length ? '\n### Workspace layout\n\n' + layout.join('\n') : '',
    documentation.length ? '\n### Project documentation\n\n' + documentation.join('\n') : '',
    '',
    END,
  ].filter((line, index, lines) => line || (lines[index - 1] && lines[index + 1])).join('\n');
}

function refreshProjectContext(cwd, options = {}) {
  if (!cwd || !fs.statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) return null;
  const file = path.join(cwd, FILE);
  const original = readRegularFile(file, 512000);
  if (original === null && fs.lstatSync(file, { throwIfNoEntry: false })) return null;
  const current = original ?? '# Distragent project context\n\nAdd project conventions, decisions, and handoff notes outside the generated section.\n';
  const first = current.indexOf(START);
  const last = current.indexOf(END);
  if ((first < 0) !== (last < 0) || (first >= 0 && (last < first ||
    first !== current.lastIndexOf(START) || last !== current.lastIndexOf(END)))) return null;
  const block = generatedContext(cwd, options, first >= 0 ? current.slice(first, last) : '');
  const next = first >= 0 ? current.slice(0, first) + block + current.slice(last + END.length)
    : current + (current.endsWith('\n') ? '\n' : '\n\n') + block + '\n';
  if (next === original) return file;
  const temporary = path.join(cwd, '.' + FILE + '.' + randomUUID() + '.tmp');
  try {
    fs.writeFileSync(temporary, next, { encoding: 'utf8', flag: 'wx' });
    fs.renameSync(temporary, file);
  } finally {
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
  }
  return file;
}

function readProjectContext(cwd) {
  try {
    const content = readRegularFile(path.join(cwd, FILE), 512000);
    if (!content?.trim()) return '';
    const start = content.indexOf(START);
    const end = content.indexOf(END);
    const writtenNotes = start >= 0 && end > start
      ? (content.slice(0, start) + content.slice(end + END.length)).trim()
      : content.trim();
    const generated = start >= 0 && end > start ? content.slice(start + START.length, end).trim() : '';
    return [writtenNotes.slice(0, 4000), generated.slice(0, 2400)].filter(Boolean).join('\n\n');
  } catch { return ''; }
}

module.exports = { refreshProjectContext, readProjectContext };
