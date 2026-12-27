// Browser-Tool.cjs — Lean Accessibility-Tree Browser Agent (Playwright, headless + --headed)
// Inspired by Microsoft @playwright/mcp: exposes ONLY 6 compact tools so 4B-9B local models
// can browse sites, click numbered interactive refs, capture console/HTTP errors, and take
// screenshots for local VLM Computer Vision QA without 20k-token HTML bloat.

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { NPM_TOOLS_NODE_MODULES, detectSystemBrowsers } = require('./Tool-Manager.cjs');

const SCREENSHOT_DIR = path.resolve(__dirname, '..', 'work', 'screenshots');
const DISTRAGENT_ROOT = path.resolve(__dirname, '..', '..');

function loadPlaywright(cwd) {
  const candidates = [
    path.join(cwd || '', 'node_modules', '@playwright', 'test'),
    path.join(cwd || '', 'node_modules', 'playwright-core'),
    path.join(cwd || '', 'node_modules', 'playwright'),
    path.join(NPM_TOOLS_NODE_MODULES, '@playwright', 'test'),
    path.join(NPM_TOOLS_NODE_MODULES, 'playwright-core'),
    path.join(NPM_TOOLS_NODE_MODULES, 'playwright'),
    path.join(DISTRAGENT_ROOT, 'node_modules', 'playwright-core'),
    path.join(DISTRAGENT_ROOT, 'node_modules', '@playwright', 'test'),
    'C:\\Users\\pickl\\racing-game\\node_modules\\@playwright\\test',
    'C:\\Users\\pickl\\racing-game\\node_modules\\playwright-core',
    'playwright',
    'playwright-core',
    '@playwright/test',
  ];
  for (const c of candidates) {
    try { return require(c); } catch {}
  }
  throw new Error('Playwright not found. Call install_tool({ source: "npm_global", packages: ["playwright-core"] }) to install it automatically.');
}

