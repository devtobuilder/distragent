// server/auth.cjs — Local + Remote HTTPS Authentication for Distragent
// Uses Node built-in crypto.scryptSync password hashing + HMAC-SHA256 HttpOnly session cookies
// + brute-force rate limiting. Enforces login automatically for all remote/tunneled traffic
// (Cloudflare Tunnel / non-loopback) while supporting optional 1-click localhost convenience.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const DATA_DIR = path.resolve(__dirname, '..', 'data');
const AUTH_FILE = path.join(DATA_DIR, 'auth.json');
const COOKIE_NAME = 'distragent_session';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

const failBuckets = new Map(); // ip -> { count, resetAt }

function loadAuthStore() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (fs.existsSync(AUTH_FILE)) {
    try { return JSON.parse(fs.readFileSync(AUTH_FILE, 'utf8')); } catch {}
  }
  const secret = crypto.randomBytes(32).toString('hex');
  const store = { initialized: false, username: 'admin', passwordHash: null, salt: null, secret };
  fs.writeFileSync(AUTH_FILE, JSON.stringify(store, null, 2), 'utf8');
  return store;
}

function saveAuthStore(store) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(AUTH_FILE, JSON.stringify(store, null, 2), 'utf8');
}

function hashPassword(password, salt) {
  return crypto.scryptSync(String(password), salt, 64).toString('hex');
}

function setCredentials(username, password) {
  if (!password || String(password).length < 6) {
    throw new Error('Password must be at least 6 characters.');
  }
  const store = loadAuthStore();
  const salt = crypto.randomBytes(16).toString('hex');
  store.username = String(username || 'admin').trim() || 'admin';
  store.salt = salt;
  store.passwordHash = hashPassword(password, salt);
  store.initialized = true;
  saveAuthStore(store);
  return { username: store.username };
}

function verifyCredentials(username, password, clientIp = 'local') {
  const now = Date.now();
  const bucket = failBuckets.get(clientIp);
  if (bucket && bucket.resetAt > now && bucket.count >= 8) {
    throw new Error('Too many failed attempts. Try again in 2 minutes.');
  }

  const store = loadAuthStore();
  if (!store.initialized || !store.passwordHash) {
    throw new Error('Auth not configured yet. Complete initial setup first.');
  }
  const userMatch = String(username || '').trim().toLowerCase() === store.username.toLowerCase();
  const derived = Buffer.from(hashPassword(password, store.salt), 'hex');
  const expected = Buffer.from(store.passwordHash, 'hex');
  const passMatch = derived.length === expected.length && crypto.timingSafeEqual(derived, expected);

  if (!userMatch || !passMatch) {
    const next = (!bucket || bucket.resetAt <= now) ? { count: 1, resetAt: now + 120000 } : { count: bucket.count + 1, resetAt: bucket.resetAt };
    failBuckets.set(clientIp, next);
    return false;
  }
  failBuckets.delete(clientIp);
  return true;
}

function signSession(username) {
  const store = loadAuthStore();
  const payload = Buffer.from(JSON.stringify({ u: username, exp: Date.now() + SESSION_TTL_MS })).toString('base64url');
  const sig = crypto.createHmac('sha256', store.secret).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifySessionCookie(req) {
  const cookieHeader = req.headers.cookie || '';
  const m = cookieHeader.match(new RegExp(`(?:^|;\\s*)${COOKIE_NAME}=([^;]+)`));
  if (!m) return null;
  const parts = m[1].split('.');
  if (parts.length !== 2) return null;
  const store = loadAuthStore();
  const expected = crypto.createHmac('sha256', store.secret).update(parts[0]).digest('base64url');
  if (parts[1].length !== expected.length || !crypto.timingSafeEqual(Buffer.from(parts[1]), Buffer.from(expected))) {
    return null;
  }
  try {
    const data = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    if (!data.exp || data.exp < Date.now()) return null;
    return data;
  } catch {
    return null;
  }
}

function isRemoteRequest(req) {
  // Cloudflare Tunnel sets CF-Connecting-IP / X-Forwarded-For / non-local Host
  if (req.headers['cf-connecting-ip'] || req.headers['cf-ray'] || req.headers['x-forwarded-for']) return true;
  const host = String(req.headers.host || '').toLowerCase();
  if (host && !host.startsWith('127.0.0.1') && !host.startsWith('localhost')) return true;
  const addr = req.socket?.remoteAddress || '';
  return addr !== '127.0.0.1' && addr !== '::1' && addr !== '::ffff:127.0.0.1';
}

function makeCookieHeader(token, isSecure = false, clear = false) {
  if (clear) return `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
  return `${COOKIE_NAME}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}${isSecure ? '; Secure' : ''}`;
}

module.exports = {
  loadAuthStore,
  setCredentials,
  verifyCredentials,
  signSession,
  verifySessionCookie,
  isRemoteRequest,
  makeCookieHeader,
};
