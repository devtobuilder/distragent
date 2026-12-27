// server/engine/CloudManager.test.cjs — Unit tests for Gemini Neon (agy) & Astra 6.3 (codex) Cloud Manager
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  extractPayload,
  parseAgyUsageLines,
  resolveAgyModelId,
  createCloudManager,
} = require('./CloudManager.cjs');

function makeTempDir(prefix = 'distragent-cloud-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('quota cooldown survives restart, isolates providers and expires without a probe', async t => {
  const tmp = makeTempDir();
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  let time = Date.now();
  let calls = 0;
  const options = {
    dataFile: path.join(tmp, 'manager.json'), now: () => time,
    findAgyImpl: () => 'fake-agy', findCodexImpl: () => 'fake-codex',
    execFileImpl: async () => ++calls === 1 ? { ok: false, stderr: 'Individual quota reached.' }
      : { ok: true, stdout: 'ok' },
  };
  let cm = createCloudManager(options);
  cm.updateConfig({ mode: 'plan_and_stuck' });
  const first = await cm.askManager({ question: 'test' });
  assert.equal(first.degraded, true);
  cm = createCloudManager(options);
  assert.equal(cm.isEnabledForRescue(), false);
  assert.equal(cm.isEnabledForPlan(), false);
  assert.equal(cm.getStatusSync().providers['gemini-neon'].retryAt, first.retryAt);
  assert.equal((await cm.askManager({ force: true })).blocked, true);
  assert.equal(calls, 1);
  assert.equal((await cm.askManager({ managerOverride: 'astra-6.3' })).ok, true);
  time += 30 * 60_000;
  assert.equal(cm.getStatusSync().degraded, false);
  assert.equal(cm.isEnabledForPlan(), true);
  assert.equal((await cm.askManager()).ok, true);
  assert.equal(calls, 3);
});

test('extractPayload, parseAgyUsageLines, and resolveAgyModelId work cleanly', () => {
  const p1 = extractPayload(JSON.stringify({ result: 'Check line 42: missing await.' }));
  assert.equal(p1.text, 'Check line 42: missing await.');

  const p2 = extractPayload(JSON.stringify({ response: '{"title":"T","summary":"S","milestones":[{"title":"M1"},{"title":"M2"}]}' }));
  assert.equal(p2.parsed.title, 'T');
  assert.equal(p2.parsed.milestones.length, 2);

  assert.equal(resolveAgyModelId('low'), 'gemini-4-neon-low');
  assert.equal(resolveAgyModelId('xhigh'), 'gemini-4-neon-xhigh');

  const usage = parseAgyUsageLines(
    'Gemini Models\tWeekly Limit Remaining\t36%\t2027-01-01T20:20:52Z\n' +
    'Gemini Models\tFive Hour Limit Remaining\t28%\t2026-12-27T01:09:30Z\n'
  );
  assert.equal(usage.length, 2);
  assert.equal(usage[0].remaining, '36%');
});

