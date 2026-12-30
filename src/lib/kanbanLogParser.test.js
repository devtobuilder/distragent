import test from 'node:test';
import assert from 'node:assert/strict';
import { parseKanbanLogs, formatWorkerToolLabel } from './kanbanLogParser.js';

test('parseKanbanLogs groups thinking, tool calls, outputs, stats, and prose into chat-style turns', () => {
  const logs = [
    { ts: '7:43:40 PM', ch: 'POOL', text: 'LOCAL-CODER -> POOL (18GB Pool) | cwd: C:\\demo' },
    { ts: '7:43:40 PM', ch: 'POOL', text: '--- Turn 1/48 [POOL (18GB Pool)] ---' },
    { ts: '7:44:45 PM', ch: 'POOL', text: '[think] Plan: inspect workspace first.' },
    { ts: '7:44:48 PM', ch: 'POOL', text: '[think] Then install fengari.' },
    { ts: '7:45:00 PM', ch: 'POOL', text: '  [pool :18083 | 79.43s | ~208 chunks (2.6/s) | tools=1 | finish=tool_calls]' },
    { ts: '7:45:00 PM', ch: 'POOL', text: '  -> list_files(.)' },
    { ts: '7:45:00 PM', ch: 'POOL', text: '     <= distra.md | engine.js' },
    { ts: '7:45:01 PM', ch: 'POOL', text: '--- Turn 2/48 [POOL (18GB Pool)] ---' },
    { ts: '7:45:05 PM', ch: 'POOL', text: '  -> run_cmd(node engine.js)' },
    { ts: '7:45:06 PM', ch: 'POOL', text: '     <= Check command failed | TypeError: lauxlib.luaL_openlibs is not a function' },
    { ts: '7:45:07 PM', ch: 'POOL', text: '=== DONE in 2 turns (done) ===' },
  ];

  const { items, channels } = parseKanbanLogs(logs, { cardRunning: false });
  assert.deepEqual(channels, ['POOL']);
  assert.equal(items[0].kind, 'event');
  assert.equal(items[0].title, 'Worker started');

  const t1 = items[1];
  assert.equal(t1.kind, 'turn');
  assert.equal(t1.turnNum, 1);
  assert.equal(t1.thinking, 'Plan: inspect workspace first. Then install fengari.');
  assert.equal(t1.stats.duration, '79.43s');
  assert.equal(t1.tools.length, 1);
  assert.equal(t1.tools[0].name, 'list_files');
  assert.equal(t1.tools[0].ok, true);
  assert.equal(t1.tools[0].output, 'distra.md\nengine.js');

  const t2 = items[2];
  assert.equal(t2.tools[0].name, 'run_cmd');
  assert.equal(t2.tools[0].ok, false);

  assert.equal(items[3].kind, 'event');
  assert.match(items[3].title, /Finished in 2 turns/);
});

test('parseKanbanLogs keeps interleaved multi-agent swarm logs coherent per sub-agent', () => {
  const logs = [
    { ts: '4:00:01 PM', ch: 'SYNDICATE', text: '[MAIN] --- Turn 1/24 [MAIN (RTX 3080)] ---' },
    { ts: '4:00:02 PM', ch: 'SYNDICATE', text: '[DELL] --- Turn 1/24 [DELL (RTX 2070)] ---' },
    { ts: '4:00:03 PM', ch: 'SYNDICATE', text: '[MAIN] [think] Building world module.' },
    { ts: '4:00:04 PM', ch: 'SYNDICATE', text: '[DELL] -> read_file(src/physics.js)' },
    { ts: '4:00:05 PM', ch: 'SYNDICATE', text: '[MAIN] -> write_file(src/world.js)' },
    { ts: '4:00:06 PM', ch: 'SYNDICATE', text: '[DELL] <= 1| export function step() {}' },
    { ts: '4:00:07 PM', ch: 'SYNDICATE', text: '[MAIN] <= Wrote src/world.js (400 bytes)' },
  ];

  const { items, channels } = parseKanbanLogs(logs, { cardRunning: false });
  assert.deepEqual(channels, ['MAIN', 'DELL']);
  const mainTurn = items.find(i => i.kind === 'turn' && i.agent === 'MAIN');
  const dellTurn = items.find(i => i.kind === 'turn' && i.agent === 'DELL');
  assert.equal(mainTurn.thinking, 'Building world module.');
  assert.equal(mainTurn.tools.length, 1);
  assert.equal(mainTurn.tools[0].name, 'write_file');
  assert.equal(dellTurn.tools.length, 1);
  assert.equal(dellTurn.tools[0].name, 'read_file');
  assert.match(dellTurn.tools[0].output, /export function step/);
});

test('formatWorkerToolLabel formats human-readable tool labels', () => {
  assert.equal(formatWorkerToolLabel('web_search', 'fengari lua', { ok: true }), 'Searched web "fengari lua"');
  assert.equal(formatWorkerToolLabel('edit_file', 'engine.js', { ok: false }), 'Edit failed · engine.js');
  assert.equal(formatWorkerToolLabel('read_file', 'main.lua', { running: true }), 'Reading main.lua');
});
