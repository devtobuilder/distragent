// server/agent-chat.cjs — Streaming Agentic Chat with Real-Time Thinking & Local Tool Execution
// Streams structured SSE events: meta | thinking | content | tool_start | tool_result | done | error

const fs = require('node:fs');
const path = require('node:path');
const { execSync, execFileSync } = require('node:child_process');
const { visionInspect } = require('./engine/Vision-Tool.cjs');
const { verifyProject, VERIFY_TOOL_SCHEMA } = require('./engine/Verify-Project.cjs');
const { BrowserSession, BROWSER_TOOL_SCHEMAS } = require('./engine/Browser-Tool.cjs');
const {
  generate3dGlb,
  generateSfxWav,
  generateVoiceAsset,
  generateTexturePng,
  CREATIVE_TOOL_SCHEMAS,
} = require('./engine/Creative-Tools.cjs');
const skills = require('./skills.cjs');

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'release', '.wb-snapshots', '.wb-worktrees', '.electron-stage']);

const SYNDICATE_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'delegate_node',
      description: 'Dispatch an autonomous background coding/research worker card directly to a specific GPU node on the local 3-GPU cluster (main = RTX 3080, dell = RTX 2070, laptop = RTX 2070 Max-Q). Call this multiple times in parallel to assign disjoint files to main, dell, and laptop simultaneously.',
      parameters: {
        type: 'object',
        properties: {
          node: { type: 'string', enum: ['main', 'dell', 'laptop'], description: 'Target GPU node to run this worker' },
          title: { type: 'string', description: 'Short card title (<= 72 chars)' },
          prompt: { type: 'string', description: 'Clear, complete task instructions and acceptance criteria for this worker' },
          files: {
            type: 'array',
            items: { type: 'string' },
            description: 'Relative file paths this node owns (enforces strict file ownership so parallel nodes never conflict)',
          },
        },
        required: ['node', 'title', 'prompt'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'dispatch_swarm',
      description: 'Launch a coordinated 3-GPU Syndicate Swarm card (Main + Dell + Laptop working together with automatic planning, isolated git worktrees, and merge) on the Kanban board.',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Short swarm card title' },
          prompt: { type: 'string', description: 'Full multi-part goal for the 3-GPU swarm' },
          files: {
            type: 'array',
            items: { type: 'string' },
            description: 'Optional relevant relative file paths to focus on',
          },
        },
        required: ['title', 'prompt'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'check_cluster_status',
      description: 'Check live online/idle/busy status of all 3 local GPUs (main, dell, laptop) and active/recent Kanban worker cards + logs.',
      parameters: {
        type: 'object',
        properties: {
          includeRecentCards: { type: 'boolean', description: 'Include recent Kanban cards and their latest log lines (default true)' },
        },
      },
    },
  },
];

const CHAT_TOOLS = [
  ...SYNDICATE_TOOLS,
  {
    type: 'function',
    function: {
      name: 'list_files',
      description: 'List files and subdirectories inside the focused project folder.',
      parameters: {
        type: 'object',
        properties: {
          dir: { type: 'string', description: 'Relative directory path inside the project (default ".")' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: 'Read a file from the focused project with line numbers.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'File path relative to project root' },
          startLine: { type: 'integer', description: 'Optional 1-based start line' },
          endLine: { type: 'integer', description: 'Optional 1-based end line inclusive' },
        },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_text',
      description: 'Search for a text or regex pattern across files in the focused project.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Text or regex pattern to search for' },
          dir: { type: 'string', description: 'Optional relative subdirectory (default ".")' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'patch_file',
      description: 'Replace an exact text snippet inside an existing project file.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Relative file path inside the project' },
          old_text: { type: 'string', description: 'Exact existing text to replace' },
          new_text: { type: 'string', description: 'Replacement text' },
        },
        required: ['path', 'old_text', 'new_text'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'write_file',
      description: 'Create or overwrite a file inside the focused project.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Relative file path inside the project' },
          content: { type: 'string', description: 'Full file content' },
        },
        required: ['path', 'content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'run_cmd',
      description: 'Run a Windows cmd.exe command in the focused project folder (15s timeout). Use node, npm, git, or dir — NEVER Unix ls/grep (use list_files and search_text tools instead).',
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string', description: 'Windows command to run' },
        },
        required: ['command'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'web_search',
      description: 'Search the web for references, documentation, audio/SFX techniques, or APIs.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Search query' },
          limit: { type: 'integer', description: 'Max results (default 5)' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'web_fetch',
      description: 'Fetch a URL and extract clean readable text/markdown (docs, MDN, GitHub README, API references).',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'HTTP/HTTPS URL to read' },
        },
        required: ['url'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'git_diff',
      description: 'Inspect git status and recent code diff inside the focused project folder.',
      parameters: {
        type: 'object',
        properties: {
          file: { type: 'string', description: 'Optional relative file path to diff' },
        },
      },
    },
  },
  ...skills.SKILL_TOOL_SCHEMAS,
  ...CREATIVE_TOOL_SCHEMAS,
  ...BROWSER_TOOL_SCHEMAS,
  VERIFY_TOOL_SCHEMA,
  {
    type: 'function',
    function: {
      name: 'vision_inspect',
      description: 'Inspect a local image or screenshot using the Laptop Vision GPU (Qwen3.5-4B VLM).',
      parameters: {
        type: 'object',
        properties: {
          imagePath: { type: 'string', description: 'Path to image file (relative to project or absolute)' },
          prompt: { type: 'string', description: 'Question to ask about the image' },
        },
        required: ['imagePath'],
      },
    },
  },
];

