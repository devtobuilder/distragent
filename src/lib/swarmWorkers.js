const NODES = ['MAIN', 'DELL', 'LAPTOP'];
const LABELS = {
  planned: 'Queued',
  running: 'Running',
  done: 'Finished',
  failed: 'Failed',
  cancelled: 'Stopped',
  interrupted: 'Interrupted',
  unknown: 'Status unavailable',
};

function files(value) {
  return value.split(',').map(file => file.trim()).filter(Boolean);
}

export function recordSwarmWorker(progress, entry) {
  const text = (entry?.text || '').trim();
  if (text.startsWith('[SYNDICATE] Planning multi-GPU split')) return {};
  const tagged = text.match(/^\[(MAIN|DELL|LAPTOP)\]\s+(.+)$/);
  if (!tagged) return progress;
  const [, node, line] = tagged;
  const worker = progress[node] || { node };
  const assignment = line.match(/^files=\[(.*?)\]\s*->\s*(.*)$/);
  const start = line.match(/^LOCAL-CODER -> (MAIN|DELL|LAPTOP)\b/);
  const finish = line.match(/^FINISHED exit=(\d+|null)(?: \(([^)]+)\))?/);
  const merge = line.match(/^Merged: \[(.*?)\]/);
  const failover = line.match(/^\[failover\] Switching worker to (MAIN|DELL|LAPTOP)\b/i);
  const action = line.match(/^(?:-> .+|--- Turn \d+\/\d+.*|\[auto-recover\].*)$/);
  let next;
  if (assignment) {
    next = { node, status: 'planned', files: files(assignment[1]), task: assignment[2] };
  } else if (start) {
    next = { ...worker, actualNode: start[1], status: 'running', startedAt: entry.ts };
  } else if (finish) {
    next = { ...worker, status: finish[1] === '0' ? 'done' : 'failed', exitCode: finish[1], elapsed: finish[2], endedAt: entry.ts };
  } else if (merge) {
    next = { ...worker, mergedFiles: files(merge[1]) };
  } else if (failover) {
    next = { ...worker, actualNode: failover[1].toUpperCase(), lastAction: line.slice(0, 150) };
  } else if (action) {
    next = { ...worker, status: 'running', lastAction: line.slice(0, 150) };
  } else {
    return progress;
  }
  return { ...progress, [node]: next };
}

export function hydrateSwarm(card, previous) {
  if (card.mode !== 'swarm') return card;
  const sameAttempt = previous?.startedAt === card.startedAt && previous?.retryCount === card.retryCount;
  const prior = sameAttempt ? previous?.swarmProgress || {} : {};
  const milestones = (card.swarmMilestones || []).reduce(recordSwarmWorker, prior);
  const swarmProgress = (card.logs || []).reduce(recordSwarmWorker, milestones);
  return { ...card, swarmProgress };
}

export function getSwarmWorkers(card, cards = []) {
  if (card?.mode !== 'swarm') return [];
  if (card.workflow?.plan) {
    return card.workflow.plan.tasks.map(task => {
      const lane = cards.find(candidate => candidate.workflowId === card.workflowId && candidate.lane === task.node);
      const status = !lane || lane.status === 'idle' ? 'planned' : lane.status;
      return {
        node: task.node.toUpperCase(), task: task.task, files: task.files, cardId: lane?.id,
        stage: lane?.stage || task.stage || 'build',
        thinking: lane ? !lane.noThink : Boolean(task.thinking),
        livePhase: lane?.livePhase || null,
        editedFiles: lane?.editedFiles || [],
        lastCheck: lane?.lastCheck || null,
        status, label: lane?.pendingRetry ? 'Recovery queued' : (LABELS[status] || status),
        startedAt: lane?.startedAt ? new Date(lane.startedAt).toLocaleTimeString() : null,
        endedAt: lane?.endedAt ? new Date(lane.endedAt).toLocaleTimeString() : null,
        attempt: lane?.retryCount || 0,
        failure: lane?.structuredOutcome?.reason || lane?.failureReason,
        exitCode: lane?.exitCode,
        mergedFiles: lane?.mergedFiles, lastAction: lane?.logs?.findLast(entry => /^\s*->/.test(entry.text))?.text,
      };
    });
  }
  const progress = card.swarmProgress || hydrateSwarm(card).swarmProgress;
  return NODES.flatMap(node => {
    const worker = progress[node];
    if (!worker) return [];
    let status = worker.status;
    if (status === 'running' || status === 'planned') {
      if (card.status === 'cancelled') status = 'cancelled';
      else if (card.status === 'interrupted') status = 'interrupted';
      else if (['done', 'failed'].includes(card.status)) status = 'unknown';
    }
    return { ...worker, status, label: LABELS[status] };
  });
}

export function countRunningWorkers(cards) {
  return cards.reduce((count, card) => {
    if (card.status !== 'running' || card.mode === 'verify' || card.mode === 'test') return count;
    if (card.mode !== 'swarm') return count + 1;
    if (card.workflow?.plan) return count;
    return count + getSwarmWorkers(card).filter(worker => worker.status === 'running').length;
  }, 0);
}
