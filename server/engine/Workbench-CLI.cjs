// Workbench-CLI.cjs — Interactive 100% Local 3-GPU Syndicate CLI ("wb")
// Replaces Hermes Desktop with a lean, fast, multi-GPU orchestrator featuring:
//   - Unified Local Router + A2A Agent Cards (:18000)
//   - Contract-first multi-GPU /plan and /swarm with isolated worktrees + automatic /undo checkpoints
//   - Filtered Playwright accessibility-tree browser agent (/browse, headless + --headed)
//   - Local VLM Computer Vision QA (/see via Laptop :18082 --mmproj)
//   - Self-healing verify -> fix -> re-verify loop
//
// Usage:
//   wb [--cwd C:\Users\pickl\racing-game] [--node main|dell|laptop|auto] [--headed]
//   wb "Add neon underglow to player cars"

const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const { spawn, execSync } = require('node:child_process');
const { buildRepoMap, createCheckpoint, listCheckpoints, undoCheckpoint } = require('./Repo-Map.cjs');
const { visionInspect } = require('./Vision-Tool.cjs');
const { buildToolEnv } = require('./Tool-Manager.cjs');
const { verifyProjectAsync } = require('./Verify-Project.cjs');
const { readProjectContext } = require('./Project-Context.cjs');
const config = require('../config.json');
if (process.send) {
  process.once('disconnect', () => process.exit(1));
  process.channel?.unref();
}

const OUT_DIR = __dirname;
const ROUTER_URL = 'http://127.0.0.1:' + (process.env.DISTRAGENT_PORT || config.port || 18000);
const C = {
  reset: '\x1b[0m', dim: '\x1b[2m', bold: '\x1b[1m',
  cyan: '\x1b[36m', green: '\x1b[32m', yellow: '\x1b[33m', red: '\x1b[31m', magenta: '\x1b[35m',
};

function parseCliArgs(argv) {
  const cfg = {
    cwd: process.cwd(),
    node: 'auto',
    noThink: true,
    browser: false,
    headed: false,
    worktree: true,
    oneshot: '',
  };
  const rest = [];
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--cwd' && argv[i + 1]) { cfg.cwd = path.resolve(argv[++i]); continue; }
    if (a === '--node' && argv[i + 1]) { cfg.node = argv[++i].toLowerCase(); continue; }
    if (a === '--think') { cfg.noThink = false; continue; }
    if (a === '--no-think') { cfg.noThink = true; continue; }
    if (a === '--browser') { cfg.browser = true; continue; }
    if (a === '--headed') { cfg.browser = true; cfg.headed = true; continue; }
    if (a === '--workers-only') { cfg.workersOnly = true; continue; }
    if (a === '--require-three') { cfg.requireThree = true; continue; }
    if (a === '--no-worktree') { cfg.worktree = false; continue; }
    rest.push(a);
  }
  cfg.oneshot = rest.join(' ').trim();
  return cfg;
}

async function ensureRouter() {
  try {
    const h = await fetch(`${ROUTER_URL}/health`, { signal: AbortSignal.timeout(1000) });
    if (h.ok) return true;
  } catch {}
  return false;
}

async function printStatus() {
  try {
    const res = await fetch(`${ROUTER_URL}/agents`, { signal: AbortSignal.timeout(2500) });
    const data = await res.json();
    console.log(`\n${C.bold}${C.cyan}=== 3-GPU WORKBENCH SYNDICATE (Router :18000) ===${C.reset}`);
    for (const a of data.agents || []) {
      const stColor = a.status === 'idle' ? C.green : (a.status === 'busy' ? C.yellow : C.red);
      const vis = a.capabilities?.vision ? `${C.magenta}[VISION]${C.reset}` : `${C.dim}[text]${C.reset}`;
      const ping = a.pingMs != null ? `${a.pingMs}ms` : '-';
      console.log(`  ${C.bold}${a.id.padEnd(7)}${C.reset} ${stColor}${a.status.padEnd(8)}${C.reset} ${vis}  ${a.gpu.padEnd(26)} ping=${ping.padEnd(6)} model=${a.model}`);
    }
  } catch (e) {
    console.log(`${C.red}Router unreachable: ${e.message}${C.reset}`);
  }
}

