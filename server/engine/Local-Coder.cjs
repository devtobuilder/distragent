// Local-Coder.cjs — Ultra-fast, zero-bloat 100% local coding agent directly on your 3-GPU llama-server cluster
// Zero npm dependencies. ~600-token system prompt (25x leaner than Hermes). Real-time token streaming.
//
// Usage:
//   node Local-Coder.cjs --node main|dell|laptop|pool|auto --cwd C:\path\to\project "Your task..."
//   node Local-Coder.cjs --interactive --node main --cwd C:\path\to\project
//
// Options:
//   --node <name>      main (:18080), dell (:18081), laptop (:18082), pool (:18083), or auto (picks fastest idle GPU)
//   --cwd <dir>        Project working directory (default: process.cwd())
//   --max-turns <n>    Max tool-use turns (default: 18)
//   --max-tokens <n>   Max output tokens per turn (default: 4096)
//   --no-think         Disable reasoning/thinking tokens for ultra-fast direct tool calls
//   --quiet            Suppress live thought streaming (still prints tool calls & final answer)
//   --interactive      Interactive multi-turn local coding chat

const fs = require('node:fs');
const path = require('node:path');
const { execSync } = require('node:child_process');
const readline = require('node:readline');
const { buildRepoMap } = require('./Repo-Map.cjs');
const { BrowserSession, BROWSER_TOOL_SCHEMAS } = require('./Browser-Tool.cjs');
const { visionInspect, VISION_TOOL_SCHEMA } = require('./Vision-Tool.cjs');
const { verifyProject, VERIFY_TOOL_SCHEMA } = require('./Verify-Project.cjs');
const {
  generate3dGlb,
  generateSfxWav,
  generateVoiceAsset,
  generateTexturePng,
  CREATIVE_TOOL_SCHEMAS,
} = require('./Creative-Tools.cjs');
const skills = require('../skills.cjs');

const NODES = {
  main:   { port: 18080, model: 'workbench-code',     label: 'MAIN (RTX 3080)' },
  dell:   { port: 18081, model: 'workbench-review',   label: 'DELL (RTX 2070)' },
  laptop: { port: 18082, model: 'workbench-research', label: 'LAPTOP (RTX 2070 Max-Q)' },
  pool:   { port: 18083, model: 'workbench-pooled',   label: 'POOL (27B 3-GPU)' },
};

const C = {
  reset: '\x1b[0m', dim: '\x1b[2m', bold: '\x1b[1m',
  cyan: '\x1b[36m', green: '\x1b[32m', yellow: '\x1b[33m', red: '\x1b[31m', magenta: '\x1b[35m',
};

function parseArgs(argv) {
  const opts = {
    node: 'auto',
    cwd: process.cwd(),
    maxTurns: 24,
    maxTokens: 8192,
    noThink: false,
    quiet: false,
    interactive: false,
    browser: false,
    headed: false,
    repoMap: true,
    useRouter: false,
    files: [],
    allowedFiles: [],
    prompt: '',
  };
  const rest = [];
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--node' && argv[i + 1]) { opts.node = argv[++i].toLowerCase(); continue; }
    if (a === '--cwd' && argv[i + 1]) { opts.cwd = path.resolve(argv[++i]); continue; }
    if (a === '--max-turns' && argv[i + 1]) { opts.maxTurns = Number(argv[++i]) || 18; continue; }
    if (a === '--max-tokens' && argv[i + 1]) { opts.maxTokens = Number(argv[++i]) || 4096; continue; }
    if (a === '--files' && argv[i + 1]) { opts.files.push(...argv[++i].split(',').map(s => s.trim()).filter(Boolean)); continue; }
    if (a === '--allowed-files' && argv[i + 1]) { opts.allowedFiles.push(...argv[++i].split(',').map(s => s.trim()).filter(Boolean)); continue; }
    if (a === '--task' && argv[i + 1]) { rest.push(argv[++i]); continue; }
    if (a === '--no-think') { opts.noThink = true; continue; }
    if (a === '--quiet') { opts.quiet = true; continue; }
    if (a === '--browser') { opts.browser = true; continue; }
    if (a === '--headed') { opts.browser = true; opts.headed = true; continue; }
    if (a === '--no-repo-map') { opts.repoMap = false; continue; }
    if (a === '--router') { opts.useRouter = true; continue; }
    if (a === '--interactive' || a === '-i') { opts.interactive = true; continue; }
    rest.push(a);
  }
  opts.prompt = rest.join(' ').trim();
  return opts;
}

