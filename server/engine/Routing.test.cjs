const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { classifyTask, selectTarget, reasoningProfile, forwardStream } = require('./Routing.cjs');
const { shouldAutoMilestone } = require('./PlanManager.cjs');
const { handleAgentChatStream } = require('../agent-chat.cjs');
const { streamTurn } = require('./LlmClient.cjs');

const nodes = ['main', 'dell', 'laptop'].map((id, i) => ({
  id, host: id, port: 1, online: true, vision: i === 2,
  model: ['workbench-code', 'workbench-review', 'workbench-research'][i],
}));
const user = content => ({ role: 'user', content });
const frame = (delta, finish_reason = 'stop') =>
  'data: ' + JSON.stringify({ choices: [{ delta, finish_reason }] }) + '\n\n';
const answer = frame({ content: 'OK' }) + 'data: [DONE]\n\n';

test('task fit, explicit selection, capability constraints and fallback', () => {
  for (const [text, id] of [['hello', 'laptop'], ['extract IDs from code', 'laptop'],
    ['debug this function', 'dell'], ['plan architecture', 'main'], ['build a script', 'main']]) {
    const task = classifyTask([user(text)]);
    assert.equal(selectTarget(nodes, 'auto', false, { task }).id, id);
  }
  assert.equal(selectTarget(nodes, 'main', false).id, 'main');
  assert.equal(selectTarget(nodes, 'main', true).id, 'laptop');
  assert.throws(() => selectTarget(nodes.map(n => ({ ...n, vision: false })), 'auto', true));
  assert.equal(selectTarget(nodes, 'main', false, { task: 'code', exclude: ['main'] }).id, 'dell');
  assert.equal(selectTarget(nodes.map(n => ({ ...n, toolsSupported: n.id === 'main' })),
    'auto', false, { tools: true, task: 'review' }).id, 'main');
  assert.equal(reasoningProfile(nodes[1], 'review').enabled, true);
  assert.equal(reasoningProfile(nodes[1], 'review', false).enabled, false);
  assert.equal(reasoningProfile(nodes[0], 'complex', undefined, true).enabled, false);
  assert.equal(reasoningProfile(nodes[2], 'chat', true).enabled, true);
});

test('explanation and roadmap requests never auto-execute', () => {
  for (const chatMode of ['agent', 'swarm', 'chat']) {
    for (const text of ['Explain how to build it step by step', 'Show the roadmap', 'How do I implement this in phases?', 'Build it step by step but do not execute']) {
      assert.equal(shouldAutoMilestone(text, null, { chatMode }).autoAdvance, false);
    }
  }
});

async function chat(t, body, respond, hooks = {}) {
  const requests = [], events = [];
  t.mock.method(global, 'fetch', async (_, opts) => {
    requests.push(JSON.parse(opts.body));
    return respond(requests.length);
  });
  const res = Object.assign(new EventEmitter(), {
    setTimeout() {}, writeHead() {}, end() { this.emit('close'); },
    write(s) {
      if (!s.startsWith('event:')) return;
      const [event, data] = s.split('\n');
      events.push({ event: event.slice(7), ...JSON.parse(data.slice(6)) });
    },
  });
  await handleAgentChatStream(res, res, body, {
    defaultWorkspace: __dirname,
    resolveTarget: async (...args) => selectTarget(nodes, ...args),
    hasImageContent: ({ messages }) => messages.some(m => Array.isArray(m.content)),
    ...hooks,
  });
  return { requests, events };
}

test('Agent ignores old images, fails over once, runs a read-only tool and stays on the successful node', async t => {
  const tool = frame({ tool_calls: [{ index: 0, id: 'test', function: {
    name: 'read_file', arguments: '{"path":"missing-routing-test-file"}',
  } }] }, 'tool_calls');
  const { requests, events } = await chat(t, {
    chatMode: 'agent', messages: [user([{ type: 'image_url' }, { type: 'text', text: 'old' }]), user('build a script')],
  }, i => i === 1 ? new Response('busy', { status: 503 }) : new Response(i === 2 ? tool : answer));
  assert.deepEqual(requests.map(r => r.model), ['workbench-code', 'workbench-review', 'workbench-review']);
  assert.equal(requests[0].messages.find(m => m.role === 'user').content, 'old');
  assert.ok(requests[0].tools.some(tool => tool.function.name === 'delegate_node'));
  assert.ok(events.some(e => e.event === 'tool_preparing' && e.chars > 0));
  assert.ok(events.some(e => e.event === 'tool_result'));
  assert.equal(events.at(-1).event, 'done');
  assert.equal(events.at(-1).node, 'dell');
});

