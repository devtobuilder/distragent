const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createWorkflowController } = require('./Workflow.cjs');
const { createWorkerWorktree, mergeWorkerWorktree } = require('./Repo-Map.cjs');
const { compactMessagesInPlace } = require('./Context-Compactor.cjs');
const { swarmRequest } = require('./Workflow-Request.cjs');
const { readProjectContext, refreshProjectContext } = require('./Project-Context.cjs');

function fixture(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'distragent-workflow-test-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const cards = [];
  const options = {
    listCards: () => cards,
    createCard(spec) {
      const card = { id: String(cards.length + 1), title: 'Worker task', cwd, mode: 'coder', status: 'idle', ...spec };
      cards.unshift(card);
      return card;
    },
    runCard(card, node) {
      card.status = 'running';
      card.nodes = [node];
      return true;
    },
    save() {},
    publish() {},
    verify: async () => ({ ok: true, kind: 'test', summary: 'Project checks passed' }),
    getNodes: async () => ['main', 'dell', 'laptop'].map(id => ({ id, busy: false })),
  };
  return { cards, cwd, options, controller: createWorkflowController(options) };
}

test('automatic work selects eligible idle workers and bounds extraction', async t => {
  for (const [prompt, expected] of [
    ['Implement a parser', 'main'], ['Plan the migration', 'main'], ['Review this diff', 'dell'],
    ['Debug failing tests', 'dell'], ['Extract fields from invoice.txt', 'laptop'],
    ['Extract fields and update the database', 'main'], ['Summarize ' + 'x'.repeat(1300), 'main'],
  ]) {
    const { controller } = fixture(t);
    const recorder = controller.recorder(prompt);
    const card = recorder.create({ prompt, node: 'auto' });
    recorder.seal();
    await controller.tick();
    assert.deepEqual(card.nodes, [expected]);
  }
});

test('generated laptop assignments stay bounded, explicit plans retain their pins', async t => {
  const { cwd } = fixture(t);
  const { generatePlan, validatePlan } = require('./Workbench-CLI.cjs');
  const task = { node: 'laptop', task: 'Inspect', files: ['verify.cjs'], thinking: true };
  t.mock.method(global, 'fetch', async () => ({ ok: true, json: async () => ({
    choices: [{ message: { content: JSON.stringify({ tasks: [task] }) } }],
  }) }));
  assert.equal(validatePlan({ tasks: [task] }, cwd).tasks[0].node, 'laptop');
  await assert.rejects(generatePlan('Test', cwd), /Main or Dell/);
  task.files = ['summary.md'];
  assert.equal((await generatePlan('Test', cwd)).tasks[0].thinking, false);
});

test('automatic scheduling skips workers without tools or with occupied slots', async t => {
  const { options } = fixture(t);
  options.getNodes = async () => [{ id: 'laptop', toolsSupported: false }, { id: 'dell', busy: true }, { id: 'main' }];
  const controller = createWorkflowController(options);
  const recorder = controller.recorder('Extract fields');
  const card = recorder.create({ prompt: 'Extract fields' });
  recorder.seal();
  await controller.tick();
  assert.deepEqual(card.nodes, ['main']);
});

test('repairs wait for eligible capacity, keep verification and change worker on stagnation', async t => {
  const { cards, options } = fixture(t);
  let checks = 0;
  let nodes = [{ id: 'main' }, { id: 'laptop' }];
  options.getNodes = async () => nodes;
  options.verify = async () => {
    checks++;
    return { ok: false, kind: 'test', summary: 'same failure' };
  };
  const controller = createWorkflowController(options);
  const recorder = controller.recorder('Repair');
  const root = recorder.create({ node: 'main' });
  recorder.seal();
  await controller.tick();
  root.status = 'done';
  nodes = [{ id: 'laptop' }];
  await controller.tick();
  assert.equal(root.workflow.status, 'waiting');
  nodes.push({ id: 'main', busy: true }, { id: 'dell' });
  await controller.tick();
  await controller.tick();
  assert.equal(checks, 1);
  assert.deepEqual(cards[0].nodes, ['dell']);
  cards[0].status = 'failed';
  cards[0].failureReason = '[stagnated]';
  nodes[1].busy = false;
  await controller.tick();
  await controller.tick();
  assert.deepEqual(cards[0].nodes, ['main']);
});

test('guard recovery recommends available checks without running a rejected probe', async t => {
  const { cwd } = fixture(t);
  const { executeTool, blockedRecovery } = require('./ToolRegistry.cjs');
  const result = await executeTool('run_cmd', { command: 'node -e "' + 'x'.repeat(610) + '"' }, cwd, {});
  assert.equal(result.ok, false);
  assert.match(result.output, /^BLOCKED:/);
  assert.equal(result.checkResult, undefined);
  const facts = { runnableScripts: ['test'] };
  assert.match(blockedRecovery(result.output, facts), /run_script.*test/);
  assert.match(blockedRecovery(result.output, facts, true), /owned JavaScript/);
  assert.match(blockedRecovery(result.output, {}), /verify_project/);
  assert.match(blockedRecovery('BLOCKED: Windows cmd.exe', facts), /search_code/);
  assert.equal(blockedRecovery('OK', facts), '');
});

