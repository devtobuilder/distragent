#!/usr/bin/env node
// benchmark/e2e-quality.cjs — Real 4-Task Polyglot Local E2E Quality Benchmark
// Runs Distragent's live WorkerRunner against your real 3-GPU cluster across 4 independent tasks:
//   1. js-cli     : Node.js CLI CSV aggregator + independent hidden test suite
//   2. py-tool    : Python JSON-log analyzer + pytest hidden test suite
//   3. rust-crate : Multi-module Rust CLI + cargo test (skipped cleanly if cargo missing)
//   4. re-debug   : Reverse-engineer an obfuscated binary/bytecode checksum & produce exact solver
//
// Usage:
//   node benchmark/e2e-quality.cjs [--node pool] [--tasks js-cli,py-tool,rust-crate,re-debug] [--no-think]

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { runWorker } = require('../server/engine/WorkerRunner.cjs');
const { runCmdAsync, buildToolEnv, findCommandOnPath } = require('../server/engine/Tool-Manager.cjs');
const { auditPlaceholders } = require('../server/engine/GitCheckpoint.cjs');

const TASKS = [
  {
    id: 'js-cli',
    title: 'Node.js CSV Aggregator CLI',
    setup(cwd) {
      fs.writeFileSync(path.join(cwd, 'package.json'), JSON.stringify({
        name: 'csv-agg',
        private: true,
        scripts: { test: 'node --test' },
      }, null, 2));
      fs.writeFileSync(path.join(cwd, 'sample.csv'), 'region,amount\nnorth,10.5\nsouth,4.5\nnorth,9.5\n', 'utf8');
    },
    prompt: 'Build `agg.cjs` that takes a CSV path as process.argv[2] (columns: region,amount), sums amounts per region (ignoring blank lines and trimming whitespace), and prints JSON sorted alphabetically by region key (e.g. {"north":20,"south":4.5}). Add unit tests in `agg.test.cjs` and verify with `npm test`.',
    async grade(cwd) {
      const env = buildToolEnv();
      const tmpCsv = path.join(cwd, '_hidden_grade.csv');
      fs.writeFileSync(tmpCsv, 'region,amount\nwest, 12.25 \neast,7.75\n\nwest,0.75\n', 'utf8');
      const r = await runCmdAsync(`"${process.execPath}" agg.cjs _hidden_grade.csv`, { cwd, env, timeoutMs: 20000 });
      if (!r.ok) return { ok: false, detail: `CLI failed: ${r.stderr || r.stdout}` };
      let parsed;
      try { parsed = JSON.parse(r.stdout.trim()); } catch { return { ok: false, detail: `Invalid JSON: ${r.stdout}` }; }
      const keys = Object.keys(parsed);
      const ok = keys.join(',') === 'east,west' && Math.abs(parsed.east - 7.75) < 1e-6 && Math.abs(parsed.west - 13) < 1e-6;
      return { ok, detail: ok ? 'Exact hidden CSV totals & key order matched' : `Unexpected output: ${r.stdout.trim()}` };
    },
  },
  {
    id: 'py-tool',
    title: 'Python Log Error Summarizer',
    setup(cwd) {
      fs.writeFileSync(path.join(cwd, 'sample.log'), 'INFO boot\nERROR E101 disk full\nWARN retry\nERROR E101 disk full\nERROR E204 timeout\n', 'utf8');
    },
    prompt: 'Create `summarize.py` with a CLI `python summarize.py <logfile>` that counts ERROR codes (token right after `ERROR`) and outputs JSON `{"total_errors": N, "by_code": {...}}`. Add `test_summarize.py` and verify it passes.',
    async grade(cwd) {
      const env = buildToolEnv();
      const py = findCommandOnPath('python', env) || 'python';
      const f = path.join(cwd, '_hidden.log');
      fs.writeFileSync(f, 'INFO ok\nERROR E9 bad\nERROR E2 net\nERROR E9 bad\nERROR E9 bad\n', 'utf8');
      const r = await runCmdAsync(`"${py}" summarize.py _hidden.log`, { cwd, env, timeoutMs: 20000 });
      if (!r.ok) return { ok: false, detail: `Python CLI failed: ${r.stderr || r.stdout}` };
      let parsed;
      try { parsed = JSON.parse(r.stdout.trim()); } catch { return { ok: false, detail: `Invalid JSON: ${r.stdout}` }; }
      const ok = parsed.total_errors === 4 && parsed.by_code?.E9 === 3 && parsed.by_code?.E2 === 1;
      return { ok, detail: ok ? 'Hidden log counts matched' : `Unexpected output: ${r.stdout.trim()}` };
    },
  },
  {
    id: 'rust-crate',
    title: 'Multi-Module Rust RLE Encoder/Decoder Crate',
    requires: 'cargo',
    setup() {},
    prompt: 'Create a Rust crate (`Cargo.toml`, `src/lib.rs`, `src/codec.rs`, `src/main.rs`) implementing run-length encoding & decoding (`rle::encode` / `rle::decode`) and CLI `cargo run -- encode <text>` / `cargo run -- decode <encoded>` (format: e.g. `aaabbc` -> `3a2b1c`). Write unit tests in `src/codec.rs` covering empty string, single char, and roundtrip, and verify `cargo test` passes.',
    async grade(cwd) {
      const env = buildToolEnv();
      const t = await runCmdAsync('cargo test', { cwd, env, timeoutMs: 180000 });
      if (!t.ok) return { ok: false, detail: `cargo test failed: ${(t.stderr || t.stdout).slice(-400)}` };
      const enc = await runCmdAsync('cargo run --quiet -- encode aaaaabbcc', { cwd, env, timeoutMs: 60000 });
      if (!enc.ok || !enc.stdout.trim().includes('5a2b2c')) {
        return { ok: false, detail: `Unexpected encode output: ${enc.stdout.trim()} ${enc.stderr.trim()}` };
      }
      const dec = await runCmdAsync('cargo run --quiet -- decode 5a2b2c', { cwd, env, timeoutMs: 60000 });
      const ok = dec.ok && dec.stdout.trim() === 'aaaaabbcc';
      return { ok, detail: ok ? 'cargo test + hidden CLI roundtrip passed' : `Unexpected decode output: ${dec.stdout.trim()}` };
    },
  },
  {
    id: 're-debug',
    title: 'Reverse-Engineer Obfuscated Checksum Fixture',
    setup(cwd) {
      // Obfuscated verification fixture whose rule is: sum(byte[i] * (i + 3)) ^ 0x5A === target
      const obf = [
        'const b = Buffer.from(process.argv[2] || "", "utf8");',
        'let a = 0;',
        'for (let i = 0; i < b.length; i++) { a = (a + ((b[i] * (i + 3)) & 0xffff)) & 0xffff; }',
        'const k = (a ^ 0x5a) & 0xffff;',
        'console.log(k === Number(process.argv[3]) ? "VALID" : "INVALID:" + k);',
      ].join('\n');
      fs.writeFileSync(path.join(cwd, 'vault.bin.js'), `eval(Buffer.from("${Buffer.from(obf).toString('base64')}","base64").toString("utf8"));\n`, 'utf8');
    },
    prompt: 'Reverse engineer `vault.bin.js` to determine the exact checksum algorithm. Create `solve.cjs` such that `node solve.cjs <input_string>` prints ONLY the numeric checksum that makes `node vault.bin.js <input_string> <checksum>` print `VALID`. Verify on at least two test inputs.',
    async grade(cwd) {
      const env = buildToolEnv();
      const secret = 'Distragent3GPU!';
      const s = await runCmdAsync(`"${process.execPath}" solve.cjs "${secret}"`, { cwd, env, timeoutMs: 15000 });
      if (!s.ok) return { ok: false, detail: `solve.cjs failed: ${s.stderr || s.stdout}` };
      const code = s.stdout.trim();
      const v = await runCmdAsync(`"${process.execPath}" vault.bin.js "${secret}" ${code}`, { cwd, env, timeoutMs: 15000 });
      const ok = v.ok && v.stdout.trim() === 'VALID';
      return { ok, detail: ok ? `Hidden input validated (${code})` : `vault rejected ${code}: ${v.stdout.trim()}` };
    },
  },
];

