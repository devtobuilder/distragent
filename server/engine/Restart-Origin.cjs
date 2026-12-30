const fs = require('node:fs');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');

function portOpen(host, port) {
  return new Promise(resolve => {
    const socket = net.connect({ host, port });
    const finish = open => { socket.destroy(); resolve(open); };
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
    socket.setTimeout(400, () => finish(false));
  });
}

async function restart(entry, port, host, log) {
  const connectHost = host === '0.0.0.0' ? '127.0.0.1' : host === '::' ? '::1' : host;
  // Wait for the old listener to close, then give an existing watchdog time to relaunch it.
  const deadline = Date.now() + 15000;
  while (await portOpen(connectHost, port)) {
    if (Date.now() >= deadline) return;
    await delay(250);
  }
  await delay(1500);
  if (await portOpen(connectHost, port)) return;

  const output = fs.openSync(log, 'a');
  try {
    const child = spawn(process.execPath, [entry, String(port)], {
      cwd: process.cwd(),
      detached: true,
      windowsHide: true,
      stdio: ['ignore', output, output],
    });
    child.once('error', err => fs.appendFileSync(log, `Backend restart failed: ${err.message}\n`));
    child.unref();
  } finally {
    fs.closeSync(output);
  }
}

restart(process.argv[2], Number(process.argv[3]), process.argv[4], process.argv[5]).catch(err => {
  fs.appendFileSync(process.argv[5], `Backend restart failed: ${err.message}\n`);
  process.exitCode = 1;
});