function runSubprocess(script, args, cwd) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(OUT_DIR, script), ...args], {
      cwd,
      stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
    });
    child.once('error', error => console.error(error.message));
    child.on('close', (code) => resolve(code ?? 1));
  });
}

async function generatePlan(goal, cwd, previousError = '', requireThree = false, endpoint = null) {
  const repoMap = buildRepoMap(cwd, 2200);
  const workspaceNotes = readProjectContext(cwd);
  const prompt = [
    'Break this engineering goal into a clean, non-overlapping multi-GPU syndicate plan across up to 3 local nodes:',
    'Prefer main for planning and implementation, dell for review, debugging and regression tests, laptop for bounded extraction or summarization of one or two inputs. Give laptop at most two lightweight files, no executable code or test scripts.',
    '- main (RTX 3080, 9B coding model): PRIMARY heavy logic, core engines, math/physics/DSP, main integration, and complex verification/test scripts',
    '- dell (RTX 2070, 9B coding/review model): SECONDARY heavy logic, backend API routes, audio/game subsystems, bugfixes, and unit/verification scripts (`verify.cjs`, `*.test.*`)',
    '- laptop (RTX 2070 Max-Q, 4B LIGHTWEIGHT multimodal Vision model on Wi-Fi): LIGHTWEIGHT files ONLY — HTML/CSS layouts, static UI templates, README/docs, config/schema files (`wrangler.toml`, `schema.sql`, `package.json`), or post-merge `stage: "qa"` Vision/browser inspection.',
    '',
    'STRICT NODE-STRENGTH & FILE-OWNERSHIP RULES:',
    '1. Every file may belong to AT MOST ONE node (strict zero overlap!).',
    '2. NEVER assign `verify.cjs`, complex multi-file integration/mixers, audio DSP synthesis, game-physics engines, or heavy TypeScript logic to `laptop` (4B). Always assign `verify.cjs` and complex logic to `main` or `dell` (9B), and give `laptop` the lightweight HTML/CSS/docs/config/QA files.',
    '3. Specify exact shared export names / DOM IDs / function signatures in "contract" so all nodes match.',
    '4. Keep each task concise and specific. Use all three nodes when requested and the work can be split into independent file assignments.',
    '5. Task fields: "stage": "build" | "qa" (default "build"; ALWAYS use "qa" for any lane that creates/edits unit tests (`*.test.*`, `*.spec.*`, `verify.cjs`, `tests/*`) OR runs E2E/Playwright/Vision QA so tests are written AFTER build lanes merge and see real implemented signatures!) and "thinking": true | false (set true for complex math/physics/DSP/debugging/architecture tasks on main/dell; ALWAYS keep false for laptop 4B or straightforward edits).',
    requireThree ? 'This run requires exactly three distinct assignments, one each for main, dell, and laptop. Give each a meaningful independent task and exact, disjoint files matching its GPU strength.' : '',
    '6. Return ONLY valid JSON matching:',
    JSON.stringify({
      summary: 'Brief summary',
      contract: 'Shared constraints',
      tasks: (requireThree ? ['main', 'dell', 'laptop'] : ['main']).map(node => ({
        node,
        stage: node === 'laptop' && requireThree ? 'build' : 'build',
        thinking: false,
        files: ['relative-file'],
        task: 'Specific assignment',
      })),
    }),
    '',
    repoMap,
    workspaceNotes ? 'Project conventions and current facts from distra.md:\n' + workspaceNotes : '',
    previousError ? 'The previous proposed plan could not run: ' + previousError.slice(0, 320) + '. Return a corrected plan.' : '',
    '',
    `GOAL: ${goal}`,
  ].join('\n');

  const planSchema = {
    type: 'object',
    additionalProperties: false,
    required: ['summary', 'contract', 'tasks'],
    properties: {
      summary: { type: 'string' },
      contract: { type: 'string' },
      tasks: {
        type: 'array',
        minItems: requireThree ? 3 : 1,
        maxItems: 3,
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['node', 'stage', 'thinking', 'files', 'task'],
          properties: {
            node: { type: 'string', enum: ['main', 'dell', 'laptop'] },
            stage: { type: 'string', enum: ['build', 'qa'] },
            thinking: { type: 'boolean' },
            files: { type: 'array', items: { type: 'string' } },
            task: { type: 'string' },
          },
        },
      },
    },
  };

  const res = await fetch(endpoint?.url || ROUTER_URL + '/v1/chat/completions', {
    method: 'POST',
    signal: AbortSignal.timeout(120000),
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: endpoint?.model || 'workbench-code',
      messages: [
        { role: 'system', content: 'You are a concise multi-GPU software architect. Keep every task string crisp (under 280 chars) and output ONLY valid JSON matching the schema.' },
        { role: 'user', content: prompt },
      ],
      temperature: 0.15,
      max_tokens: 6144,
      response_format: {
        type: 'json_schema',
        json_schema: {
          name: 'swarm_plan',
          strict: true,
          schema: planSchema,
        },
      },
      chat_template_kwargs: { enable_thinking: false },
    }),
  });
  if (!res.ok) throw new Error(`Planner HTTP ${res.status}`);
  const data = await res.json();
  if (data.choices?.[0]?.finish_reason === 'length') {
    throw new Error('Planner JSON truncated at token limit; keep task descriptions concise');
  }
  const raw = (data.choices?.[0]?.message?.content || '').trim();
  const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end === -1) throw new Error('Planner did not return JSON:\n' + raw.slice(0, 400));
  const plan = JSON.parse(cleaned.slice(start, end + 1));
  // Only constrain planner output. Manually pinned assignments still go through validatePlan.
  const laptop = plan.tasks?.find(task => task?.node === 'laptop');
  if (laptop) {
    if (laptop.files?.length > 2 || laptop.files?.some(file => /\.(?:[cm]?[jt]sx?|py|rs|go|sh|ps1|cmd|bat)$/i.test(file))) {
      throw new Error('Assign executable files to Main or Dell. Give Laptop at most two lightweight files or a bounded post-merge QA inspection.');
    }
    laptop.thinking = false;
  }
  // Auto-stage test-only lanes as 'qa' whenever at least one non-test build lane exists,
  // so test writers always read the real merged implementation instead of inventing incompatible mocks.
  const isTestFile = f => /(?:^|[\\/])tests?[\\/]|(?:\.test|\.spec)\.[cm]?[jt]sx?$|^(?:verify\.cjs)$/i.test(String(f || '').trim());
  if (Array.isArray(plan.tasks) && plan.tasks.length > 1) {
    const hasBuildLane = plan.tasks.some(t => t.stage !== 'qa' && Array.isArray(t.files) && t.files.some(f => !isTestFile(f)));
    if (hasBuildLane) {
      for (const t of plan.tasks) {
        if (Array.isArray(t.files) && t.files.length > 0 && t.files.every(isTestFile)) {
          t.stage = 'qa';
        }
      }
    }
  }
  return plan;
}

