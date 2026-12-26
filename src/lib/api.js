export async function apiJson(url, opts = {}) {
  const res = await fetch(url, {
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
    ...opts,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

export const api = {
  authStatus: () => apiJson('/api/auth/status'),
  authSetup: (username, password) => apiJson('/api/auth/setup', { method: 'POST', body: JSON.stringify({ username, password }) }),
  authLogin: (username, password) => apiJson('/api/auth/login', { method: 'POST', body: JSON.stringify({ username, password }) }),
  authLogout: () => apiJson('/api/auth/logout', { method: 'POST' }),
  getAgents: () => apiJson('/agents'),
  getCards: () => apiJson('/api/kanban'),
  createCard: (payload) => apiJson('/api/kanban', { method: 'POST', body: JSON.stringify(payload) }),
  updateCard: (id, payload) => apiJson(`/api/kanban/${id}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  runCard: (id) => apiJson(`/api/kanban/${id}/run`, { method: 'POST' }),
  cancelCard: (id) => apiJson(`/api/kanban/${id}/cancel`, { method: 'POST' }),
  deleteCard: (id) => apiJson(`/api/kanban/${id}`, { method: 'DELETE' }),
  getChats: () => apiJson('/api/chats'),
  saveChat: (chat) => apiJson('/api/chats', { method: 'POST', body: JSON.stringify(chat) }),
  deleteChat: (id) => apiJson(`/api/chats/${id}`, { method: 'DELETE' }),
  getProjects: () => apiJson('/api/projects'),
  createProject: (payload) => apiJson('/api/projects', { method: 'POST', body: JSON.stringify(payload) }),
  deleteProject: (id) => apiJson(`/api/projects/${id}`, { method: 'DELETE' }),
  pickFolder: () => apiJson('/api/projects/pick-folder', { method: 'POST' }),
  listFs: (p = '') => apiJson(`/api/fs/list${p ? `?path=${encodeURIComponent(p)}` : ''}`),
  mkdirFs: (parentPath, name) => apiJson('/api/fs/mkdir', { method: 'POST', body: JSON.stringify({ parentPath, name }) }),
  getFileContent: (cwd, rel) => apiJson(`/api/file-content?cwd=${encodeURIComponent(cwd)}&rel=${encodeURIComponent(rel)}`),
  getVoiceStatus: () => apiJson('/api/voice/status'),
  getSkills: () => apiJson('/api/skills'),
  toggleSkill: (id, enabled) => apiJson(`/api/skills/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ enabled }) }),
  saveSkill: (payload) => apiJson('/api/skills', { method: 'POST', body: JSON.stringify(payload) }),
  getPersonalization: () => apiJson('/api/personalization'),
  savePersonalization: (payload) => apiJson('/api/personalization', { method: 'POST', body: JSON.stringify(payload) }),
  getRepoMap: (cwd) => apiJson(`/api/repo-map?cwd=${encodeURIComponent(cwd)}`),
  getSnapshots: (cwd) => apiJson(`/api/snapshots?cwd=${encodeURIComponent(cwd)}`),
  undoSnapshot: (cwd, id = null) => apiJson('/api/snapshots/undo', { method: 'POST', body: JSON.stringify({ cwd, id }) }),
  getScreenshots: () => apiJson('/api/screenshots'),
  visionInspect: (payload) => apiJson('/api/vision', { method: 'POST', body: JSON.stringify(payload) }),
};