async function pickNode(requested) {
  if (requested !== 'auto') {
    const n = NODES[requested];
    if (!n) throw new Error(`Unknown node "${requested}". Use main, dell, laptop, pool, or auto.`);
    return { key: requested, ...n };
  }
  // Prefer fastest healthy idle node: main -> laptop -> dell
  for (const key of ['main', 'laptop', 'dell']) {
    const n = NODES[key];
    try {
      const h = await fetch(`http://127.0.0.1:${n.port}/health`, { signal: AbortSignal.timeout(1200) });
      if (!h.ok) continue;
      const sRes = await fetch(`http://127.0.0.1:${n.port}/slots`, { signal: AbortSignal.timeout(1200) });
      if (sRes.ok) {
        const slots = await sRes.json();
        const s0 = Array.isArray(slots) ? slots[0] : slots;
        if (s0 && !s0.is_processing) return { key, ...n };
      } else {
        return { key, ...n };
      }
    } catch {}
  }
  return { key: 'main', ...NODES.main };
}

const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'list_files',
      description: 'List files in a directory relative to workspace (excludes node_modules).',
      parameters: {
        type: 'object',
        properties: { dir: { type: 'string', description: 'Relative directory path (default ".")' } },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: 'Read a file with line numbers. Use startLine/endLine for large files.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'File path (relative to workspace or absolute)' },
          startLine: { type: 'integer', description: '1-based start line (optional)' },
          endLine: { type: 'integer', description: '1-based end line inclusive (optional)' },
        },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'edit_file',
      description: 'Replace an exact substring in a file. oldText must match uniquely (include 2-3 surrounding lines).',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'File path' },
          oldText: { type: 'string', description: 'Exact existing text to replace' },
          newText: { type: 'string', description: 'Replacement text' },
        },
        required: ['path', 'oldText', 'newText'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'write_file',
      description: 'Create or overwrite a file with full contents.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'File path' },
          content: { type: 'string', description: 'Full file content' },
        },
        required: ['path', 'content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'grep_file',
      description: 'Search a file for lines matching a regex/substring and return matching line numbers and text.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'File path' },
          pattern: { type: 'string', description: 'Substring or JS regex pattern (case-insensitive)' },
        },
        required: ['path', 'pattern'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'web_search',
      description: 'Search the web (DuckDuckGo) for references, design patterns, or documentation.',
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
      name: 'run_cmd',
      description: 'Run a Windows cmd.exe command in the workspace. NEVER use Unix ls, cat, rm, sed, or grep (use list_files, read_file, grep_file, edit_file, and verify_project instead). Never use python -m http.server.',
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string', description: 'Windows command to execute' },
          timeoutSec: { type: 'integer', description: 'Timeout in seconds (default 60)' },
        },
        required: ['command'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'web_fetch',
      description: 'Fetch a URL and return clean readable text (docs, MDN, GitHub README).',
      parameters: {
        type: 'object',
        properties: { url: { type: 'string', description: 'HTTP/HTTPS URL' } },
        required: ['url'],
      },
    },
  },
  ...skills.SKILL_TOOL_SCHEMAS,
  ...CREATIVE_TOOL_SCHEMAS,
  VERIFY_TOOL_SCHEMA,
];

function resolvePath(cwd, p) {
  return path.isAbsolute(p) ? p : path.resolve(cwd, p);
}

