const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createClusterManager, POOL_PROFILES } = require('./ClusterManager.cjs');

test('startup adopts a changed laptop lease only after pinned SSH verification', async () => {
  for (const trusted of [false, true]) {
    let verification;
    const mgr = createClusterManager({
      laptopAddress: '192.168.137.59',
      laptopMac: '02-00-00-00-00-01',
      execPs: async script => ({
        ok: true, stdout: script.includes('Get-NetNeighbor') ? '192.168.137.169\n' : '',
      }),
      execCmd: async (cmd, args) => {
        if (cmd === 'ssh' && args.at(-1) === 'true') verification = args;
        return { ok: trusted, stdout: '' };
      },
      httpFetch: async () => ({ ok: false, status: 0 }),
      tcpProbe: async () => false,
    });
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(verification.includes('HostKeyAlias=workbench-laptop'));
    assert.ok(verification.includes('StrictHostKeyChecking=yes'));
    assert.ok(verification.includes('ainode2@192.168.137.169'));
    assert.equal(mgr.getStatus().network.laptopDirectEndpoint,
      trusted ? '192.168.137.169:50052' : '192.168.137.59:50052');
  }
});

test('only Gemma 26B uses its installed, complete projector', t => {
  const { projectorArgs, POOL_MODELS, poolMicroBatch } = require('./ClusterManager.cjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vision-args-'));
  t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
  const model = POOL_MODELS.find(m => m.id === 'gemma4-26b-a4b-q4');
  const file = path.join(dir,model.projector);
  assert.equal(poolMicroBatch(model,POOL_PROFILES.fast,undefined,false),32);
  assert.equal(poolMicroBatch(model,POOL_PROFILES.fast,undefined,true),280);
  assert.equal(poolMicroBatch(model,POOL_PROFILES.max_ctx,32,true),280);
  assert.deepEqual(projectorArgs(model,dir),[]);
  fs.writeFileSync(file,'GGUF');
  assert.deepEqual(projectorArgs(model,dir),[]);
  assert.deepEqual(projectorArgs({...model,projectorBytes:4},dir),['--mmproj',file,'--no-mmproj-offload']);
  for (const other of POOL_MODELS.filter(m => m !== model)) assert.deepEqual(projectorArgs(other,dir),[]);
});

test('ClusterManager exposes speed profiles and detects Direct Raw TCP Ethernet readiness', async () => {
  assert.equal(POOL_PROFILES.fast.ctxSize, 40960);
  assert.equal(POOL_PROFILES.fast.microBatch, 8);
  assert.equal(POOL_PROFILES.max_ctx.ctxSize, 65536);

  const mgr = createClusterManager({
    execPs: async (script) => {
      if (script.includes('Get-NetIPAddress')) return { ok: true, stdout: '10.10.10.1\n', stderr: '' };
      return { ok: true, stdout: '', stderr: '' };
    },
    tcpProbe: async (host, port) => host === '10.10.10.2' && port === 50052,
    httpFetch: async () => ({ ok: false, status: 0, json: null }),
  });

  const netInfo = await mgr.inspectDirectEthernet();
  assert.equal(netInfo.mainDirectIpConfigured, true);
  assert.equal(netInfo.dellDirectReachable, true);
  assert.equal(netInfo.dellDirectEndpoint, '10.10.10.2:50052');
  assert.equal(netInfo.laptopDirectReachable, false);
  assert.match(netInfo.laptopUfwHint, /ufw allow in on wlp2s0/);
});

test('ClusterManager detects active mode, rejects invalid modes, and runs live speed benchmark', async () => {
  const events = [];
  let rpc = '10.10.10.2:50052';
  let visionOnline = false;
  const mgr = createClusterManager({
    broadcast: (ev, data) => events.push({ ev, data }),
    execPs: async (script) => {
      if (script.includes('Get-NetAdapter')) return { ok: true, stdout: '12\n', stderr: '' };
      if (script.includes('Win32_Process')) return { ok: true, stdout: `llama-server.exe --rpc "${rpc}" --split-mode layer` };
      return { ok: true, stdout: '', stderr: '' };
    },
    execCmd: async (cmd) => {
      if (cmd === 'nvidia-smi') return { ok: true, stdout: 'NVIDIA GeForce RTX 3080, 7120 MiB, 10240 MiB\n', stderr: '' };
      if (cmd === 'ssh') return { ok: true, stdout: 'NVIDIA GeForce RTX 2070, 5810 MiB, 8192 MiB\n', stderr: '' };
      return { ok: true, stdout: '', stderr: '' };
    },
    httpFetch: async (url) => {
      if (url.endsWith(':18083/health')) return { ok: true, status: 200, json: { status: 'ok' } };
      if (url.endsWith(':18082/health') && visionOnline) return { ok: true, status: 200, json: { status: 'ok' } };
      if (url.endsWith(':18083/props')) return { ok: true, json: { model_path: 'C:\\models\\Qwen3.8-27B-UD-Q3_K_XL.gguf' } };
      if (url.endsWith(':18083/v1/chat/completions')) {
        return {
          ok: true,
          status: 200,
          json: {
            choices: [{ message: { content: 'READY' } }],
            timings: { prompt_per_second: 194.6, predicted_per_second: 18.2 },
          },
        };
      }
      return { ok: false, status: 0, json: null };
    },
  });

  assert.equal(await mgr.detectActiveMode(), 'pool2');
  assert.equal(mgr.getStatus().transport, 'direct_tcp');
  assert.equal(mgr.getStatus().network.dellDirectReachable, true);
  assert.equal(mgr.getStatus().activeModelId, 'qwen3.8-27b-q3');
  rpc += ',192.168.137.59:50052';
  visionOnline = true;
  assert.equal(await mgr.detectActiveMode(), 'pool3');
  assert.equal(mgr.getStatus().transport, 'direct_tcp');
  await mgr.inspectDirectEthernet();
  assert.equal(mgr.getStatus().network.laptopDirectReachable,true);
  assert.deepEqual(mgr.getStatus().routes,{dell:'direct',laptop:'direct'});
  rpc = '127.0.0.1:15052,192.168.137.59:50052';
  await mgr.detectActiveMode();
  assert.equal(mgr.getStatus().transport,'hybrid_tcp');
  assert.deepEqual(mgr.getStatus().routes,{dell:'ssh',laptop:'direct'});
  rpc = '127.0.0.1:15052,127.0.0.1:25052';
  await mgr.detectActiveMode();
  assert.equal(mgr.getStatus().transport,'ssh_aesni');
  rpc = 'unrecognized:50100';
  await mgr.detectActiveMode();
  assert.equal(mgr.getStatus().transport,null);
  rpc = '10.10.10.2:50052';
  await assert.rejects(() => mgr.switchMode('invalid_mode'), /Invalid cluster mode/);

  const bench = await mgr.benchmark();
  assert.equal(bench.ok, true);
  assert.equal(bench.mode, 'pool2');
  assert.equal(bench.speed.promptTokPerSec, 194.6);
  assert.equal(bench.speed.genTokPerSec, 18.2);
  assert.match(bench.vram.main, /7120 MiB/);
  assert.match(bench.vram.dell, /5810 MiB/);
  assert.ok(events.some((e) => e.ev === 'cluster_status' && e.data.speed?.genTokPerSec === 18.2));
});

