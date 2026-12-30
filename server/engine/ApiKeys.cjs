// server/engine/ApiKeys.cjs — Scoped Bearer API Key Manager for Headless CLI / IDE / Remote SDK Access
// Tokens are prefixed `dga_`, stored only as SHA-256 digests, and verified via crypto.timingSafeEqual.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT_DIR = path.resolve(__dirname, '../..');
const DEFAULT_KEYS_FILE = path.join(ROOT_DIR, 'data', 'api-keys.json');

function sha256Hex(raw) {
  return crypto.createHash('sha256').update(String(raw || '')).digest('hex');
}

function createApiKeyStore({ dataFile = DEFAULT_KEYS_FILE } = {}) {
  let keys = [];

  function load() {
    try {
      if (fs.existsSync(dataFile)) {
        const parsed = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
        if (Array.isArray(parsed)) keys = parsed;
      }
    } catch {
      keys = [];
    }
  }

  function save() {
    try {
      fs.mkdirSync(path.dirname(dataFile), { recursive: true });
      const tmp = `${dataFile}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(keys, null, 2), 'utf8');
      fs.renameSync(tmp, dataFile);
    } catch {
      try { fs.writeFileSync(dataFile, JSON.stringify(keys, null, 2), 'utf8'); } catch {}
    }
  }

  load();

  function createKey({ name = 'API Token', scopes = ['*'] } = {}) {
    const rawSecret = 'dga_' + crypto.randomBytes(24).toString('hex');
    const id = 'key_' + crypto.randomBytes(4).toString('hex');
    const now = new Date().toISOString();
    const record = {
      id,
      name: String(name || 'API Token').trim().slice(0, 80),
      prefix: rawSecret.slice(0, 12),
      hash: sha256Hex(rawSecret),
      scopes: Array.isArray(scopes) && scopes.length ? scopes.map(String) : ['*'],
      createdAt: now,
      lastUsedAt: null,
    };
    keys.push(record);
    save();
    return {
      id: record.id,
      name: record.name,
      prefix: record.prefix,
      scopes: record.scopes,
      createdAt: record.createdAt,
      token: rawSecret, // Returned ONCE upon creation
    };
  }

  function listKeys() {
    return keys.map(({ id, name, prefix, scopes, createdAt, lastUsedAt }) => ({
      id,
      name,
      prefix,
      scopes,
      createdAt,
      lastUsedAt,
    }));
  }

  function revokeKey(id) {
    const before = keys.length;
    keys = keys.filter(k => k.id !== id);
    if (keys.length < before) {
      save();
      return true;
    }
    return false;
  }

  function verifyToken(rawToken) {
    const tok = String(rawToken || '').trim();
    if (!tok || !tok.startsWith('dga_')) return null;
    const candidateBuf = Buffer.from(sha256Hex(tok), 'hex');
    for (const k of keys) {
      try {
        const storedBuf = Buffer.from(String(k.hash || ''), 'hex');
        if (storedBuf.length === candidateBuf.length && crypto.timingSafeEqual(storedBuf, candidateBuf)) {
          k.lastUsedAt = new Date().toISOString();
          save();
          return { id: k.id, name: k.name, scopes: k.scopes };
        }
      } catch {}
    }
    return null;
  }

  function verifyBearer(req) {
    const authHeader = String(req?.headers?.authorization || '').trim();
    const match = /^Bearer\s+(\S+)$/i.exec(authHeader);
    if (!match) return null;
    return verifyToken(match[1]);
  }

  return { createKey, listKeys, revokeKey, verifyToken, verifyBearer };
}

module.exports = { createApiKeyStore, DEFAULT_KEYS_FILE };