async function executeTool(name, args, cwd, ctx = {}) {
  const isAllowedWrite = (fp) => {
    if (!ctx.allowedFiles || ctx.allowedFiles.length === 0) return true;
    const norm = path.resolve(fp).toLowerCase();
    return ctx.allowedFiles.some(a => path.resolve(cwd, a).toLowerCase() === norm);
  };
  try {
    if (name === 'load_skill') {
      const r = skills.loadSkillContent(args.name);
      return r.output;
    }
    if (name === 'generate_3d_glb') {
      return JSON.stringify(generate3dGlb(cwd, args || {}), null, 2);
    }
    if (name === 'generate_sfx_wav') {
      return JSON.stringify(generateSfxWav(cwd, args || {}), null, 2);
    }
    if (name === 'generate_voice_asset') {
      return JSON.stringify(await generateVoiceAsset(cwd, args || {}), null, 2);
    }
    if (name === 'generate_texture_png') {
      return JSON.stringify(generateTexturePng(cwd, args || {}), null, 2);
    }
    if (name === 'web_fetch') {
      const url = String(args.url || '').trim();
      if (!/^https?:\/\//i.test(url)) return 'ERROR: URL must start with http:// or https://';
      const res = await fetch(url, {
        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) LocalCoder/1.0' },
        signal: AbortSignal.timeout(12000),
      });
      const html = await res.text();
      return html.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, '\n').replace(/\s+/g, ' ').trim().slice(0, 8000);
    }
    if (name === 'verify_project') {
      const r = verifyProject(cwd);
      return `${r.ok ? 'VERIFY PASS' : 'VERIFY FAIL'} (${r.kind}): ${r.summary}\n${r.details}`;
    }
    if (name === 'vision_inspect') {
      const r = await visionInspect({ imagePath: args.imagePath, prompt: args.prompt, jsonMode: !!args.jsonMode, cwd });
      return `[VISION ${r.sec}s]\n${r.text}`;
    }
    if (name.startsWith('browser_')) {
      if (!ctx.browserSession) ctx.browserSession = new BrowserSession(cwd, !!ctx.headed);
      if (name === 'browser_open') return await ctx.browserSession.open(args);
      if (name === 'browser_snapshot') return await ctx.browserSession.snapshot();
      if (name === 'browser_act') return await ctx.browserSession.act(args);
      if (name === 'browser_eval') return await ctx.browserSession.evalJs(args);
      if (name === 'browser_screenshot') return await ctx.browserSession.screenshot(args);
      if (name === 'browser_close') return await ctx.browserSession.close();
    }
    if (name === 'web_search') {
      const q = encodeURIComponent(String(args.query || '').trim());
      const limit = Math.min(8, Math.max(1, Number(args.limit) || 5));
      const res = await fetch(`https://www.bing.com/search?format=rss&q=${q}`, {
        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) LocalCoder/1.0' },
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
      return results.length ? results.join('\n') : '(no search results found)';
    }
    if (name === 'list_files') {
      const target = resolvePath(cwd, args.dir || '.');
      const entries = fs.readdirSync(target, { withFileTypes: true })
        .filter(e => e.name !== 'node_modules' && e.name !== '.git' && !e.name.startsWith('edge-test-profile'))
        .map(e => e.isDirectory() ? e.name + '/' : `${e.name} (${fs.statSync(path.join(target, e.name)).size}B)`);
      return entries.join('\n') || '(empty)';
    }
    if (name === 'read_file') {
      const fp = resolvePath(cwd, args.path);
      const text = fs.readFileSync(fp, 'utf8');
      const lines = text.split(/\r?\n/);
      const s = Math.max(1, Number(args.startLine) || 1);
      const e = Math.min(lines.length, Number(args.endLine) || Math.min(lines.length, s + 399));
      const numbered = lines.slice(s - 1, e).map((l, idx) => `${s + idx}|${l}`).join('\n');
      return `FILE ${fp} (lines ${s}-${e} of ${lines.length}):\n${numbered}`;
    }
    if (name === 'edit_file') {
      const fp = resolvePath(cwd, args.path);
      if (!isAllowedWrite(fp)) return `BLOCKED: ${fp} is outside your owned files (${ctx.allowedFiles.join(', ')}). Edit only your assigned files.`;
      const orig = fs.readFileSync(fp, 'utf8');
      const usesCRLF = orig.includes('\r\n');
      const normOrig = orig.replace(/\r\n/g, '\n');
      const normOld = String(args.oldText).replace(/\r\n/g, '\n');
      const normNew = String(args.newText).replace(/\r\n/g, '\n');
      const first = normOrig.indexOf(normOld);
      let updated = null;
      let startLine = 1;
      if (first !== -1) {
        if (normOrig.indexOf(normOld, first + 1) !== -1) {
          return `ERROR: oldText matched multiple locations in ${fp}. Include 2-3 more surrounding lines.`;
        }
        updated = normOrig.slice(0, first) + normNew + normOrig.slice(first + normOld.length);
        startLine = normOrig.slice(0, first).split('\n').length;
      } else {
        // Resilient fallback: unique trimmed-line match so 1-2 space indentation drift never breaks a valid edit
        const origLines = normOrig.split('\n');
        const oldLines = normOld.split('\n').map(l => l.trim());
        const matches = [];
        for (let i = 0; i <= origLines.length - oldLines.length; i++) {
          let ok = true;
          for (let j = 0; j < oldLines.length; j++) {
            if (origLines[i + j].trim() !== oldLines[j]) { ok = false; break; }
          }
          if (ok) matches.push(i);
        }
        if (matches.length === 1) {
          const i = matches[0];
          updated = [...origLines.slice(0, i), normNew, ...origLines.slice(i + oldLines.length)].join('\n');
          startLine = i + 1;
        } else if (matches.length > 1) {
          return `ERROR: oldText matched ${matches.length} locations in ${fp}. Include 2-3 more surrounding lines.`;
        } else {
          return `ERROR: oldText not found in ${fp}. Read the exact lines first and retry.`;
        }
      }
      if (usesCRLF) updated = updated.replace(/\n/g, '\r\n');
      fs.writeFileSync(fp, updated, 'utf8');
      const oldCount = normOld.split('\n').length;
      const newCount = normNew.split('\n').length;
      return `OK: patched ${fp} at line ${startLine} (-${oldCount}/+${newCount} lines).`;
    }
    if (name === 'write_file') {
      const fp = resolvePath(cwd, args.path);
      if (!isAllowedWrite(fp)) return `BLOCKED: ${fp} is outside your owned files (${ctx.allowedFiles.join(', ')}). Edit only your assigned files.`;
      fs.mkdirSync(path.dirname(fp), { recursive: true });
      fs.writeFileSync(fp, String(args.content), 'utf8');
      return `OK: wrote ${Buffer.byteLength(String(args.content), 'utf8')} bytes to ${fp}.`;
    }
    if (name === 'grep_file') {
      const fp = resolvePath(cwd, args.path);
      const lines = fs.readFileSync(fp, 'utf8').split(/\r?\n/);
      const re = new RegExp(args.pattern, 'i');
      const hits = [];
      for (let i = 0; i < lines.length; i++) {
        if (re.test(lines[i])) hits.push(`${i + 1}|${lines[i]}`);
        if (hits.length >= 40) break;
      }
      return hits.length ? hits.join('\n') : '(no matches)';
    }
    if (name === 'run_cmd') {
      const cmd = String(args.command || '');
      if (/python.*http\.server/i.test(cmd)) {
        return 'BLOCKED: Never use python -m http.server on Windows (breaks ES module MIME types). Use node C:\\Users\\pickl\\racing-game\\serve.cjs <port> instead.';
      }
      const timeoutMs = Math.min(180000, (Number(args.timeoutSec) || 60) * 1000);
      try {
        const out = execSync(cmd, {
          cwd,
          timeout: timeoutMs,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
          maxBuffer: 4 * 1024 * 1024,
        });
        return `EXIT 0\n${out.slice(0, 6000)}`;
      } catch (err) {
        const combined = `${err.stdout || ''}\n${err.stderr || ''}`.trim();
        return `EXIT ${err.status ?? 1}\n${combined.slice(0, 6000)}`;
      }
    }
    return `ERROR: unknown tool "${name}"`;
  } catch (err) {
    return `ERROR: ${err.message}`;
  }
}

