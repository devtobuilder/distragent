// Keep routing local. Inspect only the current instruction, never the system prompt.
function currentText(messages) {
  const content = messages?.findLast(m => m.role === 'user')?.content;
  return Array.isArray(content) ? (content.find(p => p.type === 'text')?.text || '') : String(content || '');
}

function classifyTask(messages, tools = false) {
  const text = currentText(messages).trim().slice(0, 4096);
  if (!tools && /^(?:please\s+)?(?:extract|summari[sz]e|translate|reformat|classify)\b/i.test(text)) return 'extract';
  if (/\b(?:review|debug|diagnose|audit|fix|bug|regression|traceback|stack trace|failing|troubleshoot|root cause)\b/i.test(text)) return 'review';
  if (/\b(?:plan|architecture|architect|design|reason|prove|derive|optimi[sz]e|complex|multi.file|refactor)\b/i.test(text)) return 'complex';
  if (/\b(?:implement|build|code|program|function|script|python|javascript|typescript|sql|algorithm|api|tests?|create|engine|website|component|install|search|research|update|edit|modify|delete|rename|verify|lua|rust|c\+\+)\b|```/i.test(text)) return 'code';
  return 'chat';
}

const order = {
  chat: ['laptop', 'pool', 'main', 'dell'],
  extract: ['laptop', 'pool', 'main', 'dell'],
  review: ['pool', 'dell', 'main', 'laptop'],
  code: ['pool', 'main', 'dell', 'laptop'],
  complex: ['pool', 'main', 'dell', 'laptop'],
};

function selectTarget(probes, requested, vision, { task = 'chat', tools = false, agenticTools = false, exclude = [] } = {}) {
  const req = String(requested || 'auto').toLowerCase().trim();
  const eligible = probes.filter(p => p.online && !exclude.includes(p.id) &&
    (!vision || p.vision === true) &&
    (!tools || (p.toolsSupported !== false && (!p.capabilities || p.capabilities.includes('tools')))));
  if (!eligible.length) throw new Error(vision ? 'No vision-capable local GPU is available.' : 'No compatible local GPU is available.');
  const explicit = eligible.find(p =>
    String(p.id || '').toLowerCase() === req ||
    String(p.model || '').toLowerCase() === req ||
    p.aliases?.some(a => String(a || '').toLowerCase() === req)
  );
  if (explicit) return explicit;
  const preference = (agenticTools && task === 'chat') ? ['pool', 'main', 'dell', 'laptop'] : (order[task] || order.code);
  const needsLarge = ['complex', 'review', 'code'].includes(task);
  const large = eligible.filter(n => n.id === 'pool' || n.id === 'main' || n.id === 'dell');
  if (needsLarge && tools && !large.length) throw new Error('No eligible Pool, Main, or Dell worker is available.');
  const pool = needsLarge && large.length ? large : eligible;
  const rank = p => preference.includes(p.id) ? preference.indexOf(p.id) : preference.length;
  return pool.sort((a, b) => Number(!!a.busy) - Number(!!b.busy) || rank(a) - rank(b))[0];
}

function reasoningProfile(node, task, override, tools = false) {
  const id = node.id || node.key;
  // llama.cpp uses template switches here. None of these templates supports reasoning_effort.
  const enabled = typeof override === 'boolean' ? override :
    !tools && ((id === 'pool' && ['complex', 'review'].includes(task)) || (id === 'main' && task === 'complex') || (id === 'dell' && task === 'review'));
  const budget = id === 'laptop' ? 3200 : id === 'pool' ? 4500 : id === 'dell' ? 6000 : 8000;
  return { enabled, budget, temperature: enabled ? 0.4 : task === 'extract' ? 0.1 : 0.25 };
}

// The OpenAI proxy must not turn a clean TCP EOF into a successful SSE completion.
async function forwardStream(body, write) {
  const decoder = new TextDecoder();
  let pending = '', finished = false, output = false, done = false;
  function line(raw) {
    const data = raw.trim();
    if (!data.startsWith('data:')) return;
    const value = data.slice(5).trim();
    if (!value) return;
    if (value === '[DONE]') {
      if (!finished || !output) throw new Error('Incomplete model response');
      done = true;
      return;
    }
    const event = JSON.parse(value);
    if (event.error) throw new Error('Model stream error');
    for (const choice of event.choices || []) {
      if (choice.finish_reason) finished = true;
      if (choice.delta?.content?.trim() || choice.delta?.reasoning_content?.trim() || choice.delta?.tool_calls?.length) output = true;
    }
  }
  for await (const chunk of body) {
    pending += decoder.decode(chunk, { stream: true });
    const end = pending.lastIndexOf('\n');
    if (end < 0) continue;
    const block = pending.slice(0, end + 1);
    pending = pending.slice(end + 1);
    for (const raw of block.split('\n')) line(raw);
    write(block);
    if (done) return;
  }
  pending += decoder.decode();
  if (pending.trim()) line(pending);
  if (!finished || !output) throw new Error('Incomplete model response');
  if (pending) write(pending + '\n\n');
  if (!done) write('data: [DONE]\n\n');
}

module.exports = { classifyTask, selectTarget, reasoningProfile, forwardStream };