test('runs three disjoint workers and repairs a failed verification without a client', async t => {
  const { cards, options, controller } = fixture(t);
  let verifications = 0;
  options.verify = async () => ++verifications === 1
    ? { ok: false, kind: 'npm', summary: 'Unit tests failed', details: 'Expected working navigation' }
    : { ok: true, kind: 'npm', summary: 'Unit tests passed' };
  const workflows = createWorkflowController(options);
  const plan = workflows.recorder('Fix navigation');
  const root = plan.create({ node: 'main', files: ['main.ts'] });
  plan.create({ node: 'dell', files: ['roads.ts'] });
  plan.create({ node: 'laptop', files: ['scene.ts'] });
  await controller.tick();
  assert.equal(root.workflow.status, 'collecting');
  plan.seal();
  await workflows.tick();
  assert.deepEqual(cards.map(card => card.nodes[0]).sort(), ['dell', 'laptop', 'main']);
  cards.forEach(card => { card.status = 'done'; });
  await workflows.tick();
  assert.equal(root.workflow.round, 1);
  // Restart with a repair batch written to disk before its cards were created.
  const restarted = createWorkflowController(options);
  restarted.recover();
  await Promise.all([restarted.tick(), restarted.tick()]);
  assert.equal(cards.filter(card => card.workflowRound === 1).length, 1);
  const repair = cards.find(card => card.workflowRound === 1);
  assert.equal(repair.status, 'running');
  repair.status = 'done';
  await restarted.tick();
  assert.equal(root.workflow.status, 'passed');
  assert.equal(verifications, 2);
});

test('waits for a GPU, replays interrupted work and serializes overlapping files', async t => {
  const { cards, options } = fixture(t);
  const online = [];
  options.getNodes = async () => online;
  const workflows = createWorkflowController(options);
  const plan = workflows.recorder('Replay work');
  const root = plan.create({ node: 'main', files: ['same.ts'] });
  const second = plan.create({ node: 'dell', files: ['same.ts'] });
  plan.seal();
  await workflows.tick();
  assert.equal(root.workflow.status, 'waiting');
  assert.equal(root.workflow.round, 0);
  online.push({ id: 'laptop' }, { id: 'dell' });
  await workflows.tick();
  assert.equal(cards.filter(card => card.status === 'running').length, 1);
  const interrupted = cards.find(card => card.status === 'running');
  interrupted.status = 'interrupted';
  workflows.recover();
  await workflows.tick();
  assert.equal(interrupted.status, 'running');
  workflows.pause(root);
  interrupted.status = 'done';
  await workflows.tick();
  assert.equal(root.workflow.status, 'paused');
  assert.ok(workflows.resume(second));
  await workflows.tick();
  assert.equal(cards.filter(card => card.status === 'running').length, 1);
});

test('does not pass when verification passes but an assigned worker failed', async t => {
  const { cards, controller } = fixture(t);
  const plan = controller.recorder('Finish an assigned change');
  const root = plan.create({ node: 'main', files: ['new.ts'], prompt: 'Add the new module' });
  plan.seal();
  await controller.tick();
  root.status = 'failed';
  root.failureReason = 'Context overflow';
  await controller.tick();
  assert.equal(root.workflow.round, 1);
  await controller.tick();
  const retry = cards.find(card => card.objectiveId === root.id);
  assert.equal(retry.prompt, root.prompt);
  retry.status = 'done';
  await controller.tick();
  assert.equal(root.workflow.status, 'passed');
});

test('timing noise does not reset failure counts and the second attempt includes research', async t => {
  const { cards, options } = fixture(t);
  let checks = 0;
  options.verify = async () => ({ ok: false, kind: 'npm', summary: 'npm run test failed',
    details: '✖ test failed (' + (++checks * 11) + '.25ms)\nTypeError: missing binding' });
  options.research = async () => ({ sources: ['https://example.org/reference'], text: 'Verify the binding name.' });
  const workflow = createWorkflowController(options);
  const recorder = workflow.recorder('Correct the binding');
  const root = recorder.create({ node: 'main', cloudManagerEnabled: false });
  recorder.seal();
  await workflow.tick();
  for (let round = 0; round <= 2; round++) {
    const job = cards.find(c => c.workflowRound === round);
    if (round === 2) assert.match(job.prompt, /Verify the binding name/);
    job.status = 'done';
    await workflow.tick();
    await workflow.tick();
  }
  assert.equal(root.workflow.status, 'blocked');
  assert.equal(root.workflow.round, 2);
  assert.equal(root.workflow.sameFailure, 2);
  assert.equal(checks, 3);
  assert.ok(workflow.resume(root));
  await workflow.tick();
  assert.equal(root.workflow.round, 3);
  assert.equal(root.workflow.sameFailure, 0);
});