const leaked = frame({ content: 'Checking.\n<too' }, null) +
  frame({ content: 'l_call> <function=read> <function/path>PLAN.md</function> </tool_call>' });

test('Chat suppresses streamed tool markup without executing or reporting success', async t => {
  const { events } = await chat(t, { chatMode: 'chat', messages: [user('Read a file')] }, () => new Response(leaked));
  assert.equal(events.at(-1).event, 'error');
  assert.match(events.at(-1).error, /No tool ran/);
  assert.doesNotMatch(JSON.stringify(events), /tool_start|<too|PLAN.md|"done"/);
});

test('Agent retries printed calls only once and never executes the text', async t => {
  const { requests, events } = await chat(t, { chatMode: 'agent', messages: [user('Read a file')] }, () => new Response(leaked));
  assert.equal(requests.length, 2);
  assert.equal(events.at(-1).event, 'error');
  assert.doesNotMatch(JSON.stringify(events), /tool_start|<too|PLAN.md/);
});

test('Agent can recover from malformed output with one real structured call', async t => {
  const tool = frame({ tool_calls: [{ index: 0, id: 'real', function: {
    name: 'read_file', arguments: '{"path":"Routing.cjs"}',
  } }] }, 'tool_calls');
  const { requests, events } = await chat(t, { chatMode: 'agent', messages: [user('Inspect the router')] },
    i => new Response([leaked, tool, answer][i - 1]));
  assert.equal(requests.length, 3);
  assert.deepEqual(events.filter(e => e.event === 'tool_start').map(e => e.id), ['real']);
  assert.equal(events.find(e => e.event === 'tool_result').ok, true);
  assert.equal(events.at(-1).event, 'done');
});

test('quoted examples in code remain readable', async t => {
  const sample = 'Example: \x60<tool_call>\x60';
  const { events } = await chat(t, { chatMode: 'chat', messages: [user('Explain tool syntax')] },
    () => new Response(frame({ content: sample })));
  assert.equal(events.find(e => e.event === 'content').delta, sample);
  assert.equal(events.at(-1).event, 'done');
});

test('Agent delegation reaches the real registry hook and returns the tracked card', async t => {
  let dispatched;
  const tool = frame({ tool_calls: [{ index: 0, id: 'dispatch', function: {
    name: 'delegate_node', arguments: '{"node":"dell","prompt":"Review the tests"}',
  } }] }, 'tool_calls');
  const { events } = await chat(t, { chatMode: 'agent', messages: [user('Review')] },
    () => new Response(tool), { createAndRunCard(spec) {
      dispatched = spec;
      return { ...spec, id: 'review-card', status: 'idle' };
    } });
  assert.equal(dispatched.node, 'dell');
  assert.equal(events.find(e => e.event === 'tool_result').cardId, 'review-card');
  assert.equal(events.at(-1).event, 'done');
});

test('partial output is never replayed, and premature EOF is an error', async t => {
  const result = await chat(t, { chatMode: 'chat', messages: [user('hi')] },
    () => new Response(frame({ content: 'partial' }, null)));
  assert.equal(result.requests.length, 1);
  assert.equal(result.events.at(-1).event, 'error');
});

test('llama.cpp prefills reasoning on Main and Laptop, Dell emits its own opening tag', async t => {
  t.mock.method(global, 'fetch', async url => new Response(frame({
    content: (url.includes('dell') ? '<think>' : '') + 'analysis</think>answer',
  })));
  for (const node of nodes) {
    const result = await streamTurn({ node, enableThinking: true, messages: [user('test')] });
    assert.equal(result.content, 'answer');
    assert.equal(result.reasoning, 'analysis');
  }
});