function safeResolve(cwd, relPath) {
  const base = path.resolve(cwd);
  const full = path.resolve(base, relPath || '.');
  if (!full.toLowerCase().startsWith(base.toLowerCase())) {
    throw new Error(`Path escapes project folder: ${relPath}`);
  }
  return full;
}

function listDirRecursive(root, maxFiles = 120) {
  const out = [];
  function walk(dir, depth) {
    if (depth > 4 || out.length >= maxFiles) return;
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (out.length >= maxFiles) break;
      if (SKIP_DIRS.has(e.name) || e.name.startsWith('.')) continue;
      const full = path.join(dir, e.name);
      const rel = path.relative(root, full).replace(/\\/g, '/');
      if (e.isDirectory()) {
        out.push(rel + '/');
        walk(full, depth + 1);
      } else {
        out.push(rel);
      }
    }
  }
  walk(root, 0);
  return out;
}

async function executeTool(name, args, cwd, hooks = {}) {
  const t0 = Date.now();
  try {
    if (name === 'delegate_node') {
      if (!hooks.createAndRunCard) return { ok: false, output: 'Delegation hook unavailable.', ms: Date.now() - t0 };
      const node = ['main', 'dell', 'laptop'].includes(String(args?.node || '').toLowerCase())
        ? String(args.node).toLowerCase()
        : 'main';
      const title = String(args?.title || `${node.toUpperCase()} task`).slice(0, 80);
      const prompt = String(args?.prompt || '').trim();
      if (!prompt) return { ok: false, output: 'Missing prompt for delegate_node.', ms: Date.now() - t0 };
      const files = Array.isArray(args?.files) ? args.files.map(String).filter(Boolean) : [];
      const card = hooks.createAndRunCard({
        title,
        prompt,
        mode: 'coder',
        node,
        cwd,
        files,
        noThink: false,
        runNow: true,
      });
      return {
        ok: true,
        cardId: card.id,
        output: JSON.stringify({
          dispatched: true,
          cardId: card.id,
          node: card.node,
          status: card.status,
          title: card.title,
          files: card.files,
          cwd: card.cwd,
        }, null, 2),
        ms: Date.now() - t0,
      };
    }

    if (name === 'dispatch_swarm') {
      if (!hooks.createAndRunCard) return { ok: false, output: 'Swarm hook unavailable.', ms: Date.now() - t0 };
      const title = String(args?.title || '3-GPU Syndicate Swarm').slice(0, 80);
      const prompt = String(args?.prompt || '').trim();
      if (!prompt) return { ok: false, output: 'Missing prompt for dispatch_swarm.', ms: Date.now() - t0 };
      const files = Array.isArray(args?.files) ? args.files.map(String).filter(Boolean) : [];
      const card = hooks.createAndRunCard({
        title,
        prompt,
        mode: 'swarm',
        node: 'auto',
        cwd,
        files,
        noThink: false,
        worktree: true,
        runNow: true,
      });
      return {
        ok: true,
        cardId: card.id,
        output: JSON.stringify({
          dispatched: true,
          cardId: card.id,
          mode: 'swarm',
          nodes: ['main', 'dell', 'laptop'],
          status: card.status,
          title: card.title,
          cwd: card.cwd,
        }, null, 2),
        ms: Date.now() - t0,
      };
    }

    if (name === 'check_cluster_status') {
      if (!hooks.getClusterSnapshot) return { ok: false, output: 'Cluster status hook unavailable.', ms: Date.now() - t0 };
      const snap = await hooks.getClusterSnapshot(args?.includeRecentCards !== false);
      return { ok: true, output: JSON.stringify(snap, null, 2), ms: Date.now() - t0 };
    }

    if (name === 'list_files') {
      const target = safeResolve(cwd, args?.dir || '.');
      if (!fs.existsSync(target)) return { ok: false, output: `Directory not found: ${args?.dir || '.'}`, ms: Date.now() - t0 };
      const files = listDirRecursive(target, 120);
      return { ok: true, output: files.join('\n') || '(empty directory)', ms: Date.now() - t0 };
    }

    if (name === 'read_file') {
      const target = safeResolve(cwd, args?.path);
      if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) {
        return { ok: false, output: `File not found: ${args?.path}`, ms: Date.now() - t0 };
      }
      const raw = fs.readFileSync(target, 'utf8');
      const lines = raw.split(/\r?\n/);
      const s = Math.max(1, Number(args?.startLine) || 1);
      const e = Math.min(lines.length, Number(args?.endLine) || Math.min(lines.length, s + 220));
      const numbered = lines.slice(s - 1, e).map((ln, idx) => `${s + idx}| ${ln}`).join('\n');
      const suffix = e < lines.length ? `\n... (${lines.length - e} more lines; total ${lines.length})` : '';
      return { ok: true, output: numbered.slice(0, 12000) + suffix, ms: Date.now() - t0 };
    }

    if (name === 'search_text') {
      const target = safeResolve(cwd, args?.dir || '.');
      const query = String(args?.query || '').trim();
      if (!query) return { ok: false, output: 'Missing query', ms: Date.now() - t0 };
      const rgBin = skills.getToolBinPath('rg.exe');
      if (rgBin) {
        try {
          const out = execFileSync(rgBin, ['-n', '-i', '--max-count', '5', '--max-filesize', '500K', '--glob', '!node_modules', '--glob', '!dist', '--glob', '!release', '--', query, target], {
            encoding: 'utf8',
            timeout: 8000,
            maxBuffer: 1024 * 1024,
            windowsHide: true,
          });
          const lines = out.trim().split(/\r?\n/).slice(0, 60).map(l => l.replace(target + path.sep, '').replace(/\\/g, '/'));
          return { ok: true, output: lines.join('\n') || `No matches for "${query}"`, ms: Date.now() - t0 };
        } catch (rgErr) {
          if (rgErr.status === 1) return { ok: true, output: `No matches for "${query}"`, ms: Date.now() - t0 };
        }
      }
      let rx;
      try { rx = new RegExp(query, 'i'); } catch { rx = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'); }
      const hits = [];
      const files = listDirRecursive(target, 200).filter(f => !f.endsWith('/'));
      for (const rel of files) {
        if (hits.length >= 60) break;
        const full = path.join(target, rel);
        try {
          if (fs.statSync(full).size > 400_000) continue;
          const lines = fs.readFileSync(full, 'utf8').split(/\r?\n/);
          for (let i = 0; i < lines.length && hits.length < 60; i++) {
            if (rx.test(lines[i])) hits.push(`${rel}:${i + 1}: ${lines[i].trim().slice(0, 180)}`);
          }
        } catch {}
      }
      return { ok: true, output: hits.length ? hits.join('\n') : `No matches for "${query}"`, ms: Date.now() - t0 };
    }

    if (name === 'patch_file') {
      const target = safeResolve(cwd, args?.path);
      if (!fs.existsSync(target)) return { ok: false, output: `File not found: ${args?.path}`, ms: Date.now() - t0 };
      const curRaw = fs.readFileSync(target, 'utf8');
      const usesCrlf = curRaw.includes('\r\n');
      const cur = curRaw.replace(/\r\n/g, '\n');
      const oldText = String(args?.old_text ?? '').replace(/\r\n/g, '\n');
      const newText = String(args?.new_text ?? '').replace(/\r\n/g, '\n');
      if (!oldText) return { ok: false, output: `Missing old_text for ${args?.path}`, ms: Date.now() - t0 };

      let next = null;
      if (cur.includes(oldText)) {
        next = cur.replace(oldText, newText);
      } else {
        // Fallback: line-trimmed match so minor indentation differences don't fail a valid patch
        const curLines = cur.split('\n');
        const oldLines = oldText.split('\n').map(l => l.trim());
        for (let i = 0; i <= curLines.length - oldLines.length; i++) {
          let match = true;
          for (let j = 0; j < oldLines.length; j++) {
            if (curLines[i + j].trim() !== oldLines[j]) { match = false; break; }
          }
          if (match) {
            const before = curLines.slice(0, i);
            const after = curLines.slice(i + oldLines.length);
            next = [...before, newText, ...after].join('\n');
            break;
          }
        }
      }

      if (next === null) {
        return { ok: false, output: `old_text not found in ${args?.path}. Read the exact target lines with read_file first.`, ms: Date.now() - t0 };
      }
      fs.writeFileSync(target, usesCrlf ? next.replace(/\n/g, '\r\n') : next, 'utf8');
      return { ok: true, output: `Patched ${args.path} (${oldText.length} -> ${newText.length} chars)`, ms: Date.now() - t0 };
    }

    if (name === 'write_file') {
      const target = safeResolve(cwd, args?.path);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      const content = String(args?.content ?? '');
      fs.writeFileSync(target, content, 'utf8');
      return { ok: true, output: `Wrote ${args.path} (${content.length} bytes)`, ms: Date.now() - t0 };
    }

    if (name === 'run_cmd') {
      const command = String(args?.command || '').trim();
      if (!command) return { ok: false, output: 'Missing command', ms: Date.now() - t0 };
      const extraDirs = skills.getExtraToolPaths();
      const curPath = process.env.PATH || process.env.Path || '';
      const mergedPath = [...new Set([...extraDirs, ...curPath.split(';').filter(Boolean)])].join(';');
      try {
        const out = execSync(command, {
          cwd,
          env: { ...process.env, PATH: mergedPath, Path: mergedPath },
          timeout: 15000,
          maxBuffer: 1024 * 1024,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
        });
        return { ok: true, output: (out || '(exit 0, no output)').slice(0, 6000), ms: Date.now() - t0 };
      } catch (err) {
        const combined = [err.stdout, err.stderr, err.message].filter(Boolean).join('\n').slice(0, 6000);
        return { ok: false, output: combined || 'Command failed', ms: Date.now() - t0 };
      }
    }

    if (name === 'load_skill') {
      const r = skills.loadSkillContent(args?.name);
      return { ok: r.ok, output: r.output, ms: Date.now() - t0 };
    }

    if (name === 'generate_3d_glb') {
      const r = generate3dGlb(cwd, args || {});
      return { ok: true, output: JSON.stringify(r, null, 2), ms: Date.now() - t0 };
    }
    if (name === 'generate_sfx_wav') {
      const r = generateSfxWav(cwd, args || {});
      return { ok: true, output: JSON.stringify(r, null, 2), ms: Date.now() - t0 };
    }
    if (name === 'generate_voice_asset') {
      const r = await generateVoiceAsset(cwd, args || {});
      return { ok: true, output: JSON.stringify(r, null, 2), ms: Date.now() - t0 };
    }
    if (name === 'generate_texture_png') {
      const r = generateTexturePng(cwd, args || {});
      return { ok: true, output: JSON.stringify(r, null, 2), ms: Date.now() - t0 };
    }

    if (name.startsWith('browser_')) {
      if (!hooks.browserState) hooks.browserState = {};
      if (!hooks.browserState.session) hooks.browserState.session = new BrowserSession(cwd, false);
      const bs = hooks.browserState.session;
      let out = '';
      if (name === 'browser_open') out = await bs.open(args || {});
      else if (name === 'browser_snapshot') out = await bs.snapshot();
      else if (name === 'browser_act') out = await bs.act(args || {});
      else if (name === 'browser_eval') out = await bs.evalJs(args || {});
      else if (name === 'browser_screenshot') out = await bs.screenshot(args || {});
      else if (name === 'browser_close') { out = await bs.close(); hooks.browserState.session = null; }
      return { ok: true, output: String(out).slice(0, 8000), ms: Date.now() - t0 };
    }

    if (name === 'web_fetch') {
      const url = String(args?.url || '').trim();
      if (!/^https?:\/\//i.test(url)) return { ok: false, output: 'URL must start with http:// or https://', ms: Date.now() - t0 };
      const res = await fetch(url, {
        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Distragent/1.0' },
        signal: AbortSignal.timeout(12000),
      });
      const html = await res.text();
      const text = html
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<[^>]+>/g, '\n')
        .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
        .replace(/[ \t]+/g, ' ')
        .replace(/\n{3,}/g, '\n\n')
        .trim()
        .slice(0, 10000);
      return { ok: res.ok, output: text || `(empty body, HTTP ${res.status})`, ms: Date.now() - t0 };
    }

    if (name === 'git_diff') {
      const extraDirs = skills.getExtraToolPaths();
      const curPath = process.env.PATH || process.env.Path || '';
      const mergedPath = [...new Set([...extraDirs, ...curPath.split(';').filter(Boolean)])].join(';');
      const env = { ...process.env, PATH: mergedPath, Path: mergedPath };
      try {
        const st = execSync('git status --short', { cwd, env, encoding: 'utf8', timeout: 8000, windowsHide: true });
        const diffCmd = args?.file ? `git diff -- "${String(args.file).replace(/"/g, '')}"` : 'git diff --stat';
        const df = execSync(diffCmd, { cwd, env, encoding: 'utf8', timeout: 8000, windowsHide: true });
        return { ok: true, output: `STATUS:\n${st || '(clean)'}\nDIFF:\n${(df || '(no unstaged diff)').slice(0, 7000)}`, ms: Date.now() - t0 };
      } catch (e) {
        return { ok: false, output: (e.stderr || e.message || 'git failed').toString().slice(0, 1000), ms: Date.now() - t0 };
      }
    }

    if (name === 'verify_project') {
      const r = verifyProject(cwd);
      return {
        ok: r.ok,
        output: `${r.ok ? 'VERIFY PASS' : 'VERIFY FAIL'} (${r.kind}): ${r.summary}\n${r.details}`,
        ms: Date.now() - t0,
      };
    }

    if (name === 'web_search') {
      const q = encodeURIComponent(String(args?.query || '').trim());
      if (!q) return { ok: false, output: 'Missing search query', ms: Date.now() - t0 };
      const limit = Math.min(8, Math.max(1, Number(args?.limit) || 5));
      const res = await fetch(`https://www.bing.com/search?format=rss&q=${q}`, {
        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Distragent/1.0' },
        signal: AbortSignal.timeout(10000),
      });
      const xml = await res.text();
      const results = [];
      const re = /<item><title>([\s\S]*?)<\/title><link>([\s\S]*?)<\/link><description>([\s\S]*?)<\/description>/gi;
      const strip = (s) => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim();
      let m;
      while ((m = re.exec(xml)) && results.length < limit) {
        results.push(`${results.length + 1}. ${strip(m[1])}\n   ${strip(m[3])}\n   URL: ${strip(m[2])}`);
      }
      return { ok: true, output: results.length ? results.join('\n') : '(no search results found)', ms: Date.now() - t0 };
    }

    if (name === 'vision_inspect') {
      const imgPath = path.isAbsolute(args?.imagePath || '') ? args.imagePath : safeResolve(cwd, args?.imagePath);
      const r = await visionInspect({ imagePath: imgPath, prompt: args?.prompt || 'Inspect this image carefully.' });
      return { ok: true, output: r.text || '(no vision output)', ms: Date.now() - t0 };
    }

    return { ok: false, output: `Unknown tool: ${name}`, ms: Date.now() - t0 };
  } catch (err) {
    return { ok: false, output: err.message, ms: Date.now() - t0 };
  }
}