test('respects the repair budget and allows a blocked workflow to resume', async t => {
  const { cards, options } = fixture(t);
  let failure = 0;
  options.verify = async () => ({ ok: false, kind: 'test', summary: 'Broken invariant', details: 'Distinct failing case ' + (++failure) });
  const workflows = createWorkflowController(options);
  const plan = workflows.recorder('Fix the invariant');
  const root = plan.create({ node: 'main' });
  plan.seal();
  await workflows.tick();
  for (let round = 0; round <= 6; round++) {
    cards.find(card => card.workflowRound === round).status = 'done';
    await workflows.tick();
    await workflows.tick();
  }
  assert.equal(root.workflow.status, 'blocked');
  assert.equal(root.workflow.round, 6);
  assert.ok(workflows.resume(root));
  await workflows.tick();
  assert.equal(root.workflow.round, 7);
});

test('worker isolation preserves binary assets and rejects simultaneous edits', t => {
  const { cwd } = fixture(t);
  const asset = path.join(cwd, 'asset.bin');
  fs.writeFileSync(asset, Buffer.from([0, 128, 255]));
  const first = createWorkerWorktree(cwd, 'main');
  const second = createWorkerWorktree(cwd, 'dell');
  fs.writeFileSync(path.join(first.dir, 'asset.bin'), Buffer.from([255, 0, 150]));
  fs.writeFileSync(path.join(second.dir, 'asset.bin'), Buffer.from([233, 9]));
  fs.writeFileSync(path.join(first.dir, 'unowned.bin'), Buffer.from([0]));
  const merged = mergeWorkerWorktree(cwd, first, ['asset.bin']);
  assert.deepEqual(fs.readFileSync(asset), Buffer.from([255, 0, 150]));
  assert.deepEqual(merged.skipped, ['unowned.bin']);
  assert.throws(() => mergeWorkerWorktree(cwd, second, ['asset.bin']), /Concurrent changes/);
});

test('context recovery drops oversized tool history while preserving the task', () => {
  const messages = [
    { role: 'system', content: 'Project instructions' },
    { role: 'user', content: 'Original assignment' },
    { role: 'assistant', content: 'x'.repeat(120000), tool_calls: [
      { id: 'tool1', function: { name: 'edit_file', arguments: JSON.stringify({ arbitrary: 'y'.repeat(120000) }) } },
    ] },
    { role: 'tool', tool_call_id: 'tool1', content: 'z'.repeat(120000) },
  ];
  const result = compactMessagesInPlace(messages, { targetBudget: 16000, aggressive: true });
  assert.ok(result.afterTokens <= 16000);
  assert.equal(messages[1].content, 'Original assignment');
  assert.ok(!messages.some(message => message.role === 'tool'));
});

test('routes explicit cluster execution without turning questions or quotations into jobs', () => {
  const latest = 'Continue from the files already on disk. Run npm run verify, use Main, Dell, and Laptop to fix the remaining failures, and keep repairing and rechecking until verification passes. Preserve the test assertions.';
  assert.equal(swarmRequest(latest).prompt, latest);
  assert.equal(swarmRequest('/swarm Fix the build').prompt, 'Fix the build');
  assert.equal(swarmRequest('Fix tests', { mode: 'swarm' }).prompt, 'Fix tests');
  assert.equal(swarmRequest('/swarm').prompt, '');
  assert.equal(swarmRequest('How do I use Main, Dell, and Laptop to run a swarm?'), null);
  assert.equal(swarmRequest('Do I have to use Main, Dell, and Laptop?'), null);
  assert.equal(swarmRequest('Explain how to use Main, Dell, and Laptop to run tests.'), null);
  assert.equal(swarmRequest('Explain this:\n> Use Main, Dell, and Laptop to fix tests'), null);
  assert.equal(swarmRequest('Do not use Main, Dell, and Laptop to edit this project.'), null);
  assert.equal(swarmRequest(latest, { delegation: false }), null);
  const continuation = swarmRequest('Proceed.', {
    previousAssistant: 'Let me fix these directly, then dispatch the 3 GPUs for integration and browser QA.',
    previousRequest: 'Continue until I am able to test it as a human.',
  });
  assert.equal(continuation.requireThree, true);
  assert.match(continuation.prompt, /integration and browser QA/);
  assert.equal(swarmRequest('Proceed.', { previousAssistant: 'Main finished verification.' }), null);
});

