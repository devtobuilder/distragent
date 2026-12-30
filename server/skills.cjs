// server/skills.cjs — Progressive-disclosure Agent Skills (SKILL.md) + Local CLI Tools Registry
// Keeps local 4B-9B LLM context lean: only 1-line descriptions go in the system prompt;
// full playbooks are loaded on demand via `load_skill(name)`.

const fs = require('node:fs');
const path = require('node:path');

const ROOT_DIR = path.resolve(__dirname, '..');
const BUILTIN_SKILLS_DIR = path.join(ROOT_DIR, 'skills');
const DATA_DIR = path.join(ROOT_DIR, 'data');
const TOOLS_DIR = path.join(DATA_DIR, 'tools');
const NPM_TOOLS_NODE_MODULES = path.join(TOOLS_DIR, 'npm-tools', 'node_modules');
const STATE_FILE = path.join(DATA_DIR, 'skills-state.json');

fs.mkdirSync(BUILTIN_SKILLS_DIR, { recursive: true });
fs.mkdirSync(TOOLS_DIR, { recursive: true });

function loadState() {
  try { return fs.existsSync(STATE_FILE) ? JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) : { disabled: [] }; }
  catch { return { disabled: [] }; }
}
function saveState(st) {
  try { fs.writeFileSync(STATE_FILE, JSON.stringify(st, null, 2), 'utf8'); } catch {}
}