async function streamCompletion(node, messages, opts, forceNoThink = false) {
  const activeTools = [...TOOLS, VISION_TOOL_SCHEMA, ...(opts.browser ? BROWSER_TOOL_SCHEMAS : [])];
  const body = {
    model: node.model,
    messages,
    tools: activeTools,
    tool_choice: 'auto',
    stream: true,
    temperature: 0.2,
    max_tokens: opts.maxTokens,
    repeat_penalty: 1.05,
    chat_template_kwargs: { enable_thinking: !(opts.noThink || forceNoThink) },
  };

  const turnAbort = new AbortController();
  const MAX_THINK_CHARS = 2200;
  let thinkCapped = false;

  const targetUrl = opts.useRouter
    ? 'http://127.0.0.1:18000/v1/chat/completions'
    : `http://127.0.0.1:${node.port}/v1/chat/completions`;
  const res = await fetch(targetUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: turnAbort.signal,
  });
  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`HTTP ${res.status} from ${node.label}: ${txt.slice(0, 400)}`);
  }

  let content = '';
  let reasoning = '';
  let finishReason = null;
  const toolMap = new Map();
  let inThink = false;
  let inText = false;
  let thinkLineLen = 0;
  let tokCount = 0;
  const t0 = Date.now();

  const decoder = new TextDecoder();
  let buf = '';
  try {
    for await (const chunk of res.body) {
      buf += decoder.decode(chunk, { stream: true });
      let nl;
      while ((nl = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (payload === '[DONE]') continue;
        let parsed;
        try { parsed = JSON.parse(payload); } catch { continue; }
        const choice = parsed.choices?.[0];
        if (choice?.finish_reason) finishReason = choice.finish_reason;
        const delta = choice?.delta;
        if (!delta) continue;

        if (delta.reasoning_content) {
          reasoning += delta.reasoning_content;
          tokCount++;
          if (!opts.quiet) {
            if (!inThink) { process.stdout.write(`${C.dim}[think] `); inThink = true; thinkLineLen = 0; }
            const cleanChunk = delta.reasoning_content.replace(/\r?\n/g, ' ');
            process.stdout.write(cleanChunk);
            thinkLineLen += cleanChunk.length;
            // Flush live line breaks ~every 120 chars so UI log streams update in real time like Hermes
            if (thinkLineLen >= 120 && /\s$/.test(cleanChunk)) {
              process.stdout.write(`${C.reset}\n${C.dim}[think] `);
              thinkLineLen = 0;
            }
          }
          if (!opts.noThink && !forceNoThink && reasoning.length >= MAX_THINK_CHARS && !content && toolMap.size === 0) {
            thinkCapped = true;
            finishReason = 'length';
            if (!opts.quiet) process.stdout.write(` [budget reached]${C.reset}\n`);
            inThink = false;
            turnAbort.abort();
            break;
          }
        }
        if (delta.content) {
          content += delta.content;
          tokCount++;
          if (inThink && !opts.quiet) { process.stdout.write(`${C.reset}\n`); inThink = false; }
          if (!inText && !opts.quiet) { process.stdout.write(`${C.bold}`); inText = true; }
          if (!opts.quiet) process.stdout.write(delta.content);
        }
        if (delta.tool_calls) {
          if (inThink && !opts.quiet) { process.stdout.write(`${C.reset}\n`); inThink = false; }
          if (inText && !opts.quiet) { process.stdout.write(`${C.reset}\n`); inText = false; }
          for (const tc of delta.tool_calls) {
            const idx = tc.index ?? 0;
            if (!toolMap.has(idx)) {
              toolMap.set(idx, { id: tc.id || `call_${idx}_${Date.now()}`, type: 'function', function: { name: '', arguments: '' } });
            }
            const entry = toolMap.get(idx);
            if (tc.id) entry.id = tc.id;
            if (tc.function?.name) entry.function.name += tc.function.name;
            if (tc.function?.arguments) entry.function.arguments += tc.function.arguments;
            tokCount++;
          }
        }
      }
      if (thinkCapped) break;
    }
  } catch (err) {
    if (!thinkCapped) throw err;
  }
  if ((inThink || inText) && !opts.quiet) process.stdout.write(`${C.reset}\n`);

  const sec = ((Date.now() - t0) / 1000).toFixed(1);
  const tps = tokCount > 0 ? (tokCount / Math.max(0.1, (Date.now() - t0) / 1000)).toFixed(1) : '0';
  const toolCalls = [...toolMap.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v);
  console.log(`${C.dim}  [${node.key} :${node.port} | ${sec}s | ~${tokCount} chunks (${tps}/s) | tools=${toolCalls.length} | finish=${finishReason || 'stop'}]${C.reset}`);

  return { content, reasoning, toolCalls, finishReason };
}

