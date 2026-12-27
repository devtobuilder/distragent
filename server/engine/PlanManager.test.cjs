// server/engine/PlanManager.test.cjs — Unit tests for Plan Mode & Dynamic Auto-Planning
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  requestedPlanMode,
  shouldAutoMilestone,
  createPlanManager,
} = require('./PlanManager.cjs');

test('plan changes require an explicit instruction', () => {
  assert.equal(requestedPlanMode('Update the plan so that it uses a swarm.'), 'swarm');
  assert.equal(requestedPlanMode('Switch this plan to a single agent'), 'coder');
  for (const input of ['How do I switch the plan to a swarm?', 'Never use a swarm for this plan',
    'Use a swarm', 'Explain “Update the plan so it uses a swarm.”', 'Update the plan to use a swarm and deploy it']) {
    assert.equal(requestedPlanMode(input), null);
  }
});

test('switching modes keeps history, does not launch, and resumes the earliest paused milestone first', t => {
  const cwd = makeTempDir('distragent-switch-');
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const dataFile = path.join(cwd, 'plans.json');
  const launches = [];
  const pm = createPlanManager({ dataFile,
    getMilestoneCard: id => ({ id, cwd, planId: p.id, milestoneId: 'ms_2', mode: 'coder', status: 'cancelled' }),
    resumeMilestoneCard: () => assert.fail('A previous single-agent run cannot resume as a swarm'),
    launchMilestoneCard(plan, ms, prompt) {
    launches.push({ id: ms.id, mode: ms.mode, prompt });
    return { id: 'card-' + launches.length };
  } });
  const p = pm.create({ cwd, milestones: Array.from({ length: 4 }, () => ({ mode: 'coder' })) });
  pm.update(p.id, { milestoneId: 'ms_1', milestoneStatus: 'done' });
  pm.runMilestone(p.id);
  assert.throws(() => pm.setRemainingMode(p.id, 'swarm'), /Pause/);
  pm.syncFromCard({ id: 'card-1', status: 'cancelled', planId: p.id, milestoneId: 'ms_2' });
  assert.equal(pm.setRemainingMode(p.id, 'swarm').changed, 3);
  assert.equal(launches.length, 1);
  const saved = createPlanManager({ dataFile }).get(p.id);
  assert.equal(saved.status, 'paused');
  assert.equal(saved.autoAdvance, false);
  assert.equal(saved.milestones[0].mode, 'coder');
  assert.equal(saved.milestones[1].cardId, 'card-1');
  assert.equal(fs.readFileSync(path.join(cwd, 'PLAN.md'), 'utf8').match(/3-GPU Swarm/g).length, 3);
  pm.runMilestone(p.id);
  assert.equal(launches[1].id, 'ms_2');
  assert.equal(launches[1].mode, 'swarm');
  assert.match(launches[1].prompt, /preserve completed edits/);
});

