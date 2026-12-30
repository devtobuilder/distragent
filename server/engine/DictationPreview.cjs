const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');

// Keep provisional transcription local and reuse one model across partial
// recordings. Final dictation still uses the full decoder.
let service;
let retryAt = 0;
function dispose(instance) {
  clearTimeout(instance.timer);
  if (service === instance) service = undefined;
  if (instance.child?.exitCode === null) instance.child.kill();
}
process.once('exit', () => { if (service) dispose(service); });

function loopbackPort() {
  return new Promise((resolve,reject) => {
    const listener = net.createServer();
    listener.once('error',reject);
    listener.listen(0,'127.0.0.1',() => {
      const port = listener.address().port;
      listener.close(() => resolve(port));
    });
  });
}

async function launch(instance, bin, model) {
  const port = await loopbackPort();
  const prefix = '/' + randomUUID();
  const base = 'http://127.0.0.1:' + port + prefix;
  const child = instance.child = spawn(bin, [
    '-m',model,'-l','en','-t','6','-ac','320','-bo','1','-bs','1','-nf',
    '--host','127.0.0.1','--port',String(port),'--request-path',prefix,
  ], {cwd:path.dirname(bin),windowsHide:true,stdio:'ignore'});
  child.on('error',() => dispose(instance));
  child.once('exit',() => dispose(instance));
  child.unref();
  const deadline = Date.now()+6500;
  while (service === instance && Date.now() < deadline) {
    try {
      const response = await fetch(base+'/',{signal:AbortSignal.timeout(250)});
      await response.body?.cancel();
      if (service === instance && child.exitCode === null) return base+'/inference';
    } catch {}
    await delay(75);
  }
  throw new Error('Local dictation preview unavailable');
}

function warm(bin,model) {
  if (!bin || !model || Date.now()<retryAt) return Promise.resolve(null);
  if (!service) {
    const instance = service = {};
    instance.ready = launch(instance,bin,model).catch(() => {
      retryAt = Date.now()+30000;
      dispose(instance);
      return null;
    });
  }
  const instance = service;
  clearTimeout(instance.timer);
  instance.timer = setTimeout(() => dispose(instance),90000);
  instance.timer.unref();
  return instance.ready;
}

async function transcribe(bin,model,wav) {
  const endpoint = await warm(bin,model);
  if (!endpoint) return null;
  const form = new FormData();
  form.append('file',new Blob([wav],{type:'audio/wav'}),'preview.wav');
  form.append('response_format','json');
  const result = await fetch(endpoint,{method:'POST',body:form,signal:AbortSignal.timeout(1800)});
  if (!result.ok) throw new Error('Whisper preview returned HTTP '+result.status);
  const {text} = await result.json();
  if (typeof text !== 'string') throw new Error('Whisper preview returned no text');
  return text.replace(/\[BLANK_AUDIO\]/gi,'').trim();
}

module.exports = { warm, transcribe };