test('explicit three-worker swarms wait for all named GPU slots', async t => {
  const { options } = fixture(t);
  const nodes = [{ id: 'main' }, { id: 'dell' }];
  options.getNodes = async () => nodes;
  const workflows = createWorkflowController(options);
  const plan = workflows.recorder('Use exactly three nodes');
  const root = plan.create({ mode: 'swarm', requireThree: true });
  plan.seal();
  await workflows.tick();
  assert.equal(root.workflow.status, 'waiting');
  assert.equal(root.status, 'idle');
  nodes.push({ id: 'laptop', busy: true });
  await workflows.tick();
  assert.equal(root.status, 'idle');
  nodes[2].busy = false;
  await workflows.tick();
  assert.equal(root.status, 'running');
});

test('verifies direct chat edits without launching a GPU task and can recheck after a failure', async t => {
  const { options } = fixture(t);
  options.runCard = () => assert.fail('Verification must not run a worker');
  let checkPassed = false;
  options.verify = async () => ({ ok: checkPassed, kind: 'npm', summary: checkPassed ? 'Unit tests passed' : 'Unit tests failed' });
  const workflows = createWorkflowController(options);
  const plan = workflows.recorder('Make this targeted edit');
  const root = plan.create({ mode: 'verify' });
  plan.seal();
  await workflows.tick();
  assert.equal(root.workflow.status, 'blocked');
  assert.equal(root.status, 'failed');
  checkPassed = true;
  assert.ok(workflows.resume(root));
  await workflows.tick();
  assert.equal(root.workflow.status, 'passed');
  assert.equal(root.status, 'done');
});

