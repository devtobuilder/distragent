const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  resolveModelSelection,
  resolveAgentName,
  extractUserParts,
  createOpenCodeBridge,
} = require('./OpenCodeBridge.cjs');

test('resolveModelSelection maps chatMode and aliases cleanly', () => {
  assert.deepEqual(resolveModelSelection({ chatMode: 'auto' }), { providerID: 'distragent', modelID: 'workbench-reasoning' });
  assert.deepEqual(resolveModelSelection({ model: 'workbench-auto', chatMode: 'auto' }), { providerID: 'distragent', modelID: 'workbench-reasoning' });
  assert.deepEqual(resolveModelSelection({ chatMode: 'auto', enableThinking: false }), { providerID: 'distragent', modelID: 'workbench-pooled' });
  assert.deepEqual(resolveModelSelection({ chatMode: 'chat' }), { providerID: 'distragent', modelID: 'workbench-fast' });
  assert.deepEqual(resolveModelSelection({ model: 'workbench-vision' }), { providerID: 'distragent', modelID: 'workbench-vision' });
  assert.deepEqual(resolveModelSelection({ model: 'gpu-pool/workbench-pooled' }), { providerID: 'gpu-pool', modelID: 'workbench-pooled' });
  assert.equal(resolveAgentName({ chatMode: 'plan' }), 'plan');
  assert.equal(resolveAgentName({ chatMode: 'auto' }), 'build');
});

test('extractUserParts extracts text, workflowFiles, and base64 image attachments', () => {
  const { parts, text } = extractUserParts({
    messages: [
      { role: 'user', content: 'old message' },
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Inspect this screenshot' },
          { type: 'image_url', image_url: { url: 'data:image/png;base64,iVBORw0KGgo=' } },
        ],
      },
    ],
    workflowFiles: ['src/app.js'],
  });
  assert.match(text, /Inspect this screenshot/);
  assert.match(text, /src\/app\.js/);
  assert.equal(parts.length, 2);
  assert.equal(parts[0].type, 'text');
  assert.equal(parts[1].type, 'file');
  assert.equal(parts[1].mime, 'image/png');
});

