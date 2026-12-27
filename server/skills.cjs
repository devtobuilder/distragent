// server/skills.cjs — Progressive-disclosure Agent Skills (SKILL.md) + Local CLI Tools Registry
// Keeps local 4B-9B LLM context lean: only 1-line descriptions go in the system prompt;
// full playbooks are loaded on demand via `load_skill(name)`.

const fs = require('node:fs');
const path = require('node:path');
const {
  NPM_TOOLS_NODE_MODULES,
  getExtraToolPaths: getToolManagerPaths,
  listCustomInstalledTools,
} = require('./engine/Tool-Manager.cjs');

const ROOT_DIR = path.resolve(__dirname, '..');
const BUILTIN_SKILLS_DIR = path.join(ROOT_DIR, 'skills');
const DATA_DIR = path.join(ROOT_DIR, 'data');
const TOOLS_DIR = path.join(DATA_DIR, 'tools');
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
  let meta = { name: fallbackId, description: '', tags: [] };
  let body = text;
  const fm = text.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (fm) {
    body = fm[2].trim();
    for (const line of fm[1].split('\n')) {
      const m = line.match(/^([a-zA-Z0-9_-]+):\s*(.*)$/);
      if (!m) continue;
      const k = m[1].trim().toLowerCase();
      const v = m[2].trim().replace(/^["']|["']$/g, '');
      if (k === 'name') meta.name = v;
      else if (k === 'description') meta.description = v;
      else if (k === 'tags') meta.tags = v.replace(/^\[|\]$/g, '').split(',').map(s => s.trim()).filter(Boolean);
    }
  }
  return { ...meta, body };
}

function listSkills({ onlyEnabled = false } = {}) {
  const st = loadState();
  const disabledSet = new Set(st.disabled || []);
  const out = [];
  if (fs.existsSync(BUILTIN_SKILLS_DIR)) {
    for (const entry of fs.readdirSync(BUILTIN_SKILLS_DIR, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const mdPath = path.join(BUILTIN_SKILLS_DIR, entry.name, 'SKILL.md');
      if (!fs.existsSync(mdPath)) continue;
      const raw = fs.readFileSync(mdPath, 'utf8');
      const parsed = parseSkillMd(raw, entry.name);
      const id = entry.name;
      const enabled = !disabledSet.has(id);
      if (onlyEnabled && !enabled) continue;
      out.push({
        id,
        name: parsed.name || id,
        description: parsed.description || 'Local agent skill playbook.',
        tags: parsed.tags || [],
        enabled,
        path: mdPath,
        chars: parsed.body.length,
        content: parsed.body,
      });
    }
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

function loadSkillContent(nameOrId) {
  const needle = String(nameOrId || '').trim().toLowerCase();
  const all = listSkills();
  const match = all.find(s => s.id.toLowerCase() === needle || s.name.toLowerCase() === needle)
    || all.find(s => s.id.toLowerCase().includes(needle) || s.name.toLowerCase().includes(needle));
  if (!match) {
    return { ok: false, output: `Skill "${nameOrId}" not found. Available: ${all.map(s => s.id).join(', ')}` };
  }
  return {
    ok: true,
    skill: match,
    output: `# SKILL: ${match.name} (${match.id})\n${match.description}\n\n${match.content}`,
  };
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

function buildSkillsPromptIndex() {
  const enabled = listSkills({ onlyEnabled: true });
  if (!enabled.length) return '';
  const lines = enabled.map(s => `- ${s.id}: ${s.description}`);
  return `AVAILABLE AGENT SKILLS (call load_skill(name) when a task matches a skill below):\n${lines.join('\n')}`;
}

function getToolBinPath(exeName) {
  const local = path.join(TOOLS_DIR, exeName);
  return fs.existsSync(local) ? local : null;
}

function getExtraToolPaths() {
  return getToolManagerPaths();
}

function getInstalledToolsStatus() {
  const check = (exe) => !!getToolBinPath(exe);
  const hasPlaywright = fs.existsSync(path.join(NPM_TOOLS_NODE_MODULES, 'playwright-core'))
    || fs.existsSync(path.join(NPM_TOOLS_NODE_MODULES, '@playwright', 'test'))
    || fs.existsSync(path.join(ROOT_DIR, 'node_modules', 'playwright'))
    || fs.existsSync(path.join(ROOT_DIR, 'node_modules', 'playwright-core'))
    || fs.existsSync('C:\\Users\\pickl\\racing-game\\node_modules\\playwright');
  const hasGit = fs.existsSync(path.join(process.env.LOCALAPPDATA || '', 'hermes', 'tools', 'git-2.56.1+1-win32-x64', 'bin', 'git.exe'))
    || fs.existsSync('C:\\Program Files\\Git\\cmd\\git.exe');
  const builtIn = [
    { id: 'self_installer', name: 'Self-Service Tool Installer', category: 'Autonomy', installed: true, desc: 'check_tools, install_tool (npm/winget/pip/url/browser), save_skill' },
    { id: 'ripgrep', name: 'ripgrep (rg)', category: 'Search', installed: check('rg.exe'), desc: 'Ultra-fast .gitignore-aware regex code search' },
    { id: 'fd', name: 'fd', category: 'Files', installed: check('fd.exe'), desc: 'Fast recursive project file discovery' },
    { id: 'ruff', name: 'ruff', category: 'Python', installed: check('ruff.exe'), desc: 'Sub-50ms Python linter & formatter' },
    { id: 'git', name: 'git + diff/undo', category: 'VCS', installed: hasGit, desc: 'git_status, git_diff, worktrees & .wb-snapshots checkpoints' },
    { id: 'playwright', name: 'Playwright Browser', category: 'Browser', installed: hasPlaywright, desc: 'Live browser_open/snapshot/act/screenshot in Chat & workers' },
    { id: 'verify_project', name: 'verify_project', category: 'QA', installed: true, desc: 'Auto syntax + npm verify/test + Playwright runtime verification' },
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
      description: 'Load the full playbook instructions for one of the available agent skills (e.g. threejs-web-game, multi-gpu-syndicate, debugging-and-verification, browser-and-vision-qa, frontend-ui-design, python-and-automation).',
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
  buildSkillsPromptIndex,
  getToolBinPath,
  getExtraToolPaths,
  getInstalledToolsStatus,
  SKILL_TOOL_SCHEMAS,
};