function parseSkillMd(raw, fallbackId) {
  const text = String(raw || '').replace(/\r\n/g, '\n');
  let meta = { name: fallbackId, description: '', tags: [], globs: [], triggers: [] };
  let body = text;
  const fm = text.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (fm) {
    body = fm[2].trim();
    const parseList = (val) => val.replace(/^\[|\]$/g, '').split(',').map(s => s.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
    for (const line of fm[1].split('\n')) {
      const m = line.match(/^([a-zA-Z0-9_-]+):\s*(.*)$/);
      if (!m) continue;
      const k = m[1].trim().toLowerCase();
      const v = m[2].trim().replace(/^["']|["']$/g, '');
      if (k === 'name') meta.name = v;
      else if (k === 'description') meta.description = v;
      else if (k === 'tags') meta.tags = parseList(v);
      else if (k === 'globs' || k === 'files') meta.globs = parseList(v);
      else if (k === 'triggers' || k === 'keywords') meta.triggers = parseList(v);
    }
  }
  return { ...meta, body };
}

function readSkillsFromDir(dir, source, disabledSet, outMap) {
  if (!dir || !fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const mdPath = path.join(dir, entry.name, 'SKILL.md');
    if (!fs.existsSync(mdPath)) continue;
    const raw = fs.readFileSync(mdPath, 'utf8');
    const parsed = parseSkillMd(raw, entry.name);
    const id = entry.name;
    const enabled = !disabledSet.has(id);
    outMap.set(id, {
      id,
      name: parsed.name || id,
      description: parsed.description || 'Local agent skill playbook.',
      tags: parsed.tags || [],
      globs: parsed.globs || [],
      triggers: parsed.triggers || [],
      source,
      enabled,
      path: mdPath,
      chars: parsed.body.length,
      content: parsed.body,
    });
  }
}

function listSkills({ onlyEnabled = false, cwd = null } = {}) {
  const st = loadState();
  const disabledSet = new Set(st.disabled || []);
  const byId = new Map();
  readSkillsFromDir(BUILTIN_SKILLS_DIR, 'global', disabledSet, byId);
  if (cwd) {
    const localSkillsDir = path.join(path.resolve(cwd), '.distragent', 'skills');
    readSkillsFromDir(localSkillsDir, 'workspace', disabledSet, byId);
  }
  const out = [...byId.values()].filter(s => !onlyEnabled || s.enabled);
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

function loadSkillContent(nameOrId, { cwd = null } = {}) {
  const needle = String(nameOrId || '').trim().toLowerCase();
  const all = listSkills({ onlyEnabled: true, cwd });
  const matches = all.filter(s => needle && (s.id.toLowerCase() === needle || s.name.toLowerCase() === needle));
  const match = matches.length === 1 && matches[0];
  if (!match) {
    return { ok: false, output: `Skill "${nameOrId}" not found. Available: ${all.map(s => s.id).join(', ')}` };
  }
  return {
    ok: true,
    skill: match,
    output: `# SKILL: ${match.name} (${match.id})\n${match.description}\n\n${match.content}`,
  };
}

function globToRegex(pattern) {
  const esc = String(pattern || '').trim()
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '::GLOBSTAR::')
    .replace(/\*/g, '[^/]*')
    .replace(/\?/g, '.')
    .replace(/::GLOBSTAR::/g, '.*');
  return new RegExp(`(?:^|/)${esc}$`, 'i');
}

function matchSkillsForContext(cwd = null, { prompt = '', files = [] } = {}) {
  const enabled = listSkills({ onlyEnabled: true, cwd });
  const promptLower = String(prompt || '').toLowerCase();
  const relFiles = (Array.isArray(files) ? files : []).map(f => String(f).replace(/\\/g, '/'));
  const matched = [];
  for (const s of enabled) {
    const triggerHit = Array.isArray(s.triggers) && s.triggers.some(t => t && promptLower.includes(t.toLowerCase()));
    const globHit = Array.isArray(s.globs) && s.globs.length > 0 && relFiles.some(f => s.globs.some(g => globToRegex(g).test(f)));
    if (triggerHit || globHit) matched.push(s);
  }
  return matched;
}

function distillSkillFromOutcome({
  cwd = null,
  id = '',
  title = '',
  summary = '',
  editedFiles = [],
  commands = [],
  triggers = [],
  globs = [],
  scope = 'workspace',
} = {}) {
  const cleanTitle = String(title || summary || 'Learned Workflow').trim().slice(0, 80);
  const slug = String(id || cleanTitle).toLowerCase().replace(/[^a-z0-9-_]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'learned-skill';
  const baseDir = scope === 'workspace' && cwd
    ? path.join(path.resolve(cwd), '.distragent', 'skills')
    : BUILTIN_SKILLS_DIR;
  const dir = path.join(baseDir, slug);
  fs.mkdirSync(dir, { recursive: true });
  const md = [
    '---',
    `name: ${cleanTitle}`,
    `description: Distilled procedure: ${String(summary || cleanTitle).replace(/\r?\n/g, ' ').trim().slice(0, 140)}`,
    `tags: [distilled, learned]`,
    ...(globs.length ? [`globs: [${globs.join(', ')}]`] : []),
    ...(triggers.length ? [`triggers: [${triggers.join(', ')}]`] : []),
    '---',
    '',
    `# ${cleanTitle}`,
    '',
    summary ? `## Verified Outcome\n${summary}\n` : '',
    editedFiles.length ? `## Files Touched\n${editedFiles.map(f => `- ${f}`).join('\n')}\n` : '',
    commands.length ? `## Verified Commands\n${commands.map(c => `- \`${c}\``).join('\n')}\n` : '',
  ].filter(Boolean).join('\n') + '\n';
  const skillFile = path.join(dir, 'SKILL.md');
  fs.writeFileSync(skillFile, md, 'utf8');
  return { ok: true, id: slug, path: skillFile, scope: scope === 'workspace' && cwd ? 'workspace' : 'global' };
}

function setSkillEnabled(id, enabled) {
  const st = loadState();
  const set = new Set(st.disabled || []);
  if (enabled) set.delete(id); else set.add(id);
  st.disabled = [...set];
  saveState(st);
  return listSkills();
}

function saveCustomSkill({ id, name, description, tags = [], content }) {
  const slug = String(id || name || 'custom-skill').toLowerCase().replace(/[^a-z0-9-_]+/g, '-').replace(/^-|-$/g, '') || 'custom-skill';
  const dir = path.join(BUILTIN_SKILLS_DIR, slug);
  fs.mkdirSync(dir, { recursive: true });
  const md = [
    '---',
    `name: ${name || slug}`,
    `description: ${description || 'Custom Distragent skill'}`,
    `tags: [${(Array.isArray(tags) ? tags : String(tags || '').split(',')).map(s => s.trim()).filter(Boolean).join(', ')}]`,
    '---',
    '',
    String(content || '').trim(),
    '',
  ].join('\n');
  fs.writeFileSync(path.join(dir, 'SKILL.md'), md, 'utf8');
  return listSkills();
}

function buildSkillsPromptIndex(cwd = null, { prompt = '', files = [] } = {}) {
  const enabled = listSkills({ onlyEnabled: true, cwd });
  if (!enabled.length) return '';
  const lines = enabled.map(s => `- ${s.id}${s.source === 'workspace' ? ' [project]' : ''}: ${s.description}`);
  const active = matchSkillsForContext(cwd, { prompt, files });
  const autoBlock = active.length
    ? '\n\nAUTO-ACTIVATED CONTEXT SKILLS:\n' + active.slice(0, 2).map(s => `### ${s.name} (${s.id})\n${s.content.slice(0, 1200)}`).join('\n\n')
    : '';
  return `AVAILABLE AGENT SKILLS (call load_skill(name) when a task matches a skill below):\n${lines.join('\n')}${autoBlock}`;
}

function getToolBinPath(exeName) {
  const local = path.join(TOOLS_DIR, exeName);
  return fs.existsSync(local) ? local : null;
}

function getExtraToolPaths() {
  return [TOOLS_DIR].filter(p => fs.existsSync(p));
}

function listCustomInstalledTools() {
  try {
    const f = path.join(TOOLS_DIR, 'installed-tools.json');
    if (fs.existsSync(f)) {
      const parsed = JSON.parse(fs.readFileSync(f, 'utf8'));
      return Array.isArray(parsed) ? parsed : [];
    }
  } catch {}
  return [];
}

function getInstalledToolsStatus() {
  const check = (exe) => !!getToolBinPath(exe);
  const hasPlaywright = fs.existsSync(path.join(NPM_TOOLS_NODE_MODULES, 'playwright-core'))
    || fs.existsSync(path.join(NPM_TOOLS_NODE_MODULES, '@playwright', 'test'))
    || fs.existsSync(path.join(ROOT_DIR, 'node_modules', 'playwright'))
    || fs.existsSync(path.join(ROOT_DIR, 'node_modules', 'playwright-core'));
  const hasGit = fs.existsSync(path.join(process.env.LOCALAPPDATA || '', 'hermes', 'tools', 'git-2.56.1+1-win32-x64', 'bin', 'git.exe'))
    || fs.existsSync('C:\\Program Files\\Git\\cmd\\git.exe');
  const builtIn = [
    { id: 'self_installer', name: 'Self-Service Tool Installer', category: 'Autonomy', installed: true, desc: 'check_tools, install_tool (npm/winget/pip/url/browser), save_skill' },
    { id: 'ripgrep', name: 'ripgrep (rg)', category: 'Search', installed: check('rg.exe'), desc: 'Ultra-fast .gitignore-aware regex code search' },
    { id: 'fd', name: 'fd', category: 'Files', installed: check('fd.exe'), desc: 'Fast recursive project file discovery' },
    { id: 'ruff', name: 'ruff', category: 'Python', installed: check('ruff.exe'), desc: 'Sub-50ms Python linter & formatter' },
    { id: 'git', name: 'git + diff/undo', category: 'VCS', installed: hasGit, desc: 'git_status, git_diff, worktrees & .wb-snapshots checkpoints' },
    { id: 'playwright', name: 'Playwright Browser', category: 'Browser', installed: hasPlaywright, desc: 'Live browser_open/snapshot/act/screenshot in Chat & workers' },
    { id: 'verify_project', name: 'verify_project', category: 'QA', installed: true, desc: 'Check project tests and discover missing behavioral evidence' },
    { id: 'web_fetch', name: 'web_search + web_fetch', category: 'Web', installed: true, desc: 'Live web search + clean Markdown documentation reader' },
    { id: 'vision', name: 'Laptop VLM Vision', category: 'Vision', installed: true, desc: 'Local Qwen3.5-4B mmproj visual UI & 3D screenshot QA' },
    { id: 'syndicate', name: '3-GPU Syndicate + Auto-Heal', category: 'Cluster', installed: true, desc: 'Parallel delegate_node / dispatch_swarm with automatic retry & failover' },
  ];
  const seen = new Set(builtIn.map(t => t.id.toLowerCase()));
  for (const custom of listCustomInstalledTools()) {
    if (!seen.has(String(custom.id).toLowerCase())) {
      seen.add(String(custom.id).toLowerCase());
      builtIn.push(custom);
    }
  }
  return builtIn;
}

const SKILL_TOOL_SCHEMAS = [
  {
    type: 'function',
    function: {
      name: 'load_skill',
      description: 'Load the full playbook instructions for one of the available global or project-local (.distragent/skills) agent skills.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Skill ID or name' },
        },
        required: ['name'],
      },
    },
  },
];

module.exports = {
  TOOLS_DIR,
  listSkills,
  loadSkillContent,
  setSkillEnabled,
  saveCustomSkill,
  matchSkillsForContext,
  distillSkillFromOutcome,
  buildSkillsPromptIndex,
  getToolBinPath,
  getExtraToolPaths,
  getInstalledToolsStatus,
  SKILL_TOOL_SCHEMAS,
};