async function generateMilestonePlan(goal, cwd, endpoint = null) {
  const repoMap = buildRepoMap(cwd, 2000);
  const workspaceNotes = readProjectContext(cwd);
  const prompt = [
    'Break this software goal into 2 to 5 sequential, verifiable execution milestones so a local 3-GPU coding cluster (two 9B models + one 4B model) can execute the project cleanly over time without running out of context tokens.',
    '',
    'MILESTONE DESIGN RULES:',
    '1. Order milestones strictly from foundation -> core features -> UI/integration -> verification/polish.',
    '2. Keep EACH milestone small and self-contained (2-5 files max) so every milestone finishes cleanly in one focused pass and leaves the workspace building/passing.',
    '3. Each milestone must have a clear `goal` (concrete filenames, exports, and scope — no vague filler) and concrete `acceptanceCriteria` verifiable OFFLINE in one finite command (`npm test`, `node --test`, `vitest run`, `npm run build`, `tsc --noEmit`, or in-process `handler.fetch(new Request(...), env)` tests). NEVER write acceptance criteria requiring live foreground servers (`wrangler dev`, `vite`, `npm run dev`, `curl localhost:*`) or cloud deployments (`wrangler deploy`).',
    '4. Set `mode` to `"swarm"` when the milestone naturally splits into 3 disjoint parallel files (e.g., core logic + tests + HTML/CSS/config), or `"coder"` when it is a tight 1-2 file sequential change.',
    '5. Set `enableThinking` to `true` ONLY for math/physics/DSP/complex-engine milestones; set `false` for straightforward UI, CRUD, config, or glue milestones.',
    '6. Keep every string crisp and concise.',
    '',
    repoMap,
    workspaceNotes ? 'Project conventions and current facts from distra.md:\n' + workspaceNotes : '',
    '',
    `PROJECT GOAL: ${goal}`,
  ].filter(Boolean).join('\n');

  const milestoneSchema = {
    type: 'object',
    additionalProperties: false,
    required: ['title', 'summary', 'milestones'],
    properties: {
      title: { type: 'string' },
      summary: { type: 'string' },
      milestones: {
        type: 'array',
        minItems: 2,
        maxItems: 5,
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['title', 'goal', 'mode', 'enableThinking', 'acceptanceCriteria'],
          properties: {
            title: { type: 'string' },
            goal: { type: 'string' },
            mode: { type: 'string', enum: ['swarm', 'coder'] },
            enableThinking: { type: 'boolean' },
            acceptanceCriteria: { type: 'string' },
          },
        },
      },
    },
  };

  const res = await fetch(endpoint?.url || ROUTER_URL + '/v1/chat/completions', {
    method: 'POST',
    signal: AbortSignal.timeout(120000),
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: endpoint?.model || 'workbench-code',
      messages: [
        { role: 'system', content: 'You are a pragmatic technical lead breaking a project into small, sequential, independently verifiable milestones for local 9B/4B coding agents. Output ONLY valid JSON matching the schema.' },
        { role: 'user', content: prompt },
      ],
      temperature: 0.15,
      max_tokens: 6144,
      response_format: {
        type: 'json_schema',
        json_schema: {
          name: 'milestone_plan',
          strict: true,
          schema: milestoneSchema,
        },
      },
      chat_template_kwargs: { enable_thinking: false },
    }),
  });
  if (!res.ok) throw new Error(`Milestone Planner HTTP ${res.status}`);
  const data = await res.json();
  if (data.choices?.[0]?.finish_reason === 'length') {
    throw new Error('Milestone planner JSON truncated at token limit; keep milestone descriptions concise');
  }
  const raw = (data.choices?.[0]?.message?.content || '').trim();
  const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end === -1) throw new Error('Milestone planner did not return JSON:\n' + raw.slice(0, 400));
  return JSON.parse(cleaned.slice(start, end + 1));
}

