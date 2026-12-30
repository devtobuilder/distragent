export function clusterProgressLabel(status, now = Date.now()) {
  if (status.switching && status.phase === 'loading_model' && status.progress === 46) {
    const elapsed = Math.floor((now - Date.parse(status.updatedAt)) / 1000);
    return elapsed >= 0 ? `Loading · ${elapsed}s since update` : 'Loading…';
  }
  return `${status.progress || 0}%`;
}