function buildSystemPrompt(cwd, opts = {}) {
  const parts = [
    `You are a fast, direct local coding agent working in: ${cwd}`,
    'Rules:',
    '- Be concise and action-oriented. Read only the files you need, then edit directly with edit_file or write_file.',
    '- Always verify JS syntax with `node --check <file>` AND call `verify_project` after editing to catch real runtime/browser errors before finishing.',
    '- NEVER use Unix commands (`ls`, `cat`, `rm`, `grep`) in `run_cmd` on Windows — use `list_files`, `read_file`, `grep_file`, `edit_file`, and `verify_project`.',
    '- NEVER use `python -m http.server` on Windows (breaks ES module MIME types). Use `node C:\\Users\\pickl\\racing-game\\serve.cjs <port>`.',
    '- Never write throwaway scratch scripts or PNG parsers when an existing test command gives you JSON results.',
    '- Use `vision_inspect` to visually inspect screenshots when checking UI/3D layout.',
    '- Stop immediately and give a concise summary once all acceptance criteria pass.',
  ];
  if (opts.allowedFiles && opts.allowedFiles.length > 0) {
    parts.push(`- STRICT FILE OWNERSHIP: You may ONLY modify these files: ${opts.allowedFiles.join(', ')}`);
  }
  const skillIdx = skills.buildSkillsPromptIndex();
  if (skillIdx) parts.push('\n' + skillIdx);
  if (opts.repoMap) {
    try {
      const rmap = buildRepoMap(cwd, 2000);
      if (rmap && rmap.includes('\n')) parts.push('\n' + rmap);
    } catch {}
  }
  return parts.join('\n');
}