function detectVerifyCmd(cwd) {
  const pkg = path.join(cwd, 'package.json');
  if (fs.existsSync(pkg)) {
    try {
      const j = JSON.parse(fs.readFileSync(pkg, 'utf8'));
      if (j.scripts?.verify) return 'npm.cmd run verify';
      if (j.scripts?.test && !j.scripts.test.includes('no test specified')) return 'npm.cmd test';
      if (j.scripts?.build) return 'npm.cmd run build';
    } catch {}
  }
  if (fs.existsSync(path.join(cwd, 'verify.cjs'))) {
    return `"${process.execPath}" "${path.join(cwd, 'verify.cjs')}"`;
  }
  const racingTest = path.join(OUT_DIR, 'Test-RacingGame.cjs');
  if (fs.existsSync(path.join(cwd, 'serve.cjs')) && fs.existsSync(racingTest)) {
    return `"${process.execPath}" "${racingTest}"`;
  }
  return null;
}

function validatePlan(plan, cwd, requireThree = false) {
  const nodes = new Set();
  const owned = new Set();
  if (!Array.isArray(plan?.tasks) || !plan.tasks.length) throw new Error('Planner returned no worker assignments.');
  if (requireThree && plan.tasks.length !== 3) throw new Error(`Planner assigned ${plan.tasks.length} worker(s), but this run requires Main, Dell, and Laptop.`);
  for (const task of plan.tasks) {
    if (!['main', 'dell', 'laptop'].includes(task?.node) || nodes.has(task.node)) throw new Error('Planner returned an invalid or duplicate worker node.');
    nodes.add(task.node);
    task.stage = task.stage === 'qa' ? 'qa' : 'build';
    task.thinking = Boolean(task.thinking);
    if (typeof task.task !== 'string' || !task.task.trim() || !Array.isArray(task.files)) throw new Error('Planner returned an incomplete worker assignment.');
    if (plan.tasks.length > 1 && task.stage !== 'qa' && !task.files.length) throw new Error('Parallel worker assignments require explicit owned files.');
    for (const file of task.files) {
      if (typeof file !== 'string' || !file.trim() || file.includes(',')) throw new Error('Planner returned an invalid file name.');
      const rel = path.relative(cwd, path.resolve(cwd, file));
      const key = process.platform === 'win32' ? rel.toLowerCase() : rel;
      if (!rel || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel) || owned.has(key)) throw new Error('Planner returned overlapping or out-of-workspace files: ' + file);
      if (fs.statSync(path.resolve(cwd, rel), { throwIfNoEntry: false })?.isDirectory()) throw new Error('Assign exact files, not a directory: ' + file);
      owned.add(key);
    }
  }
  return plan;
}