test('OpenCodeBridge translates OpenCode SSE events (thinking, tools, text, permissions, done) into Distragent SSE', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-bridge-test-'));
  let permissionReplied = null;
  let sseRes = null;

  const mockServer = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    if (req.method === 'GET' && u.pathname === '/global/health') {
      res.writeHead(200, { 'Content-Type': 'application/json', Connection: 'close' });
      res.end(JSON.stringify({ healthy: true, version: '1.19.6' }));
      return;
    }
    if (req.method === 'POST' && u.pathname === '/session') {
      res.writeHead(200, { 'Content-Type': 'application/json', Connection: 'close' });
      res.end(JSON.stringify({ id: 'ses_mock_1' }));
      return;
    }
    if (req.method === 'GET' && u.pathname === '/event') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'close' });
      res.write('data: {"type":"server.connected","properties":{}}\n\n');
      sseRes = res;
      return;
    }
    if (req.method === 'POST' && u.pathname === '/permission/per_1/reply') {
      let body = '';
      req.on('data', c => body += c);
      req.on('end', () => {
        permissionReplied = JSON.parse(body);
        res.writeHead(200, { 'Content-Type': 'application/json', Connection: 'close' });
        res.end('true');
      });
      return;
    }
    if (req.method === 'POST' && u.pathname === '/session/ses_mock_1/prompt_async') {
      res.writeHead(204, { Connection: 'close' });
      res.end();
      setTimeout(() => {
        const emit = (obj) => sseRes?.write(`data: ${JSON.stringify(obj)}\n\n`);
        emit({ type: 'message.updated', properties: { sessionID: 'ses_mock_1', info: { id: 'msg_u1', role: 'user', sessionID: 'ses_mock_1' } } });
        emit({ type: 'message.part.updated', properties: { sessionID: 'ses_mock_1', part: { id: 'prt_u1', messageID: 'msg_u1', type: 'text', text: 'Hi' } } });
        emit({ type: 'message.updated', properties: { sessionID: 'ses_mock_1', info: { id: 'msg_a1', role: 'assistant', sessionID: 'ses_mock_1' } } });
        emit({ type: 'message.part.updated', properties: { sessionID: 'ses_mock_1', part: { id: 'prt_s1', messageID: 'msg_a1', type: 'step-start' } } });
        emit({ type: 'message.part.updated', properties: { sessionID: 'ses_mock_1', part: { id: 'prt_r1', messageID: 'msg_a1', type: 'reasoning', text: '' } } });
        emit({ type: 'message.part.delta', properties: { sessionID: 'ses_mock_1', messageID: 'msg_a1', partID: 'prt_r1', field: 'text', delta: 'Thinking...' } });
        emit({ type: 'permission.asked', properties: { sessionID: 'ses_mock_1', id: 'per_1' } });
        emit({ type: 'message.part.updated', properties: { sessionID: 'ses_mock_1', part: { id: 'prt_t1', callID: 'call_1', messageID: 'msg_a1', type: 'tool', tool: 'bash', state: { status: 'running', input: { command: 'echo hi' }, time: { start: 100 } } } } });
        emit({ type: 'message.part.updated', properties: { sessionID: 'ses_mock_1', part: { id: 'prt_t1', callID: 'call_1', messageID: 'msg_a1', type: 'tool', tool: 'bash', state: { status: 'completed', input: { command: 'echo hi' }, output: 'hi', time: { start: 100, end: 145 } } } } });
        emit({ type: 'message.part.updated', properties: { sessionID: 'ses_mock_1', part: { id: 'prt_c1', messageID: 'msg_a1', type: 'text', text: '', time: { start: 200 } } } });
        emit({ type: 'message.part.delta', properties: { sessionID: 'ses_mock_1', messageID: 'msg_a1', partID: 'prt_c1', field: 'text', delta: 'Hello ' } });
        emit({ type: 'message.part.delta', properties: { sessionID: 'ses_mock_1', messageID: 'msg_a1', partID: 'prt_c1', field: 'text', delta: 'world!' } });
        emit({ type: 'message.part.updated', properties: { sessionID: 'ses_mock_1', part: { id: 'prt_f1', messageID: 'msg_a1', type: 'step-finish', tokens: { input: 500, output: 12, reasoning: 8, cache: { read: 400 } } } } });
        setTimeout(() => emit({ type: 'session.idle', properties: { sessionID: 'ses_mock_1' } }), 80);
      }, 20);
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise(r => mockServer.listen(0, '127.0.0.1', r));
  const port = mockServer.address().port;
  const bridge = createOpenCodeBridge({ dataDir: tmpDir, port });

  const events = [];
  const fakeReq = { setTimeout() {} };
  const fakeRes = {
    writableEnded: false,
    setTimeout() {},
    writeHead() {},
    flushHeaders() {},
    on() {},
    write(chunk) {
      const m = /^event:\s*(\S+)\ndata:\s*(.+)$/m.exec(String(chunk));
      if (m) events.push({ event: m[1], data: JSON.parse(m[2]) });
    },
    end() { this.writableEnded = true; },
  };

  try {
    await bridge.handleChatStream(fakeReq, fakeRes, {
      chatId: 'chat_test_1',
      turnId: 'turn_test_1',
      cwd: tmpDir,
      messages: [{ role: 'user', content: 'Hi' }],
    }, { defaultWorkspace: tmpDir });

    const thinking = events.filter(e => e.event === 'thinking').map(e => e.data.delta).join('');
    const content = events.filter(e => e.event === 'content').map(e => e.data.delta).join('');
    const toolStart = events.find(e => e.event === 'tool_start');
    const toolResult = events.find(e => e.event === 'tool_result');
    const done = events.find(e => e.event === 'done');

    assert.equal(thinking, 'Thinking...');
    assert.equal(content, 'Hello world!');
    assert.equal(toolStart.data.name, 'bash');
    assert.equal(toolResult.data.ok, true);
    assert.equal(toolResult.data.output, 'hi');
    assert.equal(toolResult.data.ms, 45);
    assert.equal(done.data.stats.promptTokens, 500);
    assert.equal(done.data.stats.cachedTokens, 400);
    assert.deepEqual(permissionReplied, { reply: 'always' });
  } finally {
    bridge.dispose();
    try { sseRes?.end(); } catch {}
    try { mockServer.closeAllConnections?.(); } catch {}
    mockServer.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
