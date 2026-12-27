import test from 'node:test';
import assert from 'node:assert/strict';
import { countRunningWorkers, getSwarmWorkers, hydrateSwarm, recordSwarmWorker } from './swarmWorkers.js';

const entry = text => ({ text, ts: '4:12:42 AM' });
const plan = [
  entry('  [MAIN] files=[src/world/CollisionSystem.ts, src/world/CityGraph.ts] -> Fix navigation and collision.'),
  entry('  [DELL] files=[src/vehicles/WheelKinematics.ts] -> Correct wheel kinematics.'),
  entry('  [LAPTOP] files=[src/pedestrians/ExpressionStateMachine.ts] -> Fix expression recovery.'),
];
const starts = ['MAIN', 'DELL', 'LAPTOP'].map(node => entry(`[${node}] LOCAL-CODER -> ${node} (GPU) | cwd: test`));
const card = { mode: 'swarm', status: 'running', startedAt: 'now', retryCount: 0 };

test('counts three processes on a shared swarm card and keeps the assignments distinct', () => {
  const swarm = hydrateSwarm({ ...card, logs: [...plan, ...starts] });
  assert.equal(countRunningWorkers([swarm]), 3);
  assert.deepEqual(getSwarmWorkers(swarm).map(worker => [worker.node, worker.status, worker.files]), [
    ['MAIN', 'running', ['src/world/CollisionSystem.ts', 'src/world/CityGraph.ts']],
    ['DELL', 'running', ['src/vehicles/WheelKinematics.ts']],
    ['LAPTOP', 'running', ['src/pedestrians/ExpressionStateMachine.ts']],
  ]);
});

test('records per-node merge, completion, and GPU failover', () => {
  const swarm = hydrateSwarm({ ...card, logs: [
    ...plan, ...starts,
    entry('[LAPTOP] Merged: [src/pedestrians/ExpressionStateMachine.ts]'),
    entry('[LAPTOP] FINISHED exit=0 (32.4s)'),
    entry('[DELL] [failover] Switching worker to MAIN (GPU).'),
    entry('[MAIN] FINISHED exit=1 (70.0s)'),
  ] });
  const [main, dell, laptop] = getSwarmWorkers(swarm);
  assert.equal(countRunningWorkers([swarm]), 1);
  assert.equal(main.exitCode, '1');
  assert.equal(dell.actualNode, 'MAIN');
  assert.deepEqual(laptop.mergedFiles, ['src/pedestrians/ExpressionStateMachine.ts']);
  assert.equal(laptop.status, 'done');
});

test('retains assignments through log rotation and clears them for a fresh plan', () => {
  const previous = hydrateSwarm({ ...card, logs: [...plan, ...starts] });
  const rotated = hydrateSwarm({ ...card, logs: [entry('[DELL] -> verify_project()')] }, previous);
  assert.equal(countRunningWorkers([rotated]), 3);
  assert.equal(getSwarmWorkers(rotated)[1].task, 'Correct wheel kinematics.');
  assert.equal(getSwarmWorkers(rotated)[1].lastAction, '-> verify_project()');
  assert.deepEqual(recordSwarmWorker(rotated.swarmProgress, entry('[SYNDICATE] Planning multi-GPU split...')), {});
  assert.equal(countRunningWorkers([{ ...rotated, status: 'cancelled' }]), 0);
});

test('rehydrates a fresh session from retained milestones when the detailed logs have rotated', () => {
  const swarm = hydrateSwarm({ ...card, logs: [entry('[DELL] -> verify_project()')], swarmMilestones: [...plan, ...starts] });
  assert.equal(countRunningWorkers([swarm]), 3);
  assert.equal(getSwarmWorkers(swarm)[0].files.length, 2);
  assert.equal(getSwarmWorkers({ ...swarm, status: 'interrupted' })[0].status, 'interrupted');
});
