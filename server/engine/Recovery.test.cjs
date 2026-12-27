const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { diagnose, recoverCheck, parseError } = require('./Recovery.cjs');
const { research } = require('./Research.cjs');
const { restoreTool } = require('./Tool-Manager.cjs');
const { buildToolSet, inspectWorkspaceFacts } = require('./ToolRegistry.cjs');
const { runFocusedCheck, runWorker } = require('./WorkerRunner.cjs');
const { verifyProjectAsync } = require('./Verify-Project.cjs');

function workspace(t) {
  const cwd = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'local recovery '));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  return cwd;
}

test('real node --test failure in a spaced path gets a parser-validated edit and full recheck', async t => {
  const context = process.env.NODE_TEST_CONTEXT;
  delete process.env.NODE_TEST_CONTEXT;
  t.after(() => { if (context) process.env.NODE_TEST_CONTEXT = context; });
  const cwd = workspace(t);
  const file = path.join(cwd, 'auth.test.ts');
  const src = [
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';",
    'const db = {',
    '  selectFrom() {',
    '    return {',
    '      get: () => 42,',
    '    }),',
    '  },',
    '};',
    "test('mock', () => assert.equal(db.selectFrom().get(), 42));",
  ].join('\r\n');
  fs.writeFileSync(file, src);
  fs.writeFileSync(path.join(cwd, 'package.json'), JSON.stringify({ type: 'module', scripts: { test: 'node --test' } }));
  const initial = await verifyProjectAsync(cwd);
  assert.equal(initial.ok, false, initial.details);
  const d = diagnose(cwd, initial);
  assert.equal(d.location?.line, 7);
  assert.equal(d.category, 'syntax');
  assert.equal((await runFocusedCheck(cwd, ['auth.test.ts'], inspectWorkspaceFacts(cwd))).ok, false);
  const actions = [];
  const result = await recoverCheck(cwd, initial, verifyProjectAsync, { record: step => actions.push(step) });
  assert.equal(result.ok, true, result.details);
  assert.equal(actions.length, 1);
  assert.equal(fs.readFileSync(file, 'utf8'), src.replace('}),', '};'));
  assert.equal((await runFocusedCheck(cwd, ['auth.test.ts'], inspectWorkspaceFacts(cwd))).ok, true);
});

test('rejects out-of-workspace, stale and ambiguous fixes', async t => {
  const cwd = workspace(t);
  const file = path.join(workspace(t), 'other.ts');
  const bad = 'function f(){ return {\n}),\n}';
  fs.writeFileSync(file, bad);
  assert.equal(parseError(bad).line, 2);
  const error = (f, n) => ({ ok: false, details: pathToFileURL(f).href + ':' + n + '\nSyntaxError: Unexpected token' });
  const noRun = () => assert.fail('Unexpected recheck');
  await recoverCheck(cwd, error(file, 2), noRun);
  assert.equal(fs.readFileSync(file, 'utf8'), bad);
  const local = path.join(cwd, 'local.ts');
  fs.writeFileSync(local, bad);
  await recoverCheck(cwd, error(local, 1), noRun);
  fs.appendFileSync(local, '\nconst x = ;');
  await recoverCheck(cwd, error(local, 2), noRun);
  assert.equal(fs.readFileSync(local, 'utf8'), bad + '\nconst x = ;');
});

test('one verified install per missing dependency, no shell flags or invented package names', async t => {
  const cwd = workspace(t);
  const manifest = JSON.stringify({ dependencies: { demo: '1.0.0' } });
  fs.writeFileSync(path.join(cwd, 'package.json'), manifest);
  const failure = { ok: false, details: "Error: Cannot find package 'demo' imported from test.mjs" };
  let installs = 0, checks = 0;
  const run = async (cmd, opts) => {
    installs++;
    assert.match(cmd, /--ignore-scripts.*-- demo@1\.0\.0$/);
    assert.equal(opts.cwd, cwd);
    fs.mkdirSync(path.join(cwd, 'node_modules/demo'), { recursive: true });
    fs.writeFileSync(path.join(cwd, 'node_modules/demo/package.json'), '{}');
    return { ok: true };
  };
  const install = (dir, d) => restoreTool(dir, d, { run });
  await recoverCheck(cwd, failure, async () => { checks++; return failure; }, { install });
  for (const tool of ['--global', 'fake-package', 'x&echo', '../demo', 'file:temp']) {
    assert.equal((await install(cwd, { category: 'dependency', tool })).ok, false);
  }
  assert.equal(installs, 1);
  assert.equal(checks, 1);
  assert.equal(fs.readFileSync(path.join(cwd, 'package.json'), 'utf8'), manifest);
});

test('worker documentation tool chooses public sources without sending private diagnostics', async t => {
  const cwd = workspace(t);
  assert.ok(buildToolSet({ cwd, role: 'worker-code' }).some(t => t.function.name === 'lookup_docs'));
  const urls = [];
  const request = async url => {
    urls.push(url);
    return new Response('<main>Public docs about bind() with sample use and a description of the relevant method.</main>');
  };
  const docs = await research({ message: 'Error: Illegal arguments: undefined, string' },
    { details: 'D1Database privateIdentifier example@private.test C:/private-path' }, request);
  assert.equal(docs.sources.length, 2);
  assert.match(docs.text, /bind\(\)/);
  const rss = await research({ message: 'pytest EACCES myPrivateFunction' }, {}, async url => {
    urls.push(url);
    return new Response('<item><link>https://docs.python.org/3/test</link><description>Test docs</description></item>');
  });
  assert.match(rss.text, /Test docs/);
  assert.doesNotMatch(urls.join(' '), /private|example@/i);
});

test('blocked worker consults docs, applies the alternative and reruns the failing check', async t => {
  const cwd = workspace(t);
  fs.writeFileSync(path.join(cwd, 'package.json'), JSON.stringify({ scripts: { test: 'node check.cjs' } }));
  fs.writeFileSync(path.join(cwd, 'check.cjs'), "require('node:assert').equal(require('./value.cjs'),42)");
  fs.writeFileSync(path.join(cwd, 'value.cjs'), 'module.exports = 41;');
  const calls = [
    ['run_script', { script: 'test' }],
    ['report_blocked', { reason: 'AssertionError in node --test' }],
    ['edit_file', { path: 'value.cjs', oldText: 'module.exports = 41;', newText: 'module.exports = 42;' }],
    ['run_script', { script: 'test' }],
    ['complete_task', { summary: 'Verified' }],
  ];
  const requests = [];
  let lookups = 0;
  t.mock.method(global, 'fetch', async (url, opts) => {
    if (url.startsWith('https://')) {
      lookups++;
      return new Response('<main>Compare the returned value against the expected contract before changing assertions. </main>');
    }
    requests.push(JSON.parse(opts.body));
    const [name, args] = calls.shift();
    const delta = { tool_calls: [{ index: 0, id: 'call' + requests.length, function: { name, arguments: JSON.stringify(args) } }] };
    return new Response('data: ' + JSON.stringify({ choices: [{ delta, finish_reason: 'tool_calls' }] }) + '\n\n');
  });
  const result = await runWorker({ node: 'main', noThink: true, prompt: 'Fix the returned value', maxTurns: 5, cwd, repoMap: false });
  assert.equal(result.status, 'done');
  assert.equal(lookups, 1);
  assert.match(requests[2].messages.at(-1).content, /expected contract/);
  assert.equal(result.checksRun, 2);
  assert.equal(fs.readFileSync(path.join(cwd, 'value.cjs'), 'utf8'), 'module.exports = 42;');
});