async function runSwarmPipeline(goal, cfg, planOverride = null) {
  console.log(`\n${C.cyan}${C.bold}[SYNDICATE] Planning multi-GPU split...${C.reset}`);
  let plan;
  let planningError;
  if (planOverride) {
    plan = validatePlan(planOverride, cfg.cwd, cfg.requireThree);
  } else {
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        plan = validatePlan(await generatePlan(goal, cfg.cwd, planningError?.message, cfg.requireThree), cfg.cwd, cfg.requireThree);
        break;
      } catch (error) {
        planningError = error;
        console.error(`[SYNDICATE] Plan attempt ${attempt}/3: ${error.message}`);
      }
    }
    if (!plan) throw planningError;
  }
  console.log(`${C.bold}Summary:${C.reset} ${plan.summary}`);
  if (plan.contract) console.log(`${C.dim}Contract: ${plan.contract}${C.reset}`);
  for (const t of plan.tasks) {
    console.log(`  ${C.yellow}[${t.node.toUpperCase()}]${C.reset} files=[${t.files.join(', ')}] -> ${t.task}`);
  }

  const swarmArgs = ['--cwd', cfg.cwd];
  if (cfg.worktree) swarmArgs.push('--worktree');
  if (cfg.noThink) swarmArgs.push('--no-think');
  swarmArgs.push('--max-turns', '24');

  for (const t of plan.tasks || []) {
    if (!['main', 'dell', 'laptop'].includes(t.node)) continue;
    const fullTask = plan.contract ? `${t.task}\n\nShared contract:\n${plan.contract}` : t.task;
    swarmArgs.push(`--${t.node}`, fullTask);
    if (t.files && t.files.length > 0) {
      swarmArgs.push(`--${t.node}-files`, t.files.join(','));
    }
  }

  console.log(`\n${C.cyan}${C.bold}[SYNDICATE] Executing across local GPUs...${C.reset}`);
  const workerExit = await runSubprocess('Local-Swarm.cjs', swarmArgs, cfg.cwd);
  if (cfg.workersOnly) return workerExit;
  for (let attempt = 1; attempt <= 3; attempt++) {
    const result = await verifyProjectAsync(cfg.cwd);
    console.log('[VERIFY ' + attempt + '/3] ' + result.summary);
    if (result.ok) {
      const screenshot = result.details?.match(/screenshot=(.+?\.png)/i)?.[1];
      if (screenshot && fs.existsSync(path.resolve(cfg.cwd, screenshot))) {
        try {
          const report = await visionInspect({ imagePath: screenshot, cwd: cfg.cwd, jsonMode: true });
          console.log('[VISION] ' + report.text);
        } catch (error) { console.warn('[VISION] ' + error.message); }
      }
      if (workerExit !== 0) console.error('One or more assigned workers failed. Review the swarm summary.');
      return workerExit;
    }
    console.error(result.details);
    if (attempt === 3) return 1;
    const retry = await runSubprocess('Local-Coder.cjs', [
      '--node', 'dell', '--cwd', cfg.cwd, '--no-think', '--max-turns', '22', '--task',
      'Fix the project verification failure and preserve the original tests. Goal: ' + goal.slice(0, 1200) +
        '\nDiagnostics:\n' + String(result.details || result.summary).slice(0, 6200),
    ], cfg.cwd);
    if (retry) console.error('[AUTO-HEAL] Repair worker exited ' + retry + '; rechecking the workspace.');
  }
  return 1;
}