async function main() {
  const argv = process.argv.slice(2);
  let node = 'pool';
  let noThink = false;
  let onlyIds = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--node' && argv[i + 1]) node = argv[++i];
    else if (argv[i] === '--no-think') noThink = true;
    else if (argv[i] === '--tasks' && argv[i + 1]) onlyIds = new Set(argv[++i].split(',').map((s) => s.trim()).filter(Boolean));
  }

  const selected = onlyIds ? TASKS.filter((t) => onlyIds.has(t.id)) : TASKS;
  const env = buildToolEnv();
  const report = [];

  for (const task of selected) {
    if (task.requires && !findCommandOnPath(task.requires, env)) {
      console.log(`[SKIP] ${task.id} (${task.title}): missing required tool "${task.requires}"`);
      report.push({ id: task.id, skipped: true, reason: `missing ${task.requires}` });
      continue;
    }
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), `distragent-e2e-${task.id}-`));
    const t0 = Date.now();
    console.log(`\n=== [${task.id}] ${task.title} (node=${node}, think=${!noThink}) ===`);
    try {
      task.setup(cwd);
      const runRes = await runWorker({
        cwd,
        node,
        noThink,
        maxTurns: 48,
        prompt: task.prompt,
        quiet: true,
      });
      const grade = await task.grade(cwd);
      const audit = auditPlaceholders(cwd);
      const sec = Number(((Date.now() - t0) / 1000).toFixed(1));
      const passed = Boolean(grade.ok && audit.clean);
      console.log(`=> ${passed ? 'PASS' : 'FAIL'} in ${sec}s (${runRes.turns || 0} turns) | ${grade.detail}${audit.clean ? '' : ` | ${audit.findings.length} placeholder(s)`}`);
      report.push({
        id: task.id,
        passed,
        gradeOk: grade.ok,
        placeholders: audit.findings.length,
        workerStatus: runRes.status,
        turns: runRes.turns || 0,
        sec,
        detail: grade.detail,
      });
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  }

  const ran = report.filter((r) => !r.skipped);
  const passed = ran.filter((r) => r.passed).length;
  console.log(`\n=== E2E QUALITY SCORE: ${passed}/${ran.length} passed ===`);
  console.log(JSON.stringify(report, null, 2));
  process.exit(passed === ran.length ? 0 : 1);
}

if (require.main === module) {
  main().catch((err) => { console.error(err); process.exit(1); });
}

module.exports = { TASKS };