test('ClusterManager prompts UAC when elevated llama-server denies kill and handles UAC cancel cleanly', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'distragent-cluster-'));
  try {
    fs.mkdirSync(path.join(tmp, 'work'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'outputs'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'work', 'Qwen3.8-27B-UD-Q3_K_XL.gguf'), 'stub');
    fs.writeFileSync(path.join(tmp, 'work', 'dell-status.json'), JSON.stringify({ node: 'Dell', pid: 24852 }));

    const phases = [];
    let uacCommand = '';
    const mgr = createClusterManager({
      clusterRoot: tmp,
      broadcast: (_ev, data) => phases.push(data.phase),
      execPs: async (script) => {
        if (script.includes('Get-NetTCPConnection')) return { ok: true, stdout: '24536\n', stderr: '' };
        if (script.includes('Stop-Process') && script.includes('$denied')) return { ok: true, stdout: '24536,24852\n', stderr: '' };
        if (script.includes('-Verb RunAs')) {
          uacCommand = script;
          return { ok: false, code: 2, stdout: 'UAC_CANCELLED=The operation was canceled by the user.', stderr: '' };
        }
        return { ok: true, stdout: '', stderr: '' };
      },
      execCmd: async () => ({ ok: true, stdout: '', stderr: '' }),
      httpFetch: async () => ({ ok: false, status: 0, json: null }),
    });

    await mgr.switchMode('pool2');
    // Wait briefly for background switch promise to settle
    for (let i = 0; i < 30 && mgr.getStatus().switching; i++) {
      await new Promise((r) => setTimeout(r, 25));
    }
    const st = mgr.getStatus();
    assert.equal(st.switching, false);
    assert.equal(st.phase, 'error');
    assert.match(st.error, /UAC/i);
    assert.ok(phases.includes('awaiting_uac'), 'must broadcast awaiting_uac before UAC prompt');
    const encMatch = uacCommand.match(/-EncodedCommand','([A-Za-z0-9+/=]+)'/);
    assert.ok(encMatch, 'UAC call must pass encoded elevated cleanup script');
    const decodedInner = Buffer.from(encMatch[1], 'base64').toString('utf16le');
    assert.match(decodedInner, /24852/, 'UAC stop must include elevated zombie tunnel PID');
    assert.match(decodedInner, /Connect-Worker/, 'UAC sweep must also filter elevated Connect-Worker processes as admin');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('late boot, shutdown and changed lease publish presence without starting models', async () => {
  let up = false, address = '192.168.137.59';
  const updates = [], saved = [];
  const mgr = createClusterManager({
    laptopAddress:address, laptopMac:'02-00-00-00-00-01',
    onLaptopAddress:ip=>saved.push(ip),
    broadcast:(_,s)=>updates.push(s.network.devices),
    httpFetch:async()=>({ok:false}),
    execPs:async script=>({stdout:script.includes('Get-NetAdapter') ? '4' : up && script.includes('Get-NetNeighbor') ? address : ''}),
    tcpProbe:async(host,port)=>up && port===22 && (host===address || host.endsWith('%4')),
    execCmd:async(cmd,args)=>({ok:up && cmd==='ssh' && args.includes('StrictHostKeyChecking=yes') && args.at(-1)==='true'}),
  });
  await mgr.refreshDevices();
  await new Promise(resolve=>setImmediate(resolve));
  up = true;
  await mgr.refreshDevices();
  assert.deepEqual(updates.at(-1),{main:true,dell:true,laptop:true});
  up = false;
  await mgr.refreshDevices();
  assert.deepEqual(updates.at(-1),{main:true,dell:false,laptop:false});
  address = '192.168.137.176';
  up = true;
  await Promise.all([mgr.refreshDevices(),mgr.refreshDevices()]);
  assert.deepEqual(saved,[address]);
  assert.equal(updates.at(-1).laptop,true);
  assert.equal(mgr.getStatus().activeMode,'offline');
});