function printHelp() {
  console.log(`
${C.bold}${C.cyan}Workbench Local 3-GPU CLI (wb)${C.reset}
  <prompt>                     Run task on active GPU (${C.dim}auto picks fastest idle node${C.reset})
  /plan <goal>                 Draft a multi-GPU contract & file split (preview before running)
  /swarm <goal>                Full syndicate: Plan -> Parallel Worktrees -> Verify -> Vision QA
  /browse [--headed] <url> <q> Browse/test a web page using Playwright accessibility tree + Vision
  /see <image.png> [question]  Inspect any local screenshot using Laptop's local VLM (:18082)
  /test                        Run project verification suite
  /status                      Live 3-GPU /slots health, ping, and Vision status
  /undo                        Roll back workspace to last automatic .wb-snapshots checkpoint
  /snapshots                   List saved checkpoints
  /node main|dell|laptop|auto  Switch default GPU node
  /cwd <dir>                   Change active project folder
  /browser on|off              Toggle Playwright browser tools for normal prompts
  /headed on|off               Toggle visible browser window vs headless
  /think on|off                Toggle reasoning tokens
  /help | exit
`);
}

async function handleLine(line, cfg, state) {
  const q = line.trim();
  if (!q) return true;
  if (q === 'exit' || q === 'quit') return false;
  if (q === '/help') { printHelp(); return true; }
  if (q === '/status') { await printStatus(); return true; }
  if (q === '/snapshots') {
    const list = listCheckpoints(cfg.cwd);
    if (!list.length) console.log('No checkpoints yet.');
    else list.slice(0, 8).forEach(c => console.log(`  ${c.id} (${c.files?.length || 0} files)`));
    return true;
  }
  if (q === '/undo') {
    const res = undoCheckpoint(cfg.cwd);
    console.log(`${C.green}Restored checkpoint ${res.id} (${res.restored} files).${C.reset}`);
    return true;
  }
  if (q.startsWith('/node ')) {
    const n = q.slice(6).trim().toLowerCase();
    if (['main', 'dell', 'laptop', 'auto'].includes(n)) { cfg.node = n; console.log(`${C.yellow}Active node: ${n}${C.reset}`); }
    else console.log(`${C.red}Use: main, dell, laptop, or auto${C.reset}`);
    return true;
  }
  if (q.startsWith('/cwd ')) {
    const d = path.resolve(cfg.cwd, q.slice(5).trim());
    if (fs.existsSync(d)) { cfg.cwd = d; console.log(`${C.yellow}Active workspace: ${cfg.cwd}${C.reset}`); }
    else console.log(`${C.red}Directory not found: ${d}${C.reset}`);
    return true;
  }
  if (q.startsWith('/browser ')) { cfg.browser = q.slice(9).trim() === 'on'; console.log(`Browser tools: ${cfg.browser}`); return true; }
  if (q.startsWith('/headed ')) { cfg.headed = q.slice(8).trim() === 'on'; if (cfg.headed) cfg.browser = true; console.log(`Headed browser: ${cfg.headed}`); return true; }
  if (q.startsWith('/think ')) { cfg.noThink = q.slice(7).trim() !== 'on'; console.log(`Thinking mode: ${!cfg.noThink}`); return true; }
  if (q === '/test') {
    const cmd = detectVerifyCmd(cfg.cwd);
    if (!cmd) console.log(`${C.yellow}No auto-detected test command in ${cfg.cwd}${C.reset}`);
    else {
      try { execSync(cmd, { cwd: cfg.cwd, stdio: 'inherit' }); } catch {}
    }
    return true;
  }
  if (q.startsWith('/see ')) {
    const parts = q.slice(5).trim().match(/^("[^"]+"|\S+)(?:\s+([\s\S]+))?$/);
    if (!parts) { console.log('Usage: /see <image.png> [question]'); return true; }
    const img = parts[1].replace(/^"|"$/g, '');
    const prompt = parts[2] || '';
    const v = await visionInspect({ imagePath: img, prompt, cwd: cfg.cwd });
    console.log(`\n${C.magenta}[VISION ${v.sec}s]${C.reset}\n${v.text}`);
    return true;
  }
  if (q.startsWith('/browse ')) {
    const rest = q.slice(8).trim();
    const headed = rest.startsWith('--headed ') || cfg.headed;
    const cleaned = rest.replace(/^--headed\s+/, '');
    const args = ['--node', cfg.node, '--cwd', cfg.cwd, '--browser', '--router'];
    if (headed) args.push('--headed');
    if (cfg.noThink) args.push('--no-think');
    args.push(`Use browser_open, browser_snapshot, browser_act, browser_screenshot, and vision_inspect as needed to complete this web task, then browser_close when done:\n${cleaned}`);
    await runSubprocess('Local-Coder.cjs', args, cfg.cwd);
    return true;
  }
  if (q.startsWith('/plan ')) {
    const goal = q.slice(6).trim();
    state.lastPlan = await generatePlan(goal, cfg.cwd);
    state.lastGoal = goal;
    console.log(`\n${C.bold}${C.cyan}=== PROPOSED SYNDICATE PLAN ===${C.reset}`);
    console.log(JSON.stringify(state.lastPlan, null, 2));
    console.log(`${C.dim}Type /run to execute this plan across your GPUs.${C.reset}`);
    return true;
  }
  if (q === '/run') {
    if (!state.lastPlan) { console.log('No plan staged. Use /plan <goal> first.'); return true; }
    process.exitCode = await runSwarmPipeline(state.lastGoal, cfg, state.lastPlan);
    state.lastPlan = null;
    return true;
  }
  if (q.startsWith('/swarm ')) {
    process.exitCode = await runSwarmPipeline(q.slice(7).trim(), cfg);
    return true;
  }

  // Standard single-GPU local coding task with automatic pre-run checkpoint
  try { createCheckpoint(cfg.cwd, 'wb'); } catch {}
  const args = ['--node', cfg.node, '--cwd', cfg.cwd, '--router'];
  if (cfg.noThink) args.push('--no-think');
  if (cfg.browser) args.push('--browser');
  if (cfg.headed) args.push('--headed');
  args.push(q);
  await runSubprocess('Local-Coder.cjs', args, cfg.cwd);
  return true;
}

module.exports = { generatePlan, generateMilestonePlan, validatePlan };

if (require.main === module) (async () => {
  const cfg = parseCliArgs(process.argv);
  const routerOnline = await ensureRouter();
  if (!routerOnline && cfg.oneshot?.startsWith('/swarm ')) throw new Error('Distragent router is offline at ' + ROUTER_URL);

  if (cfg.oneshot) {
    await handleLine(cfg.oneshot, cfg, {});
    return;
  }

  await printStatus();
  console.log(`${C.dim}Workspace: ${cfg.cwd} | Node: ${cfg.node} | Type /help for commands${C.reset}`);

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const state = { lastPlan: null, lastGoal: '' };
  const promptNext = () => {
    rl.question(`\n${C.bold}${C.green}wb[${cfg.node}]>${C.reset} `, async (line) => {
      try {
        const cont = await handleLine(line, cfg, state);
        if (!cont) { rl.close(); return; }
      } catch (err) {
        console.error(`${C.red}Error: ${err.message}${C.reset}`);
      }
      promptNext();
    });
  };
  promptNext();
})().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
