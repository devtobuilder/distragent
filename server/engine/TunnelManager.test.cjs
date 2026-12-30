const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createTunnelManager } = require('./TunnelManager.cjs');

function makeFakeChild() {
  const child = new EventEmitter();
  child.pid = 42424;
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  return child;
}

test('TunnelManager blocks start when remote password is not configured', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'distragent-tunnel-'));
  try {
    const mgr = createTunnelManager({
      dataFile: path.join(tmp, 'tunnel.json'),
      isAuthInitialized: () => false,
      findBinary: () => 'C:\\fake\\cloudflared.exe',
    });
    await assert.rejects(() => mgr.start({ mode: 'quick' }), /Remote Login password/i);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('TunnelManager starts quick tunnel, parses trycloudflare URL, broadcasts SSE, and stops cleanly', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'distragent-tunnel-'));
  try {
    const events = [];
    const child = makeFakeChild();
    let killed = false;
    let confirmReachable;
    const reachable = new Promise(resolve => { confirmReachable = resolve; });
    const mgr = createTunnelManager({
      port: 18000,
      dataFile: path.join(tmp, 'tunnel.json'),
      broadcast: (ev, data) => events.push({ ev, data }),
      isAuthInitialized: () => true,
      findBinary: () => 'C:\\fake\\cloudflared.exe',
      probePublicOrigin: () => reachable,
      spawnProc: () => {
        setTimeout(() => {
          child.stderr.emit('data', Buffer.from('2026-12-27 INF |  https://cool-demo-test.trycloudflare.com  |\n'));
        }, 20);
        return child;
      },
      killTree: () => {
        killed = true;
        setTimeout(() => child.emit('close', 0), 10);
      },
    });

    const starting = mgr.start({ mode: 'quick' });
    await new Promise(resolve => setTimeout(resolve, 40));
    assert.equal(mgr.getStatus().running, false);
    assert.equal(mgr.getStatus().url, null);
    confirmReachable(true);
    const started = await starting;
    assert.equal(started.running, true);
    assert.equal(started.status, 'running');
    assert.equal(started.url, 'https://cool-demo-test.trycloudflare.com');
    assert.ok(events.some((e) => e.ev === 'tunnel_status' && e.data.url === 'https://cool-demo-test.trycloudflare.com'));

    const stopped = await mgr.stop();
    assert.equal(killed, true);
    assert.equal(stopped.running, false);
    assert.equal(stopped.status, 'stopped');
    assert.equal(stopped.url, null);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('TunnelManager saves named tunnel token & hostname without exposing raw token', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'distragent-tunnel-'));
  try {
    const mgr = createTunnelManager({
      dataFile: path.join(tmp, 'tunnel.json'),
      isAuthInitialized: () => true,
      findBinary: () => 'C:\\fake\\cloudflared.exe',
    });
    const st = mgr.updateConfig({ token: 'secret-cf-token-123', customHostname: 'distragent.example.com' });
    assert.equal(st.hasSavedToken, true);
    assert.equal(st.customHostname, 'https://distragent.example.com');
    assert.equal('token' in st, false, 'raw token must never be exposed in API status');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