function trailingTagPrefixLen(str, tag) {
  const maxCheck = Math.min(str.length, tag.length - 1);
  for (let len = maxCheck; len >= 1; len--) {
    if (str.endsWith(tag.slice(0, len))) return len;
  }
  return 0;
}

// Handles BOTH native delta.reasoning_content AND inline <think>...</think> tags cleanly during streaming
// Emits immediately with ZERO mid-word holdback unless a partial '<think>'/'</think>' prefix is at the tail.
function createThinkSplitter(onThink, onContent) {
  let inThink = false;
  let pending = '';

  function pushContent(chunk) {
    if (!chunk) return;
    pending += chunk;
    while (pending.length > 0) {
      if (!inThink) {
        const openIdx = pending.indexOf('<think>');
        if (openIdx !== -1) {
          if (openIdx > 0) onContent(pending.slice(0, openIdx));
          pending = pending.slice(openIdx + 7);
          inThink = true;
          continue;
        }
        const hold = trailingTagPrefixLen(pending, '<think>');
        const safeLen = pending.length - hold;
        if (safeLen > 0) {
          onContent(pending.slice(0, safeLen));
          pending = pending.slice(safeLen);
        }
        break;
      } else {
        const closeIdx = pending.indexOf('</think>');
        if (closeIdx !== -1) {
          if (closeIdx > 0) onThink(pending.slice(0, closeIdx));
          pending = pending.slice(closeIdx + 8);
          inThink = false;
          continue;
        }
        const hold = trailingTagPrefixLen(pending, '</think>');
        const safeLen = pending.length - hold;
        if (safeLen > 0) {
          onThink(pending.slice(0, safeLen));
          pending = pending.slice(safeLen);
        }
        break;
      }
    }
  }

  function flush() {
    if (!pending) return;
    if (inThink) onThink(pending);
    else onContent(pending);
    pending = '';
  }

  return { pushContent, flush };
}