async function runTask(node, messages, opts, toolCtx = {}) {
  let forceNoThink = false;
  for (let turn = 1; turn <= opts.maxTurns; turn++) {
    console.log(`\n${C.cyan}${C.bold}--- Turn ${turn}/${opts.maxTurns} [${node.label}]${forceNoThink ? ' (direct-act)' : ''} ---${C.reset}`);
    const { content, reasoning, toolCalls, finishReason } = await streamCompletion(node, messages, opts, forceNoThink);
    forceNoThink = false;

    if (toolCalls.length === 0 && finishReason === 'length' && !content.trim()) {
      const thoughtTail = reasoning.replace(/\s+/g, ' ').trim().slice(-600);
      console.log(`${C.yellow}  [auto-act] Hit max_tokens inside <think>; forcing direct tool call on next turn...${C.reset}`);
      messages.push({ role: 'assistant', content: thoughtTail ? `(Analysis notes: ${thoughtTail})` : '(Analyzing complete.)' });
      messages.push({ role: 'user', content: 'Now immediately invoke your edit_file or run_cmd tool call without further reasoning.' });
      forceNoThink = true;
      continue;
    }

    // Validate tool call JSON before appending to history (prevents llama-server HTTP 500 on truncated JSON)
    const badJson = toolCalls.some(tc => {
      try { JSON.parse(tc.function.arguments || '{}'); return false; } catch { return true; }
    });
    if (badJson) {
      console.log(`${C.yellow}  [auto-recover] Tool call JSON truncated (finish=${finishReason}); asking model to write more concisely...${C.reset}`);
      messages.push({ role: 'assistant', content: '(Previous tool call was truncated before completion.)' });
      messages.push({ role: 'user', content: 'Your previous tool call was cut off by max_tokens. Write a cleaner, more compact version (or write the core file first, then add details with edit_file).' });
      continue;
    }

    const assistantMsg = { role: 'assistant', content: content || null };
    if (toolCalls.length > 0) assistantMsg.tool_calls = toolCalls;
    messages.push(assistantMsg);

    if (toolCalls.length === 0) {
      if (opts.quiet && content.trim()) console.log(`\n${content.trim()}`);
      return { finished: true, turns: turn, finalAnswer: content };
    }

    for (const tc of toolCalls) {
      const fn = tc.function.name;
      let args = {};
      try { args = JSON.parse(tc.function.arguments || '{}'); } catch (e) {
        const errText = `ERROR: invalid JSON arguments for ${fn}: ${e.message}`;
        console.log(`${C.red}  [tool ${fn}] ${errText}${C.reset}`);
        messages.push({ role: 'tool', tool_call_id: tc.id, content: errText });
        continue;
      }
      const preview = args.path || args.url || args.imagePath || args.action || args.command || args.query || args.dir || '';
      console.log(`${C.green}  -> ${fn}(${String(preview).slice(0, 100)})${C.reset}`);
      const result = await executeTool(fn, args, opts.cwd, toolCtx);
      const shortRes = result.split('\n').slice(0, 4).join(' | ').slice(0, 220);
      console.log(`${C.dim}     <= ${shortRes}${result.length > 220 ? '...' : ''}${C.reset}`);
      messages.push({ role: 'tool', tool_call_id: tc.id, content: result });
    }
  }
  return { finished: false, turns: opts.maxTurns, finalAnswer: 'Reached max turns.' };
}

