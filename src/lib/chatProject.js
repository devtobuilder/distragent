// Chat and project lists arrive separately. A missing project must never
// redirect a saved conversation to a different project's directory.
export function resolveChatProject(projects, chat, selectedId) {
  if (chat?.projectId) return projects.find(p => p.id === chat.projectId) || null;
  return projects.find(p => p.id === selectedId) || projects[0] || null;
}

export function projectMediaPath(rel) {
  if (typeof rel !== 'string') return null;
  const clean = rel.trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (!clean || clean.includes(':') || clean.split('/').some(part => !part || part === '.' || part === '..')) return null;
  return clean;
}

export function displayedOutcome(message) {
  const outcome = message.outcome;
  if (message.inProgress || outcome?.note || outcome?.state === 'Stopped') return outcome;
  // Older saved inspections could report "Captured" after the vision step failed.
  const vision = message.toolCalls?.findLast(tc => tc.name === 'vision_inspect');
  if (vision?.ok !== false) return outcome;
  return {
    ...outcome,
    state: outcome?.state === 'Incomplete' ? 'Incomplete' : 'Partial',
    note: 'Image analysis failed. Visual claims in this response are unverified.',
  };
}
