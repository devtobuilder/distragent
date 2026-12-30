#!/usr/bin/env node
// bin/distragent.cjs — Headless CLI for Distragent Control Plane & Local/Remote API
// Usage:
//   distragent health [--url http://127.0.0.1:18000] [--token dga_...] [--json]
//   distragent chat "<prompt>" [--mode auto|agent|chat|swarm] [--cwd <dir>]
//   distragent diff [--cwd <dir>] [--file <path>]
//   distragent memory search "<query>" [--cwd <dir>]
//   distragent memory save "<title>" "<content>" [--scope workspace|global]
//   distragent automations list | add "<name>" "<cron>" "<prompt>" | run <id>
//   distragent tokens list | create "<name>" | revoke <id>

function parseCliArgs(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq !== -1) {
        flags[a.slice(2, eq)] = a.slice(eq + 1);
      } else {
        const key = a.slice(2);
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('--')) {
          flags[key] = next;
          i++;
        } else {
          flags[key] = true;
        }
      }
    } else {
      positionals.push(a);
    }
  }
  return { positionals, flags };
}

async function apiRequest(baseUrl, token, method, route, body = null, fetchFn = global.fetch) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetchFn(`${baseUrl.replace(/\/+$/, '')}${route}`, {
    method,
    headers,
    ...(body !== null ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  if (!res.ok) {
    throw new Error(json?.error || `HTTP ${res.status}: ${text.slice(0, 200)}`);
  }
  return json ?? text;
}

async function runCli(argv, { fetchFn = global.fetch, stdout = process.stdout, stderr = process.stderr, env = process.env } = {}) {
  const { positionals, flags } = parseCliArgs(argv);
  const cmd = positionals[0] || 'help';
  const baseUrl = String(flags.url || env.DISTRAGENT_URL || 'http://127.0.0.1:18000');
  const token = String(flags.token || env.DISTRAGENT_TOKEN || '');
  const asJson = Boolean(flags.json);
  const cwd = String(flags.cwd || process.cwd());

  const print = (val) => {
    if (asJson) stdout.write(JSON.stringify(val, null, 2) + '\n');
    else stdout.write((typeof val === 'string' ? val : JSON.stringify(val, null, 2)) + '\n');
  };

  try {
    if (cmd === 'help' || flags.help) {
      print([
        'Distragent CLI',
        'Commands:',
        '  distragent health',
        '  distragent chat "<prompt>" [--mode auto|agent|chat|swarm] [--cwd <dir>]',
        '  distragent diff [--cwd <dir>] [--file <path>]',
        '  distragent memory search "<query>" [--cwd <dir>]',
        '  distragent memory save "<title>" "<content>" [--scope workspace|global]',
        '  distragent automations list | add "<name>" "<cron>" "<prompt>" | run <id>',
        '  distragent tokens list | create "<name>" | revoke <id>',
        'Global flags: --url <baseUrl> --token <dga_...> --json',
      ].join('\n'));
      return 0;
    }

    if (cmd === 'health') {
      const data = await apiRequest(baseUrl, token, 'GET', '/health', null, fetchFn);
      print(data);
      return 0;
    }

    if (cmd === 'diff') {
      const q = new URLSearchParams({ cwd });
      if (flags.file) q.set('file', String(flags.file));
      const data = await apiRequest(baseUrl, token, 'GET', `/api/git/diff?${q.toString()}`, null, fetchFn);
      if (asJson) print(data);
      else print(data.diff || (data.files?.length ? data.files.map(f => `${f.status} ${f.path}`).join('\n') : '(clean workspace)'));
      return 0;
    }

    if (cmd === 'memory') {
      const sub = positionals[1];
      if (sub === 'search') {
        const q = new URLSearchParams({ q: positionals.slice(2).join(' '), cwd, scope: String(flags.scope || 'all') });
        const data = await apiRequest(baseUrl, token, 'GET', `/api/memory/search?${q.toString()}`, null, fetchFn);
        print(asJson ? data : (data.output || 'No results.'));
        return 0;
      }
      if (sub === 'save') {
        const title = positionals[2];
        const content = positionals.slice(3).join(' ');
        const data = await apiRequest(baseUrl, token, 'POST', '/api/memory/save', {
          title,
          content,
          cwd,
          scope: String(flags.scope || 'workspace'),
          kind: String(flags.kind || 'episodic'),
        }, fetchFn);
        print(data);
        return 0;
      }
      throw new Error('Usage: distragent memory search "<query>" | save "<title>" "<content>"');
    }

    if (cmd === 'automations') {
      const sub = positionals[1] || 'list';
      if (sub === 'list') {
        const data = await apiRequest(baseUrl, token, 'GET', '/api/automations', null, fetchFn);
        print(data);
        return 0;
      }
      if (sub === 'add') {
        const [, , name, cron, ...rest] = positionals;
        const prompt = rest.join(' ');
        const data = await apiRequest(baseUrl, token, 'POST', '/api/automations', {
          name,
          cron,
          prompt,
          cwd,
          mode: String(flags.mode || 'coder'),
          notifyWebhookUrl: String(flags.webhook || ''),
        }, fetchFn);
        print(data);
        return 0;
      }
      if (sub === 'run') {
        const id = positionals[2];
        const data = await apiRequest(baseUrl, token, 'POST', `/api/automations/${encodeURIComponent(id)}/run`, {}, fetchFn);
        print(data);
        return 0;
      }
      throw new Error('Usage: distragent automations list | add "<name>" "<cron>" "<prompt>" | run <id>');
    }

    if (cmd === 'tokens') {
      const sub = positionals[1] || 'list';
      if (sub === 'list') {
        print(await apiRequest(baseUrl, token, 'GET', '/api/tokens', null, fetchFn));
        return 0;
      }
      if (sub === 'create') {
        const name = positionals.slice(2).join(' ') || 'CLI Token';
        print(await apiRequest(baseUrl, token, 'POST', '/api/tokens', { name }, fetchFn));
        return 0;
      }
      if (sub === 'revoke') {
        const id = positionals[2];
        print(await apiRequest(baseUrl, token, 'DELETE', `/api/tokens/${encodeURIComponent(id)}`, null, fetchFn));
        return 0;
      }
      throw new Error('Usage: distragent tokens list | create "<name>" | revoke <id>');
    }

    if (cmd === 'chat') {
      const prompt = positionals.slice(1).join(' ').trim();
      if (!prompt) throw new Error('Usage: distragent chat "<prompt>"');
      const headers = { 'Content-Type': 'application/json' };
      if (token) headers.Authorization = `Bearer ${token}`;
      const res = await fetchFn(`${baseUrl.replace(/\/+$/, '')}/api/chat/stream`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          cwd,
          chatMode: String(flags.mode || 'auto'),
          stream: true,
          messages: [{ role: 'user', content: prompt }],
        }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
      const raw = await res.text();
      let content = '';
      let doneMeta = null;
      let curEv = '';
      for (const line of raw.split(/\r?\n/)) {
        if (line.startsWith('event:')) curEv = line.slice(6).trim();
        else if (line.startsWith('data:')) {
          try {
            const j = JSON.parse(line.slice(5).trim());
            if (curEv === 'content' && j.delta) content += j.delta;
            if (curEv === 'done') doneMeta = j;
          } catch {}
        }
      }
      print(asJson ? { content, done: doneMeta } : content);
      return 0;
    }

    throw new Error(`Unknown command "${cmd}". Run "distragent help".`);
  } catch (err) {
    stderr.write(`Error: ${err.message}\n`);
    return 1;
  }
}

if (require.main === module) {
  runCli(process.argv.slice(2)).then(code => process.exit(code));
}

module.exports = { parseCliArgs, runCli };