async function handleAgentChatStream(req, res, body, { resolveTarget, hasImageContent, defaultWorkspace, createAndRunCard, getClusterSnapshot }) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no',
  });

  let closed = false;
  const abortCtrl = new AbortController();
  req.on('close', () => {
    closed = true;
    abortCtrl.abort();
  });

  const sendEv = (event, data) => {
    if (closed || res.writableEnded) return;
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  try {
    const isVision = hasImageContent(body) || String(body.model || '').toLowerCase().includes('vision');
    const target = await resolveTarget(body.model, isVision);
    const cwd = body.cwd && fs.existsSync(body.cwd) ? path.resolve(body.cwd) : defaultWorkspace;
    const enableThinking = !!body.enableThinking;
    const enableTools = !!body.enableTools && !isVision;
    const enableDelegation = (body.enableDelegation !== false) && !isVision;
    const activeTools = enableTools ? CHAT_TOOLS : (enableDelegation ? SYNDICATE_TOOLS : []);
    const hasAnyTools = activeTools.length > 0;
    const maxTurns = hasAnyTools ? Math.min(20, Math.max(1, Number(body.maxTurns) || 16)) : 1;

    sendEv('meta', {
      node: target.id,
      model: target.model,
      gpu: target.gpu,
      vision: isVision,
      toolsEnabled: hasAnyTools,
      thinkingEnabled: enableThinking,
    });

    const conv = Array.isArray(body.messages) ? body.messages.map(m => ({ ...m })) : [];
    const clusterBlock = [
      `MULTI-GPU SYNDICATE ORCHESTRATOR (cwd: ${cwd}):`,
      'You are Distragent, the lead orchestrator of a REAL 3-GPU local cluster with 3 independent worker nodes:',
      '- main: HP Omen RTX 3080 10GB (workbench-code — lead coding & physics/core systems)',
      '- dell: Dell OptiPlex RTX 2070 8GB (workbench-review — parallel coding, AI/logic fixes & code review)',
      '- laptop: Razer Blade RTX 2070 Max-Q 8GB (workbench-research / workbench-vision — parallel coding, audio/research & VLM vision QA)',
      'CRITICAL DELEGATION RULE: You DO have real multi-node delegation tools (`delegate_node`, `dispatch_swarm`, `check_cluster_status`). NEVER claim you are a single AI or that you cannot delegate across nodes!',
      'When the user asks you to work with all nodes, split work across the cluster, or delegate tasks:',
      '1. Immediately call `delegate_node` in parallel (once per GPU: `main`, `dell`, `laptop`, assigning disjoint `files` to each so they never conflict) OR call `dispatch_swarm` for a unified 3-GPU swarm.',
      '2. Keep each `delegate_node` prompt crisp and concise (2-5 sentences with exact bug symptoms and target files — NEVER write multi-kilobyte essays inside JSON tool arguments).',
      '3. Once `delegate_node` or `dispatch_swarm` returns `dispatched: true`, do NOT call `check_cluster_status` in the same turn — immediately reply with a concise table of the dispatched Card IDs, GPU nodes, and files so the GPUs can execute immediately.',
      '4. Only call `vision_inspect` when an actual image file path exists on disk.',
      '5. Be action-oriented: batch related `read_file` calls in parallel (1-2 turns max), then IMMEDIATELY apply fixes with `patch_file` or dispatch workers with `delegate_node`. NEVER stop after only reading files.',
    ].join('\n');

    const skillsIndex = skills.buildSkillsPromptIndex();
    if (hasAnyTools) {
      const toolNote = enableTools
        ? `${clusterBlock}\n\nYou also have direct workspace, creative & QA tools: list_files, read_file, search_text (ripgrep), patch_file, write_file, run_cmd (node/npm/git/rg/fd/ruff), git_diff, web_search, web_fetch, verify_project, browser_*, vision_inspect, load_skill, generate_3d_glb (binary .glb 3D models), generate_sfx_wav (game SFX .wav), generate_voice_asset (Kokoro-82M neural voiceovers), and generate_texture_png (tileable game textures). Always call verify_project after direct code edits.${skillsIndex ? `\n\n${skillsIndex}` : ''}`
        : clusterBlock;
      if (conv.length > 0 && conv[0].role === 'system') {
        conv[0].content += `\n\n${toolNote}`;
      } else {
        conv.unshift({ role: 'system', content: toolNote });
      }
    }

    let totalThinkMs = 0;
    let turnsUsed = 0;
    let forceNoThinkNext = false;
    let finalizeAfterDispatch = false;
    let emittedAnyContent = false;
    let needsClosingSummary = false;
    const dispatchedSummary = [];
    const browserState = {};
    const MAX_THINK_CHARS = Number(body.maxThinkChars) || 2600;

    for (let turn = 0; turn < maxTurns; turn++) {
      if (closed) break;
      turnsUsed++;

      const useThinkThisTurn = enableThinking && !forceNoThinkNext && !finalizeAfterDispatch;
      forceNoThinkNext = false;
      const useToolsThisTurn = hasAnyTools && !finalizeAfterDispatch;

      sendEv('status', {
        phase: finalizeAfterDispatch ? 'summarizing' : 'prefill',
        turn: turnsUsed,
        node: target.id,
      });

      const upstreamBody = {
        model: target.model,
        messages: conv,
        stream: true,
        temperature: body.temperature ?? (useThinkThisTurn ? 0.45 : 0.25),
        max_tokens: Math.max(Number(body.max_tokens) || 0, useToolsThisTurn ? 8192 : (useThinkThisTurn ? 4096 : 2048)),
        chat_template_kwargs: { enable_thinking: useThinkThisTurn },
      };
      if (useToolsThisTurn) {
        upstreamBody.tools = activeTools;
        upstreamBody.tool_choice = 'auto';
      }

      const turnAbort = new AbortController();
      const onOuterAbort = () => turnAbort.abort();
      abortCtrl.signal.addEventListener('abort', onOuterAbort, { once: true });

      let upstreamRes;
      try {
        upstreamRes = await fetch(`http://${target.host}:${target.port}/v1/chat/completions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(upstreamBody),
          signal: turnAbort.signal,
        });
      } catch (e) {
        abortCtrl.signal.removeEventListener('abort', onOuterAbort);
        throw e;
      }

      if (!upstreamRes.ok) {
        abortCtrl.signal.removeEventListener('abort', onOuterAbort);
        const errText = await upstreamRes.text().catch(() => `HTTP ${upstreamRes.status}`);
        throw new Error(`GPU ${target.id} error (${upstreamRes.status}): ${errText.slice(0, 300)}`);
      }

      let turnContent = '';
      let turnThinking = '';
      let thinkStartedAt = null;
      let thinkEndedAt = null;
      let thinkCapped = false;
      let lastToolPrepSentAt = 0;
      const toolMap = new Map(); // index -> { id, name, arguments }

      const emitThink = (delta) => {
        if (!delta || thinkCapped) return;
        if (!thinkStartedAt) thinkStartedAt = Date.now();
        thinkEndedAt = Date.now();
        turnThinking += delta;
        sendEv('thinking', { delta });
        if (useThinkThisTurn && turnThinking.length >= MAX_THINK_CHARS && !turnContent && toolMap.size === 0) {
          thinkCapped = true;
          sendEv('thinking', { delta: '\n[reasoning budget reached — executing action now]' });
          turnAbort.abort();
        }
      };
      const emitContent = (delta) => {
        if (!delta) return;
        if (!turnContent && emittedAnyContent) {
          sendEv('content', { delta: '\n\n' });
        }
        emittedAnyContent = true;
        turnContent += delta;
        sendEv('content', { delta });
      };
      const splitter = createThinkSplitter(emitThink, emitContent);

      const reader = upstreamRes.body.getReader();
      const dec = new TextDecoder();
      let buf = '';

      try {
        while (!closed) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let nl;
          while ((nl = buf.indexOf('\n')) !== -1) {
            const line = buf.slice(0, nl).trim();
            buf = buf.slice(nl + 1);
            if (!line.startsWith('data:')) continue;
            const raw = line.slice(5).trim();
            if (raw === '[DONE]') continue;
            let j;
            try { j = JSON.parse(raw); } catch { continue; }
            const d = j.choices?.[0]?.delta;
            if (!d) continue;

            if (d.reasoning_content) emitThink(d.reasoning_content);
            if (d.content) splitter.pushContent(d.content);

            if (Array.isArray(d.tool_calls)) {
              splitter.flush();
              let latestEntry = null;
              for (const tc of d.tool_calls) {
                const idx = tc.index ?? 0;
                if (!toolMap.has(idx)) {
                  const created = {
                    id: tc.id || `call_${turn}_${idx}`,
                    name: tc.function?.name || '',
                    arguments: tc.function?.arguments || '',
                  };
                  toolMap.set(idx, created);
                  latestEntry = created;
                } else {
                  const cur = toolMap.get(idx);
                  if (tc.id) cur.id = tc.id;
                  if (tc.function?.name) cur.name += tc.function.name;
                  if (tc.function?.arguments) cur.arguments += tc.function.arguments;
                  latestEntry = cur;
                }
              }
              const now = Date.now();
              if (latestEntry && latestEntry.name && (now - lastToolPrepSentAt >= 180 || latestEntry.arguments.length < 24)) {
                lastToolPrepSentAt = now;
                sendEv('tool_preparing', {
                  id: latestEntry.id,
                  name: latestEntry.name,
                  count: toolMap.size,
                  chars: latestEntry.arguments.length,
                });
              }
            }
          }
        }
      } catch (streamErr) {
        if (!thinkCapped) throw streamErr;
      } finally {
        abortCtrl.signal.removeEventListener('abort', onOuterAbort);
      }

      splitter.flush();
      if (thinkStartedAt && thinkEndedAt) totalThinkMs += Math.max(100, thinkEndedAt - thinkStartedAt);

      if (thinkCapped && !closed) {
        // Transition cleanly from capped reasoning straight into direct tool execution / final answer
        const summaryNote = turnThinking.slice(-900).trim();
        conv.push({ role: 'assistant', content: `Plan notes:\n${summaryNote}` });
        conv.push({ role: 'user', content: 'Now immediately execute the needed tool calls (patch_file / delegate_node) or give your complete final response without further reasoning.' });
        forceNoThinkNext = true;
        needsClosingSummary = true;
        if (turn < maxTurns - 1) continue;
        break;
      }

      const toolCalls = Array.from(toolMap.values()).filter(t => t.name);
      if (!useToolsThisTurn || toolCalls.length === 0) {
        if (turnContent.trim().length > 0) needsClosingSummary = false;
        break;
      }

      // Validate EVERY tool call's JSON arguments before pushing to conv (prevents llama-server HTTP 500 on truncated JSON!)
      const validCalls = [];
      const brokenCalls = [];
      for (const tc of toolCalls) {
        try {
          const parsed = tc.arguments && tc.arguments.trim() ? JSON.parse(tc.arguments) : {};
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            validCalls.push({ tc, parsed, cleanJson: JSON.stringify(parsed) });
          } else {
            brokenCalls.push(tc);
          }
        } catch {
          brokenCalls.push(tc);
        }
      }

      if (validCalls.length === 0) {
        // Every tool call in this turn was truncated/invalid JSON — do NOT send invalid tool_calls back to llama-server
        conv.push({ role: 'assistant', content: turnContent || '(Retrying truncated tool call...)' });
        conv.push({
          role: 'user',
          content: `Your tool call JSON for ${brokenCalls.map(b => b.name).join(', ')} was truncated before closing. Re-invoke the tool calls now with shorter, concise arguments (under 400 chars per prompt).`,
        });
        continue;
      }

      // Append assistant message with ONLY guaranteed-valid JSON tool_calls to conversation
      conv.push({
        role: 'assistant',
        content: turnContent || null,
        tool_calls: validCalls.map(({ tc, cleanJson }) => ({
          id: tc.id,
          type: 'function',
          function: { name: tc.name, arguments: cleanJson },
        })),
      });

      // Execute each valid tool call and stream start/result events live
      let dispatchedCardThisTurn = false;
      for (const { tc, parsed } of validCalls) {
        if (closed) break;
        sendEv('tool_start', { id: tc.id, name: tc.name, args: parsed });
        const result = await executeTool(tc.name, parsed, cwd, { createAndRunCard, getClusterSnapshot, browserState });
        if (result.ok && result.cardId) {
          dispatchedCardThisTurn = true;
          dispatchedSummary.push({
            cardId: result.cardId,
            node: parsed?.node || (tc.name === 'dispatch_swarm' ? 'main+dell+laptop' : 'auto'),
            title: parsed?.title || tc.name,
            files: parsed?.files || [],
          });
        }
        sendEv('tool_result', {
          id: tc.id,
          name: tc.name,
          ok: result.ok,
          cardId: result.cardId || null,
          output: result.output,
          ms: result.ms,
        });

        conv.push({
          role: 'tool',
          tool_call_id: tc.id,
          name: tc.name,
          content: result.output,
        });
      }

      needsClosingSummary = true;

      // If any trailing call in the same batch got truncated, ask the model to cleanly retry just that remaining call
      if (brokenCalls.length > 0 && turn < maxTurns - 1) {
        conv.push({
          role: 'user',
          content: `Note: ${validCalls.length} tool call(s) succeeded above, but a trailing call (${brokenCalls.map(b => b.name).join(', ')}) was truncated mid-JSON. Dispatch any remaining task now with concise arguments, then summarize.`,
        });
      } else if (dispatchedCardThisTurn && turn < maxTurns - 1) {
        // Cards are already running on the GPUs — wrap up with a deterministic closing summary on the next turn
        conv.push({
          role: 'user',
          content: 'All requested GPU worker cards are now live and running. Give a concise, deterministic final summary of what each GPU node is working on and conclude cleanly (no further tool calls).',
        });
        finalizeAfterDispatch = true;
      }

      // Separate multi-turn thinking visually if the next turn thinks again
      if (turnThinking && turn < maxTurns - 1) {
        emitThink('\n\n');
      }
    }

    // Deterministic closing guarantee: if we exited after tool execution without a final closing response, run 1 concise wrap-up turn (no tools)
    if (needsClosingSummary && !closed) {
      turnsUsed++;
      sendEv('status', { phase: 'summarizing', turn: turnsUsed, node: target.id });
      conv.push({
        role: 'user',
        content: dispatchedSummary.length > 0
          ? 'Give a clear, deterministic closing summary listing the dispatched GPU cards and what happens next.'
          : 'Give a clear, complete final response summarizing your findings/actions and concluding cleanly.',
      });
      const wrapRes = await fetch(`http://${target.host}:${target.port}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: target.model,
          messages: conv,
          stream: true,
          temperature: 0.25,
          max_tokens: 1024,
          chat_template_kwargs: { enable_thinking: false },
        }),
        signal: abortCtrl.signal,
      });
      if (wrapRes.ok && wrapRes.body) {
        let wrapStarted = false;
        const wrapSplitter = createThinkSplitter(() => {}, (delta) => {
          if (!delta) return;
          if (!wrapStarted && emittedAnyContent) sendEv('content', { delta: '\n\n' });
          wrapStarted = true;
          emittedAnyContent = true;
          sendEv('content', { delta });
        });
        const wReader = wrapRes.body.getReader();
        const wDec = new TextDecoder();
        let wBuf = '';
        while (!closed) {
          const { done, value } = await wReader.read();
          if (done) break;
          wBuf += wDec.decode(value, { stream: true });
          let nl;
          while ((nl = wBuf.indexOf('\n')) !== -1) {
            const line = wBuf.slice(0, nl).trim();
            wBuf = wBuf.slice(nl + 1);
            if (!line.startsWith('data:')) continue;
            const raw = line.slice(5).trim();
            if (raw === '[DONE]') continue;
            try {
              const j = JSON.parse(raw);
              const d = j.choices?.[0]?.delta;
              if (d?.content) wrapSplitter.pushContent(d.content);
            } catch {}
          }
        }
        wrapSplitter.flush();
      }
    }

    if (browserState.session) {
      await browserState.session.close().catch(() => {});
    }
    sendEv('done', { node: target.id, thinkingMs: totalThinkMs, turns: turnsUsed });
  } catch (err) {
    if (err.name !== 'AbortError') {
      sendEv('error', { error: err.message });
    }
  } finally {
    if (!res.writableEnded) res.end();
  }
}

module.exports = { handleAgentChatStream };