test('swarm retry after reload resumes the blocked root and preserves completed lanes and staged QA', async t => {
  const { createWorkflowController } = require('./Workflow.cjs');
  const cwd = makeTempDir('distragent-resume-');
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const dataFile = path.join(cwd, 'plans.json');
  const root = { id: 'm2-root', cwd, mode: 'swarm', workflowId: 'm2', status: 'running',
    workflow: { status: 'running', plan: { tasks: [] }, round: 0 } };
  const manager = createPlanManager({ dataFile, launchMilestoneCard(plan, ms) {
    return Object.assign(root, { planId: plan.id, milestoneId: ms.id });
  } });
  const plan = manager.create({ cwd, milestones: [{ mode: 'swarm' }, { mode: 'swarm' }, { mode: 'swarm' }] });
  manager.update(plan.id, { milestoneId: 'ms_1', milestoneStatus: 'done' });
  manager.runMilestone(plan.id);
  root.workflow.status = 'blocked';
  root.status = 'failed';
  manager.syncFromCard(root);
  const lane = (node, status, stage = 'build') => ({
    cwd, id: node, workflowId: 'm2', workflowRound: 0, lane: node, node, stage, status,
    mode: 'coder', files: [node + '.ts'], startedAt: status === 'idle' ? null : 'earlier',
  });
  const main = lane('main', 'failed');
  main.workerCheckout = { dir: 'saved-main' };
  const laptop = lane('laptop', 'done');
  const dell = lane('dell', 'idle', 'qa');
  const cards = [root, main, laptop, dell];
  const runs = [];
  const controller = createWorkflowController({
    listCards: () => cards,
    runCard(card, node) { runs.push(node); card.status = 'running'; return true; },
    getNodes: async () => ['main', 'dell', 'laptop'].map(id => ({ id, busy: false })),
    save() {}, publish() {}, verify: async () => ({ ok: true, summary: 'Passed' }),
    onWorkflowUpdate: card => restored.syncFromCard(card),
  });
  const restored = createPlanManager({
    dataFile,
    getMilestoneCard: id => cards.find(c => c.id === id),
    resumeMilestoneCard: card => controller.resume(card),
    launchMilestoneCard: () => assert.fail('A new swarm would discard previous progress'),
  });
  const result = restored.runMilestone(plan.id, null, { autoAdvance: true });
  assert.equal(result.card, root);
  assert.equal(result.milestone.status, 'running');
  assert.equal(result.milestone.id, 'ms_2');
  assert.equal(result.milestone.cardId, root.id);
  assert.equal(createPlanManager({ dataFile }).get(plan.id).autoAdvance, true);
  restored.update(plan.id, { autoAdvance: false });
  assert.throws(() => restored.runMilestone(plan.id, 'ms_2'), /already running/);
  await controller.tick();
  assert.deepEqual(runs, ['main']);
  assert.equal(main.workerCheckout.dir, 'saved-main');
  assert.equal(laptop.status, 'done');
  assert.equal(dell.status, 'idle');
  main.status = 'done';
  await controller.tick();
  assert.deepEqual(runs, ['main', 'dell']);
  dell.status = 'done';
  await controller.tick();
  assert.equal(result.milestone.status, 'done');
  assert.equal(result.plan.milestones[2].status, 'pending');
});

test('retry rejects mismatched or unresumable cards and reconciles an already passed workflow', t => {
  const cwd = makeTempDir('distragent-stale-');
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const dataFile = path.join(cwd, 'plans.json');
  let launches = 0;
  const card = { id: 'root', mode: 'swarm', workflowId: 'wf', cwd, workflow: { status: 'paused' } };
  const manager = createPlanManager({
    dataFile,
    getMilestoneCard: () => card,
    launchMilestoneCard(plan, ms) { launches++; return Object.assign(card, { planId: plan.id, milestoneId: ms.id }); },
    resumeMilestoneCard: () => false,
  });
  const plan = manager.create({ cwd, milestones: [{ mode: 'swarm' }] });
  manager.runMilestone(plan.id);
  manager.syncFromCard(card);
  card.cwd = path.join(cwd, 'other');
  assert.throws(() => manager.runMilestone(plan.id), /does not belong/);
  card.cwd = cwd;
  assert.throws(() => manager.runMilestone(plan.id, 'ms_1', { autoAdvance: true }), /could not be resumed/);
  assert.equal(plan.autoAdvance, false);
  assert.equal(plan.status, 'paused');
  card.workflow.status = 'passed';
  manager.runMilestone(plan.id);
  assert.equal(plan.status, 'completed');
  assert.equal(launches, 1);
});