test('creates and refreshes distra.md while preserving handwritten instructions', t => {
  const { cwd } = fixture(t);
  const context = path.join(cwd, 'distra.md');
  fs.writeFileSync(path.join(cwd, 'package.json'), JSON.stringify({ name: 'sample-project', scripts: { verify: 'node verify.cjs' } }));
  fs.writeFileSync(path.join(cwd, 'README.md'), '# Sample Project\n\n## Testing\n');
  fs.mkdirSync(path.join(cwd, 'src'));
  assert.equal(refreshProjectContext(cwd), context);
  assert.match(readProjectContext(cwd), /npm run verify/);
  assert.match(readProjectContext(cwd), /Sample Project \/ Testing/);

  fs.appendFileSync(context, '\n## Team notes\n\nKeep integration tests intact.\n');
  fs.mkdirSync(path.join(cwd, 'src', 'features'));
  refreshProjectContext(cwd, { verification: { ok: true, summary: 'Local verification passed' } });
  const updated = fs.readFileSync(context, 'utf8');
  assert.match(updated, /Keep integration tests intact/);
  assert.match(updated, /features\//);
  assert.match(updated, /PASS — Local verification passed/);
  const modified = fs.statSync(context).mtimeMs;
  refreshProjectContext(cwd);
  assert.equal(fs.statSync(context).mtimeMs, modified);
  assert.equal(fs.readFileSync(context, 'utf8'), updated);
  assert.match(readProjectContext(cwd), /Keep integration tests intact/);
});

test('saved swarm plan launches three pinned lanes once and recovers only unfinished work', async t => {
  const { cards, options } = fixture(t);
  let planned = 0;
  let checks = 0;
  const nodes = ['main', 'dell', 'laptop'];
  options.planSwarm = async () => {
    planned++;
    return { tasks: nodes.map(node => ({ node, files: [node + '.txt'], task: 'Write ' + node })) };
  };
  options.verify = async () => { checks++; return { ok: true, kind: 'test', summary: 'passed' }; };
  const run = options.runCard;
  const dispatched = [];
  options.runCard = (card, node) => { dispatched.push(node); return run(card, node); };
  const controller = createWorkflowController(options);
  const recording = controller.recorder('Three GPU smoke test');
  const root = recording.create({ mode: 'swarm', requireThree: true });
  recording.seal();
  await controller.tick();
  assert.deepEqual(dispatched, nodes);
  assert.equal(planned, 1);
  assert.equal(root.workflow.plan.tasks.length, 3);
  assert.equal(checks, 0);
  const lane = node => cards.find(card => card.lane === node);
  lane('laptop').status = 'done';
  lane('dell').status = 'done';
  lane('main').status = 'interrupted';
  root.status = 'interrupted';
  const restarted = createWorkflowController(options);
  restarted.recover();
  await restarted.tick();
  assert.deepEqual(dispatched, [...nodes, 'main']);
  assert.equal(planned, 1);
  lane('main').status = 'done';
  await restarted.tick();
  assert.equal(checks, 1);
  assert.equal(root.workflow.status, 'passed');
  assert.equal(root.status, 'done');
});

test('an exhausted lane blocks with its own error and only that lane can resume', async t => {
  const { cards, options } = fixture(t);
  options.planSwarm = async () => ({ tasks: ['main', 'dell', 'laptop'].map(node => ({ node, files: [node + '.txt'], task: node })) });
  const controller = createWorkflowController(options);
  const plan = controller.recorder('run');
  const root = plan.create({ mode: 'swarm', requireThree: true });
  plan.seal();
  await controller.tick();
  for (const card of cards.filter(candidate => candidate.lane)) card.status = card.lane === 'dell' ? 'failed' : 'done';
  const dell = cards.find(c => c.lane === 'dell');
  dell.failureReason = 'Connection lost';
  await controller.tick();
  assert.match(root.workflow.reason, /DELL.*Connection lost/);
  assert.ok(controller.resume(root));
  await controller.tick();
  assert.equal(dell.status, 'running');
  assert.equal(cards.find(c => c.lane === 'main').status, 'done');
});

test('context compaction keeps strictly alternating user/assistant roles after aggressive drop', () => {
  const messages = [
    { role: 'system', content: 'System prompt' },
    { role: 'user', content: 'Initial goal' },
    { role: 'assistant', content: 'x'.repeat(120000), tool_calls: [
      { id: 't1', function: { name: 'edit_file', arguments: JSON.stringify({ content: 'y'.repeat(120000) }) } },
    ] },
    { role: 'tool', tool_call_id: 't1', content: 'z'.repeat(120000) },
  ];
  compactMessagesInPlace(messages, { targetBudget: 16000, aggressive: true });
  for (let i = 1; i < messages.length; i++) {
    assert.notEqual(messages[i].role, messages[i - 1].role, `consecutive ${messages[i].role} messages at index ${i}`);
  }
});

test('swarmRequest handles natural phrasing and does not misfire on unrelated negations', () => {
  assert.ok(swarmRequest("Use all 3 GPUs to fix the build, don't run E2E yet"));
  assert.ok(swarmRequest('Can we split this across the 3 GPUs?'));
  assert.ok(swarmRequest('Proceed with that.', {
    previousAssistant: 'I will dispatch all 3 GPUs next.',
    previousRequest: 'Fix city-freeroam',
  }));
  assert.equal(swarmRequest("Don't use all 3 GPUs on this"), null);
});

test('requireThree waiting reason identifies specific offline GPUs', async t => {
  const { options } = fixture(t);
  options.getNodes = async () => [{ id: 'main', busy: false }, { id: 'dell', busy: false }];
  options.planSwarm = async () => ({
    tasks: ['main', 'dell', 'laptop'].map(node => ({ node, files: [node + '.ts'], task: 'Fix ' + node })),
  });
  const controller = createWorkflowController(options);
  const plan = controller.recorder('Run on 3 GPUs');
  const root = plan.create({ mode: 'swarm', requireThree: true });
  plan.seal();
  await controller.tick();
  assert.equal(root.workflow.status, 'waiting');
  assert.match(root.workflow.reason, /offline: LAPTOP/i);
});

test('staged DAG runs build lanes in parallel before starting qa lane', async t => {
  const { cards, options } = fixture(t);
  let checks = 0;
  const dispatched = [];
  const baseRun = options.runCard;
  options.runCard = (card, node) => {
    dispatched.push(node);
    return baseRun(card, node);
  };
  options.verify = async () => {
    checks++;
    return { ok: true, kind: 'test', summary: 'All checks passed' };
  };
  options.planSwarm = async () => ({
    summary: 'Build then QA',
    contract: 'Shared HUD and physics contract',
    tasks: [
      { node: 'main', stage: 'build', files: ['src/physics.ts'], task: 'Update physics' },
      { node: 'dell', stage: 'build', files: ['src/hud.ts'], task: 'Update HUD' },
      { node: 'laptop', stage: 'qa', files: ['tests/e2e.spec.ts'], task: 'Run E2E & Vision QA' },
    ],
  });
  const controller = createWorkflowController(options);
  const plan = controller.recorder('Build physics + HUD then run QA');
  const root = plan.create({ mode: 'swarm', requireThree: true });
  plan.seal();

  await controller.tick();
  const lane = node => cards.find(card => card.lane === node);
  assert.deepEqual(dispatched, ['main', 'dell']);
  assert.equal(lane('main').status, 'running');
  assert.equal(lane('dell').status, 'running');
  assert.equal(lane('laptop').status, 'idle');
  assert.equal(lane('laptop').stage, 'qa');
  assert.equal(lane('laptop').role, 'worker-qa');
  assert.equal(checks, 0);

  // Finishing only one build lane must NOT start the qa lane yet
  lane('main').status = 'done';
  await controller.tick();
  assert.equal(lane('laptop').status, 'idle');
  assert.deepEqual(dispatched, ['main', 'dell']);

  // Once all build lanes are done (merged), the qa lane starts
  lane('dell').status = 'done';
  await controller.tick();
  assert.deepEqual(dispatched, ['main', 'dell', 'laptop']);
  assert.equal(lane('laptop').status, 'running');
  assert.equal(checks, 0);

  // After qa lane finishes, coordinator verifies and passes
  lane('laptop').status = 'done';
  await controller.tick();
  assert.equal(checks, 1);
  assert.equal(root.workflow.status, 'passed');
  assert.equal(root.status, 'done');
});

test('per-lane thinking propagates enableThinking to main and dell while keeping laptop fast', async t => {
  const { cards, options } = fixture(t);
  options.planSwarm = async () => ({
    tasks: [
      { node: 'main', files: ['src/core.ts'], task: 'Complex core logic' },
      { node: 'dell', files: ['src/solver.ts'], task: 'Physics solver' },
      { node: 'laptop', files: ['src/hud.ts'], task: 'Simple HUD tweaks' },
    ],
  });
  const controller = createWorkflowController(options);
  const plan = controller.recorder('Propagate thinking mode per lane');
  const root = plan.create({ mode: 'swarm', requireThree: true, enableThinking: true });
  plan.seal();

  await controller.tick();
  const lane = node => cards.find(card => card.lane === node);
  assert.equal(lane('main').noThink, false);
  assert.equal(lane('dell').noThink, false);
  assert.equal(lane('laptop').noThink, true);
  assert.equal(lane('main').maxTurns, 26);
  assert.equal(lane('main').role, 'worker-code');
});

test('failed lane triggers autonomous Cloud Manager rescue once and re-queues with diagnosis instead of blocking', async t => {
  const { cards, options } = fixture(t);
  const consultCalls = [];
  options.planSwarm = async () => ({
    tasks: ['main', 'dell', 'laptop'].map(node => ({ node, files: [node + '.js'], task: 'Implement ' + node })),
  });
  options.consultManager = async (root, payload) => {
    consultCalls.push({ rootId: root.id, payload });
    return { ok: true, manager: 'gemini-neon', advice: 'Add missing await on line 42.' };
  };
  const controller = createWorkflowController(options);
  const plan = controller.recorder('Build feature across 3 GPUs');
  const root = plan.create({ mode: 'swarm', requireThree: true });
  plan.seal();

  await controller.tick();
  const dell = cards.find(c => c.lane === 'dell');
  for (const card of cards.filter(c => c.lane)) {
    card.status = card.lane === 'dell' ? 'failed' : 'done';
  }
  dell.failureReason = 'SyntaxError on line 42';
  dell.logs = [{ text: 'Unexpected token near line 42' }];

  // First failure -> autonomous Cloud Manager rescue instead of blocking
  await controller.tick();
  assert.equal(consultCalls.length, 1);
  assert.equal(consultCalls[0].payload.source, 'lane_rescue');
  assert.match(consultCalls[0].payload.question, /DELL/);
  assert.equal(root.workflow.status, 'queued');
  assert.ok(root.workflow.cloudRescuedLanes.includes(dell.id));
  assert.equal(dell.status, 'idle');
  assert.equal(dell.column, 'backlog');
  assert.equal(dell.pendingRetry.isRetry, true);
  assert.match(dell.pendingRetry.nextPrompt, /\[CLOUD MANAGER RESCUE \(gemini-neon\)\]/);
  assert.match(dell.pendingRetry.nextPrompt, /Add missing await on line 42\./);

  // Next tick re-dispatches DELL automatically
  await controller.tick();
  assert.equal(dell.status, 'running');

  // If DELL fails a second time, do NOT re-escalate the same lane — block cleanly
  dell.status = 'failed';
  dell.failureReason = 'Still failing after rescue';
  await controller.tick();
  assert.equal(consultCalls.length, 1);
  assert.equal(root.workflow.status, 'blocked');
  assert.match(root.workflow.reason, /DELL.*Still failing after rescue/);
});

test('cloudManagerEnabled: false skips consultManager completely for lanes and repair rounds', async t => {
  // 1) Failed lane with cloudManagerEnabled: false
  const f1 = fixture(t);
  let calls1 = 0;
  f1.options.planSwarm = async () => ({
    tasks: ['main', 'dell', 'laptop'].map(node => ({ node, files: [node + '.js'], task: 'Implement ' + node })),
  });
  f1.options.consultManager = async () => {
    calls1++;
    return { ok: true, manager: 'gemini-neon', advice: 'Should never be called' };
  };
  const c1 = createWorkflowController(f1.options);
  const p1 = c1.recorder('No cloud manager swarm');
  const root1 = p1.create({ mode: 'swarm', requireThree: true, cloudManagerEnabled: false });
  p1.seal();

  await c1.tick();
  const dell = f1.cards.find(c => c.lane === 'dell');
  assert.equal(dell.cloudManagerEnabled, false);
  for (const card of f1.cards.filter(c => c.lane)) {
    card.status = card.lane === 'dell' ? 'failed' : 'done';
  }
  dell.failureReason = 'Test failure';
  await c1.tick();
  assert.equal(calls1, 0);
  assert.equal(root1.workflow.status, 'blocked');

  // 2) Stuck repair rounds with cloudManagerEnabled: false
  const f2 = fixture(t);
  let calls2 = 0;
  f2.options.verify = async () => ({ ok: false, kind: 'test', summary: 'Failing test', details: 'Same error' });
  f2.options.consultManager = async () => {
    calls2++;
    return { ok: true, manager: 'astra-6.3', advice: 'Should never be called' };
  };
  const c2 = createWorkflowController(f2.options);
  const p2 = c2.recorder('No cloud manager repair');
  const root2 = p2.create({ node: 'main', cloudManagerEnabled: false });
  p2.seal();

  await c2.tick();
  for (let round = 0; round <= 2; round++) {
    f2.cards.find(card => card.workflowRound === round).status = 'done';
    await c2.tick();
    await c2.tick();
  }
  assert.equal(calls2, 0);
  assert.equal(root2.workflow.round, 2);
  assert.equal(root2.workflow.status, 'blocked');
});

test('round 0 verification failure runs local repair first, while stuck round 1+ consults Cloud Manager', async t => {
  const { cards, options } = fixture(t);
  const consultCalls = [];
  options.verify = async () => ({
    ok: false,
    kind: 'npm',
    summary: 'Unit tests failed',
    details: 'AssertionError: Expected 42, got 0 in calcScore',
  });
  options.consultManager = async (root, payload) => {
    consultCalls.push({ round: root.workflow.round, payload });
    return { ok: true, manager: 'astra-6.3', advice: 'Return state.score instead of 0 in calcScore().' };
  };
  const controller = createWorkflowController(options);
  const plan = controller.recorder('Fix score calculation');
  const root = plan.create({ node: 'main' });
  plan.seal();

  // Round 0 executes and finishes -> verification fails -> local Round 1 runs WITHOUT Cloud Manager
  await controller.tick();
  root.status = 'done';
  await controller.tick();
  assert.equal(root.workflow.round, 1);
  assert.equal(consultCalls.length, 0);

  // Materialize & run Round 1 repair card
  await controller.tick();
  const round1 = cards.find(c => c.workflowRound === 1);
  assert.ok(round1);
  assert.doesNotMatch(round1.prompt, /\[CLOUD MANAGER DIAGNOSIS/);

  // Round 1 finishes with the SAME verification failure -> stuck -> Cloud Manager IS consulted!
  round1.status = 'done';
  await controller.tick();
  assert.equal(root.workflow.round, 2);
  assert.equal(consultCalls.length, 1);
  assert.equal(consultCalls[0].round, 1);
  assert.equal(consultCalls[0].payload.source, 'repair_rescue');

  // Materialize Round 2 card and confirm diagnosis is prepended to prompt
  await controller.tick();
  const round2 = cards.find(c => c.workflowRound === 2);
  assert.ok(round2);
  assert.match(round2.prompt, /^\[CLOUD MANAGER DIAGNOSIS \(astra-6\.3\)\]/);
  assert.match(round2.prompt, /Return state\.score instead of 0 in calcScore\(\)\./);
});

test('autoFallbackOnLaneFailure continues in full-workspace mode when an isolated lane fails and rescue is unavailable', async t => {
  const { cards, options } = fixture(t);
  options.autoFallbackOnLaneFailure = true;
  options.planSwarm = async () => ({
    tasks: ['main', 'dell', 'laptop'].map(node => ({ node, files: [node + '.js'], task: 'Implement ' + node })),
  });
  options.consultManager = async () => ({ ok: false, advice: '', error: 'Cloud Manager unavailable' });

  const controller = createWorkflowController(options);
  const plan = controller.recorder('Build feature autonomously without blocking mid-step');
  const root = plan.create({ mode: 'swarm', requireThree: true });
  plan.seal();

  await controller.tick();
  const mainLane = cards.find(c => c.lane === 'main');
  const dellLane = cards.find(c => c.lane === 'dell');
  const laptopLane = cards.find(c => c.lane === 'laptop');
  mainLane.status = 'failed';
  mainLane.failureReason = '[stagnated] No observable progress';
  dellLane.status = 'done';
  laptopLane.status = 'done';

  // Instead of blocking the workflow, autoFallbackOnLaneFailure queues a full-workspace continuation round!
  await controller.tick();
  assert.equal(root.workflow.status, 'queued');
  assert.equal(root.workflow.round, 1);
  assert.match(root.workflow.reason, /continuing autonomously in full-workspace mode/i);

  // Next tick dispatches the continuation card with unlocked files (files: [])
  await controller.tick();
  const continuation = cards.find(c => c.workflowRound === 1);
  assert.ok(continuation);
  assert.deepEqual(continuation.files, []);
  assert.equal(continuation.status, 'running');

  // Once continuation finishes, verification runs and the workflow passes cleanly!
  continuation.status = 'done';
  await controller.tick();
  assert.equal(root.workflow.status, 'passed');
  assert.equal(root.status, 'done');
});

test('multi-lane failure fallback supersedes all failed lanes and lane pendingRetry overrideNode schedules on failover GPU', async t => {
  const { cards, options } = fixture(t);
  options.autoFallbackOnLaneFailure = true;
  options.planSwarm = async () => ({
    tasks: ['main', 'dell', 'laptop'].map(node => ({ node, files: [node + '.js'], task: 'Implement ' + node })),
  });
  options.consultManager = async () => ({ ok: false, advice: '' });

  const controller = createWorkflowController(options);
  const plan = controller.recorder('Recover from 2 failed lanes cleanly');
  const root = plan.create({ mode: 'swarm', requireThree: true });
  plan.seal();

  await controller.tick();
  const mainLane = cards.find(c => c.lane === 'main');
  const dellLane = cards.find(c => c.lane === 'dell');
  const laptopLane = cards.find(c => c.lane === 'laptop');

  // Verify pendingRetry.overrideNode dispatches a lane onto the failover GPU
  dellLane.status = 'idle';
  dellLane.pendingRetry = { isRetry: true, overrideNode: 'main' };
  mainLane.status = 'done';
  laptopLane.status = 'done';
  await controller.tick();
  assert.deepEqual(dellLane.nodes, ['main']);

  // Now fail BOTH dell and laptop lanes -> single full-workspace continuation must supersede both and pass!
  dellLane.status = 'failed';
  dellLane.failureReason = 'stalled';
  laptopLane.status = 'failed';
  laptopLane.failureReason = 'stalled';
  await controller.tick();
  assert.equal(root.workflow.round, 1);
  assert.equal(dellLane.status, 'cancelled');
  assert.equal(laptopLane.status, 'cancelled');

  await controller.tick();
  const cont = cards.find(c => c.workflowRound === 1);
  assert.equal(cont.worktree, false);
  cont.status = 'done';
  await controller.tick();
  assert.equal(root.workflow.status, 'passed');
  assert.equal(root.status, 'done');
});

test('generatePlan auto-stages test-only lanes into qa so tests run after implementation merges', async t => {
  const { cwd } = fixture(t);
  const { generatePlan } = require('./Workbench-CLI.cjs');
  t.mock.method(global, 'fetch', async () => ({
    ok: true,
    json: async () => ({
      choices: [{
        message: {
          content: JSON.stringify({
            summary: 'Impl + tests + docs',
            contract: 'Export authenticate()',
            tasks: [
              { node: 'main', stage: 'build', thinking: false, files: ['src/middleware.ts'], task: 'Implement middleware' },
              { node: 'dell', stage: 'build', thinking: false, files: ['src/routes/auth.test.ts'], task: 'Write unit tests' },
              { node: 'laptop', stage: 'build', thinking: false, files: ['qa/inspect.html'], task: 'Update HTML page' },
            ],
          }),
        },
      }],
    }),
  }));
  const plan = await generatePlan('Add auth middleware and tests', cwd, '', true);
  assert.equal(plan.tasks.find(t => t.node === 'main').stage, 'build');
  assert.equal(plan.tasks.find(t => t.node === 'dell').stage, 'qa');
  assert.equal(plan.tasks.find(t => t.node === 'laptop').stage, 'build');
});

test('Workflow honors repairLimit/sameFailureLimit and escalates repair prompt to strategy pivot and architectural rethink', async t => {
  const { cards, cwd, options } = fixture(t);
  let verifyCount = 0;
  options.repairLimit = 5;
  options.sameFailureLimit = 3;
  options.verify = async () => {
    verifyCount++;
    if (verifyCount >= 4) return { ok: true, kind: 'test', summary: 'Project checks passed' };
    return { ok: false, kind: 'test', summary: 'still broken', details: 'AssertionError: expected 1 to equal 2' };
  };
  const controller = createWorkflowController(options);
  const recorder = controller.recorder('Fix broken test');
  const root = recorder.create({ title: 'Relentless repair', prompt: 'Fix broken test', cwd, mode: 'coder', worktree: false });
  recorder.seal();
  await controller.tick();
  root.status = 'done';

  // Round 1: initial repair
  await controller.tick();
  await controller.tick();
  const r1 = cards.find(c => c.workflowRound === 1);
  assert.ok(r1, 'round 1 repair created');
  r1.status = 'done';

  // Round 2: same failure -> strategy pivot
  await controller.tick();
  await controller.tick();
  const r2 = cards.find(c => c.workflowRound === 2);
  assert.ok(r2, 'round 2 repair created');
  assert.match(r2.prompt, /STRATEGY PIVOT/i);
  r2.status = 'done';

  // Round 3: still same failure (within sameFailureLimit: 3) -> architectural rethink
  await controller.tick();
  await controller.tick();
  const r3 = cards.find(c => c.workflowRound === 3);
  assert.ok(r3, 'round 3 repair created instead of premature stall');
  assert.match(r3.prompt, /ARCHITECTURAL PIVOT REQUIRED/i);
  r3.status = 'done';

  // Verification 4 passes -> workflow completes!
  await controller.tick();
  assert.equal(root.workflow.status, 'passed');
  assert.equal(root.status, 'done');
});
