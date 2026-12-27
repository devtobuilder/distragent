// server/engine/Core.test.cjs — Unit tests for LlmClient.cjs and ToolRegistry.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const {
  createThinkSplitter,
  estimateToolSchemaTokens,
  streamTurn,
} = require('./LlmClient.cjs');

const {
  inspectWorkspaceFacts,
  formatWorkspaceFacts,
  buildToolSet,
  executeTool,
} = require('./ToolRegistry.cjs');

function makeTempDir(prefix = 'distragent-core-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function startMockSseServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        server,
        port: addr.port,
        url: `http://127.0.0.1:${addr.port}/v1/chat/completions`,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

// ============================================================================
// LlmClient tests
// ============================================================================

test('createThinkSplitter handles chunked <think> tags across arbitrary chunk boundaries', () => {
  const thinkChunks = [];
  const contentChunks = [];
  const splitter = createThinkSplitter(
    (t) => thinkChunks.push(t),
    (c) => contentChunks.push(c),
  );

  const chunks = ['Hel', 'lo ', '<th', 'ink>', 'step 1 ', 'step 2', '</th', 'ink>Wor', 'ld!'];
  for (const ch of chunks) splitter.pushContent(ch);
  splitter.flush();

  assert.equal(thinkChunks.join(''), 'step 1 step 2');
  assert.equal(contentChunks.join(''), 'Hello World!');
  // Verify zero mid-word holdback on regular text before any tag prefix
  assert.equal(contentChunks[0], 'Hel');
  assert.equal(contentChunks[1], 'lo ');
});

test('createThinkSplitter handles false-positive "<" prefix and flushes dangling text', () => {
  const thinkChunks = [];
  const contentChunks = [];
  const splitter = createThinkSplitter(
    (t) => thinkChunks.push(t),
    (c) => contentChunks.push(c),
  );

  splitter.pushContent('a < b and <ti');
  splitter.pushContent('tle>ok');
  splitter.flush();

  assert.equal(thinkChunks.join(''), '');
  assert.equal(contentChunks.join(''), 'a < b and <title>ok');
});

test('estimateToolSchemaTokens returns 0 for empty tools and conservative estimate for non-empty', () => {
  assert.equal(estimateToolSchemaTokens([]), 0);
  assert.equal(estimateToolSchemaTokens(null), 0);
  const sampleTools = [
    { type: 'function', function: { name: 'read_file', parameters: { type: 'object', properties: { path: { type: 'string' } } } } },
  ];
  const expected = Math.ceil(JSON.stringify(sampleTools).length / 2.6) + 250;
  assert.equal(estimateToolSchemaTokens(sampleTools), expected);
});

test('streamTurn streams reasoning, content, and validates valid + broken tool calls', async () => {
  let receivedBody = null;
  const mock = await startMockSseServer((req, res) => {
    let raw = '';
    req.on('data', (d) => { raw += d; });
    req.on('end', () => {
      receivedBody = JSON.parse(raw);
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const frames = [
        { choices: [{ delta: { reasoning_content: 'Plan: ' } }] },
        { choices: [{ delta: { content: '<think>check</think>Done.' } }] },
        { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: 'read_file', arguments: '{"path":' } }] } }] },
        { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"a.js"}' } }] } }] },
        { choices: [{ delta: { tool_calls: [{ index: 1, id: 'call_2', function: { name: 'edit_file', arguments: '{"path": "broken' } }] }, finish_reason: 'tool_calls' }] },
      ];
      for (const f of frames) res.write(`data: ${JSON.stringify(f)}\n\n`);
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });

  try {
    const thinks = [];
    const contents = [];
    const toolDeltas = [];
    const messages = [{ role: 'user', content: 'hi' }];
    const tools = [{ type: 'function', function: { name: 'read_file', parameters: { type: 'object', properties: {} } } }];

    const result = await streamTurn({
      node: { key: 'main', host: '127.0.0.1', port: mock.port, model: 'workbench-code' },
      messages,
      tools,
      enableThinking: true,
      onThink: (d) => thinks.push(d),
      onContent: (d) => contents.push(d),
      onToolDelta: (td) => toolDeltas.push(td),
    });

    assert.equal(receivedBody.stream, true);
    assert.equal(receivedBody.repeat_penalty, 1.05);
    assert.deepEqual(receivedBody.chat_template_kwargs, { enable_thinking: true });
    assert.equal(receivedBody.tool_choice, 'auto');

    assert.equal(result.reasoning, 'Plan: check');
    assert.equal(result.content, 'Done.');
    assert.equal(thinks.join(''), 'Plan: check');
    assert.equal(contents.join(''), 'Done.');
    assert.ok(toolDeltas.length >= 2);
    assert.equal(result.thinkCapped, false);
    assert.equal(result.finishReason, 'tool_calls');
    assert.equal(result.validToolCalls.length, 1);
    assert.deepEqual(result.validToolCalls[0].parsed, { path: 'a.js' });
    assert.equal(result.validToolCalls[0].cleanJson, '{"path":"a.js"}');
    assert.equal(result.brokenToolCalls.length, 1);
    assert.equal(result.brokenToolCalls[0].tc.name, 'edit_file');
    assert.equal(result.stats.nodeKey, 'main');
    assert.ok(result.stats.chunks >= 4);
  } finally {
    await mock.close();
  }
});

