// Local-Coder.cjs — Thin CLI wrapper delegating to WorkerRunner.cjs
// Preserves all existing CLI flags (--node, --cwd, --max-turns, --max-tokens, --files,
// --allowed-files, --task, --no-think, --think, --quiet, --browser, --no-browser,
// --headed, --no-repo-map, --fixed-node, --router, --role, --interactive).

const readline = require('node:readline');
const {
  NODES,
  parseArgs,
  pickNode,
  buildSystemPrompt,
  runFocusedCheck,
  runWorker,
} = require('./WorkerRunner.cjs');
const { inspectWorkspaceFacts } = require('./ToolRegistry.cjs');

const C = {
  reset: '\x1b[0m', dim: '\x1b[2m', bold: '\x1b[1m',
  cyan: '\x1b[36m', green: '\x1b[32m', yellow: '\x1b[33m', red: '\x1b[31m',
};

async function runCli(argv = process.argv) {
  if (process.send) {
    process.once('disconnect', () => process.exit(1));
    process.channel?.unref();
  }

  const opts = parseArgs(argv);

  if (opts.interactive || !opts.prompt) {
    const node = await pickNode(opts.node, opts);
    const facts = inspectWorkspaceFacts(opts.cwd);
    const focusedCoder = Boolean(opts.fixedNode || (opts.allowedFiles && opts.allowedFiles.length > 0));
    const role = opts.role || (opts.browser ? 'worker-qa' : (focusedCoder ? 'worker-code' : 'coder'));
    const session = {
      node,
      facts,
      messages: [{ role: 'system', content: buildSystemPrompt(opts.cwd, opts, facts, role) }],
      toolCtx: { allowedFiles: opts.allowedFiles, headed: opts.headed, browserSession: null },
      keepAlive: true,
    };

    console.log(`${C.bold}${C.cyan}LOCAL-CODER${C.reset} -> ${C.yellow}${node.label}${C.reset} (http://${node.host}:${node.port}/v1) | cwd: ${opts.cwd}`);
    console.log(`${C.dim}Commands: /node main|dell|laptop|pool, /clear, exit${C.reset}`);

    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const cleanup = async () => {
      if (session.toolCtx.browserSession) {
        await session.toolCtx.browserSession.close().catch(() => {});
        session.toolCtx.browserSession = null;
      }
    };
    rl.on('close', () => { void cleanup(); });

    const ask = () => rl.question(`\n${C.bold}${C.green}you>${C.reset} `, async (line) => {
      const q = line.trim();
      if (!q || q === 'exit' || q === 'quit') { rl.close(); return; }
      if (q.startsWith('/node ')) {
        const target = q.slice(6).trim().toLowerCase();
        if (NODES[target]) {
          session.node = { key: target, ...NODES[target] };
          console.log(`${C.yellow}Switched to ${session.node.label} (:${session.node.port})${C.reset}`);
        } else {
          console.log(`${C.red}Unknown node. Use: main, dell, laptop, pool${C.reset}`);
        }
        ask();
        return;
      }
      if (q === '/clear') {
        session.messages.length = 1;
        console.log(`${C.yellow}Cleared conversation context.${C.reset}`);
        ask();
        return;
      }
      try {
        await runWorker({ ...opts, prompt: q }, session);
      } catch (err) {
        console.error(`${C.red}Error: ${err.message}${C.reset}`);
      }
      ask();
    });
    ask();
    return;
  }

  try {
    const res = await runWorker(opts);
    console.log(`\n${C.bold}${C.cyan}=== DONE in ${res.turns} turns (${res.status || (res.finished ? 'done' : 'error')}) ===${C.reset}`);
    process.exitCode = res.finished ? 0 : 1;
  } catch (err) {
    console.error(`${C.yellow}[RECOVERED ERROR] ${err.message}${C.reset}`);
    console.log(`Worker stopped gracefully after encountering an unexpected error (${err.message}). Next step: inspect partial edits on disk and re-run verification.`);
    process.exitCode = 1;
  } finally {
    // Prevent stray ref'd sockets/handles from stalling a finished worker until the 8-minute kill timer
    setTimeout(() => process.exit(process.exitCode || 0), 250).unref();
  }
}

module.exports = { parseArgs, runWorker, runFocusedCheck };

if (require.main === module) {
  runCli(process.argv).catch((err) => {
    console.error(err.message || err);
    process.exitCode = 1;
  });
}