(async () => {
  const opts = parseArgs(process.argv);
  const node = await pickNode(opts.node);
  console.log(`${C.bold}${C.cyan}LOCAL-CODER${C.reset} -> ${C.yellow}${node.label}${C.reset} (http://127.0.0.1:${node.port}/v1) | cwd: ${opts.cwd}`);

  const messages = [{ role: 'system', content: buildSystemPrompt(opts.cwd, opts) }];
  const toolCtx = { allowedFiles: opts.allowedFiles, headed: opts.headed, browserSession: null };
  const cleanup = async () => { if (toolCtx.browserSession) await toolCtx.browserSession.close().catch(() => {}); };

  if (opts.files.length > 0) {
    const preloaded = (await Promise.all(opts.files.map(f => executeTool('read_file', { path: f, startLine: 1, endLine: 600 }, opts.cwd)))).join('\n\n');
    messages.push({ role: 'user', content: `Preloaded project files:\n\n${preloaded}` });
    messages.push({ role: 'assistant', content: 'Files loaded. Ready to edit directly.' });
  }

  if (opts.interactive || !opts.prompt) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const ask = () => rl.question(`\n${C.bold}${C.green}you>${C.reset} `, async (line) => {
      const q = line.trim();
      if (!q || q === 'exit' || q === 'quit') { rl.close(); return; }
      if (q.startsWith('/node ')) {
        const target = q.slice(6).trim().toLowerCase();
        if (NODES[target]) {
          Object.assign(node, { key: target, ...NODES[target] });
          console.log(`${C.yellow}Switched to ${node.label} (:${node.port})${C.reset}`);
        } else {
          console.log(`${C.red}Unknown node. Use: main, dell, laptop, pool${C.reset}`);
        }
        ask(); return;
      }
      if (q === '/clear') {
        messages.length = 1;
        console.log(`${C.yellow}Cleared conversation context.${C.reset}`);
        ask(); return;
      }
      messages.push({ role: 'user', content: q });
      try {
        await runTask(node, messages, opts, toolCtx);
      } catch (err) {
        console.error(`${C.red}Error: ${err.message}${C.reset}`);
      }
      ask();
    });
    console.log(`${C.dim}Commands: /node main|dell|laptop|pool, /clear, exit${C.reset}`);
    ask();
  } else {
    messages.push({ role: 'user', content: opts.prompt });
    try {
      const res = await runTask(node, messages, opts, toolCtx);
      console.log(`\n${C.bold}${C.cyan}=== DONE in ${res.turns} turns ===${C.reset}`);
      process.exitCode = res.finished ? 0 : 1;
    } finally {
      await cleanup();
    }
  }
})();
