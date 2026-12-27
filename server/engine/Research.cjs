// Match locally. No workspace text, file path, prompt or exception is sent to a search engine.
const topics = [
  [/bcrypt|illegal arguments: undefined, string/i, 'bcryptjs', 'https://raw.githubusercontent.com/dcodeIO/bcrypt.js/main/README.md', 'compare'],
  [/\bD1Database\b|\bD1\b|\.prepare\(|\.bind\(/i, 'Cloudflare D1', 'https://developers.cloudflare.com/d1/worker-api/prepared-statements/', 'bind('],
  [/\bKVNamespace\b|\bWorkers KV\b/i, 'Workers KV', 'https://developers.cloudflare.com/kv/api/read-key-value-pairs/', 'get('],
  [/wrangler|cloudflare workers/i, 'Wrangler', 'https://developers.cloudflare.com/workers/wrangler/configuration/', 'configuration'],
  [/playwright|chromium|browserType/i, 'Playwright', 'https://playwright.dev/docs/browsers', 'install'],
  [/ERR_INVALID_TYPESCRIPT_SYNTAX|ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX/i, 'Node TypeScript', 'https://nodejs.org/api/typescript.html', 'type stripping'],
  [/TS\d{4}|typescript|tsconfig/i, 'TypeScript', 'https://www.typescriptlang.org/docs/handbook/modules/reference.html', 'moduleResolution'],
  [/ERR_MODULE_NOT_FOUND|ERR_REQUIRE_ESM|Cannot find module|ERR_PACKAGE_PATH_NOT_EXPORTED/i, 'Node modules', 'https://nodejs.org/api/esm.html', 'resolution algorithm'],
  [/npm install|ERESOLVE|dependency|Cannot find package|not recognized as/i, 'npm install', 'https://docs.npmjs.com/cli/v11/commands/npm-install/', 'package-lock.json'],
  [/vite\b/i, 'Vite', 'https://vite.dev/guide/troubleshooting.html', 'error'],
  [/vitest/i, 'Vitest', 'https://vitest.dev/guide/mocking.html', 'mock'],
  [/fetch\(|Response\(|Headers\(/i, 'Fetch API', 'https://developer.mozilla.org/en-US/docs/Web/API/Fetch_API/Using_Fetch', 'headers'],
  [/node --test|AssertionError|test failed|failing tests/i, 'Node test runner', 'https://nodejs.org/api/test.html', 'mocking'],
  [/ReferenceError|TypeError|SyntaxError/i, 'JavaScript errors', 'https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Errors', 'TypeError'],
];
const cache = new Map();

function clean(text) {
  return text.replace(/<(script|style|svg|nav|header|footer)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]{1,500}>/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();
}

async function read(url, request) {
  const response = await request(url, { redirect: 'error', signal: AbortSignal.timeout(7000) });
  if (!response.ok || !response.body) throw new Error('Documentation unavailable');
  const decoder = new TextDecoder();
  let raw = '';
  for await (const chunk of response.body) {
    raw += decoder.decode(chunk, { stream: true });
    if (raw.length > 1500000) break;
  }
  return raw;
}

async function reference(topic, request) {
  const [, name, url, anchor] = topic;
  const cached = cache.get(url);
  if (request === global.fetch && cached?.until > Date.now()) return cached.result;
  const raw = await read(url, request);
  const content = clean(raw.split(/<main\b[^>]*>/i).at(-1));
  const index = Math.max(0, content.toLowerCase().indexOf(anchor.toLowerCase()));
  if (content.length < 60) throw new Error('Empty reference');
  const result = { source: url, text: name + ' ' + url + '\n' + content.slice(Math.max(0, index - 170), index + 900) };
  if (request === global.fetch) cache.set(url, { until: Date.now() + 1800000, result });
  return result;
}

function publicTerms(input) {
  const allowed = /\b(?:TypeError|ReferenceError|SyntaxError|AssertionError|ERR_MODULE_NOT_FOUND|ERR_INVALID_TYPESCRIPT_SYNTAX|ERR_REQUIRE_ESM|ERR_PACKAGE_PATH_NOT_EXPORTED|TS\d{4}|SQLITE_ERROR|SQLITE_BUSY|ENOENT|EACCES|EADDRINUSE|ETIMEDOUT|ECONNREFUSED|npm|typescript|javascript|nodejs|python|pip|pytest|ModuleNotFoundError|react|vite|vitest|jest|webpack|eslint|playwright|cloudflare|wrangler|workers|D1|SQLite|bcryptjs|jwt|auth|cookie|CORS|headers|fetch|mock|async|await|import|export|module|resolution|esm|commonjs|dependency|install|windows|css|tailwind|webgl|threejs|canvas|nextjs|express|rust|cargo|docker|postgres|database|migration|schema|binding|undefined|null|assertion|test)\b/gi;
  return [...new Set(input.match(allowed) || [])].slice(0, 7).join(' ');
}

async function research(diagnosis, result, request = global.fetch) {
  if (process.env.DISTRAGENT_RESEARCH === '0') return null;
  const input = [diagnosis.message, diagnosis.tool, result.details, diagnosis.category].filter(Boolean).join(' ').slice(0, 9000);
  const selected = topics.filter(([pattern]) => pattern.test(input)).slice(0, 2);
  const docs = (await Promise.allSettled(selected.map(topic => reference(topic, request))))
    .filter(r => r.status === 'fulfilled').map(r => r.value);
  if (!docs.length) {
    const terms = publicTerms(input);
    if (!terms) return null;
    const xml = await read('https://www.bing.com/search?format=rss&q=' + encodeURIComponent(terms + ' troubleshooting documentation'), request);
    for (const item of xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)) {
      const link = item[1].match(/<link>(https:\/\/[^<]+)<\/link>/i)?.[1];
      const description = item[1].match(/<description>([\s\S]*?)<\/description>/i)?.[1];
      if (!link || !description) continue;
      try {
        const url = new URL(link);
        if (!/(\.|^)(nodejs\.org|npmjs\.com|typescriptlang\.org|cloudflare\.com|mozilla\.org|playwright\.dev|python\.org|learn\.microsoft\.com|github\.com|stackoverflow\.com|react\.dev|vite\.dev|vitest\.dev|docker\.com|rust-lang\.org)$/i.test(url.hostname)) continue;
        docs.push({ source: url.origin + url.pathname, text: url.hostname + ': ' + clean(description).slice(0, 500) });
      } catch {}
      if (docs.length >= 3) break;
    }
  }
  if (!docs.length) return null;
  return { sources: docs.map(d => d.source), text: docs.map(d => d.text).join('\n\n') };
}

const lookupSchema = { type: 'function', function: {
  name: 'lookup_docs',
  description: 'Look up public technical documentation and alternative fixes. Use public technology names and standard error codes only. Never include project data.',
  parameters: { type: 'object', properties: { topic: { type: 'string' } }, required: ['topic'] },
} };
module.exports = { research, lookupSchema, publicTerms };