test('streamTurn enforces thinkBudgetChars when enableThinking is true and aborts cleanly', async () => {
  const mock = await startMockSseServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    let count = 0;
    const iv = setInterval(() => {
      count++;
      if (res.writableEnded || count > 20) {
        clearInterval(iv);
        res.end();
        return;
      }
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: '1234567890' } }] })}\n\n`);
    }, 5);
    req.on('close', () => clearInterval(iv));
  });

  try {
    const result = await streamTurn({
      routerUrl: mock.url,
      messages: [{ role: 'user', content: 'think deeply' }],
      enableThinking: true,
      thinkBudgetChars: 25,
    });
    assert.equal(result.thinkCapped, true);
    assert.equal(result.finishReason, 'think_capped');
    assert.ok(result.reasoning.length >= 25);
    assert.equal(result.content, '');
  } finally {
    await mock.close();
  }
});

test('streamTurn retries on HTTP 400 context overflow with aggressive compaction and on 5xx with pickAlternateNode', async () => {
  let attempts = 0;
  let compactedCalls = 0;
  const mock1 = await startMockSseServer((req, res) => {
    attempts++;
    if (attempts === 1) {
      res.writeHead(400, { 'Content-Type': 'text/plain' });
      res.end('request exceeds the available context size');
      return;
    }
    res.writeHead(503, { 'Content-Type': 'text/plain' });
    res.end('node overloaded');
  });

  const mock2 = await startMockSseServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Recovered!' }, finish_reason: 'stop' }] })}\n\n`);
    res.write('data: [DONE]\n\n');
    res.end();
  });

  try {
    const messages = [
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'task' },
      { role: 'assistant', content: 'x'.repeat(2000) },
      { role: 'user', content: 'continue' },
    ];
    let switched = false;
    const result = await streamTurn({
      node: { key: 'main', host: '127.0.0.1', port: mock1.port, model: 'workbench-code' },
      messages,
      totalTimeoutMs: 5000,
      onCompact: () => { compactedCalls++; },
      pickAlternateNode: () => {
        switched = true;
        return { key: 'dell', host: '127.0.0.1', port: mock2.port, model: 'workbench-review' };
      },
    });
    assert.equal(compactedCalls, 1);
    assert.equal(switched, true);
    assert.equal(result.content, 'Recovered!');
    assert.equal(result.stats.nodeKey, 'dell');
  } finally {
    await mock1.close();
    await mock2.close();
  }
});

// ============================================================================
// ToolRegistry tests
// ============================================================================