// Pure-Node PNG pixel summary (for instant black-screen / blank-page sanity checks)
function analyzePng(buf) {
  try {
    if (buf.length < 33 || buf.readUInt32BE(0) !== 0x89504e47) return null;
    let off = 8, width = 0, height = 0, bitDepth = 0, colorType = 0;
    const idats = [];
    while (off + 8 <= buf.length) {
      const len = buf.readUInt32BE(off);
      const type = buf.toString('ascii', off + 4, off + 8);
      const data = buf.subarray(off + 8, off + 8 + len);
      if (type === 'IHDR') {
        width = data.readUInt32BE(0); height = data.readUInt32BE(4);
        bitDepth = data[8]; colorType = data[9];
      } else if (type === 'IDAT') idats.push(data);
      else if (type === 'IEND') break;
      off += 12 + len;
    }
    if (!width || !height || bitDepth !== 8 || (colorType !== 2 && colorType !== 6)) return { width, height };
    const bpp = colorType === 6 ? 4 : 3;
    const stride = width * bpp;
    const raw = zlib.inflateSync(Buffer.concat(idats));
    const recon = Buffer.alloc(height * stride);
    const paeth = (a, b, c) => {
      const p = a + b - c;
      const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      return (pa <= pb && pa <= pc) ? a : (pb <= pc ? b : c);
    };
    for (let y = 0; y < height; y++) {
      const f = raw[y * (stride + 1)];
      const rowIn = y * (stride + 1) + 1;
      const rowOut = y * stride;
      for (let x = 0; x < stride; x++) {
        const v = raw[rowIn + x];
        const a = x >= bpp ? recon[rowOut + x - bpp] : 0;
        const b = y > 0 ? recon[rowOut - stride + x] : 0;
        const c = (x >= bpp && y > 0) ? recon[rowOut - stride + x - bpp] : 0;
        let out = v;
        if (f === 1) out = (v + a) & 255;
        else if (f === 2) out = (v + b) & 255;
        else if (f === 3) out = (v + ((a + b) >> 1)) & 255;
        else if (f === 4) out = (v + paeth(a, b, c)) & 255;
        recon[rowOut + x] = out;
      }
    }
    let sampled = 0, nonDark = 0, sumB = 0;
    const colors = new Set();
    const stepX = Math.max(1, Math.floor(width / 80));
    const stepY = Math.max(1, Math.floor(height / 60));
    for (let y = 0; y < height; y += stepY) {
      for (let x = 0; x < width; x += stepX) {
        const i = y * stride + x * bpp;
        const r = recon[i], g = recon[i + 1], b = recon[i + 2];
        sampled++;
        const br = (r + g + b) / 3;
        sumB += br;
        if (br > 18) nonDark++;
        colors.add(((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4));
      }
    }
    return {
      width, height,
      nonDarkRatio: Number((nonDark / Math.max(1, sampled)).toFixed(3)),
      meanBrightness: Number((sumB / Math.max(1, sampled)).toFixed(1)),
      distinctColors: colors.size,
    };
  } catch {
    return null;
  }
}

class BrowserSession {
  constructor(cwd, defaultHeaded = false) {
    this.cwd = cwd || process.cwd();
    this.defaultHeaded = !!defaultHeaded;
    this.browser = null;
    this.context = null;
    this.page = null;
    this.errors = [];
    this.badResponses = [];
    this.headed = false;
  }

  async ensureOpen(headed = this.defaultHeaded) {
    if (this.page && !this.page.isClosed()) {
      if (Boolean(headed) === this.headed) return this.page;
      await this.close();
    }
    const { chromium } = loadPlaywright(this.cwd);
    const launchOpts = {
      headless: !headed,
      args: [
        '--use-gl=angle',
        '--use-angle=swiftshader',
        '--enable-webgl',
        '--enable-unsafe-swiftshader',
        '--ignore-gpu-blocklist',
        '--no-sandbox',
        '--autoplay-policy=no-user-gesture-required',
      ],
    };
    const systemBrowsers = detectSystemBrowsers();
    let launched = false;
    let lastErr = null;
    try {
      this.browser = await chromium.launch(launchOpts);
      launched = true;
    } catch (e) {
      lastErr = e;
    }
    if (!launched) {
      for (const b of systemBrowsers) {
        try {
          this.browser = await chromium.launch({ ...launchOpts, executablePath: b.path });
          launched = true;
          break;
        } catch (e) {
          lastErr = e;
        }
      }
    }
    if (!launched) throw lastErr || new Error('Failed to launch Chromium/Chrome/Edge.');
    this.headed = !!headed;
    this.context = await this.browser.newContext({ viewport: { width: 1280, height: 720 } });
    this.page = await this.context.newPage();
    this.errors = [];
    this.badResponses = [];
    this.page.on('pageerror', err => this.errors.push('pageerror: ' + (err.message || String(err))));
    this.page.on('console', msg => {
      if (msg.type() === 'error') this.errors.push('console.error: ' + msg.text());
    });
    this.page.on('response', res => {
      const u = res.url();
      const ct = (res.headers()['content-type'] || '').toLowerCase();
      if (res.status() >= 400 && !u.endsWith('/favicon.ico')) {
        this.badResponses.push(`${res.status()} ${u}`);
      } else if (u.endsWith('.js') && !ct.includes('javascript')) {
        this.badResponses.push(`bad MIME (${ct}) ${u}`);
      }
    });
    return this.page;
  }

  async open({ url, headed }) {
    const page = await this.ensureOpen(headed ?? this.defaultHeaded);
    this.errors = [];
    this.badResponses = [];
    await page.goto(String(url), { waitUntil: 'domcontentloaded', timeout: 20000 });
    await page.waitForTimeout(500);
    const snap = await this.snapshot();
    return `OPENED ${page.url()} (${this.headed ? 'headed' : 'headless'})\n${snap}`;
  }

  async snapshot() {
    if (!this.page || this.page.isClosed()) return 'ERROR: No browser page open. Call browser_open first.';
    const data = await this.page.evaluate(() => {
      // Tag interactive elements with data-wb-ref so browser_act can target [ref] deterministically
      document.querySelectorAll('[data-wb-ref]').forEach(el => el.removeAttribute('data-wb-ref'));
      const sel = 'a[href], button, input, select, textarea, [role="button"], [role="link"], [onclick], .car-card, .pill-card, canvas';
      const nodes = [...document.querySelectorAll(sel)];
      const refs = [];
      let idx = 1;
      for (const el of nodes) {
        const st = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        if (st.display === 'none' || st.visibility === 'hidden' || r.width < 2 || r.height < 2) continue;
        el.setAttribute('data-wb-ref', String(idx));
        const tag = el.tagName.toLowerCase();
        const id = el.id ? '#' + el.id : '';
        const cls = el.classList.contains('selected') ? '.selected' : '';
        const dis = el.disabled ? ' [DISABLED]' : '';
        const txt = (el.innerText || el.value || el.getAttribute('aria-label') || el.getAttribute('placeholder') || '').replace(/\s+/g, ' ').trim().slice(0, 60);
        const extra = tag === 'canvas' ? ` (${Math.round(r.width)}x${Math.round(r.height)})` : '';
        refs.push(`[${idx}] ${tag}${id}${cls}${dis}${extra}${txt ? ` "${txt}"` : ''}`);
        idx++;
        if (refs.length >= 60) break;
      }
      const text = (document.body?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 600);
      return { title: document.title, url: location.href, refs, text };
    });
    const lines = [
      `TITLE: ${data.title} | URL: ${data.url}`,
      `ERRORS: ${this.errors.length} | BAD_HTTP: ${this.badResponses.length}`,
    ];
    if (this.errors.length) lines.push('RECENT ERRORS:\n  ' + this.errors.slice(-5).join('\n  '));
    if (this.badResponses.length) lines.push('BAD RESPONSES:\n  ' + this.badResponses.slice(-5).join('\n  '));
    lines.push('INTERACTIVE REFS:\n' + (data.refs.join('\n') || '(none)'));
    lines.push('VISIBLE TEXT:\n' + (data.text || '(empty)'));
    return lines.join('\n');
  }

  async act({ action, ref, selector, text, key, ms }) {
    if (!this.page || this.page.isClosed()) return 'ERROR: No browser page open. Call browser_open first.';
    const act = String(action || '').toLowerCase();
    const targetSel = ref ? `[data-wb-ref="${ref}"]` : selector;
    if (act === 'click') {
      if (!targetSel) return 'ERROR: click requires ref or selector.';
      await this.page.locator(targetSel).first().click({ timeout: 8000 });
      await this.page.waitForTimeout(250);
    } else if (act === 'type') {
      if (!targetSel) return 'ERROR: type requires ref or selector.';
      await this.page.locator(targetSel).first().fill(String(text || ''), { timeout: 8000 });
    } else if (act === 'press_key') {
      await this.page.keyboard.press(String(key || 'Enter'));
      await this.page.waitForTimeout(200);
    } else if (act === 'hold_key') {
      const k = String(key || 'KeyW');
      const dur = Math.min(5000, Math.max(100, Number(ms) || 800));
      await this.page.keyboard.down(k);
      await this.page.waitForTimeout(dur);
      await this.page.keyboard.up(k);
    } else if (act === 'scroll') {
      await this.page.mouse.wheel(0, Number(ms) || 500);
      await this.page.waitForTimeout(200);
    } else if (act === 'wait') {
      await this.page.waitForTimeout(Math.min(10000, Math.max(50, Number(ms) || 1000)));
    } else if (act === 'back') {
      await this.page.goBack({ waitUntil: 'domcontentloaded', timeout: 10000 });
    } else {
      return `ERROR: unknown browser action "${act}". Use click, type, press_key, hold_key, scroll, wait, or back.`;
    }
    return `OK: ${act} ${targetSel || key || ms || ''}\nERRORS=${this.errors.length}${this.errors.length ? ' (' + this.errors.slice(-2).join('; ') + ')' : ''}`;
  }

  async evalJs({ expression }) {
    if (!this.page || this.page.isClosed()) return 'ERROR: No browser page open.';
    const result = await this.page.evaluate((expr) => {
      try {
        const val = (0, eval)(expr);
        return typeof val === 'string' ? val : JSON.stringify(val, null, 2);
      } catch (e) {
        return 'EVAL ERROR: ' + e.message;
      }
    }, String(expression || 'null'));
    return String(result ?? 'undefined').slice(0, 4000);
  }

  async screenshot({ path: outPath, filename, fullPage }) {
    if (!this.page || this.page.isClosed()) return 'ERROR: No browser page open.';
    fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
    const reqPath = outPath || filename;
    const file = reqPath
      ? (path.isAbsolute(reqPath) ? reqPath : path.resolve(this.cwd, reqPath))
      : path.join(SCREENSHOT_DIR, `shot_${Date.now()}.png`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const buf = await this.page.screenshot({ path: file, fullPage: !!fullPage });
    const pixels = analyzePng(buf);
    return JSON.stringify({
      saved: file,
      url: this.page.url(),
      errors: this.errors.length,
      recentErrors: this.errors.slice(-3),
      pixels,
    }, null, 2);
  }

  async close() {
    const summary = { closed: true, errors: this.errors.length, badResponses: this.badResponses.length };
    if (this.browser) {
      await this.browser.close().catch(() => {});
    }
    this.browser = null;
    this.context = null;
    this.page = null;
    return JSON.stringify(summary);
  }
}

const BROWSER_TOOL_SCHEMAS = [
  {
    type: 'function',
    function: {
      name: 'browser_open',
      description: 'Open a URL in Playwright Chromium/Edge and return a compact interactive accessibility snapshot + console errors.',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'URL to open (e.g. http://127.0.0.1:8080 or https://...)' },
          headed: { type: 'boolean', description: 'Set true to show a visible browser window (default false)' },
        },
        required: ['url'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_snapshot',
      description: 'Get the current numbered interactive accessibility tree ([1] button, [2] input, ...) and recent console errors.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_act',
      description: 'Interact with the open browser page: click, type, press_key, hold_key, scroll, wait, or back.',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['click', 'type', 'press_key', 'hold_key', 'scroll', 'wait', 'back'] },
          ref: { type: 'integer', description: 'Numbered [ref] from browser_snapshot' },
          selector: { type: 'string', description: 'Optional CSS selector if ref not used' },
          text: { type: 'string', description: 'Text for type action' },
          key: { type: 'string', description: 'Key name for press_key / hold_key (e.g. Enter, Space, KeyW, KeyT)' },
          ms: { type: 'integer', description: 'Duration in ms for wait/hold_key, or pixels for scroll' },
        },
        required: ['action'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_eval',
      description: 'Evaluate a JavaScript expression in the open browser page and return JSON.',
      parameters: {
        type: 'object',
        properties: { expression: { type: 'string', description: 'JS expression to evaluate' } },
        required: ['expression'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_screenshot',
      description: 'Save a PNG screenshot of the open page and return the file path + pixel statistics (pass path to vision_inspect for CV QA).',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Optional output .png path' },
          fullPage: { type: 'boolean', description: 'Capture full scrollable page (default false)' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_close',
      description: 'Close the open browser session cleanly.',
      parameters: { type: 'object', properties: {} },
    },
  },
];

module.exports = { BrowserSession, BROWSER_TOOL_SCHEMAS, analyzePng };
