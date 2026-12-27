// server/engine/PlanManager.cjs — Persistent Multi-Milestone Plan Mode & Dynamic Auto-Planning
// Breaks large projects into small, verifiable sequential milestones so local 4B-9B GPUs
// execute cleanly over time with fresh context windows instead of exhausting tokens.

const fs = require('node:fs');
const path = require('node:path');

const DOMAIN_PATTERNS = [
  /\b(?:front[\s-]?end|ui|ux|html|css|canvas|dashboard|react|tailwind|responsive|layout|website|web[\s-]?app|portfolio|resume|landing\s+page|editable|cms|blog|portal)\b/i,
  /\b(?:back[\s-]?end|api|endpoint|server|routes?|functions?|workers?|cloudflare|express|hono|pages\s+functions)\b/i,
  /\b(?:database|db|sql|sqlite|d1|kv|r2|postgres|schema|tables?|migration|storage|crud)\b/i,
  /\b(?:auth(?:entication|orization)?|login|sign[\s-]?up|register|password|jwt|session|permissions?|oauth|admin\s+panel)\b/i,
  /\b(?:physics|engine|collision|3d|three\.?js|webgl|canvas|game\s+loop|ai|traffic|tetromino|procedural)\b/i,
  /\b(?:audio|music|song|synth|wav|midi|sound|dsp|chord|drum|melody|voice)\b/i,
  /\b(?:test|tests|verify|verification|playwright|vitest|e2e|unit\s+test|qa)\b/i,
  /\b(?:deploy|wrangler|docker|ci|pipeline|build\s+system|bundle|full[\s-]?stack)\b/i,
];