test('inspectWorkspaceFacts detects non-git dir, filters long-running scripts, and detects configs', () => {
  const tmp = makeTempDir();
  try {
    fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({
      name: 'demo-app',
      scripts: {
        dev: 'vite',
        preview: 'vite preview',
        start: 'node server.js',
        serve: 'python -m http.server 8080',
        watch: 'tsc -w',
        storybook: 'storybook dev -p 6006',
        customVite: 'vite --port 5173',
        build: 'vite build',
        'test:unit': 'vitest run',
        verify: 'node verify.cjs',
      },
    }, null, 2));
    fs.writeFileSync(path.join(tmp, 'tsconfig.json'), '{}');
    fs.writeFileSync(path.join(tmp, 'vitest.config.ts'), 'export default {};');

    const facts = inspectWorkspaceFacts(tmp);
    assert.equal(facts.isGitRepo, false);
    assert.equal(facts.hasPackageJson, true);
    assert.equal(facts.hasTsConfig, true);
    assert.equal(facts.hasVitest, true);
    assert.equal(facts.hasPlaywright, false);
    assert.deepEqual(facts.runnableScripts, ['build', 'test:unit', 'verify']);

    fs.mkdirSync(path.join(tmp, 'src'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'src', 'existing.ts'), 'export const ok = true;\n');
    const header = formatWorkspaceFacts(facts, ['src/existing.ts', 'src/app.ts']);
    assert.match(header, /Not a git repository \(do not run git commands\)/);
    assert.match(header, /build, test:unit, verify/);
    assert.match(header, /src\/existing\.ts \[exists\]/);
    assert.match(header, /src\/app\.ts \[NEW — create with write_file\]/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('buildToolSet keeps worker-code compact (<= 14 tools) with exact run_script enum and completion tools', () => {
  const tmp = makeTempDir();
  try {
    fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({
      name: 'worker-test',
      scripts: {
        dev: 'vite',
        build: 'vite build',
        'test:unit': 'node --test',
        verify: 'node verify.cjs',
      },
    }));

    const facts = inspectWorkspaceFacts(tmp);
    const workerTools = buildToolSet({ cwd: tmp, role: 'worker-code', facts });
    const names = workerTools.map((t) => t.function.name);

    assert.ok(workerTools.length <= 14, `Expected <= 14 tools for worker-code, got ${workerTools.length}: ${names.join(', ')}`);
    assert.ok(names.includes('complete_task'));
    assert.ok(names.includes('report_blocked'));
    assert.ok(names.includes('run_script'));
    assert.ok(names.includes('search_code'));
    assert.ok(names.includes('edit_file'));
    assert.ok(!names.includes('save_skill'));
    assert.ok(!names.includes('git_diff'));
    assert.ok(!names.includes('vision_inspect'));

    const runScriptTool = workerTools.find((t) => t.function.name === 'run_script');
    assert.deepEqual(runScriptTool.function.parameters.properties.script.enum, ['build', 'test:unit', 'verify']);

    const reportBlockedTool = workerTools.find((t) => t.function.name === 'report_blocked');
    assert.deepEqual(
      reportBlockedTool.function.parameters.properties.blockerType.enum,
      ['missing_file', 'ownership_conflict', 'environment', 'contradictory_spec', 'other'],
    );

    // Non-git chat with delegation should omit git_diff; git repo should include git_diff
    const chatNoGit = buildToolSet({ cwd: tmp, role: 'chat', allowDelegation: true, allowCompletion: false, facts });
    assert.ok(!chatNoGit.some((t) => t.function.name === 'git_diff'));
    assert.ok(chatNoGit.some((t) => t.function.name === 'save_skill'));
    assert.ok(chatNoGit.some((t) => t.function.name === 'vision_inspect'));
    assert.ok(chatNoGit.some((t) => t.function.name === 'delegate_node'));

    const qaTools = buildToolSet({ cwd: tmp, role: 'worker-qa', allowBrowser: true, facts });
    assert.ok(qaTools.some((t) => t.function.name === 'vision_inspect'));
    assert.ok(qaTools.some((t) => t.function.name === 'browser_open'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('executeTool supports edit_file (oldText + old_text + patch_file alias), enforces allowedFiles, and tracks mutations', async () => {
  const tmp = makeTempDir();
  try {
    fs.mkdirSync(path.join(tmp, 'src'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'src', 'owned.js'), 'const a = 1;\nconst b = 2;\n', 'utf8');
    fs.writeFileSync(path.join(tmp, 'src', 'other.js'), 'const x = 10;\n', 'utf8');

    const ctx = { allowedFiles: ['src/owned.js'] };

    // 1. Canonical oldText / newText
    const r1 = await executeTool('edit_file', {
      path: 'src/owned.js',
      oldText: 'const a = 1;',
      newText: 'const a = 100;',
    }, tmp, ctx);
    assert.equal(r1.ok, true);
    assert.equal(r1.mutatedPath, 'src/owned.js');
    assert.ok(ctx.editedPaths instanceof Set && ctx.editedPaths.has('src/owned.js'));
    assert.equal(ctx.mutatedFiles, 1);

    // 2. Legacy old_text / new_text alias via patch_file alias
    const r2 = await executeTool('patch_file', {
      path: 'src/owned.js',
      old_text: 'const b = 2;',
      new_text: 'const b = 200;',
    }, tmp, ctx);
    assert.equal(r2.ok, true);
    assert.equal(ctx.mutatedFiles, 2);
    assert.equal(fs.readFileSync(path.join(tmp, 'src', 'owned.js'), 'utf8'), 'const a = 100;\nconst b = 200;\n');

    // 3. Blocked edit on non-owned file
    const r3 = await executeTool('edit_file', {
      path: 'src/other.js',
      oldText: 'const x = 10;',
      newText: 'const x = 99;',
    }, tmp, ctx);
    assert.equal(r3.ok, false);
    assert.match(r3.output, /BLOCKED/i);
    assert.equal(fs.readFileSync(path.join(tmp, 'src', 'other.js'), 'utf8'), 'const x = 10;\n');

    // 4. Blocked write_file on non-owned file
    const r4 = await executeTool('write_file', {
      path: 'src/other.js',
      content: 'overwritten',
    }, tmp, ctx);
    assert.equal(r4.ok, false);
    assert.match(r4.output, /BLOCKED/i);

    // 5. Case-insensitive allowedFiles check on Windows
    if (process.platform === 'win32') {
      const rWin = await executeTool('edit_file', {
        path: 'SRC/OWNED.JS',
        oldText: 'const b = 200;',
        newText: 'const b = 300;',
      }, tmp, ctx);
      assert.equal(rWin.ok, true);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('executeTool blocks git in non-git dir, Unix pipes, http.server, backgrounding, and dev servers in run_cmd', async () => {
  const tmp = makeTempDir();
  try {
    const facts = inspectWorkspaceFacts(tmp);

    const gitRes = await executeTool('run_cmd', { command: 'git status' }, tmp, { facts });
    assert.equal(gitRes.ok, false);
    assert.match(gitRes.output, /Not a git repository/i);

    const pipeRes = await executeTool('run_cmd', { command: 'node -v | head -n 1' }, tmp, { facts });
    assert.equal(pipeRes.ok, false);
    assert.match(pipeRes.output, /Unix/i);

    const httpRes = await executeTool('run_cmd', { command: 'python -m http.server 8000' }, tmp, { facts });
    assert.equal(httpRes.ok, false);
    assert.match(httpRes.output, /http\.server/i);

    const bgRes = await executeTool('run_cmd', { command: 'node -e "setTimeout(()=>{}, 1000)" &' }, tmp, { facts });
    assert.equal(bgRes.ok, false);
    assert.match(bgRes.output, /Backgrounding/i);

    const devRes = await executeTool('run_cmd', { command: 'npm run dev' }, tmp, { facts });
    assert.equal(devRes.ok, false);
    assert.match(devRes.output, /dev servers/i);

    const viteRes = await executeTool('run_cmd', { command: 'npx vite --port 5173' }, tmp, { facts });
    assert.equal(viteRes.ok, false);
    assert.match(viteRes.output, /dev servers/i);

    const wtRes = await executeTool('run_cmd', { command: 'dir .wb-worktrees' }, tmp, { facts });
    assert.equal(wtRes.ok, false);
    assert.match(wtRes.output, /\.wb-worktrees/i);

    const cdRes = await executeTool('run_cmd', { command: 'cd /d C:\\Windows && dir' }, tmp, { facts });
    assert.equal(cdRes.ok, false);
    assert.match(cdRes.output, /escape your workspace/i);

    const wtDir = path.join(tmp, '.wb-worktrees', 'main-abc123');
    fs.mkdirSync(wtDir, { recursive: true });
    const wtFacts = inspectWorkspaceFacts(wtDir);
    const parentSnooping = await executeTool('run_cmd', { command: `dir "${tmp}"` }, wtDir, { facts: wtFacts });
    assert.equal(parentSnooping.ok, false);
    assert.match(parentSnooping.output, /parent project folder/i);

    // Valid finite command still works
    const okRes = await executeTool('run_cmd', { command: 'node -e "console.log(42)"' }, tmp, { facts });
    assert.equal(okRes.ok, true);
    assert.match(okRes.output, /42/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('executeTool supports complete_task, report_blocked, search_code aliases, and run_script', async () => {
  const tmp = makeTempDir();
  try {
    fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({
      name: 'script-test',
      scripts: {
        dev: 'vite',
        check: 'node -e "console.log(\'CHECK_OK\')"',
      },
    }));
    fs.writeFileSync(path.join(tmp, 'hello.js'), 'const greeting = "hello world";\n', 'utf8');

    const compRes = await executeTool('complete_task', {
      summary: 'Implemented feature X and ran tests.',
      filesChanged: ['hello.js'],
    }, tmp);
    assert.equal(compRes.ok, true);
    assert.deepEqual(compRes.completion, {
      summary: 'Implemented feature X and ran tests.',
      filesChanged: ['hello.js'],
    });

    const blockRes = await executeTool('report_blocked', {
      reason: 'Need edit access to package.json',
      blockerType: 'ownership_conflict',
    }, tmp);
    assert.equal(blockRes.ok, true);
    assert.deepEqual(blockRes.blocked, {
      reason: 'Need edit access to package.json',
      blockerType: 'ownership_conflict',
    });

    // search_code single file + legacy grep_file alias
    const s1 = await executeTool('search_code', { query: 'greeting', path: 'hello.js' }, tmp);
    assert.equal(s1.ok, true);
    assert.match(s1.output, /hello\.js:1:/);

    const s2 = await executeTool('grep_file', { pattern: 'hello world', path: 'hello.js' }, tmp);
    assert.equal(s2.ok, true);
    assert.match(s2.output, /hello\.js:1:/);

    // run_script allowed vs disallowed
    const badScript = await executeTool('run_script', { script: 'dev' }, tmp);
    assert.equal(badScript.ok, false);
    assert.match(badScript.output, /BLOCKED/i);

    const goodScript = await executeTool('run_script', { script: 'check' }, tmp);
    assert.equal(goodScript.ok, true);
    assert.match(goodScript.output, /CHECK_OK/);
    assert.equal(goodScript.checkResult.ok, true);
    assert.equal(goodScript.checkResult.command, 'npm run check');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('buildToolSet gates ask_manager behind allowCloudManager and excludes it for chat role', () => {
  const tmp = makeTempDir();
  try {
    const facts = inspectWorkspaceFacts(tmp);

    const defaultWorker = buildToolSet({ cwd: tmp, role: 'worker-code', facts });
    assert.ok(!defaultWorker.some((t) => t.function.name === 'ask_manager'));

    const enabledWorker = buildToolSet({ cwd: tmp, role: 'worker-code', allowCloudManager: true, facts });
    const askTool = enabledWorker.find((t) => t.function.name === 'ask_manager');
    assert.ok(askTool, 'ask_manager should be included when allowCloudManager is true');
    assert.deepEqual(askTool.function.parameters.required, ['question']);

    const chatTools = buildToolSet({ cwd: tmp, role: 'chat', allowCloudManager: true, allowCompletion: false, facts });
    assert.ok(!chatTools.some((t) => t.function.name === 'ask_manager'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('executeTool ask_manager enforces stuckForManager gate and 1-call per-lane cap against mock HTTP server', async () => {
  const tmp = makeTempDir();
  let requestCount = 0;
  let lastReq = null;

  const mock = await startMockSseServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      requestCount++;
      lastReq = {
        method: req.method,
        url: req.url,
        token: req.headers['x-distragent-internal-token'],
        body: JSON.parse(raw || '{}'),
      };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        ok: true,
        manager: 'Gemini Neon',
        advice: 'Stop editing verify.cjs; call complete_task so the coordinator merges _auth.js first.',
      }));
    });
  });

  try {
    const ctx = {
      stuckForManager: false,
      managerCalls: 0,
      maxManagerCalls: 1,
      routerUrl: `http://127.0.0.1:${mock.port}`,
      internalToken: 'secret-internal-token',
      cardId: 'card_test_123',
      workflowId: 'wf_test_456',
    };

    // 1. Blocked before stuckForManager is unlocked
    const earlyRes = await executeTool('ask_manager', {
      question: 'Can you help me immediately?',
      errorSummary: 'none yet',
    }, tmp, ctx);
    assert.equal(earlyRes.ok, false);
    assert.match(earlyRes.output, /BLOCKED: Try solving locally first/i);
    assert.equal(requestCount, 0);
    assert.equal(ctx.managerCalls, 0);

    // 2. Unlock stuckForManager -> 1st call succeeds
    ctx.stuckForManager = true;
    const firstRes = await executeTool('ask_manager', {
      question: 'verify.cjs fails because _auth.js is missing in my isolated lane.',
      errorSummary: 'Cannot find module ./_auth.js',
    }, tmp, ctx);
    assert.equal(firstRes.ok, true);
    assert.match(firstRes.output, /^\[CLOUD MANAGER ADVICE \(Gemini Neon\)\]:\n/);
    assert.match(firstRes.output, /call complete_task/i);
    assert.equal(requestCount, 1);
    assert.equal(ctx.managerCalls, 1);
    assert.equal(lastReq.method, 'POST');
    assert.equal(lastReq.url, '/api/manager/worker-ask');
    assert.equal(lastReq.token, 'secret-internal-token');
    assert.equal(lastReq.body.question, 'verify.cjs fails because _auth.js is missing in my isolated lane.');
    assert.equal(lastReq.body.context, 'Cannot find module ./_auth.js');
    assert.equal(lastReq.body.cwd, path.resolve(tmp));
    assert.equal(lastReq.body.cardId, 'card_test_123');
    assert.equal(lastReq.body.workflowId, 'wf_test_456');

    // 3. 2nd call is blocked by maxManagerCalls = 1
    const secondRes = await executeTool('ask_manager', {
      question: 'One more quick question?',
    }, tmp, ctx);
    assert.equal(secondRes.ok, false);
    assert.match(secondRes.output, /BLOCKED: ask_manager limit reached/i);
    assert.equal(requestCount, 1);
    assert.equal(ctx.managerCalls, 1);
  } finally {
    await mock.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('streamTurn retries on same node when pickAlternateNode returns null and preserves earlier valid tool calls on length', async () => {
  let hits = 0;
  const mock = await startMockSseServer((req, res) => {
    hits++;
    if (hits === 1) {
      res.writeHead(503, { 'Content-Type': 'text/plain' });
      res.end('temporarily busy');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const frames = [
      { choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'read_file', arguments: '{"path":"a.js"}' } }] } }] },
      // Repeated full name chunk must NOT duplicate into read_fileread_file
      { choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'read_file', arguments: '' } }] } }] },
      { choices: [{ delta: { tool_calls: [{ index: 1, id: 'c2', function: { name: 'edit_file', arguments: '{"path":"trunc' } }] }, finish_reason: 'length' }] },
    ];
    for (const f of frames) res.write(`data: ${JSON.stringify(f)}\n\n`);
    res.write('data: [DONE]\n\n');
    res.end();
  });

  try {
    const result = await streamTurn({
      node: { key: 'main', host: '127.0.0.1', port: mock.port, model: 'workbench-code' },
      messages: [{ role: 'user', content: 'check' }],
      totalTimeoutMs: 5000,
      pickAlternateNode: () => null,
    });
    assert.equal(hits, 2);
    assert.equal(result.validToolCalls.length, 1);
    assert.equal(result.validToolCalls[0].tc.name, 'read_file');
    assert.deepEqual(result.validToolCalls[0].parsed, { path: 'a.js' });
    assert.equal(result.brokenToolCalls.length, 1);
    assert.equal(result.brokenToolCalls[0].tc.name, 'edit_file');
  } finally {
    await mock.close();
  }
});

test('executeTool refreshes workspace facts after writing package.json and Recovery ignores relative imports', async () => {
  const { diagnose } = require('./Recovery.cjs');
  const tmp = makeTempDir();
  try {
    const ctx = { facts: inspectWorkspaceFacts(tmp) };
    assert.deepEqual(ctx.facts.runnableScripts, []);

    const wRes = await executeTool('write_file', {
      path: 'package.json',
      content: JSON.stringify({ name: 'fresh', scripts: { check: 'node -e "console.log(123)"' } }),
    }, tmp, ctx);
    assert.equal(wRes.ok, true);
    assert.deepEqual(ctx.facts.runnableScripts, ['check']);

    const sRes = await executeTool('run_script', { script: 'check' }, tmp, ctx);
    assert.equal(sRes.ok, true);
    assert.match(sRes.output, /123/);

    const diag = diagnose(tmp, { summary: 'Failed', details: "Error: Cannot find module './missing.js'" });
    assert.notEqual(diag.category, 'dependency');
    assert.notEqual(diag.tool, '.');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('worktree own-cwd cd commands are allowed while parent/sibling worktree access stays blocked, and isolatedLane hides cross-lane verification tools', async () => {
  const { forwardStream } = require('./Routing.cjs');
  const tmp = makeTempDir();
  try {
    fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ name: 'wt-test', scripts: { test: 'node --test' } }));
    const wtDir = path.join(tmp, '.wb-worktrees', 'main-self');
    fs.mkdirSync(wtDir, { recursive: true });
    const wtFacts = inspectWorkspaceFacts(wtDir);

    // Worker referencing its OWN worktree cwd must succeed
    const ownCmd = await executeTool('run_cmd', { command: `cd "${wtDir}" && node -e "console.log(99)"` }, wtDir, { facts: wtFacts });
    assert.equal(ownCmd.ok, true);
    assert.match(ownCmd.output, /99/);

    // Referencing sibling worktree or parent dir must stay blocked
    const siblingCmd = await executeTool('run_cmd', { command: `dir "${path.join(tmp, '.wb-worktrees', 'dell-other')}"` }, wtDir, { facts: wtFacts });
    assert.equal(siblingCmd.ok, false);
    assert.match(siblingCmd.output, /\.wb-worktrees/i);

    const gnuTimeout = await executeTool('run_cmd', { command: 'timeout 20 node -v' }, tmp, { facts: inspectWorkspaceFacts(tmp) });
    assert.equal(gnuTimeout.ok, false);
    assert.match(gnuTimeout.output, /GNU timeout/i);

    const wranglerDev = await executeTool('run_cmd', { command: 'npx wrangler dev --local' }, tmp, { facts: inspectWorkspaceFacts(tmp) });
    assert.equal(wranglerDev.ok, false);
    assert.match(wranglerDev.output, /Foreground dev servers/i);

    // isolatedLane: true hides full-repo verify_project and run_script
    const isolatedTools = buildToolSet({ cwd: tmp, role: 'worker-code', isolatedLane: true, facts: inspectWorkspaceFacts(tmp) });
    const isolatedNames = isolatedTools.map(t => t.function.name);
    assert.ok(!isolatedNames.includes('verify_project'));
    assert.ok(!isolatedNames.includes('run_script'));
    assert.ok(!isolatedNames.includes('install_tool'));

    // forwardStream accepts reasoning_content-only turns hitting finish_reason: 'length'
    const thinkOnly = 'data: ' + JSON.stringify({ choices: [{ delta: { reasoning_content: 'thinking...' }, finish_reason: 'length' }] }) + '\n\ndata: [DONE]\n\n';
    let forwarded = '';
    await forwardStream([Buffer.from(thinkOnly)], s => { forwarded += s; });
    assert.match(forwarded, /thinking\.\.\./);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('streamTurn enforces proseBudgetChars when tools are active and model rambles without calling a tool', async () => {
  const mock = await startMockSseServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    let count = 0;
    const iv = setInterval(() => {
      count++;
      if (res.writableEnded || count > 25) {
        clearInterval(iv);
        res.end();
        return;
      }
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'rambling-monologue-' } }] })}\n\n`);
    }, 5);
    req.on('close', () => clearInterval(iv));
  });

  try {
    const tools = [{ type: 'function', function: { name: 'edit_file', parameters: { type: 'object', properties: {} } } }];
    const result = await streamTurn({
      routerUrl: mock.url,
      messages: [{ role: 'user', content: 'fix it' }],
      tools,
      enableThinking: false,
      proseBudgetChars: 50,
    });
    assert.equal(result.thinkCapped, true);
    assert.equal(result.finishReason, 'think_capped');
    assert.ok(result.content.length >= 50 && result.content.length < 200);
  } finally {
    await mock.close();
  }
});

test('coder role gets vision_inspect and scratch/debug scripts are no longer artificially blocked', async () => {
  const tmp = makeTempDir();
  try {
    const facts = inspectWorkspaceFacts(tmp);
    const coderTools = buildToolSet({ cwd: tmp, role: 'coder', allowBrowser: true, allowCreative: true, facts });
    const names = coderTools.map((t) => t.function.name);
    assert.ok(names.includes('vision_inspect'), 'coder role should include vision_inspect');
    assert.ok(names.includes('browser_open'), 'coder role with allowBrowser should include browser_open');

    const w1 = await executeTool('write_file', { path: '_diag_check.cjs', content: 'console.log(1);\n' }, tmp, { facts });
    assert.equal(w1.ok, true);
    const e1 = await executeTool('edit_file', { path: '_diag_check.cjs', oldText: 'console.log(1);', newText: 'console.log(2);' }, tmp, { facts });
    assert.equal(e1.ok, true);
    assert.match(fs.readFileSync(path.join(tmp, '_diag_check.cjs'), 'utf8'), /console\.log\(2\)/);

    // Chat role with allowDelegation exposes create_plan tool for autonomous self-planning
    const chatTools = buildToolSet({ cwd: tmp, role: 'chat', allowDelegation: true, allowCompletion: false, facts });
    assert.ok(chatTools.some((t) => t.function.name === 'create_plan'), 'chat agent should have create_plan tool');
    let calledGoal = null;
    const planRes = await executeTool('create_plan', { goal: 'Build full-stack Cloudflare portfolio', autoAdvance: true }, tmp, {
      facts,
      createAndStartPlan: async ({ goal }) => {
        calledGoal = goal;
        return { plan: { id: 'plan_1', title: 'Portfolio', milestones: [{ title: 'Backend' }], autoAdvance: true }, card: { id: 'card_1' } };
      },
    });
    assert.equal(planRes.ok, true);
    assert.equal(calledGoal, 'Build full-stack Cloudflare portfolio');
    assert.equal(planRes.cardId, 'card_1');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