test('stream errors, missing finish reasons and empty completions fail on client and proxy', async t => {
  let payload;
  t.mock.method(global, 'fetch', async () => new Response(payload));
  for (payload of ['data: {"error":{"message":"failed"}}\n\n', frame({}, 'stop'), frame({ content: 'partial' }, null), 'data: {bad\n\n']) {
    await assert.rejects(streamTurn({ node: nodes[0], messages: [user('test')] }));
    await assert.rejects(forwardStream(new Response(payload).body, () => {}));
  }
  let out = '';
  await forwardStream([Buffer.from(answer.slice(0, 10)), Buffer.from(answer.slice(10))], s => { out += s; });
  assert.equal(out, answer);
});

test('isolated server routes chat and proxy requests and reports interrupted streams', { timeout: 15000 }, async t => {
  const fs = require('node:fs');
  const http = require('node:http');
  const path = require('node:path');
  const { once } = require('node:events');
  const { spawn } = require('node:child_process');
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'distragent-routing-'));
  const dir = path.join(root, 'server');
  fs.cpSync(path.resolve(__dirname, '..'), dir, {
    recursive: true, filter: p => fs.statSync(p).isDirectory() || p.endsWith('.cjs'),
  });
  const servers = [];
  let child;
  t.after(async () => {
    if (child && child.exitCode === null && child.signalCode === null) {
      const closed = once(child, 'close');
      child.kill();
      await closed;
    }
    for (const server of servers) { server.closeAllConnections(); server.close(); }
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  });
  async function listen(handler) {
    const server = http.createServer(handler).listen(0, '127.0.0.1');
    servers.push(server);
    await once(server, 'listening');
    return server;
  }
  let interrupt = false;
  let planning = false;
  const cluster = [];
  for (const n of nodes) {
    const server = await listen((req, res) => {
      req.resume();
      if (req.url === '/slots') return res.end(JSON.stringify([{ is_processing: planning && n.id === 'laptop' }]));
      if (req.url !== '/v1/chat/completions') return res.end('{}');
      if (planning) {
        const tasks = nodes.map(({ id }) => ({ node: id, task: 'Check ' + id, files: [id + '.md'] }));
        return res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ tasks }) } }] }));
      }
      if (n.id === 'main') { res.statusCode = 503; return res.end('busy'); }
      res.setHeader('Content-Type', 'text/event-stream');
      res.end(interrupt ? frame({ content: 'partial' }, null) : answer);
    });
    cluster.push({ ...n, gpu: n.id, host: '127.0.0.1', port: server.address().port });
  }
  const placeholder = await listen();
  const port = placeholder.address().port;
  await new Promise(resolve => placeholder.close(resolve));
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({
    port, nodes: cluster, defaultWorkspace: root, allowLocalhostBypass: true,
  }));
  const dataFile = path.join(root, 'data', 'plans.json');
  const { createPlanManager } = require('./PlanManager.cjs');
  const pm = createPlanManager({ dataFile });
  const plan = pm.create({ cwd: root, cloudManagerEnabled: false, milestones: Array.from({ length: 4 }, () => ({ mode: 'coder' })) });
  const unrelated = pm.create({ cwd: dir, milestones: [{ mode: 'coder' }] });
  child = spawn(process.execPath, [path.join(dir, 'index.cjs')], {
    cwd: root, windowsHide: true, env: { ...process.env, DISTRAGENT_HOST: '127.0.0.1', DISTRAGENT_PORT: String(port) },
  });
  await Promise.race([once(child.stdout, 'data'), once(child, 'exit').then(() => { throw new Error('Test server failed to start'); })]);
  const health = await fetch('http://127.0.0.1:' + port + '/health').then(r => r.json());
  assert.equal(health.routingVersion, 2);
  assert.equal(health.planModeEditing, true);
  assert.equal(health.recoveryVersion, 1);
  const post = (route, text) => fetch('http://127.0.0.1:' + port + route, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chatMode: 'chat', enableCloudManager: false, stream: true, messages: [user(text)] }),
  });
  const command = 'Update the plan so that it uses a swarm.';
  const mismatch = await fetch('http://127.0.0.1:' + port + '/api/chat/stream', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ activePlanId: unrelated.id, messages: [user(command)], enableCloudManager: false }),
  });
  assert.equal(mismatch.status, 409);
  const change = await post('/api/chat/stream', command);
  const responseText = await change.text();
  assert.match(responseText, /event: plan_updated/);
  assert.match(responseText, /"changed":4/);
  assert.doesNotMatch(responseText, /tool_start|plan_created|event: meta/);
  const restored = createPlanManager({ dataFile });
  assert.ok(restored.get(plan.id).milestones.every(m => m.mode === 'swarm' && m.status === 'pending' && !m.cardId));
  assert.equal(restored.get(unrelated.id).milestones[0].mode, 'coder');
  assert.match(await (await post('/api/chat/stream', command)).text(), /"changed":0/);
  const button = await fetch('http://127.0.0.1:' + port + '/api/plans/' + plan.id + '/mode', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: 'coder' }),
  });
  assert.equal((await button.json()).changed, 4);
  const chatResponse = await post('/api/chat/stream', 'hello');
  assert.match(await chatResponse.text(), /event: done\ndata: {"node":"laptop"/);
  const proxy = await post('/v1/chat/completions', 'build a script');
  assert.equal(proxy.headers.get('x-workbench-node'), 'dell');
  assert.equal(await proxy.text(), answer);
  interrupt = true;
  const partial = await post('/v1/chat/completions', 'hello');
  assert.match(await partial.text(), /"error"/);
  // A busy fake Laptop lets the real scheduler prepare all lanes without starting workers.
  planning = true;
  await (await post('/api/chat/stream', command)).text();
  const run = await post('/api/plans/' + plan.id + '/run-next', '');
  const { card } = await run.json();
  assert.equal(card.mode, 'swarm');
  assert.equal(card.requireThree, true);
  let lanes = [];
  for (let i = 0; i < 60; i++) {
    await new Promise(resolve => setTimeout(resolve, 100));
    const cards = JSON.parse(fs.readFileSync(path.join(root, 'data', 'kanban.json'), 'utf8'));
    lanes = cards.filter(c => c.workflowId === card.workflowId && c.lane);
    if (lanes.length === 3) break;
  }
  assert.deepEqual(lanes.map(c => c.lane).sort(), ['dell', 'laptop', 'main']);
  assert.ok(lanes.every(c => c.status === 'idle'));
});

