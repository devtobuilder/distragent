// server/engine/TraceStore.cjs — Append-Only JSONL Session Trace Recorder & Chat Forking
// Records structured turn/tool/telemetry events for replay/debugging and supports branching
// any chat conversation from any message index.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT_DIR = path.resolve(__dirname, '../..');
const DEFAULT_TRACES_DIR = path.join(ROOT_DIR, 'data', 'traces');

function safeTraceId(chatId) {
  const clean = String(chatId || 'default').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80);
  return clean || 'default';
}

function createTraceStore({ tracesDir = DEFAULT_TRACES_DIR } = {}) {
  fs.mkdirSync(tracesDir, { recursive: true });

  function traceFileFor(chatId) {
    return path.join(tracesDir, `${safeTraceId(chatId)}.jsonl`);
  }

  function appendTrace(chatId, event) {
    if (!chatId || !event) return;
    try {
      const fp = traceFileFor(chatId);
      const entry = { ts: new Date().toISOString(), ...event };
      fs.appendFileSync(fp, JSON.stringify(entry) + '\n', 'utf8');
    } catch {}
  }

  function readTrace(chatId, { offset = 0, limit = 200 } = {}) {
    const fp = traceFileFor(chatId);
    if (!fs.existsSync(fp)) return { chatId, total: 0, events: [] };
    const lines = fs.readFileSync(fp, 'utf8').split(/\r?\n/).filter(Boolean);
    const start = Math.max(0, Number(offset) || 0);
    const max = Math.min(1000, Math.max(1, Number(limit) || 200));
    const events = [];
    for (const ln of lines.slice(start, start + max)) {
      try { events.push(JSON.parse(ln)); } catch {}
    }
    return { chatId, total: lines.length, offset: start, events };
  }

  function listTraces() {
    try {
      return fs.readdirSync(tracesDir)
        .filter(f => f.endsWith('.jsonl'))
        .map(f => {
          const full = path.join(tracesDir, f);
          const st = fs.statSync(full);
          return { chatId: f.slice(0, -6), bytes: st.size, updatedAt: st.mtime.toISOString() };
        })
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    } catch {
      return [];
    }
  }

  return { appendTrace, readTrace, listTraces, traceFileFor };
}

function forkChatMessages(chat, upToIndex = null) {
  if (!chat || !Array.isArray(chat.messages)) throw new Error('Invalid chat object for forking.');
  const end = upToIndex === null || upToIndex === undefined
    ? chat.messages.length
    : Math.max(1, Math.min(chat.messages.length, Number(upToIndex) + 1));
  const now = Date.now();
  return {
    ...chat,
    id: `chat_${now}_${crypto.randomBytes(3).toString('hex')}`,
    title: `${String(chat.title || 'Chat').replace(/\s*\(Fork\)$/, '')} (Fork)`,
    forkedFrom: { chatId: chat.id, messageCount: end, forkedAt: new Date(now).toISOString() },
    messages: chat.messages.slice(0, end).map(m => ({ ...m })),
    updatedAt: now,
  };
}

let defaultTraceStore = null;
function getDefaultTraceStore() {
  if (!defaultTraceStore) defaultTraceStore = createTraceStore();
  return defaultTraceStore;
}

module.exports = {
  createTraceStore,
  getDefaultTraceStore,
  forkChatMessages,
  DEFAULT_TRACES_DIR,
};