test('createCloudManager supports Gemini Neon and Astra 6.3, thought levels, and strict per-card/workflow caps', async () => {
  const tmp = makeTempDir();
  const dataFile = path.join(tmp, 'cloud-manager.json');
  const calls = [];

  try {
    const cm = createCloudManager({
      dataFile,
      findAgyImpl: () => 'C:\\fake\\agy.exe',
      findCodexImpl: () => 'C:\\fake\\codex.cmd',
      execFileImpl: async (bin, args, opts) => {
        calls.push({ bin, args, opts });
        if (bin.includes('agy') && args[0] === 'usage') {
          return { ok: true, stdout: 'Gemini Models\tWeekly Limit Remaining\t80%\t2027-01-01T00:00:00Z\n', stderr: '' };
        }
        if (bin.includes('codex') && args[0] === 'login') {
          return { ok: true, stdout: 'Logged in using ChatGPT\n', stderr: '' };
        }
        if (bin.includes('codex')) {
          return { ok: true, stdout: 'Astra 6.3 advice: add await before res.json().', stderr: '' };
        }
        return { ok: true, stdout: JSON.stringify({ result: 'Gemini Neon advice: use Web Crypto crypto.subtle.sign.' }), stderr: '' };
      },
    });

    assert.equal(cm.isEnabledForRescue(), true);
    assert.equal(cm.isEnabledForPlan(), false);
    assert.equal(cm.getStatusSync().manager, 'gemini-neon');
    assert.equal(cm.getStatusSync().effort, 'medium');

    // 1st call on card_1 uses Gemini Neon with --model gemini-4-neon-medium
    const r1 = await cm.askManager({ question: 'How to sign cookie?', cwd: tmp, cardId: 'card_1', workflowId: 'wf_1' });
    assert.equal(r1.ok, true);
    assert.equal(r1.manager, 'gemini-neon');
    assert.match(r1.advice, /crypto\.subtle\.sign/);
    assert.ok(calls[0].args.includes('gemini-4-neon-medium'));

    // 2nd call on same card_1 is strictly blocked (default maxCallsPerCard = 1)
    const r2 = await cm.askManager({ question: 'Another question?', cwd: tmp, cardId: 'card_1', workflowId: 'wf_1' });
    assert.equal(r2.ok, false);
    assert.equal(r2.blocked, true);

    // Switch to Astra 6.3 with High thought -> uses codex exec --model gpt-6.3-astra --effort high --sandbox read-only & strips OPENAI_API_KEY
    cm.updateConfig({ manager: 'astra-6.3', effort: 'high' });
    const r3 = await cm.askManager({ question: 'Fix verify error', cwd: tmp, cardId: 'card_2', workflowId: 'wf_1' });
    assert.equal(r3.ok, true);
    assert.equal(r3.manager, 'astra-6.3');
    assert.match(r3.advice, /Astra 6\.3 advice/);
    const codexCall = calls[calls.length - 1];
    assert.ok(codexCall.args.includes('gpt-6.3-astra'));
    assert.ok(codexCall.args.includes('high'));
    assert.ok(codexCall.args.includes('read-only'));
    assert.equal(codexCall.opts.stripOpenAiApiKey, true);

    // 3rd call on wf_1 blocked by workflow cap (maxCallsPerWorkflow = 2)
    const r4 = await cm.askManager({ question: 'Third try?', cwd: tmp, cardId: 'card_3', workflowId: 'wf_1' });
    assert.equal(r4.ok, false);
    assert.equal(r4.blocked, true);

    // Turning mode OFF blocks non-forced calls
    cm.updateConfig({ mode: 'off' });
    const rOff = await cm.askManager({ question: 'Should block', cwd: tmp, cardId: 'card_4' });
    assert.equal(rOff.ok, false);
    assert.match(rOff.error, /OFF/);

    // Provider status reports both Gemini Neon and Astra 6.3 authenticated
    const status = await cm.getStatus({ includeUsage: true, forceUsage: true });
    assert.equal(status.providers['gemini-neon'].authenticated, true);
    assert.equal(status.providers['astra-6.3'].authenticated, true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('CloudManager rejects empty advice without burning budgets and fails over to astra-6.3 when allowFallback is true', async (t) => {
  const tmp = makeTempDir();
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const seenArgs = [];
  let agyResponse = { ok: true, stdout: JSON.stringify({ status: 'SUCCESS', response: '' }), stderr: '' };

  const cm = createCloudManager({
    dataFile: path.join(tmp, 'cm.json'),
    findAgyImpl: () => 'C:\\fake\\agy.exe',
    findCodexImpl: () => 'C:\\fake\\codex.cmd',
    execFileImpl: async (bin, args) => {
      seenArgs.push({ bin, args });
      if (bin.includes('agy')) return agyResponse;
      return { ok: true, stdout: 'Fallback advice from Astra 6.3: fix import path.', stderr: '' };
    },
  });

  // 1. Empty agy response without fallback -> ok: false, does NOT increment totalCalls or card/workflow caps, no --mode plan flag
  const emptyRes = await cm.askManager({ question: 'Why failed?', cwd: tmp, cardId: 'c1', workflowId: 'w1' });
  assert.equal(emptyRes.ok, false);
  assert.equal(emptyRes.advice, '');
  assert.equal(cm.getStatusSync().totalCalls, 0);
  assert.ok(!seenArgs[0].args.includes('--mode'));

  // 2. Same card/workflow can still call WITH allowFallback -> automatically fails over to astra-6.3!
  const fallbackRes = await cm.askManager({ question: 'Why failed?', cwd: tmp, cardId: 'c1', workflowId: 'w1', allowFallback: true });
  assert.equal(fallbackRes.ok, true);
  assert.equal(fallbackRes.manager, 'astra-6.3');
  assert.match(fallbackRes.advice, /Fallback advice from Astra 6\.3/);
  assert.equal(cm.getStatusSync().totalCalls, 1);

  // 3. Quota exhaustion with reset duration parses duration and falls back cleanly when allowFallback: true
  agyResponse = { ok: false, stderr: 'RESOURCE_EXHAUSTED: Individual quota reached. Resets in 1h20m36s.', stdout: '' };
  const quotaFallback = await cm.askManager({ question: 'Another issue', cwd: tmp, cardId: 'c2', workflowId: 'w2', allowFallback: true });
  assert.equal(quotaFallback.ok, true);
  assert.equal(quotaFallback.manager, 'astra-6.3');
  assert.equal(cm.isEnabledForRescue({ allowFallback: true }), true);
});
