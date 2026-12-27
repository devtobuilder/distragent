// Ordered eligibility for automatic work. Explicit assignments are handled by callers.
function workerOrder({ prompt = '', role, files, allowedFiles } = {}) {
  const text = String(prompt).trim();
  const coding = /\b(?:plan|design|architect|implement|refactor|modify|rewrite|edit|write|build|create|patch|deploy|install|migrate|add)\b/i.test(text);
  if (role === 'worker-qa' || (!coding && /\b(?:review|debug|diagnose|audit|triage|troubleshoot|investigate|trace|fix|regression|root cause)\b/i.test(text))) {
    return ['pool', 'dell', 'main'];
  }
  if (!coding && text.length <= 1200 && Math.max(files?.length || 0, allowedFiles?.length || 0) <= 2 &&
      /^(?:please\s+)?(?:extract|summari[sz]e|classify|list|transcribe|translate|reformat)\b/i.test(text) &&
      !/\b(?:fix|repair|run|execute|delete|update|repository|repo|workspace|project|recursive|all files)\b/i.test(text)) {
    return ['laptop', 'pool', 'dell', 'main'];
  }
  return ['pool', 'main', 'dell'];
}

function supportsWorker(node) {
  return node.online !== false && node.toolsSupported !== false &&
    (!node.capabilities || node.capabilities.includes('tools'));
}

function repairOrder(nodes, previous, stalled) {
  const order = stalled && previous === 'dell' ? ['pool', 'main', 'dell'] : ['pool', 'dell', 'main'];
  return order.map(id => nodes.find(n => n.id === id && supportsWorker(n))).filter(Boolean)
    .sort((a, b) => Number(Boolean(a.busy)) - Number(Boolean(b.busy)));
}

module.exports = { workerOrder, repairOrder, supportsWorker };