function normCwd(cwd) {
  const resolved = path.resolve(String(cwd || process.cwd()));
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function countNonHiddenFiles(cwd) {
  try {
    const entries = fs.readdirSync(cwd, { withFileTypes: true });
    return entries.filter((e) => !e.name.startsWith('.') && e.name !== 'distra.md' && e.name !== 'PLAN.md').length;
  } catch {
    return 0;
  }
}

/**
 * Determine whether a user prompt should use multi-milestone planning, either explicitly
 * (Plan mode / `/plan`) or dynamically (large multi-part project in Swarm/Agent mode).
 */
function shouldAutoMilestone(goal, cwd, opts = {}) {
  const text = String(goal || '').trim();
  const chatMode = String(opts.chatMode || '').toLowerCase();
  if (!text) return { shouldPlan: false, autoAdvance: false, reason: 'empty', cleanGoal: '' };

  const slashPlan = /^\s*\/plan(?:\s+([\s\S]*))?$/i.exec(text);
  if (slashPlan || chatMode === 'plan') {
    const cleanGoal = slashPlan ? String(slashPlan[1] || '').trim() : text;
    return { shouldPlan: true, autoAdvance: false, reason: 'explicit_plan_mode', cleanGoal };
  }

  // Never intercept fast tool-free Chat mode
  if (chatMode === 'chat') {
    return { shouldPlan: false, autoAdvance: false, reason: 'chat_mode', cleanGoal: text };
  }

  // A request for an explanation or a roadmap never authorizes execution.
  if (chatMode !== 'swarm' && chatMode !== 'agent') {
    return { shouldPlan: false, autoAdvance: false, reason: 'default_mode', cleanGoal: text };
  }
  const instruction = text.replace(/```[\s\S]*?```/g, '').replace(/^>.*$/gm, '').trim();
  const isQuestionOrExplanation = /^(?:explain|how\s+(?:do|can|should|would|to)|what\s+(?:is|are|does)|why\s+|show\s+(?:me\s+)?(?:the\s+)?roadmap|describe|tell\s+me|can\s+you\s+explain)\b/i.test(instruction);
  const isBuildRequest = !isQuestionOrExplanation && (
    /^(?:(?:please|let us|let's|can you|could you|would you|i want you to|i need you to|i want to|we need to|\/swarm)\s+)*(?:build|built|create|created|make|made|write|set\s*up|setup|develop|implement|design|scaffold|architect|refactor|fix|repair|execute|generate|add|convert|turn)\b/i.test(instruction) ||
    /\b(?:build\s+me|built\s+me|create\s+(?:a|an|me)|make\s+me|i\s+want\s+(?:a|an|my)\s+(?:website|web\s*app|app|portfolio|game|api|server|dashboard|tool|system|platform))\b/i.test(instruction)
  );
  if (!isBuildRequest || /\b(?:do not|don't|never)\s+(?:execute|implement|run|edit|change|modify|start|build)|\b(?:plan|explanation|advice) only\b/i.test(instruction)) {
    return { shouldPlan: false, autoAdvance: false, reason: 'not_build_request', cleanGoal: text };
  }
  if (/\b(?:step[\s-]by[\s-]step|milestones?|over time|multi[\s-]?phase|roadmap|break\s+(?:this|it)\s+(?:down|into)|plan\s+(?:this|it|out)\s+(?:and|then|before))\b/i.test(instruction)) {
    return { shouldPlan: true, autoAdvance: true, reason: 'explicit_multistep_intent', cleanGoal: text };
  }

  const listItems = (text.match(/(?:^|\n)\s*(?:\d+[.)]|[-*])\s+\S/g) || []).length;
  const domainHits = DOMAIN_PATTERNS.reduce((acc, rx) => acc + (rx.test(text) ? 1 : 0), 0);
  const greenfield = cwd ? countNonHiddenFiles(cwd) <= 2 : false;
  const isCreationBuild = /\b(?:build|built|create|created|make|made|develop|scaffold|architect|design|set\s*up|setup)\b|i\s+want\s+(?:a|an|my)\s+(?:website|web\s*app|app|portfolio|game|api|server|dashboard|tool|system|platform)/i.test(instruction);
  const ambitiousBuild = /\b(?:build|built|create|make|develop)\s+(?:me\s+)?(?:a|an|the)?\s*(?:complete|full|entire|full[\s-]?stack|3d|multi[\s-]?(?:page|player|part|module|stage)|portfolio|website|web\s*app|platform|dashboard|saas)\b/i.test(text);

  if (
    listItems >= 3 ||
    domainHits >= 3 ||
    (isCreationBuild && (listItems >= 2 || domainHits >= 2 || (greenfield && text.length >= 80) || (chatMode === 'swarm' && text.length >= 140))) ||
    (ambitiousBuild && text.length >= 90)
  ) {
    return { shouldPlan: true, autoAdvance: true, reason: 'dynamic_large_scope', cleanGoal: text };
  }

  return { shouldPlan: false, autoAdvance: false, reason: 'single_pass_scope', cleanGoal: text };
}

// Only a standalone instruction can change a plan. Never match excerpts or questions.
function requestedPlanMode(goal) {
  if (typeof goal !== 'string') return null;
  const text = goal.trim().replace(/[.!]+$/, '').replace(/[ \t]+/g, ' ');
  const command = /^(?:please )?(?:(?:update|change|convert|switch|modify|set|revise) (?:the |this |my |our )?(?:current |existing |active )?plan (?:so (?:that )?it uses?|to use|to|into|for)|use) (?:a |the )?(?:(?:3|three)[ -]gpu )?(swarm(?: mode)?|single (?:agent|coder))(?: (?:for|on) (?:this|the|my) (?:current |existing )?plan)?$/i.exec(text);
  if (!command || (/^(?:please )?use /i.test(text) && !/ plan$/i.test(text))) return null;
  return /^swarm/i.test(command[1]) ? 'swarm' : 'coder';
}

function renderPlanMarkdown(plan) {
  const lines = [
    `# Execution Plan: ${plan.title}`,
    '',
    plan.summary ? `> ${plan.summary}` : '',
    '',
    `- **Status:** ${plan.status}`,
    `- **Auto-Advance:** ${plan.autoAdvance ? 'ON' : 'OFF'}`,
    `- **Updated:** ${plan.updatedAt}`,
    '',
    '## Milestones',
    '',
  ];
  for (let i = 0; i < (plan.milestones || []).length; i++) {
    const m = plan.milestones[i];
    const box = m.status === 'done' ? 'x' : (m.status === 'running' ? '~' : (m.status === 'failed' ? '!' : ' '));
    const badges = [
      m.mode === 'swarm' ? '3-GPU Swarm' : 'Agent',
      m.enableThinking ? 'Deep Think' : 'Fast',
      m.status.toUpperCase(),
    ].join(' · ');
    lines.push(`- [${box}] **M${i + 1}: ${m.title}** (${badges})`);
    lines.push(`  - Goal: ${m.goal}`);
    if (m.acceptanceCriteria) lines.push(`  - Acceptance: ${m.acceptanceCriteria}`);
    if (m.summary) lines.push(`  - Result: ${m.summary}`);
  }
  return lines.filter((l) => l !== null).join('\n').replace(/\n{3,}/g, '\n\n') + '\n';
}

function writePlanFile(plan) {
  if (!plan?.cwd) return;
  try {
    if (!fs.statSync(plan.cwd, { throwIfNoEntry: false })?.isDirectory()) return;
    fs.writeFileSync(path.join(plan.cwd, 'PLAN.md'), renderPlanMarkdown(plan), 'utf8');
  } catch {}
}

function computePlanStatus(plan) {
  const ms = plan.milestones || [];
  if (ms.length === 0) return 'ready';
  if (ms.some((m) => m.status === 'running')) return 'running';
  if (ms.every((m) => m.status === 'done' || m.status === 'skipped')) return 'completed';
  if (ms.some((m) => m.status === 'failed')) return 'blocked';
  if (ms.some((m) => m.status === 'paused')) return 'paused';
  return 'ready';
}

function buildMilestonePrompt(plan, milestone, index) {
  const completed = (plan.milestones || [])
    .slice(0, index)
    .map((m, idx) => ({ m, num: (typeof m.index === 'number' ? m.index : idx) + 1 }))
    .filter(({ m }) => m.status === 'done')
    .map(({ m, num }) => `- M${num} (${m.title}): ${m.summary || 'Completed'}`);
  return [
    `[PLAN MILESTONE ${index + 1}/${plan.milestones.length}: ${milestone.title}]`,
    `Project Plan: ${plan.title} — ${plan.summary || ''}`.trim(),
    milestone.status === 'paused' || milestone.status === 'failed'
      ? 'Resume from the existing workspace. Inspect partial work first, preserve completed edits and finish only the remaining tasks.'
      : '',
    completed.length
      ? `Already completed in this workspace (build on top of existing files; do NOT rewrite completed work unless needed):\n${completed.join('\n')}`
      : index === 0 && milestone.status === 'pending' ? 'This is the foundation milestone in this workspace.' : '',
    '',
    `Milestone Goal:\n${milestone.goal}`,
    milestone.acceptanceCriteria ? `\nAcceptance Criteria:\n${milestone.acceptanceCriteria}` : '',
    '\nKeep scope strictly focused on this milestone so it builds and verifies cleanly.',
  ].filter(Boolean).join('\n');
}

function createPlanManager({ dataFile, broadcast, launchMilestoneCard, getMilestoneCard, resumeMilestoneCard }) {
  let plans = [];

  function load() {
    try {
      if (fs.existsSync(dataFile)) {
        const parsed = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
        if (Array.isArray(parsed)) plans = parsed;
      }
    } catch {
      plans = [];
    }
  }

  function save(strict = false) {
    try {
      fs.mkdirSync(path.dirname(dataFile), { recursive: true });
      const payload = JSON.stringify(plans, null, 2);
      const tmp = `${dataFile}.${process.pid}.tmp`;
      try {
        fs.writeFileSync(tmp, payload, 'utf8');
        fs.renameSync(tmp, dataFile);
      } catch {
        try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch {}
        if (strict) throw new Error('Cannot replace the saved plans file.');
        fs.writeFileSync(dataFile, payload, 'utf8');
      }
    } catch (err) { if (strict) throw err; }
  }

  function publish(plan) {
    writePlanFile(plan);
    save();
    if (typeof broadcast === 'function') broadcast('plan', plan);
  }

  load();

  function list(cwd = null) {
    if (!cwd) return plans;
    const key = normCwd(cwd);
    return plans.filter((p) => p.cwd && normCwd(p.cwd) === key);
  }

  function get(id) {
    return plans.find((p) => p.id === id) || null;
  }

  function create({ title, summary, goal, cwd, milestones = [], autoAdvance = false, source = 'plan', cloudManagerEnabled = true }) {
    const now = new Date().toISOString();
    const id = 'plan_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6);
    const normalized = (Array.isArray(milestones) ? milestones : []).map((m, idx) => ({
      id: `ms_${idx + 1}`,
      index: idx,
      title: String(m.title || `Milestone ${idx + 1}`).trim().slice(0, 120),
      goal: String(m.goal || '').trim(),
      mode: m.mode === 'coder' ? 'coder' : 'swarm',
      enableThinking: Boolean(m.enableThinking),
      acceptanceCriteria: String(m.acceptanceCriteria || '').trim(),
      status: 'pending',
      cardId: null,
      summary: '',
      updatedAt: now,
    }));
    const plan = {
      id,
      title: String(title || 'Execution Plan').trim().slice(0, 100),
      summary: String(summary || '').trim().slice(0, 400),
      goal: String(goal || '').trim(),
      cwd: path.resolve(String(cwd || process.cwd())),
      autoAdvance: Boolean(autoAdvance),
      cloudManagerEnabled: cloudManagerEnabled !== false,
      source,
      status: 'ready',
      milestones: normalized,
      createdAt: now,
      updatedAt: now,
    };
    plans.unshift(plan);
    plans = plans.slice(0, 80);
    publish(plan);
    return plan;
  }

  function setRemainingMode(id, mode) {
    const plan = get(id);
    if (!plan) throw new Error('Plan not found.');
    if (!['swarm', 'coder'].includes(mode)) throw new Error('Unknown execution mode.');
    if (plan.milestones.some(m => m.status === 'running')) throw new Error('Pause the running milestone before changing the plan.');
    const remaining = plan.milestones.filter(m => ['pending', 'paused', 'failed'].includes(m.status));
    if (!remaining.length) throw new Error('No unfinished milestones in this plan.');
    const changes = remaining.filter(m => m.mode !== mode);
    if (!changes.length) return { plan, changed: 0 };
    const previous = plan.updatedAt;
    const before = changes.map(m => ({ mode: m.mode, updatedAt: m.updatedAt }));
    plan.updatedAt = new Date().toISOString();
    for (const m of changes) Object.assign(m, { mode, updatedAt: plan.updatedAt });
    try { save(true); }
    catch (err) {
      plan.updatedAt = previous;
      changes.forEach((m, i) => Object.assign(m, before[i]));
      throw err;
    }
    writePlanFile(plan);
    broadcast?.('plan', plan);
    return { plan, changed: changes.length };
  }

  function update(id, patch = {}) {
    const plan = get(id);
    if (!plan) return null;
    if (typeof patch.autoAdvance === 'boolean') plan.autoAdvance = patch.autoAdvance;
    if (typeof patch.title === 'string' && patch.title.trim()) plan.title = patch.title.trim().slice(0, 100);
    if (patch.milestoneId && patch.milestoneStatus) {
      const ms = plan.milestones.find((m) => m.id === patch.milestoneId);
      if (ms && ['pending', 'skipped', 'done'].includes(patch.milestoneStatus)) {
        ms.status = patch.milestoneStatus;
        ms.updatedAt = new Date().toISOString();
      }
    }
    plan.status = computePlanStatus(plan);
    plan.updatedAt = new Date().toISOString();
    publish(plan);
    if (plan.autoAdvance && !plan.milestones.some(m => m.status === 'running')) {
      const nextPending = plan.milestones.find(m => !['done', 'skipped'].includes(m.status));
      if (nextPending?.status === 'pending' && typeof launchMilestoneCard === 'function' && (patch.autoAdvance === true || patch.milestoneStatus)) {
        setTimeout(() => {
          try {
            const fresh = get(plan.id);
            const firstOpen = fresh?.milestones.find(m => !['done', 'skipped'].includes(m.status));
            if (fresh?.autoAdvance && firstOpen?.id === nextPending.id && firstOpen.status === 'pending' &&
                !fresh.milestones.some(m => m.status === 'running')) {
              runMilestone(fresh.id, nextPending.id);
            }
          } catch {}
        }, 400);
      }
    }
    return plan;
  }

  function remove(id) {
    const exists = get(id);
    if (!exists) return false;
    plans = plans.filter((p) => p.id !== id);
    save();
    if (typeof broadcast === 'function') broadcast('plan_deleted', { id });
    return true;
  }

  function runMilestone(planId, milestoneId = null, opts = {}) {
    const plan = get(planId);
    if (!plan) throw new Error('Plan not found');
    const alreadyRunning = plan.milestones.find((m) => m.status === 'running');
    if (alreadyRunning) {
      throw new Error(`Milestone "${alreadyRunning.title}" is already running.`);
    }

    let milestone = null;
    if (milestoneId) {
      milestone = plan.milestones.find((m) => m.id === milestoneId);
      if (!milestone) throw new Error('Milestone not found');
    } else {
      milestone = plan.milestones.find(m => ['pending', 'failed', 'paused'].includes(m.status));
    }
    if (!milestone) return { plan, milestone: null, card: null };

    const idx = plan.milestones.indexOf(milestone);
    const isRetry = ['failed', 'paused'].includes(milestone.status);
    const prior = isRetry && milestone.cardId && getMilestoneCard?.(milestone.cardId);
    if (prior && (prior.id !== milestone.cardId || prior.planId !== plan.id ||
        prior.milestoneId !== milestone.id || !prior.cwd || normCwd(prior.cwd) !== normCwd(plan.cwd))) {
      throw new Error('The saved card does not belong to this project milestone.');
    }
    const autoAdvance = typeof opts.autoAdvance === 'boolean' ? opts.autoAdvance : plan.autoAdvance;
    // A mode change starts a new kind of worker. A swarm retry keeps the exact
    // root, its verified lanes, saved assignments and partially edited worktrees.
    if (milestone.mode === 'swarm' && prior?.mode === 'swarm') {
      if (!prior.workflowId || !prior.workflow || prior.lane) throw new Error('Missing saved swarm workflow.');
      const status = prior.workflow.status;
      const prevAutoAdvance = plan.autoAdvance;
      const saveAutoAdvance = prevAutoAdvance !== autoAdvance;
      plan.autoAdvance = autoAdvance;
      try {
        if (status === 'paused' || status === 'blocked') {
          if (!resumeMilestoneCard?.(prior)) throw new Error('The saved swarm could not be resumed.');
        } else if (!['collecting', 'queued', 'waiting', 'running', 'verifying', 'passed'].includes(status)) {
          throw new Error('Unknown saved swarm state. Inspect the workflow card before continuing.');
        }
      } catch (err) {
        plan.autoAdvance = prevAutoAdvance;
        throw err;
      }
      // The resume hook can synchronously call syncFromCard via the controller.
      // Reconcile again for an existing run after a restart, including a missed pass.
      const previousStatus = milestone.status;
      syncFromCard(prior);
      if (saveAutoAdvance && milestone.status === previousStatus) {
        plan.updatedAt = new Date().toISOString();
        publish(plan);
      }
      return { plan, milestone, card: prior };
    }

    const prompt = buildMilestonePrompt(plan, milestone, idx);
    plan.autoAdvance = autoAdvance;
    const now = new Date().toISOString();
    milestone.status = 'running';
    milestone.cardId = null;
    milestone.summary = '';
    milestone.updatedAt = now;
    const card = launchMilestoneCard(plan, milestone, prompt, idx);
    milestone.cardId = card?.id || null;
    // Reconcile if launchMilestoneCard transitioned synchronously to a terminal state
    if (card && ['done', 'failed', 'cancelled'].includes(card.status) && !card.workflow) {
      syncFromCard(card);
    } else {
      plan.status = computePlanStatus(plan);
      plan.updatedAt = new Date().toISOString();
      publish(plan);
    }
    return { plan, milestone, card };
  }

  function syncFromCard(card) {
    if (!card?.planId || !card?.milestoneId) return null;
    const plan = get(card.planId);
    if (!plan) return null;
    const ms = plan.milestones.find((m) => m.id === card.milestoneId);
    if (!ms) return null;
    if (ms.cardId && ms.cardId !== card.id) return null;

    let nextStatus = ms.status;
    let nextSummary = ms.summary;
    if (card.workflow) {
      const wf = card.workflow.status;
      if (wf === 'passed') {
        nextStatus = 'done';
        nextSummary = card.workflow.reason || 'Verified cleanly';
      } else if (wf === 'blocked') {
        nextStatus = 'failed';
        nextSummary = card.workflow.reason || card.failureReason || 'Workflow blocked';
      } else if (wf === 'paused') {
        nextStatus = 'paused';
        nextSummary = card.workflow.reason || 'Paused';
      } else {
        nextStatus = 'running';
        nextSummary = card.workflow.reason || 'Running';
      }
    } else {
      if (card.status === 'done') {
        nextStatus = 'done';
        nextSummary = card.structuredOutcome?.summary || 'Completed cleanly';
      } else if (card.status === 'failed') {
        nextStatus = 'failed';
        nextSummary = card.failureReason || card.structuredOutcome?.reason || 'Failed';
      } else if (card.status === 'cancelled' || card.status === 'interrupted') {
        nextStatus = 'paused';
        nextSummary = card.status === 'interrupted' ? 'Interrupted by restart — ready to resume' : 'Paused/cancelled';
      } else if (card.status === 'running') {
        nextStatus = 'running';
      }
    }

    const prevStatus = ms.status;
    const changed = nextStatus !== prevStatus || nextSummary !== ms.summary;
    if (!changed) return plan;

    ms.status = nextStatus;
    ms.summary = String(nextSummary || '').slice(0, 300);
    ms.updatedAt = new Date().toISOString();
    plan.status = computePlanStatus(plan);
    plan.updatedAt = ms.updatedAt;
    publish(plan);

    // Auto-advance to the next pending milestone when this milestone finishes cleanly!
    if (prevStatus !== 'done' && nextStatus === 'done' && plan.autoAdvance) {
      const nextPending = plan.milestones.find(m => !['done', 'skipped'].includes(m.status));
      if (nextPending?.status === 'pending') {
        setTimeout(() => {
          try {
            const freshPlan = get(plan.id);
            const firstOpen = freshPlan?.milestones.find(m => !['done', 'skipped'].includes(m.status));
            if (freshPlan?.autoAdvance && firstOpen?.id === nextPending.id && firstOpen.status === 'pending' &&
                !freshPlan.milestones.some(m => m.status === 'running')) {
              runMilestone(freshPlan.id, nextPending.id);
            }
          } catch (err) {
            console.warn('[PlanManager] Auto-advance failed:', err.message);
          }
        }, 400);
      }
    }
    return plan;
  }

  return {
    list,
    get,
    create,
    setRemainingMode,
    update,
    remove,
    runMilestone,
    syncFromCard,
  };
}

module.exports = {
  requestedPlanMode,
  shouldAutoMilestone,
  renderPlanMarkdown,
  createPlanManager,
};
