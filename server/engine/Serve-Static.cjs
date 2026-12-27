// server/engine/Serve-Static.cjs — Project-agnostic ES-Module-safe Static HTTP Server for Windows
// Replaces hardcoded racing-game/serve.cjs so any Distragent project can serve HTML/JS/TS-built/GLB/WAV files cleanly.
//
// Usage:
//   node C:\Users\pickl\Distragent\server\engine\Serve-Static.cjs [port] [--dir <rootDir>]

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.cjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
};

let port = 8080;
let rootDir = process.cwd();

const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if ((a === '--dir' || a === '--root') && argv[i + 1]) {
    rootDir = path.resolve(argv[++i]);
  } else if (/^\d+$/.test(a)) {
    port = Number(a);
  }
}

const server = http.createServer((req, res) => {
  const rawPath = decodeURIComponent((req.url || '/').split('?')[0]);
  const rel = rawPath === '/' ? 'index.html' : rawPath.replace(/^\/+/, '');
  let target = path.resolve(rootDir, rel);
  if (!target.toLowerCase().startsWith(rootDir.toLowerCase())) {
    res.writeHead(403);
    return res.end('Forbidden');
  }
  if (fs.existsSync(target) && fs.statSync(target).isDirectory()) {
    target = path.join(target, 'index.html');
  }
  fs.readFile(target, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Not found');
    }
    const ext = path.extname(target).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*',
    });
    res.end(data);
  });
});

server.listen(port, '127.0.0.1', () => {
  const addr = server.address();
  console.log(`Static ES-Module server serving ${rootDir} at http://127.0.0.1:${addr.port}`);
});