test('27B Pool node takes priority for code/complex/review/workers when online and falls back cleanly when offline', () => {
  const { workerOrder, repairOrder } = require('./WorkerRouting.cjs');
  const pooledNodes = [
    { id: 'pool', host: '127.0.0.1', port: 18083, online: true, vision: false, model: 'workbench-pooled', toolsSupported: true },
    ...nodes,
  ];
  assert.equal(selectTarget(pooledNodes, 'auto', false, { task: 'code' }).id, 'pool');
  assert.equal(selectTarget(pooledNodes, 'auto', false, { task: 'complex' }).id, 'pool');
  assert.equal(selectTarget(pooledNodes, 'auto', false, { task: 'review' }).id, 'pool');
  assert.equal(selectTarget(pooledNodes, 'auto', false, { task: 'chat' }).id, 'laptop');
  assert.equal(selectTarget(pooledNodes, 'auto', true, { task: 'code' }).id, 'laptop');
  assert.equal(reasoningProfile(pooledNodes[0], 'code', true).budget, 4500);

  assert.equal(workerOrder({ prompt: 'Implement the auth router' })[0], 'pool');
  assert.equal(repairOrder(pooledNodes, 'main', false)[0].id, 'pool');

  const poolOffline = pooledNodes.map(n => n.id === 'pool' ? { ...n, online: false } : n);
  assert.equal(selectTarget(poolOffline, 'auto', false, { task: 'code' }).id, 'main');
  assert.equal(repairOrder(poolOffline, 'main', false)[0].id, 'dell');
});