function makeTempDir(prefix = 'distragent-plan-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('shouldAutoMilestone routes explicit Plan mode, fast Chat mode, small Swarm edits, and large dynamic projects accurately', () => {
  const tmp = makeTempDir();
  try {
    // 1. Explicit Plan mode -> pauses for review (autoAdvance: false)
    const rPlan = shouldAutoMilestone('Build a Tetris game', tmp, { chatMode: 'plan' });
    assert.equal(rPlan.shouldPlan, true);
    assert.equal(rPlan.autoAdvance, false);
    assert.equal(rPlan.reason, 'explicit_plan_mode');

    // 2. Explicit /plan slash command -> works even from Chat mode
    const rSlash = shouldAutoMilestone('/plan Build a task tracker with SQLite', tmp, { chatMode: 'chat' });
    assert.equal(rSlash.shouldPlan, true);
    assert.equal(rSlash.autoAdvance, false);
    assert.equal(rSlash.cleanGoal, 'Build a task tracker with SQLite');

    // 3. Regular Chat mode -> never triggers planning
    const rChat = shouldAutoMilestone('Build a full-stack app with frontend, backend, database, auth, and e2e tests', tmp, { chatMode: 'chat' });
    assert.equal(rChat.shouldPlan, false);

    // 4. Small focused Swarm task -> single pass (no unnecessary milestone split)
    const rSmall = shouldAutoMilestone('Fix the collision bug in src/CollisionSystem.ts and update unit tests', tmp, { chatMode: 'swarm' });
    assert.equal(rSmall.shouldPlan, false);

    // 4b. Natural/dictated full-stack build prompt ("Built me...", "front end", "back end", "authentication") -> auto-plans!
    const rDictated = shouldAutoMilestone(
      'Built me a portfolio website using CloudFlare and create a front end, back end and database all using CloudFlare. And I want my site to have my portfolio, my resume, and I want it to all be editable on the website using authentication.',
      tmp,
      { chatMode: 'swarm' },
    );
    assert.equal(rDictated.shouldPlan, true);
    assert.equal(rDictated.autoAdvance, true);

    // 5. Large multi-domain project in Swarm mode -> dynamically auto-splits & auto-advances (no toggle needed!)
    const rDynamic = shouldAutoMilestone(
      'Build a complete full-stack portfolio with a responsive HTML/CSS frontend, Cloudflare Pages API backend, D1 SQLite database schema, and automated Playwright verification tests.',
      tmp,
      { chatMode: 'swarm' }
    );
    assert.equal(rDynamic.shouldPlan, true);
    assert.equal(rDynamic.autoAdvance, true);
    assert.equal(rDynamic.reason, 'dynamic_large_scope');

    // 6. Explicit step-by-step phrasing in Agent mode -> dynamically plans & auto-advances
    const rStep = shouldAutoMilestone('Let us build this audio synth step by step over time', tmp, { chatMode: 'agent' });
    assert.equal(rStep.shouldPlan, true);
    assert.equal(rStep.autoAdvance, true);
    assert.equal(rStep.reason, 'explicit_multistep_intent');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('createPlanManager persists plans, writes PLAN.md, syncs card states, and auto-advances milestones', async () => {
  const tmp = makeTempDir();
  const dataFile = path.join(tmp, 'plans.json');
  const launched = [];
  const events = [];

  try {
    const pm = createPlanManager({
      dataFile,
      broadcast: (ev, data) => events.push({ ev, data }),
      launchMilestoneCard: (plan, ms, prompt, idx) => {
        const card = { id: `card_ms_${idx + 1}`, planId: plan.id, milestoneId: ms.id, prompt };
        launched.push(card);
        return card;
      },
    });

    const plan = pm.create({
      title: 'City Free-Roam',
      summary: 'Two-stage build',
      goal: 'Build 3D city game',
      cwd: tmp,
      autoAdvance: true,
      milestones: [
        { title: 'Core Physics', goal: 'Build physics engine', mode: 'swarm', enableThinking: true, acceptanceCriteria: 'vitest passes' },
        { title: 'City UI & HUD', goal: 'Build HUD & controls', mode: 'coder', enableThinking: false, acceptanceCriteria: 'vite build passes' },
      ],
    });

    assert.equal(plan.milestones.length, 2);
    assert.ok(fs.existsSync(path.join(tmp, 'PLAN.md')));
    assert.ok(fs.existsSync(dataFile));

    // Launch Milestone 1
    const run1 = pm.runMilestone(plan.id);
    assert.equal(run1.milestone.id, 'ms_1');
    assert.equal(run1.milestone.status, 'running');
    assert.equal(launched.length, 1);
    assert.match(launched[0].prompt, /MILESTONE 1\/2/);

    // Complete Milestone 1 -> should auto-advance to Milestone 2 after short delay
    pm.syncFromCard({
      id: 'card_ms_1',
      planId: plan.id,
      milestoneId: 'ms_1',
      workflow: { status: 'passed', reason: 'vitest passed' },
    });
    assert.equal(pm.get(plan.id).milestones[0].status, 'done');

    await new Promise((r) => setTimeout(r, 500));
    assert.equal(launched.length, 2);
    assert.equal(pm.get(plan.id).milestones[1].status, 'running');
    assert.match(launched[1].prompt, /Already completed in this workspace/);

    // Complete Milestone 2 -> plan becomes completed & PLAN.md reflects [x]
    pm.syncFromCard({
      id: 'card_ms_2',
      planId: plan.id,
      milestoneId: 'ms_2',
      status: 'done',
      structuredOutcome: { summary: 'vite build passed' },
    });
    assert.equal(pm.get(plan.id).status, 'completed');
    const md = fs.readFileSync(path.join(tmp, 'PLAN.md'), 'utf8');
    assert.match(md, /- \[x\] \*\*M1: Core Physics\*\*/);
    assert.match(md, /- \[x\] \*\*M2: City UI & HUD\*\*/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
